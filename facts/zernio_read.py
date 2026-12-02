#!/usr/bin/env python3
"""Read Chris's recent posts on each platform, with each one's reach now and at the end of
each day, from Zernio, for facts.py.

facts.py sends this file to the VPS over `ssh vps python3 - DAYS` and reads one JSON object back:

    {"posts": [{"id", "platform", "title", "published", "reach", "days": {"2026-11-29": 400, ...}}]}

Reach is the platform's own measure in REACH: impressions on LinkedIn and X, views on YouTube, and on
Bluesky, which gives no view counts, its engagement (likes, reposts, replies and quotes). `days`
holds the reach at the end of each (UTC) day since the post went out. facts.py asks for the last 7
days every 15 minutes and the last 60 every 6 hours, since Zernio gives one post's days per
request. Only the first words of each post leave the VPS.

Read only: GET requests, nothing else. The key is ZERNIO_API_KEY in the VPS environment and goes
nowhere but Zernio's Authorization header. Written for Python 3.9 and later.
"""

import json
import os
import sys
import urllib.parse
import urllib.request
import time
from datetime import datetime, timedelta, timezone

API = 'https://zernio.com/api/v1/'
TIMEOUT = 8
TITLE_WORDS = 8
MAX_PAGES = 10
METRICS = 'impressions,views,engagement'
REACH = {'linkedin': 'impressions', 'twitter': 'impressions', 'youtube': 'views', 'bluesky': 'engagement'}
PAUSE = 0.3  # seconds between one post's daily numbers and the next, inside Zernio's rate limit


class ZernioError(Exception):
    pass


def get(path, params=None):
    """One GET to Zernio's API. Errors carry the status only, never the request."""
    url = API + path + ('?' + urllib.parse.urlencode(params) if params else '')
    request = urllib.request.Request(url, method='GET', headers={
        'Authorization': 'Bearer ' + os.environ['ZERNIO_API_KEY'], 'Accept': 'application/json'})
    try:
        with urllib.request.urlopen(request, timeout=TIMEOUT) as response:
            return json.load(response)
    except urllib.error.HTTPError as error:
        raise ZernioError(f'HTTP {error.code}') from None


def title_of(content):
    """The first words of the post's first line."""
    lines = [line.strip() for line in (content or '').splitlines() if line.strip()]
    if not lines:
        return 'LinkedIn post'
    words = lines[0].split()
    return ' '.join(words[:TITLE_WORDS]) + ('…' if len(words) > TITLE_WORDS else '')


def read_platforms(get, now, days, sleep=time.sleep):
    """His posts of the last `days` days on each platform in REACH, trimmed, with their reach now and
    at the end of each day."""
    accounts = [a['_id'] for a in get('accounts', {}).get('accounts', []) if a.get('platform') in REACH]
    if not accounts:
        return {'posts': []}
    since = (now.astimezone(timezone.utc) - timedelta(days=days)).date().isoformat()
    params = {'accountId': ','.join(accounts), 'fromDate': since, 'metrics': METRICS, 'include': 'post',
              'limit': 100}
    posts, cursor = [], None
    for _ in range(MAX_PAGES):
        page = get('metrics/posts', dict(params, cursor=cursor) if cursor else params)
        for row in page.get('data', []):
            platform = row.get('platform')
            reach = (row.get('metrics') or {}).get(REACH.get(platform))
            if row.get('publishedAt') and isinstance(reach, (int, float)):
                posts.append({'id': row.get('externalPostId') or row.get('postId'), 'platform': platform,
                              'title': title_of((row.get('post') or {}).get('content')),
                              'published': row['publishedAt'], 'reach': reach})
        pagination = page.get('pagination') or {}
        cursor = pagination.get('nextCursor')
        if not (pagination.get('hasMore') and cursor):
            break
    for p in posts:
        sleep(PAUSE)  # one post's days per request, one at a time, inside Zernio's rate limit
        answer = get('metrics/posts', {'postId': p['id'], 'granularity': 'day', 'metrics': METRICS})
        p['days'] = {d['date']: (d.get('metrics') or {}).get(REACH[p['platform']])
                     for d in answer.get('data', []) if d.get('date')}
    return {'posts': posts}


if __name__ == '__main__':
    json.dump(read_platforms(get, datetime.now(timezone.utc), int(sys.argv[1])), sys.stdout)
