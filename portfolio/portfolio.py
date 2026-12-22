#!/usr/bin/env python3
"""Copy how the portfolio is doing from Today's investments snapshot on the VPS to the Mac mini.

Runs on chris-cp. Reads the snapshot over `ssh vps`, keeps only percentages (today, the week,
the month and all time, for the whole portfolio and for each account, the two SIPPs as one), a few short
holding names with their day moves and one headline, and writes /var/lib/factory-floor/investments.json on chris-mini over
`ssh chris-mini`. No money amount, unit count or price ever leaves the VPS copy: the TV needs
none of them.
"""

import json
import os
import subprocess
import sys
from datetime import date, datetime, timedelta
from zoneinfo import ZoneInfo

STATE = '~/.local/state/today-investments'
TARGET = '/var/lib/factory-floor/investments.json'
LONDON = ZoneInfo('Europe/London')

# The household's own names (its accounts and holdings) live on the Mac, outside this
# repository, in ~/.config/factory-floor/portfolio.json:
#
#     {"short_names": [["Holding name prefix", "Short"], ...],
#      "accounts": [["Account name", "Row"], ...]}
#
# Without it, these made-up names are used (the tests use them too).

# Short names for the screen, matched against the start of each holding's name.
SHORT_NAMES = (
    ('Global All Cap Index', 'Global'),
    ('Emerging Markets Index', 'Emerging'),
    ('Global Bond Index', 'Bonds'),
    ('Short Term Money Market', 'Cash'),
    ('FTSE China ETF', 'China'),
    ('MSCI China A ETF', 'China'),
    ('Rocket Company', 'Rockets'),
)

# The accounts' names on the screen, in the screen's order. Accounts with the same name share
# one row (the two SIPPs). Any other account keeps its own name, cut to fit, after these.
ACCOUNTS = (
    ('Alex ISA', 'ISA'),
    ('Alex SIPP', 'SIPP'),
    ('Sam SIPP', 'SIPP'),
    ('Example Ltd trading account', 'Company'),
)
LOCAL = os.path.expanduser(os.environ.get('FACTORY_FLOOR_LOCAL', '~/.config/factory-floor'))


def load_local(path=os.path.join(LOCAL, 'portfolio.json')):
    """The household's own names from the Mac's portfolio.json, when it is there."""
    global SHORT_NAMES, ACCOUNTS
    try:
        with open(path) as f:
            local = json.load(f)
    except FileNotFoundError:
        return
    SHORT_NAMES = tuple(tuple(pair) for pair in local.get('short_names', SHORT_NAMES))
    ACCOUNTS = tuple(tuple(pair) for pair in local.get('accounts', ACCOUNTS))


ACCOUNT_NAME_MAX = 12


def short_name(name):
    for prefix, short in SHORT_NAMES:
        if name.startswith(prefix):
            return short
    return name.split(' ')[0]


def london_day(iso):
    return datetime.fromisoformat(iso.replace('Z', '+00:00')).astimezone(LONDON).date().isoformat()


def movers(accounts):
    merged = {}
    for account in accounts:
        for h in account.get('holdings', []):
            value, pct = h.get('value_gbp') or 0, h.get('day_change_pct')
            if value <= 0 or pct is None:
                continue
            name = short_name(h['name'])
            weight, weighted = merged.get(name, (0.0, 0.0))
            merged[name] = (weight + value, weighted + value * pct)
    result = [{'name': n, 'day_change_pct': round(w_pct / w, 4)} for n, (w, w_pct) in merged.items()]
    return sorted(result, key=lambda m: -abs(m['day_change_pct']))


def account_label(name):
    for full, short in ACCOUNTS:
        if name == full:
            return short
    return name if len(name) <= ACCOUNT_NAME_MAX else name[:ACCOUNT_NAME_MAX - 1].rstrip() + '\u2026'


def account_order(label):
    known = [short for _, short in ACCOUNTS]
    return (known.index(label), '') if label in known else (len(known), label)


def combine(parts):
    """One row's figures from several accounts' (the two SIPPs): today, the week, the month and
    all time.

    parts: [{value, day, week, week_start_value, month, month_start_value, gain}], each account's
    value now, its day move, its week and month so far, its value at the start of each and its
    gain against the money put in (percentages). Values stay here; only the percentages it returns leave the script.
      Today: each account weighted by its value at the previous close, value / (1 + day).
      Week: each account weighted by its value at the start of the week, as the total's week.
      Month: the same, by its value at the start of the month.
      All time: the combined value against the combined money put in, value / (1 + gain) each.
    An account without a figure, or without the value to weigh it, is left out of that figure;
    with none left the figure is None."""
    def weighted(pairs):
        pairs = [(w, x) for w, x in pairs if x is not None and w > 0]
        total = sum(w for w, _ in pairs)
        return round(sum(w * x for w, x in pairs) / total, 4) if total else None

    def before(p, key):
        return p['value'] / (1 + p[key] / 100) if p[key] is not None and p['value'] > 0 else 0.0

    put_in = [(before(p, 'gain'), p['value']) for p in parts if before(p, 'gain') > 0]
    return {
        'day_change_pct': weighted((before(p, 'day'), p['day']) for p in parts),
        'week_change_pct': weighted((p['week_start_value'], p['week']) for p in parts),
        'month_change_pct': weighted((p['month_start_value'], p['month']) for p in parts),
        'all_time_pct': (round((sum(v for _, v in put_in) / sum(c for c, _ in put_in) - 1) * 100, 4)
                         if put_in else None),
    }


def trading_day(day):
    """The day a snapshot's figures belong to: one dated at the weekend counts as Friday's (the
    investments feed runs on weekdays only, so Friday's last snapshot stands all weekend)."""
    d = date.fromisoformat(day)
    return d - timedelta(days=max(0, d.weekday() - 4))


def week_start(day):
    d = trading_day(day)
    return d - timedelta(days=d.weekday())


def month_start(day):
    return trading_day(day).replace(day=1)


def move_since(points, first_day, day, day_move):
    """The week or month so far for one account: (move in %, its value at the start of it).

    It starts at the close of the last trading day before first_day, this week's Monday or the
    1st of this month (London dates): the history's last point dated before it (weekend points
    carry Friday's index). It runs to now: the index at the last point dated before the
    snapshot's day (the previous close), with the snapshot's live day move chained on, so
        move = index(previous close) / index(start) * (1 + day move) - 1.
    The history's own point for the snapshot's day, if it has one, is left out: it may be an
    intraday figure, and the live day move is the latest there is. On the first trading day the
    previous close is the start, so the move is the day's. Over a weekend it stays at Friday's
    close (trading_day). An account whose history starts later counts from its first point and
    has no value at the start, so it carries no weight in a combined figure.
    Returns (None, 0) without a day move or any history."""
    indexed = [p for p in points if p.get('twr_index') is not None]
    if day_move is None or not indexed:
        return None, 0.0
    before = [p for p in indexed if p['date'] < first_day.isoformat()]
    start = before[-1] if before else indexed[0]
    closes = [p for p in indexed if start['date'] <= p['date'] < trading_day(day).isoformat()]
    so_far = closes[-1]['twr_index'] / start['twr_index'] if closes else 1.0
    move = round((so_far * (1 + day_move / 100) - 1) * 100, 4)
    return move, (start.get('value_gbp') or 0.0) if before else 0.0


def accounts_summary(investments, history, day):
    """Each row's day, week, month and all-time move, in the screen's order (accounts sharing a name
    combined), and the total's week (the accounts' weeks weighted by their values at the start
    of the week)."""
    histories = {a.get('name'): a.get('points') or [] for a in history.get('accounts') or []}
    groups, weighted, weight = {}, 0.0, 0.0
    for account in investments.get('accounts') or []:
        day_move = account.get('day_change_pct')
        points = histories.get(account['name'], [])
        week, start_value = move_since(points, week_start(day), day, day_move)
        month, month_start_value = move_since(points, month_start(day), day, day_move)
        if week is not None and start_value > 0:
            weighted, weight = weighted + start_value * week, weight + start_value
        groups.setdefault(account_label(account['name']), []).append({
            'value': account.get('value_gbp') or 0.0, 'day': day_move, 'week': week,
            'week_start_value': start_value, 'month': month, 'month_start_value': month_start_value,
            'gain': account.get('gain_pct')})
    rows = []
    for name, parts in groups.items():
        if len(parts) == 1:
            p = parts[0]
            figures = {'day_change_pct': p['day'], 'week_change_pct': p['week'], 'month_change_pct': p['month'],
                       'all_time_pct': p['gain']}
        else:
            figures = combine(parts)
        rows.append({'name': name, **figures})
    rows.sort(key=lambda r: account_order(r['name']))
    return rows, (round(weighted / weight, 4) if weight else None)


def summarise(investments, history):
    items = (investments.get('news') or {}).get('items') or []
    total = investments['total']
    day_move = total['day_change_pct']
    day = london_day(investments['fetched_at'])
    accounts, week = accounts_summary(investments, history, day)
    return {
        'fetched_at': investments['fetched_at'],
        'total': {'day_change_pct': day_move, 'week_change_pct': week, 'all_time_pct': total.get('gain_pct')},
        'accounts': accounts,
        'movers': movers(investments.get('accounts', [])),
        'headline': items[0]['title'] if items else None,
    }


def read_vps(name):
    out = subprocess.run(['ssh', '-o', 'BatchMode=yes', 'vps', f'cat {STATE}/{name}'],
                         check=True, capture_output=True, timeout=60).stdout
    return json.loads(out)


def main():
    load_local()
    summary = summarise(read_vps('investments.json'), read_vps('history.json'))
    subprocess.run(['ssh', '-o', 'BatchMode=yes', 'chris-mini',
                    f'sudo install -D -m 644 /dev/stdin {TARGET}'],
                   input=json.dumps(summary).encode(), check=True, timeout=60)
    total = summary['total']
    week = 'unknown' if total['week_change_pct'] is None else f"{total['week_change_pct']:+.2f}%"
    print(f"portfolio: {summary['fetched_at']} day {total['day_change_pct']:+.2f}% week {week}, "
          f"{len(summary['accounts'])} accounts")


if __name__ == '__main__':
    try:
        main()
    except Exception as error:  # one line in the log, never a traceback with data in it
        print(f'portfolio: failed: {type(error).__name__}', file=sys.stderr)
        sys.exit(1)
