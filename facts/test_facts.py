import json
import os
import tempfile
import unittest
from datetime import datetime, timedelta, timezone
from zoneinfo import ZoneInfo

from facts import (agents_waiting, build_facts, builds_failed, meeting_kind, meetings, merge_posts, posts_hot,
                   read_posts,
                   talks_away, usage, with_whom)
import facts
from vps_read import claude_usage_from, read_codex, read_sessions, trim_event
from zernio_read import read_platforms, title_of

LONDON = ZoneInfo('Europe/London')
NOW = datetime(2026, 11, 30, 9, 0, tzinfo=LONDON)  # a Monday morning

FC_OWN_MEETING = {'ideal_week': False, 'declined': False, 'observed': False, 'all_day': False, 'meeting': True}
FC_OWN_BLOCK = dict(FC_OWN_MEETING, meeting=False)


def event(start, minutes=30, fc=None, **fields):
    """A trimmed event as vps_read.py sends it, starting `start` (London time)."""
    begin = start.astimezone(timezone.utc)
    out = {
        'summary': 'Catch-up',
        'start': {'dateTime': begin.strftime('%Y-%m-%dT%H:%M:%SZ')},
        'end': {'dateTime': (begin + timedelta(minutes=minutes)).strftime('%Y-%m-%dT%H:%M:%SZ')},
        'location': '', 'description': '', 'hangoutLink': None, 'conference': False,
        'status': 'confirmed', 'iCalUID': f'uid-{start.isoformat()}',
        'attendees': [{'name': 'Chris Example', 'email': 'chris@example.org', 'chris': True},
                      {'name': 'Sam Jones', 'email': 'sam@acme.com', 'chris': False}],
        'fc': dict(fc or FC_OWN_MEETING),
    }
    out.update(fields)
    return out


def at(day, hour, minute=0):
    return datetime(2026, 11, day, hour, minute, tzinfo=LONDON)


class Meetings(unittest.TestCase):
    def test_keeps_only_real_meetings_from_now_to_the_end_of_tomorrow(self):
        events = [
            event(at(30, 8), minutes=30, summary='over'),                        # ended before now
            event(at(30, 8, 45), minutes=30, summary='running'),                 # still on
            event(at(30, 10), summary='solo', fc=FC_OWN_BLOCK),                  # a solo block
            event(at(30, 11), summary='ideal', fc=dict(FC_OWN_MEETING, ideal_week=True)),
            event(at(30, 12), summary='declined', fc=dict(FC_OWN_MEETING, declined=True)),
            event(at(30, 13), summary='family', fc=dict(FC_OWN_MEETING, observed=True)),
            event(at(30, 14), summary='cancelled', status='cancelled'),
            event(at(30, 15), summary='copy', description='This event was created by Reclaim.'),
            event(datetime(2026, 12, 1, 23, 30, tzinfo=LONDON), summary='tomorrow late'),
            event(datetime(2026, 12, 2, 0, 0, tzinfo=LONDON), summary='day after'),
        ]
        self.assertEqual([m['title'] for m in meetings(events, NOW)], ['running', 'tomorrow late'])

    def test_all_day_events_are_not_meetings(self):
        allday = event(at(30, 10), fc=dict(FC_OWN_MEETING, all_day=True))
        allday['start'], allday['end'] = {'date': '2026-11-30'}, {'date': '2026-12-01'}
        self.assertEqual(meetings([allday], NOW), [])

    def test_earliest_first_at_most_five_and_each_once(self):
        events = [event(at(30, 10 + i), summary=f'm{i}') for i in range(7)][::-1]
        events.append(dict(events[-1]))  # the same invitation on a second calendar
        self.assertEqual([m['title'] for m in meetings(events, NOW)], ['m0', 'm1', 'm2', 'm3', 'm4'])

    def test_times_are_london_iso_with_offset(self):
        m = meetings([event(at(30, 10))], NOW)[0]
        self.assertEqual(m['start'], '2026-11-30T10:00:00+00:00')
        self.assertEqual(m['end'], '2026-11-30T10:30:00+00:00')
        summer = datetime(2026, 7, 1, 9, tzinfo=LONDON)
        m = meetings([event(summer + timedelta(hours=1))], summer)[0]
        self.assertEqual(m['start'], '2026-07-01T10:00:00+01:00')

    def test_has_exactly_the_contract_fields(self):
        m = meetings([event(at(30, 10))], NOW)[0]
        self.assertEqual(set(m), {'start', 'end', 'title', 'with', 'kind', 'leave_by', 'train'})
        self.assertIsNone(m['train'])


class Kind(unittest.TestCase):
    def test_a_meet_zoom_or_teams_link_is_video(self):
        self.assertEqual(meeting_kind(event(NOW, hangoutLink='https://meet.google.com/abc')), 'video')
        self.assertEqual(meeting_kind(event(NOW, conference=True)), 'video')
        self.assertEqual(meeting_kind(event(NOW, location='Microsoft Teams Meeting')), 'video')
        self.assertEqual(meeting_kind(event(NOW, location='https://us02web.zoom.us/j/123')), 'video')
        self.assertEqual(meeting_kind(event(NOW, description='Join: https://teams.microsoft.com/l/x')), 'video')

    def test_a_physical_place_is_in_person_even_with_a_meet_link_added(self):
        self.assertEqual(meeting_kind(event(NOW, location='The Ivy, 1 West St, London WC2H 9NQ',
                                            hangoutLink='https://meet.google.com/abc')), 'in_person')

    def test_nothing_to_go_on_is_other(self):
        self.assertEqual(meeting_kind(event(NOW)), 'other')


class LeaveBy(unittest.TestCase):
    def test_london_allows_the_walk_the_train_and_the_last_mile(self):
        m = meetings([event(at(30, 14), location='Google, 6 Pancras Square, London N1C 4AG')], NOW)[0]
        self.assertEqual(m['kind'], 'in_person')
        self.assertEqual(m['leave_by'], '2026-11-30T12:00:00+00:00')
        self.assertIsNone(m['train'])

    def test_a_london_postcode_alone_counts_as_london(self):
        m = meetings([event(at(30, 14), location='1 Clink Street, SE1 9DG')], NOW)[0]
        self.assertEqual(m['leave_by'], '2026-11-30T12:00:00+00:00')

    def test_a_place_near_home_comes_from_the_macs_own_settings(self):
        where = 'The Swan, High Street, Hometown'
        self.assertIsNone(meetings([event(at(30, 14), location=where)], NOW)[0]['leave_by'])
        before = facts.PLACES
        with tempfile.TemporaryDirectory() as d:
            path = os.path.join(d, 'facts.json')
            with open(path, 'w') as f:
                json.dump({'places': [[r'\bhometown\b', 25]]}, f)
            try:
                facts.load_local(path)
                m = meetings([event(at(30, 14), location=where)], NOW)[0]
                self.assertEqual(m['leave_by'], '2026-11-30T13:35:00+00:00')
            finally:
                facts.PLACES = before

    def test_an_unknown_place_or_a_call_has_no_leave_by(self):
        m = meetings([event(at(30, 14), location='Somewhere, Leeds')], NOW)[0]
        self.assertEqual(m['kind'], 'in_person')
        self.assertIsNone(m['leave_by'])
        m = meetings([event(at(30, 14), hangoutLink='https://meet.google.com/x')], NOW)[0]
        self.assertIsNone(m['leave_by'])


class With(unittest.TestCase):
    def people(self, *pairs):
        return event(NOW, attendees=[{'name': 'Chris', 'email': 'chris@example.com', 'chris': True}] + [
            {'name': n, 'email': e, 'chris': False} for n, e in pairs])

    def test_one_or_two_people_by_first_name(self):
        self.assertEqual(with_whom(self.people(('Sam Jones', 'sam@acme.com'))), 'Sam')
        self.assertEqual(with_whom(self.people(('Sam Jones', 'sam@acme.com'), ('', 'jo.bloggs@acme.com'))),
                         'Sam and Jo')

    def test_three_or_more_by_their_company(self):
        self.assertEqual(with_whom(self.people(('A B', 'a@unbiased.com'), ('C D', 'c@unbiased.com'),
                                               ('E F', 'e@gmail.com'))), 'Unbiased')

    def test_three_or_more_with_no_shared_company(self):
        self.assertEqual(with_whom(self.people(('Ann B', 'a@gmail.com'), ('C D', 'c@x.com'), ('E F', 'e@y.com'))),
                         'Ann and 2 others')

    def test_rooms_and_nobody_else_give_null(self):
        e = self.people(('Room 1', 'c_123@resource.calendar.google.com'))
        self.assertIsNone(with_whom(e))


class TalksAway(unittest.TestCase):
    def test_a_talk_somewhere_else_in_the_next_36_hours(self):
        events = [
            event(at(30, 18), summary='Keynote: AI at work', location='ExCeL London, Royal Victoria Dock',
                  fc=FC_OWN_BLOCK),
            event(at(30, 19), summary='Webinar', hangoutLink='https://meet.google.com/x'),      # from his desk
            event(at(30, 20), summary='Dinner', location='Kyoto Kitchen, Hometown'),           # not a talk
            event(datetime(2026, 12, 1, 21, 1, tzinfo=LONDON), summary='Workshop', location='Leeds'),  # too far
            event(at(30, 21), summary='Training day', location='Office'),                        # his office
            event(at(30, 21), summary='Podcast', location='Studio 3, Bristol',
                  fc=dict(FC_OWN_BLOCK, observed=True)),                                         # not his
        ]
        out = talks_away(events, NOW)
        self.assertEqual(out, [{'start': '2026-11-30T18:00:00+00:00', 'title': 'Keynote: AI at work',
                                'where': 'ExCeL London'}])

    def test_the_word_can_be_in_the_description_and_the_event_all_day(self):
        e = event(at(30, 0), summary='Leicester', description='Running the training for the team',
                  location='Leicester', fc=dict(FC_OWN_BLOCK, all_day=True))
        e['start'], e['end'] = {'date': '2026-12-01'}, {'date': '2026-12-02'}
        self.assertEqual(talks_away([e], NOW), [{'start': '2026-12-01T00:00:00+00:00', 'title': 'Leicester',
                                                 'where': 'Leicester'}])

    def test_talk_is_a_word_not_part_of_a_name(self):
        self.assertEqual(talks_away([event(at(30, 12), summary='Talha / Chris', location='Leeds')], NOW), [])


def run(workflow_id, conclusion, created, name='Deploy', event_name='push', status='completed', path=None,
        head_branch='main'):
    return {'workflow_id': workflow_id, 'name': name, 'event': event_name, 'status': status, 'head_branch': head_branch,
            'conclusion': conclusion, 'created_at': created, 'updated_at': created,
            'path': path or f'.github/workflows/{name.lower()}.yml',
            'html_url': f'https://github.com/chrismdp/x/actions/runs/{workflow_id}{created}'}


class BuildsFailed(unittest.TestCase):
    def test_the_latest_failed_run_that_has_not_since_passed(self):
        out = builds_failed({'seeitdone': [
            run(1, 'failure', '2026-11-30T08:00:00Z'),
            run(1, 'success', '2026-11-30T07:00:00Z'),
            run(2, 'failure', '2026-11-30T06:00:00Z', name='CI'),
            run(2, 'success', '2026-11-30T07:30:00Z', name='CI'),
        ]}, NOW)
        self.assertEqual(out, [{'repo': 'seeitdone', 'what': 'Deploy', 'at': '2026-11-30T08:00:00+00:00',
                                'url': 'https://github.com/chrismdp/x/actions/runs/12026-11-30T08:00:00Z'}])

    def test_cancelled_skipped_and_running_runs_do_not_hide_a_failure(self):
        out = builds_failed({'tinyking': [
            run(1, None, '2026-11-30T08:50:00Z', status='in_progress'),
            run(1, 'cancelled', '2026-11-30T08:40:00Z'),
            run(1, 'skipped', '2026-11-30T08:30:00Z'),
            run(1, 'timed_out', '2026-11-30T08:00:00Z'),
        ]}, NOW)
        self.assertEqual([b['repo'] for b in out], ['tinyking'])

    def test_only_ci_and_deploy_runs_count(self):
        out = builds_failed({'awml': [
            run(3, 'failure', '2026-11-30T08:00:00Z', name='Nightly', event_name='schedule'),
            run(4, 'failure', '2026-11-30T08:00:00Z', name='Land build/issue-2', event_name='workflow_run'),
            run(5, 'failure', '2026-11-30T08:00:00Z', name='Dependabot Updates', event_name='dynamic',
                path='dynamic/dependabot/dependabot-updates'),
            run(6, 'failure', '2026-11-30T08:00:00Z', name='pages-build-deployment', event_name='dynamic',
                path='dynamic/pages/pages-build-deployment'),
            run(7, 'failure', '2026-11-30T08:00:00Z', name='Release', event_name='workflow_dispatch'),
        ]}, NOW)
        self.assertEqual([b['what'] for b in out], ['pages-build-deployment', 'Release'])

    def test_the_factorys_own_runs_on_its_build_branches_never_count(self):
        # The See It Done factory fixes its own build/ branches: a failure there is its to mend.
        out = builds_failed({'seeitdone': [
            run(8, 'failure', '2026-11-30T08:00:00Z', name='Fix of build/issue-312', event_name='workflow_dispatch',
                path='.github/workflows/fix.yml'),
            run(9, 'failure', '2026-11-30T08:00:00Z', name='CI', head_branch='build/issue-312'),
            run(10, 'failure', '2026-11-30T08:00:00Z', name='Deploy'),
            # Its steps on an issue, dispatched from main by the sweep, which starts them again.
            run(11, 'failure', '2026-11-30T08:00:00Z', name='Build of issue 312', event_name='workflow_dispatch',
                path='.github/workflows/build.yml'),
            run(12, 'failure', '2026-11-30T08:00:00Z', name='Spec check of issue 313', event_name='workflow_dispatch',
                path='.github/workflows/spec.yml'),
            run(13, 'failure', '2026-11-30T08:00:00Z', name='Land or fix build/issue-312-part-1',
                event_name='workflow_dispatch', path='.github/workflows/land.yml'),
            run(14, 'failure', '2026-11-30T08:00:00Z', name='Sweep'),
        ]}, NOW)
        self.assertEqual(sorted(b['what'] for b in out), ['Deploy', 'Sweep'], "main's deploy and the sweep still count")

    def test_a_build_workflow_elsewhere_still_counts(self):
        out = builds_failed({'other': [run(1, 'failure', '2026-11-30T08:00:00Z', name='Build of issue 3',
                                           event_name='workflow_dispatch', path='.github/workflows/build.yml')]}, NOW)
        self.assertEqual([b['what'] for b in out], ['Build of issue 3'])

    def test_older_than_48_hours_is_left_out_and_newest_comes_first(self):
        out = builds_failed({
            'a': [run(1, 'failure', '2026-11-28T08:59:00Z')],
            'b': [run(1, 'failure', '2026-11-29T08:00:00Z')],
            'c': [run(1, 'failure', '2026-11-30T08:00:00Z')],
        }, NOW)
        self.assertEqual([b['repo'] for b in out], ['c', 'b'])


class AgentsWaiting(unittest.TestCase):
    def session(self, minutes_ago, status='waiting', waiting_for='permission', name='Ada'):
        changed = NOW - timedelta(minutes=minutes_ago)
        return {'name': name, 'status': status, 'waitingFor': waiting_for,
                'statusUpdatedAt': int(changed.timestamp() * 1000)}

    def test_waiting_twenty_minutes_or_more(self):
        out = agents_waiting([self.session(25), self.session(19, name='Max'),
                              self.session(60, status='idle', name='Ruth'),
                              self.session(90, status='busy', name='Seb')], NOW)
        self.assertEqual(out, [{'name': 'Ada', 'since': '2026-11-30T08:35:00+00:00', 'what': 'Asking permission'}])

    def test_longest_waiting_first_and_the_reason_in_words(self):
        out = agents_waiting([self.session(30, waiting_for='input needed', name='A'),
                              self.session(45, waiting_for=None, name='B')], NOW)
        self.assertEqual(out, [{'name': 'B', 'since': '2026-11-30T08:15:00+00:00', 'what': None},
                               {'name': 'A', 'since': '2026-11-30T08:30:00+00:00', 'what': 'Needs your input'}])


class ReadSessions(unittest.TestCase):
    def test_reads_only_live_sessions_and_only_the_fields_needed(self):
        with tempfile.TemporaryDirectory() as folder:
            live = {'pid': os.getpid(), 'name': 'factory floor', 'cwd': '/x/y', 'status': 'waiting',
                    'waitingFor': 'permission', 'statusUpdatedAt': 1, 'messagingSocketPath': '/s'}
            dead = dict(live, pid=2 ** 22 + 1)
            unnamed = dict(live, name=None, cwd='/home/chris/notes')
            for i, record in enumerate([live, dead, unnamed]):
                with open(os.path.join(folder, f'{i}.json'), 'w') as f:
                    json.dump(record, f)
            with open(os.path.join(folder, '9.json'), 'w') as f:
                f.write('{not json')
            out = sorted(read_sessions(folder), key=lambda s: s['name'])
        self.assertEqual(out, [
            {'name': 'factory floor', 'status': 'waiting', 'waitingFor': 'permission', 'statusUpdatedAt': 1},
            {'name': 'notes', 'status': 'waiting', 'waitingFor': 'permission', 'statusUpdatedAt': 1},
        ])

    def test_a_missing_folder_is_no_sessions(self):
        self.assertEqual(read_sessions('/nonexistent/sessions'), [])


def codex_line(at, limits, kind='token_count'):
    return json.dumps({'timestamp': at, 'type': 'event_msg', 'payload': {'type': kind, 'info': {'total': 9},
                                                                         'rate_limits': limits}})


class Usage(unittest.TestCase):
    WEEK = {'used_percent': 32.0, 'window_minutes': 10080, 'resets_at': 1796803830}

    def test_claude_usage_page_keeps_the_session_and_the_week_only(self):
        answer = {'five_hour': {'utilization': 42.0, 'resets_at': '2026-12-03T21:00:00+00:00'},
                  'seven_day': {'utilization': 61, 'resets_at': '2026-12-06T08:00:00+00:00'},
                  'seven_day_opus': {'utilization': 3}, 'extra_usage': {'used_credits': 12}}
        self.assertEqual(claude_usage_from(answer), {
            'session': {'used_pct': 42.0, 'resets_at': '2026-12-03T21:00:00+00:00'},
            'week': {'used_pct': 61.0, 'resets_at': '2026-12-06T08:00:00+00:00'}})
        self.assertIsNone(claude_usage_from({'five_hour': None, 'seven_day': {'utilization': 'x'}}))

    def test_codex_newest_reading_from_its_logs_by_window_length_never_its_credits(self):
        with tempfile.TemporaryDirectory() as folder:
            day = os.path.join(folder, '2026', '12', '02')
            os.makedirs(day)
            with open(os.path.join(day, 'rollout-a.jsonl'), 'w') as f:
                f.write(codex_line('2026-12-02T16:00:00.000Z', {'primary': dict(self.WEEK, used_percent=20.0)}) + '\n')
                f.write(codex_line('2026-12-02T16:18:00.000Z', {
                    'primary': {'used_percent': 7, 'window_minutes': 300, 'resets_in_seconds': 3600},
                    'secondary': self.WEEK, 'credits': {'balance': '66048.13'}}) + '\n')
                f.write(codex_line('2026-12-02T16:19:00.000Z', None) + '\n')
                f.write(json.dumps({'timestamp': '2026-12-02T16:20:00Z', 'payload': {'type': 'agent_message'}}) + '\n')
                f.write('{cut off\n')
            out = read_codex(folder)
        self.assertEqual(out, {'at': '2026-12-02T16:18:00Z',
                               'session': {'used_pct': 7.0, 'resets_at': '2026-12-02T17:18:00Z'},
                               'week': {'used_pct': 32.0, 'resets_at': '2026-12-09T08:10:30Z'}})
        self.assertNotIn('66048', json.dumps(out))

    def test_codex_with_no_logs_is_none(self):
        self.assertIsNone(read_codex('/nonexistent/codex'))

    def test_the_newer_codex_reading_wins_and_a_tool_with_none_is_left_out(self):
        old = {'at': '2026-12-01T09:41:00Z', 'session': None, 'week': {'used_pct': 83.0, 'resets_at': 'x'}}
        new = {'at': '2026-12-02T16:18:00Z', 'session': None, 'week': {'used_pct': 32.0, 'resets_at': 'y'}}
        self.assertEqual(usage(None, [new, None, old]), {'codex': {'session': None, 'week': new['week']}})
        claude = {'session': {'used_pct': 1.0, 'resets_at': 'z'}, 'week': None}
        self.assertEqual(usage(claude, [None]), {'claude': claude})


class TrimEvent(unittest.TestCase):
    class FakeFormatCalendar:
        SELF_EMAILS = {'chris@example.org'}

        @staticmethod
        def is_ideal_week(e): return False

        @staticmethod
        def is_declined(e): return False

        @staticmethod
        def is_all_day(e): return 'date' in e['start']

        @staticmethod
        def source_label(e): return None

        @staticmethod
        def is_meeting(e): return True

    def test_keeps_the_calendar_rules_answers_and_drops_everything_else(self):
        raw = {'summary': 'x', 'start': {'dateTime': 'a'}, 'end': {'dateTime': 'b'}, 'status': 'confirmed',
               'iCalUID': 'u', 'etag': 'secret', 'htmlLink': 'https://calendar', 'conferenceData': {'x': 1},
               'attendees': [{'email': 'chris@example.org', 'self': True, 'responseStatus': 'accepted'},
                             {'email': 'sam@acme.com', 'displayName': 'Sam', 'responseStatus': 'accepted'},
                             {'email': 'room@resource.calendar.google.com', 'resource': True}]}
        out = trim_event(raw, self.FakeFormatCalendar)
        self.assertEqual(out['fc'], FC_OWN_MEETING)
        self.assertTrue(out['conference'])
        self.assertEqual(out['attendees'], [{'name': '', 'email': 'chris@example.org', 'chris': True},
                                            {'name': 'Sam', 'email': 'sam@acme.com', 'chris': False}])
        self.assertNotIn('etag', out)
        self.assertNotIn('htmlLink', out)


class BuildFacts(unittest.TestCase):
    def test_writes_exactly_the_contract_and_nothing_else(self):
        facts = build_facts(NOW, [event(at(30, 10))], [], {'r': [run(1, 'failure', '2026-11-30T08:00:00Z')]})
        self.assertEqual(list(facts), ['generated_at', 'meetings', 'talks_away', 'agents_waiting',
                                       'builds_failed', 'posts_hot', 'usage', 'load'])
        self.assertEqual(facts['usage'], {})
        self.assertEqual(facts['load'], {})
        self.assertEqual(facts['generated_at'], '2026-11-30T09:00:00+00:00')
        self.assertEqual(facts['posts_hot'], [])
        self.assertEqual(len(facts['meetings']), 1)
        self.assertEqual(len(facts['builds_failed']), 1)
        json.dumps(facts)

    def test_no_build_data_is_an_empty_list(self):
        self.assertEqual(build_facts(NOW, [], [], None)['builds_failed'], [])

    def test_no_attendee_email_or_description_leaves_the_mac(self):
        e = event(at(30, 10), description='Agenda: secret plans', location='Room 4, London EC1A 1BB')
        text = json.dumps(build_facts(NOW, [e], [], None))
        self.assertNotIn('sam@acme.com', text)
        self.assertNotIn('secret plans', text)
        self.assertNotIn('uid-', text)


def post(published, series, title='A post', platform='linkedin', post_id=None):
    """A post published at the given UTC time, with its reach at the end of each of its first days, in
    order; its reach now is its last day's."""
    day = published.date()
    return {'id': post_id or f'{platform}-{title}-{published:%m%d%H}', 'platform': platform, 'title': title,
            'published': published.strftime('%Y-%m-%dT%H:%M:%S.000Z'), 'reach': series[-1],
            'days': {(day + timedelta(days=k)).isoformat(): r for k, r in enumerate(series)}}


UTC_NOW = NOW.astimezone(timezone.utc)
TODAY_NOON = UTC_NOW.replace(hour=12, minute=0)
THIS_MORNING = UTC_NOW - timedelta(hours=3)
YESTERDAY_NOON = TODAY_NOON - timedelta(days=1)


def peers(firsts=(100, 200, 300, 400, 5000), platform='linkedin'):
    """Five posts from 10 to 14 days ago, at noon, each gaining its first day's reach times one on its
    first day, times two on its second, and so on.

    On their first day they gain a median of 300 with a median distance from it of 100, so a robust
    standard deviation of 100 x 1.4826 = 148.3 and a bar of 300 + 3 x 148.3 = 744.8. On their second
    day the gains double: a median of 600 and a bar of 1489.6.
    """
    return [post(TODAY_NOON - timedelta(days=10 + n), [r * (k + 1) * (k + 2) // 2 for k in range(10)],
                 title=f'old {n}', platform=platform) for n, r in enumerate(firsts)]


def reading(*recent, past=None):
    return {'posts': list(recent) + (peers() if past is None else past)}


class PostsHot(unittest.TestCase):
    def test_a_post_gaining_three_robust_sigma_more_than_others_on_the_same_day_is_hot(self):
        out = posts_hot(reading(post(THIS_MORNING, [745], title='Most AI pilots fail')), NOW)
        self.assertEqual(out, [{'title': 'Most AI pilots fail', 'since': '2026-11-30T06:00:00+00:00',
                                'platform': 'linkedin', 'metric': 'impressions', 'reach': 745, 'today': 745,
                                'usual': 300}])
        self.assertEqual(posts_hot(reading(post(THIS_MORNING, [744])), NOW), [])

    def test_a_post_is_compared_with_others_on_the_same_day_since_posting(self):
        # Yesterday's post is on its second day: it needs to gain 1489.6 today.
        self.assertEqual(posts_hot(reading(post(YESTERDAY_NOON, [700, 2189])), NOW), [])
        out = posts_hot(reading(post(YESTERDAY_NOON, [700, 2190])), NOW)
        self.assertEqual([(p['reach'], p['today'], p['usual']) for p in out], [(2190, 1490, 600)])

    def test_a_post_that_took_off_earlier_and_has_stopped_is_not_hot(self):
        self.assertEqual(posts_hot(reading(post(YESTERDAY_NOON, [5000, 5010])), NOW), [])

    def test_a_post_must_gain_at_least_a_usual_first_day_s_reach(self):
        # These posts gain 300 (the median) on their first day and about 1 a day after, so a gain of
        # 60 on day 2 is far above the day's usual but is not a post taking off; 300 is.
        flat = [post(TODAY_NOON - timedelta(days=10 + n), [r + k * (1 + n % 2) for k in range(10)], title=f'old {n}')
                for n, r in enumerate((100, 200, 300, 400, 5000))]
        two_days = TODAY_NOON - timedelta(days=2)
        self.assertEqual(posts_hot(reading(post(two_days, [300, 301, 361]), past=flat), NOW), [])
        self.assertEqual([p['today'] for p in posts_hot(reading(post(two_days, [300, 301, 601]), past=flat), NOW)],
                         [300])

    def test_a_post_with_no_number_from_yesterday_is_left_out(self):
        late = post(YESTERDAY_NOON, [1, 9000])
        del late['days'][YESTERDAY_NOON.date().isoformat()]
        self.assertEqual(posts_hot(reading(late), NOW), [])

    def test_each_platform_is_compared_with_its_own_posts(self):
        # A big LinkedIn number is ordinary there, and 30 is big for a platform that usually gets 3.
        past = peers() + peers(firsts=(1, 2, 3, 4, 50), platform='twitter')
        out = posts_hot(reading(post(THIS_MORNING, [700]), post(THIS_MORNING, [10], platform='twitter'),
                                past=past), NOW)
        self.assertEqual([(p['platform'], p['metric'], p['reach'], p['usual']) for p in out],
                         [('twitter', 'impressions', 10, 3)])

    def test_reach_is_views_on_youtube_and_engagement_on_bluesky(self):
        past = peers(platform='youtube') + peers(platform='bluesky')
        out = posts_hot(reading(post(THIS_MORNING, [800], platform='youtube', title='v'),
                                post(THIS_MORNING, [900], platform='bluesky', title='b'), past=past), NOW)
        self.assertEqual(sorted((p['platform'], p['metric']) for p in out),
                         [('bluesky', 'engagement'), ('youtube', 'views')])

    def test_small_counts_spread_at_least_by_chance(self):
        # Posts that nearly all get 1 like have no spread to measure, so the spread is at least the
        # square root of the median, as chance alone gives: 1 + 3 x 1 = 4.
        past = peers(firsts=(1, 1, 1, 1, 2), platform='bluesky')
        self.assertEqual(posts_hot(reading(post(THIS_MORNING, [3], platform='bluesky'), past=past), NOW), [])
        self.assertEqual(len(posts_hot(reading(post(THIS_MORNING, [4], platform='bluesky'), past=past), NOW)), 1)

    def test_one_huge_past_post_does_not_raise_the_bar(self):
        past = peers(firsts=(100, 200, 300, 400, 500000))
        self.assertEqual(len(posts_hot(reading(post(THIS_MORNING, [745]), past=past), NOW)), 1)

    def test_a_post_is_watched_for_seven_days(self):
        six = post(TODAY_NOON - timedelta(days=6), [1] * 6 + [50000])
        seven = post(TODAY_NOON - timedelta(days=7), [1] * 7 + [50000])
        self.assertEqual(len(posts_hot(reading(six), NOW)), 1)
        self.assertEqual(posts_hot(reading(seven), NOW), [])

    def test_the_hottest_comes_first(self):
        out = posts_hot(reading(post(THIS_MORNING, [800], title='warm'),
                                post(YESTERDAY_NOON, [300, 9300], title='hot')), NOW)
        self.assertEqual([p['title'] for p in out], ['hot', 'warm'])

    def test_too_little_history_or_none_is_nothing_hot(self):
        self.assertEqual(posts_hot(reading(past=[]), NOW), [])
        self.assertEqual(posts_hot(reading(post(THIS_MORNING, [5000]), past=[]), NOW), [])
        self.assertEqual(posts_hot(reading(post(THIS_MORNING, [5000]), past=peers()[:4]), NOW), [],
                         'four past posts are too few to say what is usual')
        self.assertEqual(posts_hot(reading(post(THIS_MORNING, [5000]), past=peers(firsts=(0,) * 5)), NOW), [])
        self.assertEqual(posts_hot(None, NOW), [])

    def test_only_finished_days_of_posts_from_the_last_60_days_set_the_bar(self):
        # A post from earlier today has no finished day, and posts over 60 days old are left out.
        far = [post(TODAY_NOON - timedelta(days=61), [100000] * 3, title=f'far {n}') for n in range(9)]
        out = posts_hot(reading(post(THIS_MORNING, [745]), post(THIS_MORNING, [100000], title='x'),
                                past=peers() + far), NOW)
        self.assertEqual([p['usual'] for p in out if p['title'] != 'x'], [300])


class MergePosts(unittest.TestCase):
    def test_recent_numbers_win_and_days_from_both_are_kept(self):
        old = post(TODAY_NOON - timedelta(days=2), [10, 20], post_id='a')
        new = post(TODAY_NOON - timedelta(days=2), [10, 20, 35], post_id='a')
        merged = merge_posts({'posts': [old, post(TODAY_NOON - timedelta(days=30), [5], post_id='b')]},
                             {'posts': [dict(new, days={k: v for k, v in new['days'].items() if k >= '2026-11-29'})]})
        self.assertEqual(sorted(p['id'] for p in merged['posts']), ['a', 'b'])
        a = next(p for p in merged['posts'] if p['id'] == 'a')
        self.assertEqual((a['reach'], sorted(a['days'].values())), (35, [10, 20, 35]))

    def test_no_recent_reading_is_none_and_no_history_is_the_recent_alone(self):
        self.assertIsNone(merge_posts({'posts': []}, None))
        recent = {'posts': [post(THIS_MORNING, [5])]}
        self.assertEqual(merge_posts(None, recent), recent)


class ReadPosts(unittest.TestCase):
    def setUp(self):
        self.folder = tempfile.TemporaryDirectory()
        self.cache = os.path.join(self.folder.name, 'cache', 'posts.json')
        self.calls = []

    def tearDown(self):
        self.folder.cleanup()

    def fetch(self, now):
        self.calls.append(now)
        return reading(post(THIS_MORNING, [745]))

    def failing(self, now):
        self.calls.append(now)
        raise TimeoutError('Zernio is slow')

    def test_reads_zernio_at_most_every_15_minutes(self):
        first, notes = read_posts(NOW, self.cache, self.fetch)
        self.assertEqual(notes, [])
        self.assertEqual(len(posts_hot(first, NOW)), 1)
        again, _ = read_posts(NOW + timedelta(minutes=14), self.cache, self.fetch)
        self.assertEqual(again, first)
        self.assertEqual(len(self.calls), 1)
        read_posts(NOW + timedelta(minutes=15), self.cache, self.fetch)
        self.assertEqual(len(self.calls), 2)

    def test_zernio_failing_gives_no_posts_and_one_note_and_waits_15_minutes_to_retry(self):
        out, notes = read_posts(NOW, self.cache, self.failing)
        self.assertIsNone(out)
        self.assertEqual(notes, ['posts unknown (TimeoutError)'])
        self.assertEqual(build_facts(NOW, [], [], None, out)['posts_hot'], [])
        out, notes = read_posts(NOW + timedelta(minutes=5), self.cache, self.fetch)
        self.assertIsNone(out)
        self.assertEqual(notes, ['posts unknown (TimeoutError)'])
        self.assertEqual(len(self.calls), 1)
        out, notes = read_posts(NOW + timedelta(minutes=15), self.cache, self.fetch)
        self.assertEqual((len(posts_hot(out, NOW)), notes), (1, []))

    def test_a_broken_cache_file_is_read_afresh(self):
        os.makedirs(os.path.dirname(self.cache))
        with open(self.cache, 'w') as f:
            f.write('{not json')
        out, _ = read_posts(NOW, self.cache, self.fetch)
        self.assertEqual(len(self.calls), 1)
        self.assertIsNotNone(out)


class ZernioRead(unittest.TestCase):
    """zernio_read.py on the VPS, against canned answers in the shape Zernio's API gives."""

    def setUp(self):
        self.requests = []
        self.pages = {
            None: {'data': [self.row('a', 'linkedin', '2026-11-29T12:00:00.000Z', 'Most AI pilots fail\nbecause...'),
                            self.row('b', 'linkedin', None, 'never published'),
                            self.row('y', 'youtube', '2026-11-29T15:00:00.000Z', 'A film')],
                   'pagination': {'nextCursor': 'c2', 'hasMore': True}},
            'c2': {'data': [self.row('c', 'bluesky', '2026-11-10T12:00:00.000Z', 'Old one')],
                   'pagination': {'nextCursor': None, 'hasMore': False}},
        }
        self.days = {
            'a': [{'date': '2026-11-29', 'metrics': {'impressions': 400, 'views': None, 'engagement': 9}},
                  {'date': '2026-11-30', 'metrics': {'impressions': 999, 'views': None, 'engagement': 12}}],
            'y': [{'date': '2026-11-29', 'metrics': {'impressions': None, 'views': 80, 'engagement': 2}}],
            'c': [{'date': '2026-11-10', 'metrics': {'impressions': None, 'views': None, 'engagement': 3}}],
        }

    @staticmethod
    def row(post_id, platform, published, content):
        return {'postId': 'z' + post_id, 'externalPostId': post_id, 'platform': platform, 'publishedAt': published,
                'platformPostUrl': 'https://x', 'post': {'content': content, 'mediaItems': []},
                'metrics': {'impressions': 999 if platform == 'linkedin' else None,
                            'views': 199 if platform == 'youtube' else None, 'engagement': 4}}

    def get(self, path, params):
        self.requests.append((path, dict(params)))
        if path == 'accounts':
            return {'accounts': [{'_id': 'tw', 'platform': 'twitter'}, {'_id': 'li', 'platform': 'linkedin'},
                                 {'_id': 'fb', 'platform': 'facebook'}]}
        if params.get('granularity') == 'day':
            return {'data': self.days[params['postId']]}
        return self.pages[params.get('cursor')]

    def read(self, days):
        return read_platforms(self.get, NOW, days, sleep=lambda seconds: None)

    def test_reads_each_post_s_reach_now_and_at_the_end_of_each_day(self):
        self.assertEqual(self.read(60), {'posts': [
            {'id': 'a', 'platform': 'linkedin', 'title': 'Most AI pilots fail', 'published': '2026-11-29T12:00:00.000Z',
             'reach': 999, 'days': {'2026-11-29': 400, '2026-11-30': 999}},
            {'id': 'y', 'platform': 'youtube', 'title': 'A film', 'published': '2026-11-29T15:00:00.000Z',
             'reach': 199, 'days': {'2026-11-29': 80}},
            {'id': 'c', 'platform': 'bluesky', 'title': 'Old one', 'published': '2026-11-10T12:00:00.000Z',
             'reach': 4, 'days': {'2026-11-10': 3}},
        ]})
        lists = [p for path, p in self.requests if path == 'metrics/posts' and 'granularity' not in p]
        self.assertEqual([p['accountId'] for p in lists], ['tw,li', 'tw,li'])
        self.assertEqual(lists[0]['fromDate'], '2026-10-01')
        self.assertEqual(lists[1]['cursor'], 'c2')

    def test_asks_for_posts_from_the_days_given(self):
        self.read(7)
        self.assertEqual(self.requests[1][1]['fromDate'], '2026-11-23')
        self.assertEqual(sorted(p['postId'] for path, p in self.requests if p.get('granularity') == 'day'),
                         ['a', 'c', 'y'])

    def test_no_account_on_a_platform_it_knows_is_no_posts(self):
        out = read_platforms(lambda path, params: {'accounts': [{'_id': 'fb', 'platform': 'facebook'}]}, NOW, 60)
        self.assertEqual(out, {'posts': []})

    def test_the_title_is_the_first_words_of_the_first_line(self):
        self.assertEqual(title_of('\n  Most AI pilots fail.\nMore here'), 'Most AI pilots fail.')
        self.assertEqual(title_of('one two three four five six seven eight nine ten'),
                         'one two three four five six seven eight\u2026')
        self.assertEqual(title_of(None), 'LinkedIn post')


if __name__ == '__main__':
    unittest.main()
