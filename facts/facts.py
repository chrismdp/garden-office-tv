#!/usr/bin/env python3
"""Collect the facts the Factory Floor TV's cards need, and write them to the Mac mini.

Runs on chris-cp every 2 minutes (LaunchAgent co.chrismdp.factory-floor-facts). Writes
/var/lib/factory-floor/facts.json on chris-mini whole, by rename, to the contract in the
README ("The facts file"). Sources, all read only:

- meetings and talks_away: Chris's calendar on the VPS, judged by the vault's own rules in
  format_calendar.py (vps_read.py runs there over `ssh vps`).
- leave_by: a fixed door-to-door time per place (PLACES). `train` is always null: no live
  train feed this script can use exists on this Mac or the VPS (see the README).
- agents_waiting: Claude Code sessions, on the VPS and on this Mac, whose own registry says
  they have been waiting for Chris (a permission prompt or a question) for 20 minutes or more.
- builds_failed: GitHub Actions on Chris's own repos, through `gh`.
- posts_hot: Chris's LinkedIn posts from the last 24 hours three standard deviations above his
  usual for a post of that age, from Zernio (zernio_read.py runs on the VPS over `ssh vps`, at
  most every 15 minutes; the answer is cached on this Mac). The rule is in posts_hot().

If the calendar cannot be read, nothing is written: the TV then marks the calendar stale. If
GitHub or Zernio cannot be read, the file is written without builds or posts and the log says so.
Each run logs one line of counts, never an event, a name or a title.
"""

import json
import os
import re
import subprocess
import sys
from collections import Counter
from statistics import median
from datetime import datetime, time, timedelta, timezone
from zoneinfo import ZoneInfo

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
from vps_read import read_sessions  # noqa: E402

LONDON = ZoneInfo('Europe/London')
TARGET = '/var/lib/factory-floor/facts.json'
OWNER = 'chrismdp'
GH_ENV = dict(os.environ, PATH='/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin')
SSH = ['ssh', '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=20']

MAX_MEETINGS = 5
TALK_HOURS = 36
WAIT_MINUTES = 20
BUILD_HOURS = 48

POSTS_CACHE = os.path.expanduser('~/Library/Caches/factory-floor/posts.json')
POSTS_EVERY = timedelta(minutes=15)
POSTS_TIMEOUT = 30
HOT_HOURS = 24
HOT_SIGMAS = 3
ROBUST_SIGMA = 1.4826
SETTLED_DAYS = 2
BASELINE_DAYS = 60
# Zernio's post ages, as (up to this many hours old, name), for the share-of-final figures.
AGES = ((6, '0-6h'), (12, '6-12h'), (24, '12-24h'), (48, '1-2d'))

VIDEO = re.compile(r'zoom\.us|meet\.google\.com|teams\.microsoft\.com|teams\.live\.com|microsoft teams|\bzoom\b',
                   re.I)
URL = re.compile(r'https?://\S+')
TALK = re.compile(r'\b(talks?|keynotes?|workshops?|webinars?|training|podcasts?|conferences?)\b', re.I)
OFFICE = re.compile(r'^\s*(home|office|home office|my office)\s*$', re.I)
RECLAIM = re.compile(r'created by reclaim', re.I)
LONDON_POSTCODE = re.compile(r'\b(EC|WC|E|N|NW|SE|SW|W)\d{1,2}[A-Z]?\s*\d[A-Z]{2}\b')

# Minutes from leaving home to arriving, by where the meeting is: two hours for London. Places
# near home are the household's own, so they live on the Mac, outside this repository, in
# ~/.config/factory-floor/facts.json as {"places": [["regex, case ignored", minutes], ...]},
# checked after London.
PLACES = (
    (re.compile(r'\blondon\b', re.I), 120),
    (LONDON_POSTCODE, 120),
)
LOCAL = os.path.expanduser(os.environ.get('FACTORY_FLOOR_LOCAL', '~/.config/factory-floor'))


def load_local(path=os.path.join(LOCAL, 'facts.json')):
    """Add the places near home from the Mac's facts.json, when it is there."""
    global PLACES
    try:
        with open(path) as f:
            local = json.load(f)
    except FileNotFoundError:
        return
    PLACES = PLACES + tuple((re.compile(pattern, re.I), minutes) for pattern, minutes in local.get('places', []))


FAILED = {'failure', 'timed_out', 'startup_failure'}
SETTLED = FAILED | {'success'}
BUILD_EVENTS = {'push', 'workflow_dispatch', 'dynamic', 'merge_group'}
FREE_MAIL = {'gmail.com', 'googlemail.com', 'outlook.com', 'hotmail.com', 'hotmail.co.uk', 'icloud.com',
             'me.com', 'yahoo.com', 'yahoo.co.uk', 'live.com', 'btinternet.com'}
WAITING_FOR = {'permission': 'Asking permission', 'input needed': 'Needs your input',
               'dialog open': 'Has a dialog open', 'worker request': 'Asking about a worker',
               'sandbox request': 'Asking about the sandbox'}


def iso(moment):
    return moment.astimezone(LONDON).isoformat(timespec='seconds')


def parse(block):
    """An event's start or end as a London time; an all-day date is its London midnight."""
    if block.get('dateTime'):
        return datetime.fromisoformat(block['dateTime'].replace('Z', '+00:00')).astimezone(LONDON)
    if block.get('date'):
        day = datetime.strptime(block['date'], '%Y-%m-%d').date()
        return datetime.combine(day, time(0), tzinfo=LONDON)
    return None


def own(event):
    """Chris's own, live event: not declined, Ideal Week, someone else's, cancelled or a Reclaim copy."""
    fc = event['fc']
    return not (fc['ideal_week'] or fc['declined'] or fc['observed'] or event.get('status') == 'cancelled'
                or RECLAIM.search(event.get('description') or ''))


def place(event):
    """The event's physical place, or '' when it has none (no location, or only a call link)."""
    location = URL.sub('', event.get('location') or '').strip(' ,;')
    return '' if not location or VIDEO.search(location) else location


def meeting_kind(event):
    if place(event):
        return 'in_person'
    if event.get('hangoutLink') or event.get('conference') or VIDEO.search(
            (event.get('location') or '') + ' ' + (event.get('description') or '')):
        return 'video'
    return 'other'


def leave_by(start, location):
    for pattern, minutes in PLACES:
        if pattern.search(location):
            return start - timedelta(minutes=minutes)
    return None


def first_name(attendee):
    name = (attendee.get('name') or '').strip()
    if name and '@' not in name:
        return name.split()[0]
    local = (attendee.get('email') or '').split('@')[0]
    return re.split(r'[._+-]', local)[0].capitalize() or None


def with_whom(event):
    others = [a for a in event.get('attendees') or [] if not a.get('chris')
              and not (a.get('email') or '').endswith('resource.calendar.google.com')]
    if not others:
        return None
    if len(others) <= 2:
        return ' and '.join(n for n in (first_name(a) for a in others) if n) or None
    domains = Counter(d for d in ((a.get('email') or '').split('@')[-1].lower() for a in others)
                      if d and d not in FREE_MAIL)
    if domains:
        domain, count = domains.most_common(1)[0]
        if count * 2 >= len(others):
            label = domain.split('.')[0]
            return label[:1].upper() + label[1:]
    return f'{first_name(others[0])} and {len(others) - 1} others'


def meetings(events, now):
    """Real commitments with other people from now to the end of tomorrow, earliest first."""
    until = datetime.combine(now.astimezone(LONDON).date() + timedelta(days=2), time(0), tzinfo=LONDON)
    seen, out = set(), []
    for e in events:
        if not own(e) or e['fc']['all_day'] or not e['fc']['meeting']:
            continue
        start, end = parse(e['start']), parse(e['end'])
        if start is None or end is None or end <= now or start >= until:
            continue
        key = (e.get('iCalUID'), start)
        if key in seen:
            continue
        seen.add(key)
        kind = meeting_kind(e)
        leave = leave_by(start, place(e)) if kind == 'in_person' else None
        out.append((start, {
            'start': iso(start), 'end': iso(end), 'title': e.get('summary') or 'Meeting',
            'with': with_whom(e), 'kind': kind, 'leave_by': iso(leave) if leave else None, 'train': None,
        }))
    out.sort(key=lambda pair: pair[0])
    return [m for _, m in out[:MAX_MEETINGS]]


def talks_away(events, now):
    """Talks, workshops, webinars, training or podcasts Chris gives somewhere else, next 36 hours."""
    until = now + timedelta(hours=TALK_HOURS)
    seen, out = set(), []
    for e in events:
        if not own(e):
            continue
        where = place(e)
        if not where or OFFICE.match(where):
            continue
        if not TALK.search((e.get('summary') or '') + '\n' + (e.get('description') or '')):
            continue
        start, end = parse(e['start']), parse(e['end'])
        if start is None or end is None or end <= now or start > until:
            continue
        key = (e.get('iCalUID'), start)
        if key in seen:
            continue
        seen.add(key)
        out.append((start, {'start': iso(start), 'title': e.get('summary') or 'Talk',
                            'where': where.split(',')[0].strip()[:40] or None}))
    out.sort(key=lambda pair: pair[0])
    return [t for _, t in out]


def agents_waiting(sessions, now):
    """Claude sessions blocked on Chris for 20 minutes or more, longest waiting first."""
    out = []
    for s in sessions:
        if s.get('status') != 'waiting' or not isinstance(s.get('statusUpdatedAt'), (int, float)):
            continue
        since = datetime.fromtimestamp(s['statusUpdatedAt'] / 1000, timezone.utc)
        if now - since < timedelta(minutes=WAIT_MINUTES):
            continue
        reason = s.get('waitingFor')
        what = WAITING_FOR.get(reason, reason[:1].upper() + reason[1:] if reason else None)
        out.append((since, {'name': (s.get('name') or 'Claude')[:40], 'since': iso(since), 'what': what}))
    out.sort(key=lambda pair: pair[0])
    return [a for _, a in out]


def is_build(r):
    path = r.get('path') or ''
    return r.get('event') in BUILD_EVENTS and not path.startswith('dynamic/dependabot')


def builds_failed(runs_by_repo, now):
    """Per CI or deploy workflow on a default branch: its latest settled run, if that failed in 48 hours."""
    since = now - timedelta(hours=BUILD_HOURS)
    out = []
    for repo, runs in runs_by_repo.items():
        latest = {}
        for r in runs:
            if r.get('status') != 'completed' or r.get('conclusion') not in SETTLED or not is_build(r):
                continue
            if r['workflow_id'] not in latest or r['created_at'] > latest[r['workflow_id']]['created_at']:
                latest[r['workflow_id']] = r
        for r in latest.values():
            at = parse({'dateTime': r.get('updated_at') or r['created_at']})
            if r['conclusion'] in FAILED and parse({'dateTime': r['created_at']}) >= since:
                out.append((at, {'repo': repo, 'what': r.get('name') or 'Workflow', 'at': iso(at),
                                 'url': r.get('html_url')}))
    out.sort(key=lambda pair: pair[0], reverse=True)
    return [b for _, b in out]


def posts_hot(reading, now):
    """Posts from the last 24 hours three standard deviations above Chris's usual for their age.

    His engagement is lopsided (most posts get about 10, a few get 40 to 60), so the spread is
    measured robustly, where one big post cannot raise the bar:

    - usual final engagement: the median engagement of his posts published 2 to 60 days ago (by
      2 days Zernio sees his posts at about 98% of their final engagement);
    - spread: the median distance of those posts from that median, times 1.4826, which is one
      standard deviation for normally spread numbers;
    - bar: the median plus three of those, times the share of its final engagement a post of his
      has reached by the post's age (Zernio's own figure per age bucket: 0-6h, 6-12h, 12-24h).

    So with a median of 10, a median distance of 3 and 50% reached in the first 6 hours, a 3-hour-old
    post is usually at 5 and is hot from (10 + 3 x 4.45) x 50% = 11.7. With no settled posts, a median
    of 0, or no figure for the post's age, nothing is hot. Hottest first, by engagement over usual.
    """
    if not reading:
        return []
    dated = [(parse({'dateTime': p['published']}), p) for p in reading.get('posts') or []]
    settled = [p['engagement'] for at, p in dated
               if timedelta(days=SETTLED_DAYS) <= now - at <= timedelta(days=BASELINE_DAYS)]
    if not settled or median(settled) <= 0:
        return []
    final = median(settled)
    sigma = ROBUST_SIGMA * median(abs(e - final) for e in settled)
    bar = final + HOT_SIGMAS * sigma
    share = reading.get('age_share') or {}
    out = []
    for at, p in dated:
        age = now - at
        if not timedelta(0) <= age < timedelta(hours=HOT_HOURS):
            continue
        bucket = next(name for hours, name in AGES if age < timedelta(hours=hours))
        if not share.get(bucket):
            continue
        usual = round(final * share[bucket] / 100, 1)
        if usual > 0 and p['engagement'] >= bar * share[bucket] / 100:
            out.append((p['engagement'] / usual, {'title': p['title'], 'since': iso(at),
                                                   'engagement': p['engagement'], 'usual': usual}))
    out.sort(key=lambda pair: pair[0], reverse=True)
    return [p for _, p in out]


def build_facts(now, events, sessions, runs_by_repo, posts_reading=None):
    return {
        'generated_at': iso(now),
        'meetings': meetings(events, now),
        'talks_away': talks_away(events, now),
        'agents_waiting': agents_waiting(sessions, now),
        'builds_failed': builds_failed(runs_by_repo or {}, now),
        'posts_hot': posts_hot(posts_reading, now),
    }


def read_vps():
    with open(os.path.join(HERE, 'vps_read.py'), 'rb') as script:
        out = subprocess.run(SSH + ['vps', 'source ~/.secret_env 2>/dev/null; '
                                    'PATH="$HOME/.local/bin:$PATH" python3 -'],
                             stdin=script, check=True, capture_output=True, timeout=120).stdout
    return json.loads(out)


def fetch_posts(now):
    """Zernio's answer from the VPS, where the key lives (zernio_read.py)."""
    with open(os.path.join(HERE, 'zernio_read.py'), 'rb') as script:
        out = subprocess.run(SSH + ['vps', 'source ~/.secret_env 2>/dev/null; python3 -'],
                             stdin=script, check=True, capture_output=True, timeout=POSTS_TIMEOUT).stdout
    return json.loads(out)


def read_posts(now, cache=POSTS_CACHE, fetch=fetch_posts):
    """Zernio's reading, asked for at most every 15 minutes, failures included; and any log note."""
    try:
        with open(cache) as f:
            saved = json.load(f)
        checked = datetime.fromisoformat(saved['checked_at'])
    except (OSError, ValueError, KeyError, TypeError):
        saved, checked = None, None
    if saved is None or not timedelta(0) <= now - checked < POSTS_EVERY:
        try:
            saved = {'checked_at': iso(now), 'reading': fetch(now), 'error': None}
        except Exception as error:  # Zernio down or slow: no posts this time, and say so in the log
            saved = {'checked_at': iso(now), 'reading': None, 'error': type(error).__name__}
        os.makedirs(os.path.dirname(cache), exist_ok=True)
        with open(cache + '.tmp', 'w') as f:
            json.dump(saved, f)
        os.replace(cache + '.tmp', cache)
    return saved.get('reading'), [f"posts unknown ({saved['error']})"] if saved.get('error') else []


def gh(path, *fields):
    args = ['gh', 'api', '-X', 'GET', path]
    for field in fields:
        args += ['-f', field]
    return json.loads(subprocess.run(args, check=True, capture_output=True, timeout=60, env=GH_ENV).stdout)


def read_runs(now):
    """Recent runs on the default branch of each of Chris's own repos pushed in the last few days."""
    since = now - timedelta(hours=BUILD_HOURS)
    stamp = since.astimezone(timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ')
    repos = gh('user/repos', 'affiliation=owner', 'sort=pushed', 'per_page=50')
    out = {}
    for repo in repos:
        pushed = parse({'dateTime': repo.get('pushed_at') or '1970-01-01T00:00:00Z'})
        if repo.get('archived') or repo.get('fork') or repo['owner']['login'] != OWNER \
                or pushed < since - timedelta(days=1):
            continue
        runs = gh(f"repos/{repo['full_name']}/actions/runs", f"branch={repo['default_branch']}",
                  f'created=>={stamp}', 'per_page=100', 'exclude_pull_requests=true')
        out[repo['name']] = runs.get('workflow_runs', [])
    return out


def write(facts):
    tmp = os.path.join(os.path.dirname(TARGET), '.facts.json.tmp')
    subprocess.run(SSH + ['chris-mini', f"sudo sh -c 'install -D -m 644 /dev/stdin {tmp} && mv -f {tmp} {TARGET}'"],
                   input=json.dumps(facts).encode(), check=True, capture_output=True, timeout=60)


def main():
    load_local()
    now = datetime.now(LONDON)
    vps = read_vps()
    notes = []
    try:
        runs = read_runs(now)
    except Exception as error:  # GitHub down: still write the calendar, and say so in the log
        runs, notes = None, [f'builds unknown ({type(error).__name__})']
    posts, post_notes = read_posts(now)
    facts = build_facts(now, vps['events'], vps['sessions'] + read_sessions(), runs, posts)
    notes += post_notes
    write(facts)
    counts = ', '.join(f'{len(facts[k])} {k}' for k in list(facts)[1:])
    print(' '.join([f'{now:%Y-%m-%d %H:%M:%S} facts:', counts] + notes))


if __name__ == '__main__':
    try:
        main()
    except Exception as error:  # one line in the log, never a traceback with calendar data in it
        print(f'{datetime.now(LONDON):%Y-%m-%d %H:%M:%S} facts: failed: {type(error).__name__}', file=sys.stderr)
        sys.exit(1)
