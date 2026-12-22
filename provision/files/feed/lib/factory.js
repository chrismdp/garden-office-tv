// The See It Done build factory, read straight from GitHub (chrismdp/seeitdone), as rebuilt on
// 5 December 2026 (its FACTORY.md and .github/factory/factory.awml.yaml). Every 2 minutes: what
// waits on Chris, what is stuck, the three stages an issue moves through, what is held behind
// another issue, the open issues and the oldest open pull request, the last sweep, and the jobs
// running and queued on each kind of runner with the factory's own limits. Every 15 minutes: the
// last 7 days' closes and merges, and once a day everything before them: together, how long an
// issue takes from opened to done and how many pull requests merged, over the last 7 days, the
// last 30 days and all time.
// Read-only, with a fine-grained token that can see that one repository (issues, pull requests
// and Actions). Below that, each figure's control limit from an hourly sample of the figures, and
// the warning line when a stage piles up past its own.
import fs from "node:fs";
export const GITHUB_API = "https://api.github.com";
const REPO = "chrismdp/seeitdone";

// The label the factory puts on an issue or pull request when it asks Chris. It waits on him while
// the newest question there is newer than his newest answer (below); either way it is neither new,
// building nor stuck.
const NEEDS_LABEL = "needs-chris";
// What needs Chris is also listed, the latest updated first, as many as the board has cards.
const NEEDS_SHOWN = 3;
// As the factory's sweep.sh and land.yml read them: only the factory's own accounts ask, and an
// answer is Chris's own comment or the app passing his on. A drawing question waits until a "Yes,
// the drawing is right" comes after the pull request's newest commit.
const FACTORY_ACCOUNTS = new Set(["github-actions[bot]", "chrismdp-factory[bot]"]);
const isQuestion = (c) => FACTORY_ACCOUNTS.has(c?.user?.login) && String(c?.body ?? "").startsWith("<!-- factory-question -->");
const isAnswer = (c) => c?.user?.login === "chrismdp" || (c?.user?.login === "chrismdp-factory[bot]" && String(c?.body ?? "").startsWith("<!-- chris-answer -->"));
const DRAWING_YES = "Yes, the drawing is right";
// Held on purpose: an open issue blocked by another (GitHub's "blocked by" link). The spec check
// leaves it until what blocks it closes, so it is neither new, building nor stuck.
const NOT_HELD = "-is:blocked";
// The stages an issue moves through, in order, as the screen names them: new (waiting for the
// spec check), building (labelled build, no pull request open for it yet) and in review (an open
// pull request on a build/ branch, until it merges).
export const STAGES = ["new", "building", "inReview"];
const STAGE_NAMES = { new: "New", building: "Building", inReview: "In review" };
const NEW_SEARCH = `is:issue is:open -label:build -label:later -label:${NEEDS_LABEL} ${NOT_HELD}`;
const BUILD_SEARCH = `is:issue is:open label:build -label:${NEEDS_LABEL} ${NOT_HELD}`;
const OPEN_SEARCH = "is:issue is:open";
const HELD_SEARCH = "is:issue is:open is:blocked";
// The sweep runs every 15 minutes: none for 20 while a pull request is open is late.
const SWEEP_LATE_MS = 20 * 60_000;
// The factory's own limits, read from main so the screen follows when they change: how many builds
// and fixes the sweep lets run at once (MAX_STARTS in sweep.sh) and how many jobs machine.dev runs
// (the drawing's note on it).
const STARTS_LIMIT = /^MAX_STARTS=\$\{MAX_STARTS:-(\d+)\}/m;
const MACHINE_LIMIT = /machine\.dev runs (\d+) jobs/;
// Search cannot match a branch prefix, so the open pull requests are read and filtered here.
const BUILD_BRANCH = "build/";
const branchIssue = (ref) => /^build\/issue-(\d+)(?:-|$)/.exec(String(ref ?? ""))?.[1];
// Stuck: an issue labelled build with no workflow run about it in the last 30 minutes (none
// started, none still going), or a pull request whose latest land.yml run failed. The sweep
// restarts stalled work every 15 minutes, so 30 minutes is two sweeps that did not.
const QUIET_MS = 30 * 60_000;
const FAILED = new Set(["failure", "timed_out", "startup_failure"]);
// Which issue a run is about: its branch (build/issue-N), or its name ("Build of issue N",
// "Spec check of issue N", "Land or fix build/issue-N").
const runIssue = (r) => branchIssue(r?.head_branch) ?? /\bissue[ -](\d+)\b/i.exec(String(r?.display_title ?? ""))?.[1];
const landBranch = (r) => /^Land or fix (\S+)/.exec(String(r?.display_title ?? ""))?.[1] ?? r?.head_branch;
// The runners whose running and queued jobs the screen shows, by a job's runs-on labels. machine.dev drops a job
// still queued at 15 minutes, so one queued over 10 is late.
export const RUNNERS = ["machine", "mac", "vps"];
const runnerOf = (labels) => labels.some((l) => String(l).startsWith("machine/")) ? "machine"
  : labels.includes("macOS") ? "mac" : labels.includes("vps-build") ? "vps" : null;
const WAITING = new Set(["queued", "pending", "requested"]);
export const LATE_MS = 10 * 60_000;
// The most active runs whose jobs are read each minute.
const MOST_RUNS = 40;

const headers = (token) => ({
  Accept: "application/vnd.github+json",
  "X-GitHub-Api-Version": "2022-11-28",
  "User-Agent": "factory-floor",
  Authorization: `Bearer ${token}`,
});

// Every request to GitHub. The error names what was asked and the status, never the query's
// values or the headers.
export async function getJson(url, what, token, fetchImpl) {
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

async function search(base, token, fetchImpl, query, { all = false } = {}) {
  const order = all ? "&sort=created&order=asc" : "";
  const body = await getJson(searchUrl(base, query, `per_page=${all ? 100 : 1}${order}`), "search", token, fetchImpl);
  if (!Number.isInteger(body?.total_count)) throw new Error("GitHub search has no total_count");
  return body;
}

// {needsMe, needsMeItems, stuck, stuckReason, new, building, inReview, held, openIssues,
// oldestPullMs, sweepAt, sweepLate, buildsFixes, limits, queues, late}: the requests run together,
// and any one failing fails the lot, so the figures always come from one moment.
// buildsFixes: the build.yml and land.yml runs queued or running, as the sweep counts them against
// limits.starts. queues: {machine, mac, vps}, each {running, queued, oldestMs}, and late: the
// machine.dev job queued longest when over 10 minutes, {name, run, waitMs}, or null.
export async function fetchFactory(baseUrl, token, fetchImpl = fetch, now = new Date()) {
  const base = baseUrl.replace(/\/+$/, "");
  const t = now.getTime();
  const list = async (path, what, key) => {
    const body = await getJson(`${base}/repos/${REPO}/${path}`, what, token, fetchImpl);
    const items = key ? body?.[key] : body;
    if (!Array.isArray(items)) throw new Error(`GitHub ${what} has no list`);
    return items;
  };
  const runs = (params) => list(`actions/runs?per_page=100&${params}`, "workflow runs", "workflow_runs");
  const since = new Date(t - QUIET_MS).toISOString().replace(/\.\d{3}Z$/, "Z");
  // The limits only add an "of": a file that cannot be read (a token without Contents access)
  // leaves them out and fails nothing else.
  const file = async (path) => {
    try {
      const body = await getJson(`${base}/repos/${REPO}/contents/${path}`, "factory file", token, fetchImpl);
      return typeof body?.content === "string" ? Buffer.from(body.content, "base64").toString("utf8") : "";
    } catch {
      return "";
    }
  };
  const comments = async (number) => {
    const all = [];
    for (let page = 1; ; page++) {
      const got = await list(`issues/${number}/comments?per_page=100&page=${page}`, "comments");
      all.push(...got);
      if (got.length < 100) return all;
    }
  };
  const newestCommit = async (number) => {
    let newest = "";
    for (let page = 1; ; page++) {
      const got = await list(`pulls/${number}/commits?per_page=100&page=${page}`, "pull request commits");
      for (const c of got) if (String(c?.commit?.committer?.date ?? "") > newest) newest = String(c.commit.committer.date);
      if (got.length < 100) return newest;
    }
  };
  const [fresh, toBuild, openIssues, held, pulls, asked, sweeps, sweepFile, drawingFile, recent, queuedRuns, runningRuns, lands] = await Promise.all([
    search(base, token, fetchImpl, NEW_SEARCH),
    search(base, token, fetchImpl, BUILD_SEARCH, { all: true }),
    search(base, token, fetchImpl, OPEN_SEARCH),
    search(base, token, fetchImpl, HELD_SEARCH),
    list("pulls?state=open&per_page=100", "pull requests"),
    list(`issues?state=open&labels=${NEEDS_LABEL}&per_page=100`, "issues"),
    list("actions/workflows/sweep.yml/runs?per_page=1", "workflow runs", "workflow_runs"),
    file(".github/factory/sweep.sh"),
    file(".github/factory/factory.awml.yaml"),
    runs(`created=${encodeURIComponent(`>=${since}`)}`),
    runs("status=queued"),
    runs("status=in_progress"),
    list("actions/workflows/land.yml/runs?per_page=100", "workflow runs", "workflow_runs"),
  ]);
  const active = [...new Map([...queuedRuns, ...runningRuns].map((r) => [r.id, r])).values()].slice(0, MOST_RUNS);
  const jobs = (await Promise.all(active.map((r) => list(`actions/runs/${r.id}/jobs?per_page=100`, "jobs", "jobs")
    .then((js) => js.map((j) => ({ ...j, run: String(r.display_title ?? r.name ?? "") })))))).flat();

  // What waits on Chris: each labelled item whose newest question is newer than his newest answer;
  // a drawing question until his yes comes after the newest commit.
  const waiting = await Promise.all(asked.map(async (item) => {
    const said = await comments(item.number);
    const question = said.filter(isQuestion).at(-1);
    if (!question) return null;
    const answers = said.filter(isAnswer);
    if (String(question.body).includes("<!-- drawing -->")) {
      const pull = pulls.find((p) => p.number === item.number);
      // The newest commit comes from the pull request's own list (Pull requests read); if that
      // cannot be read, his yes must at least come after the question.
      const committed = pull ? await newestCommit(pull.number).catch(() => "") : "";
      const after = committed || String(question.created_at);
      return answers.some((a) => String(a.body).includes(DRAWING_YES) && String(a.created_at) > after) ? null : item;
    }
    const answered = answers.at(-1);
    return answered && String(answered.created_at) > String(question.created_at) ? null : item;
  }));
  const needs = waiting.filter(Boolean).sort((a, b) => String(b?.updated_at ?? "").localeCompare(String(a?.updated_at ?? "")));

  const buildPulls = pulls.filter((p) => String(p?.head?.ref ?? "").startsWith(BUILD_BRANCH));
  const labelled = (x) => (x?.labels ?? []).some((l) => (l?.name ?? l) === NEEDS_LABEL);
  const withPull = new Set(buildPulls.map((p) => branchIssue(p.head.ref)).filter(Boolean));
  const waitingPull = new Set(buildPulls.filter(labelled).map((p) => branchIssue(p.head.ref)).filter(Boolean));
  // An issue is busy while a run about it started in the last 30 minutes or is still going.
  const busy = new Set([...recent, ...active].filter((r) => r.status !== "completed" || Date.parse(r.created_at) >= t - QUIET_MS)
    .map(runIssue).filter(Boolean));
  const issues = toBuild.items ?? [];
  const stuckIssues = issues.filter((i) => !busy.has(String(i.number)) && !waitingPull.has(String(i.number)));
  const latestLand = new Map();
  for (const r of lands) {
    const b = landBranch(r);
    if (b && (!latestLand.has(b) || String(r.created_at) > String(latestLand.get(b).created_at))) latestLand.set(b, r);
  }
  const stuckPulls = buildPulls.filter((p) => !labelled(p) && FAILED.has(latestLand.get(p.head.ref)?.conclusion));
  const stuck = [...stuckIssues, ...stuckPulls].sort((a, b) => String(a.created_at ?? "").localeCompare(String(b.created_at ?? "")));

  const queues = Object.fromEntries(RUNNERS.map((k) => [k, { running: 0, queued: 0, oldestMs: null }]));
  let late = null;
  for (const j of jobs) {
    const k = runnerOf((j.labels ?? []).map(String));
    if (k && j.status === "in_progress") queues[k].running += 1;
    if (!k || !WAITING.has(j.status)) continue;
    const wait = t - Date.parse(j.created_at);
    const q = queues[k];
    q.queued += 1;
    if (Number.isFinite(wait) && (q.oldestMs == null || wait > q.oldestMs)) q.oldestMs = wait;
    if (k === "machine" && wait > LATE_MS && !(late && late.waitMs >= wait)) late = { name: String(j.name ?? ""), run: j.run, waitMs: wait };
  }

  const oldestPull = Math.min(...pulls.map((p) => Date.parse(p?.created_at)).filter(Number.isFinite));
  const sweepAt = sweeps[0]?.created_at ?? null;
  const limit = (re, text) => (re.exec(text) ? Number(re.exec(text)[1]) : null);
  return {
    needsMe: needs.length,
    needsMeItems: needs.slice(0, NEEDS_SHOWN).map((i) => ({ number: i.number, title: String(i.title ?? "") })),
    held: held.total_count,
    openIssues: openIssues.total_count,
    oldestPullMs: Number.isFinite(oldestPull) ? t - oldestPull : null,
    sweepAt,
    sweepLate: pulls.length > 0 && !(Date.parse(sweepAt) > t - SWEEP_LATE_MS),
    buildsFixes: active.filter((r) => /\/(build|land)\.yml$/.test(String(r?.path ?? ""))).length,
    limits: { starts: limit(STARTS_LIMIT, sweepFile), machine: limit(MACHINE_LIMIT, drawingFile) },
    stuck: stuck.length,
    stuckReason: stuck.length ? String(stuck[0].title ?? "") || null : null,
    new: fresh.total_count,
    building: issues.filter((i) => !withPull.has(String(i.number))).length,
    inReview: buildPulls.length,
    queues,
    late,
  };
}

// --- Changes to the factory's own workflows ----------------------------------------------------
// A merged pull request that changes any file under .github/workflows/ or .github/factory/, or
// changes only files under .github/, is the factory being worked on, not work through it (Chris,
// 5 December 2026): it is left out of the merges, and an issue it closed is left out of the lead
// time. What each pull request changed, and which pull request closed each
// issue, never changes once merged and closed, so each is asked once and kept in a file.
const FACTORY_DIRS = [".github/workflows/", ".github/factory/"];
const GITHUB_DIR = ".github/";
// An issue's closing pull request: one in this repository, merged within 10 minutes of the
// close, the nearest if there are several. An issue with none (closed by hand) stays in.
const CLOSE_WITHIN_MS = 10 * 60_000;

// {touchesWorkflows(number, before), excludedIssue(issue, before)}: `before` runs before each
// request GitHub is sent, for the history's pacing. Answers already known, or being asked, are not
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
    const names = files.flatMap((f) => [f?.filename, f?.previous_filename]).filter((n) => n != null).map(String);
    return names.some((n) => FACTORY_DIRS.some((d) => n.startsWith(d))) || (names.length > 0 && names.every((n) => n.startsWith(GITHUB_DIR)));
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

// --- The flow: lead time and merges, over the week, the month and all time ------------------

const H = 60 * 60_000;
const DAY_MS = 24 * H;
const WEEK_DAYS = 7;
const MONTH_DAYS = 30;
const PER_PAGE = 100;
const MOST = 1000; // GitHub's search gives no more than this

// The last 7 x 24 hours. GitHub's date qualifiers are UTC dates, so `since` is the UTC date of
// the week's start, and the items are then filtered exactly by their timestamps.
export function flowWindow(now) {
  const week = now.getTime() - WEEK_DAYS * DAY_MS;
  return { week, since: utcDate(week) };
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

export const median = (xs) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
};

// A read of the flow, {at, from, merges, closes}: when it was made and what it covers; when each
// pull request merged; and when each issue was closed as completed ({at, took}), took being its
// time from opened to closed.
export const mergedAt = (p) => Date.parse(p?.pull_request?.merged_at ?? p?.closed_at);
export const flowRead = (at, from, merged, closed) => ({
  at, from,
  merges: merged.map(mergedAt),
  closes: closed.map((i) => ({ at: Date.parse(i.closed_at), took: Date.parse(i.closed_at) - Date.parse(i?.created_at) })),
});

// The last 7 days, the factory's own workflow changes and the issues they closed left out.
export async function fetchFlow(baseUrl, token, now, fetchImpl = fetch, lookups = workflowLookups({ baseUrl, token, fetchImpl })) {
  const base = baseUrl.replace(/\/+$/, "");
  const w = flowWindow(now);
  const [closed, merged] = await Promise.all([
    searchAll(base, token, fetchImpl, `is:issue is:closed reason:completed closed:>=${w.since}`),
    searchAll(base, token, fetchImpl, `is:pr is:merged merged:>=${w.since}`),
  ]);
  const t = now.getTime();
  const inWeek = (at) => at >= w.week && at <= t;
  const closes = await keep(closed.filter((i) => inWeek(Date.parse(i?.closed_at))), (i) => lookups.excludedIssue(i));
  const merges = await keep(merged.filter((p) => inWeek(mergedAt(p))), (p) => lookups.touchesWorkflows(p.number));
  return flowRead(t, w.week, merges, closes);
}

// {week, month, allTime}, each {leadTimeMs, merged, days}, from the last read of the week and the
// last read of the history: the median lead time (null when no issue closed), the merges, and the
// days they cover (no more than since the first merge, and at least 1). What is older than the
// week comes from the history, so the day-old history never misses what has merged since. The month
// and all time are null until there is a history that reaches the week.
export function flowFigures(recent, history) {
  if (!recent) return null;
  const whole = history != null && history.at >= recent.from;
  const join = (k, at) => [...(whole ? history[k].filter((x) => at(x) < recent.from) : []), ...recent[k]];
  const merges = join("merges", (x) => x);
  const closes = join("closes", (x) => x.at);
  const age = merges.length ? Math.max(1, (recent.at - merges.reduce((a, b) => Math.min(a, b))) / DAY_MS) : null;
  const windowOf = (days) => {
    const from = recent.at - days * DAY_MS;
    return {
      leadTimeMs: median(closes.filter((c) => c.at >= from && Number.isFinite(c.took)).map((c) => c.took)),
      merged: merges.filter((at) => at >= from).length,
      days: age == null ? null : Math.min(days, age),
    };
  };
  return { week: windowOf(WEEK_DAYS), month: whole ? windowOf(MONTH_DAYS) : null, allTime: whole ? windowOf(Infinity) : null };
}

// --- The history ---------------------------------------------------------------------------
// Everything since the repositories were created, read once a day. The merges and the closes are
// each read in chunks of 28 UTC days, a chunk with more than GitHub's 1000 results split in two,
// with a pause before every request after the first (the files and timelines asked about
// included), so a day's read stays well inside the 30 searches a minute the queues share.
// lookups: null counts the factory's own workflow changes too (the AWML factories).
const CHUNK_DAYS = 28;
export const HISTORY_PAUSE_MS = 4000;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export async function fetchHistory(baseUrl, token, now, {
  fetchImpl = fetch, pause = sleep, pauseMs = HISTORY_PAUSE_MS, repos = [REPO],
  lookups = workflowLookups({ baseUrl, token, fetchImpl }),
} = {}) {
  const base = baseUrl.replace(/\/+$/, "");
  const where = repos.map((r) => `repo:${r}`).join(" ");
  const t = now.getTime();
  let asked = 0;
  const before = async () => { if (asked++ > 0) await pause(pauseMs); };
  let from = t;
  for (const repo of repos) {
    await before();
    const created = Date.parse((await getJson(`${base}/repos/${repo}`, "repository", token, fetchImpl))?.created_at);
    if (!Number.isFinite(created)) throw new Error("GitHub repository has no creation date");
    from = Math.min(from, created);
  }
  const get = async (query, page) => {
    await before();
    const url = `${base}/search/issues?q=${encodeURIComponent(`${query} ${where}`)}&per_page=${PER_PAGE}&page=${page}`;
    const body = await getJson(url, "search", token, fetchImpl);
    if (!Number.isInteger(body?.total_count) || !Array.isArray(body.items)) throw new Error("GitHub search has no items");
    return body;
  };
  // Every item `query(start, end)` finds, chunk by chunk.
  const readAll = async (query) => {
    const found = [];
    const readChunk = async (startMs, endMs) => {
      const items = [];
      for (let page = 1; ; page++) {
        const body = await get(query(utcDate(startMs), utcDate(endMs)), page);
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
    const last = Date.parse(utcDate(t));
    for (let start = Date.parse(utcDate(from)); start <= last; start += CHUNK_DAYS * DAY_MS) {
      await readChunk(start, Math.min(last, start + (CHUNK_DAYS - 1) * DAY_MS));
    }
    return found;
  };
  const merged = (await readAll((a, b) => `is:pr is:merged merged:${a}..${b}`)).filter((p) => mergedAt(p) <= t);
  const merges = lookups ? await keep(merged, (p) => lookups.touchesWorkflows(p.number, before)) : merged;
  const closed = (await readAll((a, b) => `is:issue is:closed reason:completed closed:${a}..${b}`)).filter((i) => Date.parse(i?.closed_at) <= t);
  const closes = lookups ? await keep(closed, (i) => lookups.excludedIssue(i, before)) : closed;
  return flowRead(t, from, merges, closes);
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

// The week's lead time against the month's: "faster" when shorter, "slower" when longer, null when
// they are the same or either is missing (no issue closed in that window).
export function leadTimeTrend(weekMs, monthMs) {
  if (!Number.isFinite(weekMs) || !Number.isFinite(monthMs) || weekMs === monthMs) return null;
  return weekMs < monthMs ? "faster" : "slower";
}

// The week's merges are behind when fewer a day than the month's, each {merged, days}.
export function mergedBehind(week, month) {
  if (!(week?.days > 0) || !(month?.days > 0)) return false;
  return week.merged / week.days < month.merged / month.days;
}

// --- The control limits ---------------------------------------------------------------------
// Shewhart's rule, as Deming taught it: a figure is out of the ordinary when it is above its
// mean plus three standard deviations. One sample of the figures an hour, kept 14 days, gives
// each its limit once it has a day of samples.

// The figures sampled: the three stages and the 7-day lead time (ms).
export const FIGURES = [...STAGES, "leadTime"];
const SAMPLE_MS = H;
const WINDOW_MS = 14 * 24 * SAMPLE_MS;
const MIN_SAMPLES = 24;
// Samples carry the version of the figures' meaning. An older file keeps only the figures whose
// meaning is unchanged, rather than give a wrong limit: before the factory's rebuild of 5 December
// 2026 (no version), in review and the lead time; older still (readyToBuild), in review.
const VERSION = 2;
const CARRIED_OVER = (s) => (s.v === VERSION ? FIGURES : "readyToBuild" in s ? ["inReview"] : ["inReview", "leadTime"]);

// One sample of the figures an hour, kept for 14 days.
export function recordFactorySample(history, t, figures) {
  const last = history[history.length - 1];
  if (last && t - last.t < SAMPLE_MS) return history;
  const sample = { t, v: VERSION, ...Object.fromEntries(FIGURES.map((k) => [k, figures[k] ?? null])) };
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
    const sample = { t: s.t, v: VERSION };
    for (const k of CARRIED_OVER(s)) {
      if (s[k] === null || Number.isFinite(s[k])) sample[k] = s[k];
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

// --- A factory's row in the screen's table ------------------------------------------------
// One factory's figures as the screen shows them, by name, so See It Done's and the AWML
// factories' sit side by side: the merges and the lead time of the week, the month and all time
// (the week's merges behind when fewer a day than the month's, its lead time with its trend against
// the month's), and the jobs running (out of the runners' limit, where there is one) and queued,
// late when one has waited past 10 minutes.
// flow: {week, month, allTime} as flowFigures gives them, or null before the first read. workers:
// {running, queued, oldestMs} or null.
const QUEUE_LATE_MS = 10 * 60_000;
export function factoryRow(name, { flow = null, workers = null, limit = null, stale = false } = {}) {
  const queued = workers?.queued ?? 0;
  const shown = (w) => ({ merged: w?.merged ?? null, lead: leadTimeText(w?.leadTimeMs) });
  return {
    name, stale,
    week: shown(flow?.week), month: shown(flow?.month), allTime: shown(flow?.allTime),
    behind: mergedBehind(flow?.week, flow?.month),
    trend: leadTimeTrend(flow?.week?.leadTimeMs, flow?.month?.leadTimeMs),
    running: workers ? workers.running ?? 0 : null,
    limit: Number.isFinite(limit) ? limit : null,
    queued,
    late: queued > 0 && workers.oldestMs > QUEUE_LATE_MS,
  };
}
