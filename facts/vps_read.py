#!/usr/bin/env python3
"""Read the calendar, the Claude sessions and the usage limits on the VPS, for facts.py on the Mac.

facts.py sends this file to the VPS over `ssh vps python3 -` and reads one JSON object back:

    {"events": [...], "sessions": [...], "claude_usage": {...} or null, "codex": {...} or null,
     "load": {"avg": [1 min, 5 min, 15 min], "cores": n} or null}

Events come from `gog calendar events --all --max=1000 --json`, read only, and each is judged
by the vault's own calendar rules in ~/vault/scripts/format_calendar.py (declined, Ideal Week,
another person's calendar, all day, a meeting with someone else); the answers travel with the
event as `fc`, so the Mac applies exactly those rules and keeps no copy of them. Only the
fields the TV's cards need leave the VPS.

Sessions are Claude Code's own registry, ~/.claude/sessions/<pid>.json, one per live Claude
Code process: its `status` is `waiting` while it is blocked on Chris (a permission prompt or
a question), with `waitingFor` and `statusUpdatedAt`. facts.py reads the Mac's copy with
read_sessions() too.

claude_usage is the Claude subscription's own usage page, read with the sign-in Claude Code keeps
in ~/.claude/.credentials.json (the Mac keeps its in the Keychain, so the VPS reads it): how much of
the 5-hour session and of the week is used, and when each resets. Percentages and times only.

codex is the newest rate-limit reading Codex wrote into its own session logs
(~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl), as of its last use. facts.py reads the Mac's logs
with read_codex() too and keeps whichever reading is newer.

load is the VPS's own load averages and core count (read_load()); facts.py reads the Mac's with it
too.

Written for Python 3.9 (the Mac's /usr/bin/python3) and later.
"""

import json
import os
import subprocess
import sys
import urllib.request
from datetime import datetime, timedelta, timezone
from zoneinfo import ZoneInfo

VAULT_SCRIPTS = os.path.expanduser('~/vault/scripts')
SESSIONS = os.path.expanduser('~/.claude/sessions')
CLAUDE_CREDENTIALS = os.path.expanduser('~/.claude/.credentials.json')
CLAUDE_USAGE_URL = 'https://api.anthropic.com/api/oauth/usage'
CODEX_SESSIONS = os.path.expanduser('~/.codex/sessions')
CODEX_FILES = 5             # the newest logs looked in for a reading
CODEX_TAIL = 512 * 1024     # bytes read from the end of each
SESSION_MINUTES = 6 * 60    # a window this long or shorter is the session; longer, the week
DESCRIPTION_CHARS = 4000


def is_room(attendee):
    return attendee.get('resource') or (attendee.get('email') or '').endswith('resource.calendar.google.com')


def trim_event(event, fc):
    """The fields the cards need, and format_calendar's answers about the event."""
    return {
        'summary': event.get('summary') or '',
        'start': event.get('start') or {},
        'end': event.get('end') or {},
        'location': event.get('location') or '',
        'description': (event.get('description') or '')[:DESCRIPTION_CHARS],
        'hangoutLink': event.get('hangoutLink'),
        'conference': bool(event.get('conferenceData')),
        'status': event.get('status') or '',
        'iCalUID': event.get('iCalUID') or event.get('id') or '',
        'attendees': [{'name': a.get('displayName') or '', 'email': a.get('email') or '',
                       'chris': bool(a.get('self')) or a.get('email') in fc.SELF_EMAILS}
                      for a in event.get('attendees') or [] if not is_room(a)],
        'fc': {
            'ideal_week': fc.is_ideal_week(event),
            'declined': fc.is_declined(event),
            'observed': bool(fc.source_label(event)),
            'all_day': fc.is_all_day(event),
            'meeting': fc.is_meeting(event),
        },
    }


def read_calendar():
    sys.path.insert(0, VAULT_SCRIPTS)
    import format_calendar
    today = datetime.now(ZoneInfo('Europe/London')).date()
    out = subprocess.run(['gog', '--readonly', '--no-input', 'calendar', 'events', '--all',
                          '--from', today.isoformat(), '--to', (today + timedelta(days=3)).isoformat(),
                          '--max=1000', '--json'],
                         check=True, capture_output=True, timeout=90).stdout
    return [trim_event(e, format_calendar) for e in json.loads(out).get('events', [])]


def alive(pid):
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    except PermissionError:
        return True
    return True


def read_sessions(folder=SESSIONS):
    """Live Claude Code sessions: name, status, what they wait for, when the status changed."""
    out = []
    try:
        names = sorted(os.listdir(folder))
    except FileNotFoundError:
        return out
    for name in names:
        if not name.endswith('.json'):
            continue
        try:
            with open(os.path.join(folder, name)) as f:
                record = json.load(f)
            pid = int(record['pid'])
        except (OSError, ValueError, KeyError, TypeError):
            continue
        if not alive(pid):
            continue
        out.append({
            'name': record.get('name') or os.path.basename(record.get('cwd') or '') or 'Claude',
            'status': record.get('status'),
            'waitingFor': record.get('waitingFor'),
            'statusUpdatedAt': record.get('statusUpdatedAt'),
        })
    return out


def utc_iso(seconds):
    return datetime.fromtimestamp(seconds, timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ')


def claude_window(raw):
    if not isinstance(raw, dict) or not isinstance(raw.get('utilization'), (int, float)):
        return None
    return {'used_pct': float(raw['utilization']), 'resets_at': raw.get('resets_at')}


def claude_usage_from(answer):
    """The usage page's answer as the facts file has it: the session and the week, or None."""
    session, week = claude_window(answer.get('five_hour')), claude_window(answer.get('seven_day'))
    return {'session': session, 'week': week} if session or week else None


def read_claude_usage(credentials=CLAUDE_CREDENTIALS, url=CLAUDE_USAGE_URL):
    """The Claude subscription's usage, or None when there is no sign-in here or the page fails."""
    try:
        with open(credentials) as f:
            token = json.load(f)['claudeAiOauth']['accessToken']
        request = urllib.request.Request(url, headers={
            'Authorization': f'Bearer {token}', 'anthropic-beta': 'oauth-2025-04-20',
            'Accept': 'application/json', 'User-Agent': 'garden-office-tv'})
        with urllib.request.urlopen(request, timeout=20) as response:
            return claude_usage_from(json.load(response))
    except Exception:  # no sign-in, an expired one, or the page down: no Claude figures this time
        return None


def codex_window(raw, at):
    """One of Codex's rate-limit windows: which it is, and its use and reset, or None."""
    if not isinstance(raw, dict) or not isinstance(raw.get('used_percent'), (int, float)):
        return None, None
    minutes = raw.get('window_minutes')
    kind = 'session' if isinstance(minutes, (int, float)) and minutes <= SESSION_MINUTES else 'week'
    resets = raw.get('resets_at')
    if not isinstance(resets, (int, float)) and isinstance(raw.get('resets_in_seconds'), (int, float)):
        resets = at.timestamp() + raw['resets_in_seconds']
    return kind, {'used_pct': float(raw['used_percent']),
                  'resets_at': utc_iso(resets) if isinstance(resets, (int, float)) else None}


def codex_reading(line):
    """A log line's rate-limit reading, or None when the line is not one."""
    try:
        record = json.loads(line)
        payload = record['payload']
        limits = payload['rate_limits'] if payload.get('type') == 'token_count' else None
        at = datetime.fromisoformat(record['timestamp'].replace('Z', '+00:00'))
    except (ValueError, KeyError, TypeError, AttributeError):
        return None
    if not isinstance(limits, dict):
        return None
    out = {'at': at.astimezone(timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ'), 'session': None, 'week': None}
    for key in ('primary', 'secondary'):
        kind, window = codex_window(limits.get(key), at)
        if window:
            out[kind] = window
    return out if out['session'] or out['week'] else None


def read_codex(folder=CODEX_SESSIONS):
    """The newest rate-limit reading in Codex's session logs, or None."""
    logs = []
    for root, _, names in os.walk(folder):
        logs += [os.path.join(root, n) for n in names if n.startswith('rollout-') and n.endswith('.jsonl')]
    best = None
    for log in sorted(logs, key=os.path.getmtime, reverse=True)[:CODEX_FILES]:
        try:
            with open(log, 'rb') as f:
                f.seek(max(0, os.path.getsize(log) - CODEX_TAIL))
                lines = f.read().decode('utf-8', 'replace').splitlines()
        except OSError:
            continue
        for line in reversed(lines):
            reading = codex_reading(line)
            if reading:
                if best is None or reading['at'] > best['at']:
                    best = reading
                break
    return best


def read_load():
    """This machine's load averages over 1, 5 and 15 minutes and its core count, or None."""
    try:
        averages = os.getloadavg()
    except OSError:
        return None
    return {'avg': [round(a, 2) for a in averages], 'cores': os.cpu_count() or 1}


if __name__ == '__main__':
    json.dump({'events': read_calendar(), 'sessions': read_sessions(),
               'claude_usage': read_claude_usage(), 'codex': read_codex(), 'load': read_load()}, sys.stdout)
