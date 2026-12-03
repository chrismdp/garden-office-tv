// The See It Done build factory, read straight from GitHub (chrismdp/seeitdone). Every minute:
// what waits on Chris, what is stuck, and the five stages an issue moves through, each an issue
// search read for its total_count only, plus one list of open pull requests. Every 15 minutes:
// the flow, how long an issue takes from opened to done and how many pull requests merged,
// over the last 24 hours and the last 7 days. Once a day: the same over the last 365 days.
// Read-only, with a fine-grained token that can see that one
// repository. Below that, each figure's control limit from an hourly sample of the figures, and
// the warning line when a stage piles up past its own.
import fs from "node:fs";
export const GITHUB_API = "https://api.github.com";
const REPO = "chrismdp/seeitdone";

// What waits on Chris: the counts of these searches added together. The factory assigns him
// on every ask and unassigns him when he answers. Never @mentions: they never clear. GitHub's
// search insists on is:issue or is:pr, so what is assigned is two searches.
const NEEDS_ME = [
  "is:issue is:open assignee:chrismdp",
  "is:pr is:open assignee:chrismdp",
];
// What needs Chris is also listed, the latest updated first, as many as the board has cards.
const NEEDS_SHOWN = 3;
// The stages an issue moves through, in order, as the screen names them.
export const STAGES = ["new", "refining", "ready", "building", "inReview"];
const STAGE_NAMES = { new: "New", refining: "Refining", ready: "Ready", building: "Building", inReview: "In review" };
const STAGE_SEARCH = {
  new: "is:issue is:open -label:build -label:later -label:stuck comments:0",
  refining: "is:issue is:open -label:build -label:later -label:stuck comments:>0",
  ready: "is:issue is:open label:build -label:working",
  building: "is:issue is:open label:working",
};
// The oldest stuck issue comes first, for its title.
const STUCK = "is:issue is:open label:stuck";
// Open pull requests on the factory's build/ branches: in review or being fixed. Search cannot
// match a branch prefix, so the list is read and filtered here.
const BUILD_BRANCH = "build/";

const headers = (token) => ({
  Accept: "application/vnd.github+json",
  "X-GitHub-Api-Version": "2022-11-28",
  "User-Agent": "factory-floor",
  Authorization: `Bearer ${token}`,
});

// Every request to GitHub. The error names what was asked and the status, never the query's
// values or the headers.
async function getJson(url, what, token, fetchImpl) {
  let res;
  try {
    res = await fetchImpl(url, { headers: headers(token), signal: AbortSignal.timeout(15_000) });
  } catch (err) {
    throw new Error(`GitHub ${what} unreachable (${err.cause?.code ?? err.message})`);
  }
  if (!res.ok) throw new Error(`GitHub ${what} answered HTTP ${res.status}`);
  return res.json();
}

const searchUrl = (base, query, params) => `${base}/search/issues?q=${encodeURIComponent(`${query} repo:${REPO}`)}&${params}`;

async function search(base, token, fetchImpl, query, { oldestFirst = false, latest = 0 } = {}) {
  const order = oldestFirst ? "&sort=created&order=asc" : latest ? "&sort=updated&order=desc" : "";
  const body = await getJson(searchUrl(base, query, `per_page=${latest || 1}${order}`), "search", token, fetchImpl);
  if (!Number.isInteger(body?.total_count)) throw new Error("GitHub search has no total_count");
  return body;
}

// {needsMe, stuck, stuckReason, new, refining, ready, building, inReview}: the requests run
// together, and any one failing fails the lot, so the figures always come from one moment.
export async function fetchFactory(baseUrl, token, fetchImpl = fetch) {
  const base = baseUrl.replace(/\/+$/, "");
  const count = async (query) => (await search(base, token, fetchImpl, query)).total_count;
  const pulls = async () => {
    const list = await getJson(`${base}/repos/${REPO}/pulls?state=open&per_page=100`, "pull requests", token, fetchImpl);
    if (!Array.isArray(list)) throw new Error("GitHub pull requests has no list");
    return list.filter((p) => String(p?.head?.ref ?? "").startsWith(BUILD_BRANCH)).length;
  };
  const [assigned, stuck, fresh, refining, ready, building, inReview] = await Promise.all([
    Promise.all(NEEDS_ME.map((q) => search(base, token, fetchImpl, q, { latest: NEEDS_SHOWN }))),
    search(base, token, fetchImpl, STUCK, { oldestFirst: true }),
    count(STAGE_SEARCH.new),
    count(STAGE_SEARCH.refining),
    count(STAGE_SEARCH.ready),
    count(STAGE_SEARCH.building),
    pulls(),
  ]);
  const first = stuck.items?.[0]?.title;
  const needsMeItems = assigned.flatMap((body) => body.items ?? [])
    .sort((a, b) => String(b?.updated_at ?? "").localeCompare(String(a?.updated_at ?? "")))
    .slice(0, NEEDS_SHOWN)
    .map((i) => ({ number: i.number, title: String(i.title ?? "") }));
  return {
    needsMe: assigned.reduce((sum, body) => sum + body.total_count, 0),
    needsMeItems,
    stuck: stuck.total_count,
    stuckReason: stuck.total_count > 0 && first ? String(first) : null,
    new: fresh, refining, ready, building, inReview,
  };
}

// --- Changes to the factory's own workflows ----------------------------------------------------
// A merged pull request that changes any file under .github/workflows/ is the factory being
// worked on, not work through it: it is left out of the merges, and an issue it closed is left
// out of the lead time. What each pull request changed, and which pull request closed each
// issue, never changes once merged and closed, so each is asked once and kept in a file.
const WORKFLOWS = ".github/workflows/";
// An issue's closing pull request: one in this repository, merged within 10 minutes of the
// close, the nearest if there are several. An issue with none (closed by hand) stays in.
const CLOSE_WITHIN_MS = 10 * 60_000;

// {touchesWorkflows(number, before), excludedIssue(issue, before)}: `before` runs before each
// request GitHub is sent, for the year's pacing. Answers already known, or being asked, are not
// asked again. With a file, what is learned is written to it as it is learned.
export function workflowLookups({ baseUrl, token, fetchImpl = fetch, file = null }) {
  const base = baseUrl.replace(/\/+$/, "");
  let known = { prs: {}, issues: {} };
  try {
    const raw = file ? JSON.parse(fs.readFileSync(file, "utf8")) : null;
    if (raw && typeof raw.prs === "object" && typeof raw.issues === "object") known = { prs: { ...raw.prs }, issues: { ...raw.issues } };
  } catch {
    // none yet, or unreadable: start afresh
  }
  const save = () => {
    if (!file) return;
    fs.writeFileSync(`${file}.tmp`, JSON.stringify(known));
    fs.renameSync(`${file}.tmp`, file);
  };
  const asking = new Map();
  const once = (key, table, id, ask) => {
    if (id in known[table]) return Promise.resolve(known[table][id]);
    if (!asking.has(key)) {
      asking.set(key, ask().then((answer) => { known[table][id] = answer; save(); return answer; })
        .finally(() => asking.delete(key)));
    }
    return asking.get(key);
  };
  const pages = async (path, what, before) => {
    const all = [];
    for (let page = 1; ; page++) {
      await before();
      const list = await getJson(`${base}/repos/${REPO}/${path}?per_page=${PER_PAGE}&page=${page}`, what, token, fetchImpl);
      if (!Array.isArray(list)) throw new Error(`GitHub ${what} has no list`);
      all.push(...list);
      if (list.length < PER_PAGE) return all;
    }
  };
  const nothing = async () => {};
  const touchesWorkflows = (number, before = nothing) => once(`pr ${number}`, "prs", number, async () => {
    const files = await pages(`pulls/${number}/files`, "pull request files", before);
    return files.some((f) => [f?.filename, f?.previous_filename].some((name) => String(name ?? "").startsWith(WORKFLOWS)));
  });
  const closingPr = (issue, before) => once(`issue ${issue.number}`, "issues", issue.number, async () => {
    const closedAt = Date.parse(issue.closed_at);
    const events = await pages(`issues/${issue.number}/timeline`, "issue timeline", before);
    const near = events
      .filter((e) => e?.event === "cross-referenced" && e.source?.issue?.repository?.full_name === REPO)
      .map((e) => ({ number: e.source.issue.number, off: Math.abs(Date.parse(e.source.issue.pull_request?.merged_at) - closedAt) }))
      .filter((x) => Number.isInteger(x.number) && x.off <= CLOSE_WITHIN_MS)
      .sort((a, b) => a.off - b.off);
    return near[0]?.number ?? null;
  });
  return {
    touchesWorkflows,
    async excludedIssue(issue, before = nothing) {
      const closing = await closingPr(issue, before);
      return closing != null && touchesWorkflows(closing, before);
    },
  };
}

// The items kept: those for which `excluded` answers false, asked one at a time.
async function keep(items, excluded) {
  const kept = [];
  for (const item of items) if (!(await excluded(item))) kept.push(item);
  return kept;
}

// --- The flow: lead time and merges, today and over the last 7 days -------------------------

const H = 60 * 60_000;
const DAY_MS = 24 * H;
const WEEK_MS = 7 * DAY_MS;
const PER_PAGE = 100;
const MOST = 1000; // GitHub's search gives no more than this

// The last 24 hours and the last 7 x 24 hours. GitHub's date qualifiers are UTC dates, so
// `since` is the UTC date of the week's start, and the items are then filtered exactly by their
// timestamps.
export function flowWindows(now) {
  const t = now.getTime();
  const week = t - WEEK_MS;
  return { today: t - DAY_MS, week, since: utcDate(week) };
}

const utcDate = (ms) => new Date(ms).toISOString().slice(0, 10);

// Every item a search finds, a page of 100 at a time.
async function searchAll(base, token, fetchImpl, query) {
  const items = [];
  for (let page = 1; ; page++) {
    const body = await getJson(searchUrl(base, query, `per_page=${PER_PAGE}&page=${page}`), "search", token, fetchImpl);
    if (!Number.isInteger(body?.total_count) || !Array.isArray(body.items)) throw new Error("GitHub search has no items");
    items.push(...body.items);
    if (body.items.length < PER_PAGE || items.length >= Math.min(body.total_count, MOST)) return items;
  }
}

const median = (xs) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
};

// {today, week}, each {leadTimeMs, merged}: the median time from opened to closed as completed
// of the issues closed in the window (null when none closed), and the pull requests merged in it,
// the factory's own workflow changes and the issues they closed left out.
export async function fetchFlow(baseUrl, token, now, fetchImpl = fetch, lookups = workflowLookups({ baseUrl, token, fetchImpl })) {
  const base = baseUrl.replace(/\/+$/, "");
  const w = flowWindows(now);
  const [closed, merged] = await Promise.all([
    searchAll(base, token, fetchImpl, `is:issue is:closed reason:completed closed:>=${w.since}`),
    searchAll(base, token, fetchImpl, `is:pr is:merged merged:>=${w.since}`),
  ]);
  const t = now.getTime();
  const within = (from, at) => Number.isFinite(at) && at >= from && at <= t;
  const closes = await keep(closed.filter((i) => within(w.week, Date.parse(i?.closed_at))), (i) => lookups.excludedIssue(i));
  const merges = await keep(merged.filter((p) => within(w.week, mergedAt(p))), (p) => lookups.touchesWorkflows(p.number));
  const leadTimes = closes.map((i) => ({ at: Date.parse(i.closed_at), took: Date.parse(i.closed_at) - Date.parse(i?.created_at) }));
  const windowFrom = (from) => ({
    leadTimeMs: median(leadTimes.filter((x) => within(from, x.at) && Number.isFinite(x.took)).map((x) => x.took)),
    merged: merges.filter((p) => within(from, mergedAt(p))).length,
  });
  return { today: windowFrom(w.today), week: windowFrom(w.week) };
}

const mergedAt = (p) => Date.parse(p?.pull_request?.merged_at ?? p?.closed_at);

// --- The year ------------------------------------------------------------------------------
// The last 365 days, read once a day. The merges and the closes are each read in chunks of 28 UTC
// days, a chunk with more than GitHub's 1000 results split in two, with a pause before every
// request after the first (the files and timelines asked about included), so a day's read stays
// well inside the 30 searches a minute the queues share. The first merge gives how many days the
// factory has been merging (at least 1, at most 365).
const YEAR_DAYS = 365;
const CHUNK_DAYS = 28;
export const YEAR_PAUSE_MS = 4000;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export async function fetchYear(baseUrl, token, now, {
  fetchImpl = fetch, pause = sleep, pauseMs = YEAR_PAUSE_MS, lookups = workflowLookups({ baseUrl, token, fetchImpl }),
} = {}) {
  const base = baseUrl.replace(/\/+$/, "");
  const t = now.getTime();
  const from = t - YEAR_DAYS * DAY_MS;
  let asked = 0;
  const before = async () => { if (asked++ > 0) await pause(pauseMs); };
  const get = async (query, params) => {
    await before();
    const body = await getJson(searchUrl(base, query, params), "search", token, fetchImpl);
    if (!Number.isInteger(body?.total_count) || !Array.isArray(body.items)) throw new Error("GitHub search has no items");
    return body;
  };
  // Every item `query(start, end)` finds over the year, chunk by chunk.
  const readYear = async (query) => {
    const found = [];
    const readChunk = async (startMs, endMs) => {
      const items = [];
      for (let page = 1; ; page++) {
        const body = await get(query(utcDate(startMs), utcDate(endMs)), `per_page=${PER_PAGE}&page=${page}`);
        if (page === 1 && body.total_count > MOST && endMs > startMs) {
          const mid = startMs + Math.floor((endMs - startMs) / DAY_MS / 2) * DAY_MS;
          await readChunk(startMs, mid);
          await readChunk(mid + DAY_MS, endMs);
          return;
        }
        items.push(...body.items);
        if (body.items.length < PER_PAGE || items.length >= Math.min(body.total_count, MOST)) break;
      }
      found.push(...items);
    };
    const first = Date.parse(utcDate(from));
    const last = Date.parse(utcDate(t));
    for (let start = first; start <= last; start += CHUNK_DAYS * DAY_MS) {
      await readChunk(start, Math.min(last, start + (CHUNK_DAYS - 1) * DAY_MS));
    }
    return found;
  };
  const inYear = (at) => Number.isFinite(at) && at >= from && at <= t;

  const merged = await readYear((a, b) => `is:pr is:merged merged:${a}..${b}`);
  const firstAt = Math.min(...merged.map(mergedAt).filter(Number.isFinite));
  const days = Number.isFinite(firstAt) ? Math.min(YEAR_DAYS, Math.max(1, (t - firstAt) / DAY_MS)) : null;
  const merges = await keep(merged.filter((p) => inYear(mergedAt(p))), (p) => lookups.touchesWorkflows(p.number, before));

  const closed = await readYear((a, b) => `is:issue is:closed reason:completed closed:${a}..${b}`);
  const closes = await keep(closed.filter((i) => inYear(Date.parse(i?.closed_at))), (i) => lookups.excludedIssue(i, before));
  const took = closes.map((i) => Date.parse(i.closed_at) - Date.parse(i?.created_at)).filter(Number.isFinite);
  return { leadTimeMs: median(took), merged: merges.length, days };
}

// A lead time as the screen shows it: minutes under an hour ("40 m"), hours under 48 ("5 h"),
// then days to one decimal ("2.3 d"); null when there is none.
export function leadTimeText(ms) {
  if (!Number.isFinite(ms)) return null;
  const minutes = Math.round(ms / 60_000);
  if (minutes < 60) return `${minutes} m`;
  const hours = Math.round(ms / H);
  if (hours < 48) return `${hours} h`;
  return `${(ms / (24 * H)).toFixed(1)} d`;
}

// Today's lead time against the 7 days': "faster" when shorter, "slower" when longer, null when
// they are the same or either is missing (no issue closed in that window).
export function leadTimeTrend(todayMs, weekMs) {
  if (!Number.isFinite(todayMs) || !Number.isFinite(weekMs) || todayMs === weekMs) return null;
  return todayMs < weekMs ? "faster" : "slower";
}

// Merges as a daily average over a number of days (the week's 7 unless given), to a whole number.
export function mergedPerDay(merged, days = 7) {
  return Number.isFinite(merged) && Number.isFinite(days) && days > 0 ? Math.round(merged / days) : null;
}

// Today's merges are behind when fewer than the 7 days' daily average (the week's count over 7).
export function mergedBehind(today, week) {
  if (!Number.isFinite(today) || !Number.isFinite(week)) return false;
  return today < week / 7;
}

// --- The control limits ---------------------------------------------------------------------
// Shewhart's rule, as Deming taught it: a figure is out of the ordinary when it is above its
// mean plus three standard deviations. One sample of the figures an hour, kept 14 days, gives
// each its limit once it has a day of samples.

// The figures sampled: the five stages, what waits on Chris, and the 7-day lead time (ms).
export const FIGURES = [...STAGES, "needsMe", "leadTime"];
const SAMPLE_MS = H;
const WINDOW_MS = 14 * 24 * SAMPLE_MS;
const MIN_SAMPLES = 24;
// An older file's figures whose search is unchanged, by their new names. Its needs me (which
// counted review requests) and refining (which counted every issue not yet ready) changed
// meaning, so they are dropped rather than give a wrong limit.
const CARRIED_OVER = { readyToBuild: "ready", building: "building", inReview: "inReview" };

// One sample of the figures an hour, kept for 14 days.
export function recordFactorySample(history, t, figures) {
  const last = history[history.length - 1];
  if (last && t - last.t < SAMPLE_MS) return history;
  const sample = { t, ...Object.fromEntries(FIGURES.map((k) => [k, figures[k] ?? null])) };
  return [...history.filter((s) => s.t > t - WINDOW_MS), sample];
}

// The samples as read from factory-history.json: anything not a list of samples is none; an
// older file's samples keep only the figures whose search is unchanged; unknown figures, and
// samples without a time, are dropped.
export function migrateFactoryHistory(raw) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  for (const s of raw) {
    if (!s || typeof s !== "object" || !Number.isFinite(s.t)) continue;
    const old = "readyToBuild" in s;
    const sample = { t: s.t };
    for (const [from, to] of old ? Object.entries(CARRIED_OVER) : FIGURES.map((k) => [k, k])) {
      if (s[from] === null || Number.isFinite(s[from])) sample[to] = s[from];
    }
    out.push(sample);
  }
  return out;
}

// Each figure's mean and upper control limit (the mean plus three population standard
// deviations) over the last 14 days' samples that have it, or null with fewer than 24.
export function factoryLimits(history, now) {
  const recent = history.filter((s) => s.t > now.getTime() - WINDOW_MS);
  return Object.fromEntries(FIGURES.map((k) => {
    const xs = recent.map((s) => s[k]).filter(Number.isFinite);
    if (xs.length < MIN_SAMPLES) return [k, null];
    const mean = xs.reduce((a, b) => a + b, 0) / xs.length;
    const sd = Math.sqrt(xs.reduce((a, x) => a + (x - mean) ** 2, 0) / xs.length);
    return [k, { mean, limit: mean + 3 * sd }];
  }));
}

const isOver = (value, limits) => limits != null && Number.isFinite(value) && value > limits.limit;

// Which figures are strictly above their limit; a figure with no limit, or no value, never is.
export function factoryOver(figures, limits) {
  return Object.fromEntries(FIGURES.map((k) => [k, isOver(figures[k], limits[k])]));
}

// The one quiet line under the flow line: each stage over its limit, the one furthest over
// first, at most two, "Ready piling up · 14, usually 8", where usually is the rounded mean.
// Empty when no stage is over.
export function factoryWarning(figures, limits) {
  return STAGES
    .filter((k) => isOver(figures[k], limits[k]))
    .map((k) => ({ k, excess: figures[k] - limits[k].limit }))
    .sort((a, b) => b.excess - a.excess)
    .slice(0, 2)
    .map(({ k }) => `${STAGE_NAMES[k]} piling up · ${figures[k]}, usually ${Math.round(limits[k].mean)}`)
    .join(" · ");
}
