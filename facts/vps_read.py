#!/usr/bin/env python3
"""Read the calendar and the Claude sessions on the VPS, for facts.py on the Mac.

facts.py sends this file to the VPS over `ssh vps python3 -` and reads one JSON object back:

    {"events": [...], "sessions": [...]}

Events come from `gog calendar events --all --max=1000 --json`, read only, and each is judged
by the vault's own calendar rules in ~/vault/scripts/format_calendar.py (declined, Ideal Week,
another person's calendar, all day, a meeting with someone else); the answers travel with the
event as `fc`, so the Mac applies exactly those rules and keeps no copy of them. Only the
fields the TV's cards need leave the VPS.

Sessions are Claude Code's own registry, ~/.claude/sessions/<pid>.json, one per live Claude
Code process: its `status` is `waiting` while it is blocked on Chris (a permission prompt or
a question), with `waitingFor` and `statusUpdatedAt`. facts.py reads the Mac's copy with
read_sessions() too. Written for Python 3.9 (the Mac's /usr/bin/python3) and later.
"""

import json
import os
import subprocess
import sys
from datetime import datetime, timedelta
from zoneinfo import ZoneInfo

VAULT_SCRIPTS = os.path.expanduser('~/vault/scripts')
SESSIONS = os.path.expanduser('~/.claude/sessions')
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


if __name__ == '__main__':
    json.dump({'events': read_calendar(), 'sessions': read_sessions()}, sys.stdout)
