#!/usr/bin/env python3
"""Read Chris's recent LinkedIn posts and how his posts usually age, from Zernio, for facts.py.

facts.py sends this file to the VPS over `ssh vps python3 -` (at most every 15 minutes) and reads
one JSON object back:

    {"posts": [{"title", "published", "engagement"}], "age_share": {"0-6h": 48.4, ...}}

`posts` is every post on his LinkedIn account(s) in Zernio published in the last 60 days, with its
engagement now (Zernio's `engagement` metric: reactions, comments, shares and saves). Only the
first words of each post leave the VPS. `age_share` is Zernio's own content-decay figure for those
posts: by each age (0-6h, 6-12h, 12-24h, 1-2d, ...) the average share of its final engagement a
post had reached, in percent.

Read only: GET requests, nothing else. The key is ZERNIO_API_KEY in the VPS environment and goes
nowhere but Zernio's Authorization header. Written for Python 3.9 and later.
"""

import json
import os
import sys
import urllib.parse
import urllib.request
from datetime import datetime, timedelta, timezone

API = 'https://zernio.com/api/v1/'
TIMEOUT = 8
DAYS = 60
TITLE_WORDS = 8
MAX_PAGES = 10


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


def read_linkedin(get, now):
    """His LinkedIn posts of the last 60 days, trimmed, and Zernio's share-of-final by post age."""
    accounts = [a['_id'] for a in get('accounts', {}).get('accounts', []) if a.get('platform') == 'linkedin']
    if not accounts:
        return {'posts': [], 'age_share': {}}
    scope = ','.join(accounts)
    since = (now.astimezone(timezone.utc) - timedelta(days=DAYS)).date().isoformat()
    params = {'accountId': scope, 'fromDate': since, 'metrics': 'engagement', 'include': 'post', 'limit': 100}
    posts, cursor = [], None
    for _ in range(MAX_PAGES):
        page = get('metrics/posts', dict(params, cursor=cursor) if cursor else params)
        for row in page.get('data', []):
            engagement = (row.get('metrics') or {}).get('engagement')
            if row.get('publishedAt') and isinstance(engagement, (int, float)):
                posts.append({'title': title_of((row.get('post') or {}).get('content')),
                              'published': row['publishedAt'], 'engagement': engagement})
        pagination = page.get('pagination') or {}
        cursor = pagination.get('nextCursor')
        if not (pagination.get('hasMore') and cursor):
            break
    ages = get('metrics/posts', {'accountId': scope, 'fromDate': since, 'groupBy': 'postAge'})
    age_share = {row['postAge']: (row.get('metrics') or {}).get('engagementShareOfFinal')
                 for row in ages.get('data', []) if row.get('postAge')}
    return {'posts': posts, 'age_share': {k: v for k, v in age_share.items() if isinstance(v, (int, float))}}


if __name__ == '__main__':
    json.dump(read_linkedin(get, datetime.now(timezone.utc)), sys.stdout)
