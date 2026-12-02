import json
import os
import tempfile
import unittest
from datetime import datetime, timedelta, timezone
from zoneinfo import ZoneInfo

from facts import (agents_waiting, build_facts, builds_failed, meeting_kind, meetings, posts_hot, read_posts,
                   talks_away, with_whom)
import facts
from vps_read import read_sessions, trim_event
from zernio_read import read_linkedin, title_of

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


def run(workflow_id, conclusion, created, name='Deploy', event_name='push', status='completed', path=None):
    return {'workflow_id': workflow_id, 'name': name, 'event': event_name, 'status': status,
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
                                       'builds_failed', 'posts_hot'])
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


AGE_SHARE = {'0-6h': 50.0, '6-12h': 70.0, '12-24h': 80.0, '1-2d': 90.0, '2-7d': 98.0, '7-30d': 100.0,
             '30d+': 100.0}


def post(hours_ago, engagement, title='A post'):
    published = (NOW - timedelta(hours=hours_ago)).astimezone(timezone.utc)
    return {'title': title, 'published': published.strftime('%Y-%m-%dT%H:%M:%S.000Z'), 'engagement': engagement}


def reading(*recent):
    """Five settled posts from the last 60 days, and the recent ones given.

    Their median is 10 and their median distance from it is 3, so the robust standard deviation is
    3 x 1.4826 = 4.45 and a post is hot from 10 + 3 x 4.45 = 23.3, times the share of that a post
    has reached by its age.
    """
    past = [post(24 * days, e, title=f'old {days}') for days, e in ((3, 4), (5, 7), (10, 10), (20, 13), (59, 40))]
    return {'posts': list(recent) + past, 'age_share': dict(AGE_SHARE)}


class PostsHot(unittest.TestCase):
    def test_a_post_three_robust_sigma_above_the_median_for_its_age_is_hot(self):
        # 3 hours old, 50% of the final: hot from 23.3 x 50% = 11.7. Usual is the median times 50%.
        out = posts_hot(reading(post(3, 12, title='Most AI pilots fail')), NOW)
        self.assertEqual(out, [{'title': 'Most AI pilots fail', 'since': '2026-11-30T06:00:00+00:00',
                                'engagement': 12, 'usual': 5.0}])
        self.assertEqual(posts_hot(reading(post(3, 11)), NOW), [])

    def test_the_bar_follows_the_post_age(self):
        # 8 hours old, 70% of the final: hot from 23.3 x 70% = 16.3.
        self.assertEqual(posts_hot(reading(post(8, 16)), NOW), [])
        self.assertEqual([p['usual'] for p in posts_hot(reading(post(8, 17)), NOW)], [7.0])

    def test_one_huge_past_post_does_not_raise_the_bar(self):
        r = reading(post(3, 12))
        r['posts'] = [dict(p, engagement=4000) if p['engagement'] == 40 else p for p in r['posts']]
        self.assertEqual(len(posts_hot(r, NOW)), 1)

    def test_a_post_older_than_24_hours_is_never_hot(self):
        self.assertEqual(posts_hot(reading(post(25, 500)), NOW), [])
        self.assertEqual(len(posts_hot(reading(post(23.9, 500)), NOW)), 1)

    def test_the_hottest_comes_first(self):
        out = posts_hot(reading(post(2, 12, title='warm'), post(20, 40, title='hot')), NOW)
        self.assertEqual([p['title'] for p in out], ['hot', 'warm'])

    def test_no_posts_or_no_history_is_nothing_hot(self):
        self.assertEqual(posts_hot({'posts': [], 'age_share': dict(AGE_SHARE)}, NOW), [])
        self.assertEqual(posts_hot({'posts': [post(3, 50)], 'age_share': dict(AGE_SHARE)}, NOW), [])
        self.assertEqual(posts_hot({'posts': [post(3, 50)] + [post(24 * 5, 0)] * 3, 'age_share': AGE_SHARE}, NOW),
                         [])
        self.assertEqual(posts_hot(dict(reading(post(3, 50)), age_share={}), NOW), [])
        self.assertEqual(posts_hot(None, NOW), [])

    def test_posts_from_the_last_two_days_and_before_sixty_set_no_baseline(self):
        r = reading(post(3, 12))
        r['posts'] += [post(30, 1000), post(24 * 61, 1000), post(24 * 61, 1000)]
        self.assertEqual([p['usual'] for p in posts_hot(r, NOW)], [5.0])


class ReadPosts(unittest.TestCase):
    def setUp(self):
        self.folder = tempfile.TemporaryDirectory()
        self.cache = os.path.join(self.folder.name, 'cache', 'posts.json')
        self.calls = []

    def tearDown(self):
        self.folder.cleanup()

    def fetch(self, now):
        self.calls.append(now)
        return reading(post(3, 12))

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
            None: {'data': [self.row('2026-11-30T06:00:00.000Z', 12, 'Most AI pilots fail\nbecause...'),
                            self.row(None, 3, 'never published')],
                   'pagination': {'nextCursor': 'c2', 'hasMore': True}},
            'c2': {'data': [self.row('2026-11-20T12:00:00.000Z', 10, 'Old one')],
                   'pagination': {'nextCursor': None, 'hasMore': False}},
        }

    @staticmethod
    def row(published, engagement, content):
        return {'postId': 'p', 'platform': 'linkedin', 'publishedAt': published, 'platformPostUrl': 'https://x',
                'metrics': {'engagement': engagement, 'impressions': 999},
                'post': {'content': content, 'mediaItems': []}}

    def get(self, path, params):
        self.requests.append((path, dict(params)))
        if path == 'accounts':
            return {'accounts': [{'_id': 'tw', 'platform': 'twitter'}, {'_id': 'li', 'platform': 'linkedin'}]}
        if params.get('groupBy') == 'postAge':
            return {'data': [{'postAge': '0-6h', 'postCount': 59, 'metrics': {'engagementShareOfFinal': 48.37}},
                             {'postAge': '6-12h', 'postCount': 59, 'metrics': {'engagementShareOfFinal': 67.11}}]}
        return self.pages[params.get('cursor')]

    def test_reads_his_linkedin_posts_of_the_last_60_days_and_how_posts_age(self):
        out = read_linkedin(self.get, NOW)
        self.assertEqual(out, {
            'posts': [{'title': 'Most AI pilots fail', 'published': '2026-11-30T06:00:00.000Z', 'engagement': 12},
                      {'title': 'Old one', 'published': '2026-11-20T12:00:00.000Z', 'engagement': 10}],
            'age_share': {'0-6h': 48.37, '6-12h': 67.11},
        })
        lists = [p for path, p in self.requests if path == 'metrics/posts' and 'groupBy' not in p]
        self.assertEqual([p['accountId'] for p in lists], ['li', 'li'])
        self.assertEqual(lists[0]['fromDate'], '2026-10-01')
        self.assertEqual(lists[1]['cursor'], 'c2')

    def test_no_linkedin_account_is_no_posts(self):
        out = read_linkedin(lambda path, params: {'accounts': []}, NOW)
        self.assertEqual(out, {'posts': [], 'age_share': {}})

    def test_the_title_is_the_first_words_of_the_first_line(self):
        self.assertEqual(title_of('\n  Most AI pilots fail.\nMore here'), 'Most AI pilots fail.')
        self.assertEqual(title_of('one two three four five six seven eight nine ten'),
                         'one two three four five six seven eight\u2026')
        self.assertEqual(title_of(None), 'LinkedIn post')


if __name__ == '__main__':
    unittest.main()
