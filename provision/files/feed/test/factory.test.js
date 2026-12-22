// The See It Done build factory, read straight from GitHub: the exact searches and headers
// sent, the counts read, the build/ branch filter on open pull requests, the stuck issue's
// title, the flow table's lead time and merges (UTC fetches, pages, the week, the month and all time), the control
// limits, the history migration and the queue warning line.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  fetchFactory, fetchFlow, fetchHistory, flowFigures, workflowLookups, flowWindow, leadTimeText, leadTimeTrend, mergedBehind, recordFactorySample, migrateFactoryHistory,
  factoryLimits, factoryOver, factoryWarning, FIGURES, STAGES, RUNNERS,
} from "../lib/factory.js";
import { factoryFixture, flowFixture } from "../lib/fixture.js";
import { startFakeGithub, LIVE_COUNTS, Q, pull, run, job, comment, found, closedIssue, mergedPull, mentionedBy } from "./fake-github.js";

const TOKEN = "github-test-token";
const H = 60 * 60_000;
const DAY = 24 * H;
// The week's figures from a read of the flow, as the screen has them.
const weekOf = (read) => { const { leadTimeMs, merged } = flowFigures(read, null).week; return { leadTimeMs, merged }; };

const sentHeaders = (r) => {
  assert.equal(r.headers.accept, "application/vnd.github+json");
  assert.equal(r.headers["x-github-api-version"], "2022-11-28");
  assert.equal(r.headers["user-agent"], "factory-floor");
  assert.equal(r.headers.authorization, `Bearer ${TOKEN}`);
};

const NOW = new Date("2026-12-05T10:00:00Z");
const MIN = 60_000;
const MACHINE = ["machine/cpu=8/tenancy=spot"];
const MAC = ["self-hosted", "macOS"];
const VPS = ["self-hosted", "Linux", "vps-build"];

test("fetchFactory sends the four searches, the pull requests, what is labelled needs-chris, the runs, the jobs of active runs, the last sweep and the factory's limits, with GitHub's headers and the token", async () => {
  const active = run(NOW, 5, { status: "in_progress" });
  const gh = await startFakeGithub({ counts: LIVE_COUNTS, pulls: [pull("build/issue-3-part-1")], runs: [active], jobs: { [active.id]: [] } });
  try {
    await fetchFactory(gh.url, TOKEN, fetch, NOW);
    const searches = gh.requests.filter((r) => r.path === "/search/issues");
    assert.deepEqual(searches.map((r) => r.params.q).sort(), Object.values(Q).sort());
    assert.ok(!searches.some((r) => /assignee|review-requested|mentions|label:stuck|label:working/.test(r.params.q)), "no review requests, assignees, mentions or old labels");
    for (const r of searches) {
      const build = r.params.q === Q.build;
      assert.deepEqual(r.params, { q: r.params.q, per_page: build ? "100" : "1", ...(build ? { sort: "created", order: "asc" } : {}) }, r.params.q);
    }
    const at = (p) => gh.requests.filter((r) => r.path === p).map((r) => r.params);
    assert.deepEqual(at("/repos/chrismdp/seeitdone/pulls"), [{ state: "open", per_page: "100" }]);
    assert.deepEqual(at("/repos/chrismdp/seeitdone/actions/runs").sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))), [
      { per_page: "100", created: ">=2026-12-05T09:30:00Z" },
      { per_page: "100", status: "in_progress" },
      { per_page: "100", status: "queued" },
    ]);
    assert.deepEqual(at("/repos/chrismdp/seeitdone/actions/workflows/land.yml/runs"), [{ per_page: "100" }]);
    assert.deepEqual(at(`/repos/chrismdp/seeitdone/actions/runs/${active.id}/jobs`), [{ per_page: "100" }]);
    assert.deepEqual(at("/repos/chrismdp/seeitdone/issues"), [{ state: "open", labels: "needs-chris", per_page: "100" }]);
    assert.deepEqual(at("/repos/chrismdp/seeitdone/actions/workflows/sweep.yml/runs"), [{ per_page: "1" }]);
    assert.equal(at("/repos/chrismdp/seeitdone/contents/.github/factory/sweep.sh").length, 1);
    assert.equal(at("/repos/chrismdp/seeitdone/contents/.github/factory/factory.awml.yaml").length, 1);
    assert.equal(gh.requests.length, 14, "nothing else is asked");
    gh.requests.forEach(sentHeaders);
  } finally {
    await gh.close();
  }
});

test("fetchFactory: new is open issues without build, later or needs-chris; building is those labelled build with no pull request open; in review is every open build/ pull request, drafts included", async () => {
  const gh = await startFakeGithub({
    counts: { ...LIVE_COUNTS, [Q.new]: 4, [Q.build]: 3 },
    pulls: [pull("build/issue-2-part-1"), pull("build/issue-9-part-2", { draft: true }), pull("build/issue-12"), pull("fix-readme"), pull("chris/build/x"), pull("builder")],
  });
  try {
    const f = await fetchFactory(gh.url, TOKEN, fetch, NOW);
    assert.equal(f.new, 4);
    assert.equal(f.building, 2, "issues 1 and 3: issue 2 has its pull request open");
    assert.equal(f.inReview, 3);
  } finally {
    await gh.close();
  }
});

test("fetchFactory: an issue labelled build is stuck with no run about it in 30 minutes, none still going, and no pull request waiting on Chris", async () => {
  const issue = (number, title, day) => ({ number, title, created_at: `2026-11-${day}T09:00:00Z`, labels: [] });
  const gh = await startFakeGithub({
    counts: { ...LIVE_COUNTS, [Q.build]: 7 },
    found: { [Q.build]: [
      issue(1, "Quiet for an hour", 10), issue(2, "Its build started 20 minutes ago", 11), issue(3, "CI on its branch 10 minutes ago", 12),
      issue(4, "Its build has run two hours and goes on", 13), issue(5, "Its land ran 25 minutes ago", 14),
      issue(6, "Its pull request waits on Chris", 15), issue(7, "Last run 40 minutes ago", "09"),
    ] },
    pulls: [pull("build/issue-6-part-1", { labels: [{ name: "needs-chris" }] })],
    runs: [
      run(NOW, 20, { display_title: "Build of issue 2" }),
      run(NOW, 10, { display_title: "Some pull request title", head_branch: "build/issue-3-part-1", status: "in_progress" }),
      run(NOW, 120, { display_title: "Build of issue 4", status: "in_progress" }),
      run(NOW, 25, { display_title: "Land or fix build/issue-5-part-2" }),
      run(NOW, 40, { display_title: "Build of issue 7", conclusion: "failure" }),
      run(NOW, 5, { display_title: "Build of issue 10" }),
    ],
    jobs: {},
  });
  try {
    const f = await fetchFactory(gh.url, TOKEN, fetch, NOW);
    assert.equal(f.stuck, 2, "issues 1 and 7");
    assert.equal(f.stuckReason, "Last run 40 minutes ago", "the oldest first");
  } finally {
    await gh.close();
  }
});

test("fetchFactory: a pull request is stuck when its latest land.yml run failed, not when a newer one ran or it waits on Chris", async () => {
  const land = (branch, minutes, conclusion) => run(NOW, minutes, { display_title: `Land or fix ${branch}`, conclusion });
  const gh = await startFakeGithub({
    counts: { ...LIVE_COUNTS, [Q.build]: 0 },
    pulls: [
      pull("build/issue-1-part-1", { title: "Failed and left", created_at: "2026-11-02T00:00:00Z" }),
      pull("build/issue-2-part-1", { title: "Failed, then landed again" }),
      pull("build/issue-3-part-1", { title: "Failed and asked Chris", labels: [{ name: "needs-chris" }] }),
      pull("build/issue-4-part-1", { title: "Timed out", created_at: "2026-11-01T00:00:00Z" }),
      pull("build/issue-5-part-1", { title: "Never landed" }),
    ],
    lands: [
      land("build/issue-2-part-1", 10, "success"), land("build/issue-1-part-1", 60, "failure"),
      land("build/issue-2-part-1", 90, "failure"), land("build/issue-3-part-1", 90, "failure"),
      { ...land("build/issue-4-part-1", 300, "timed_out"), head_branch: "main" },
    ],
  });
  try {
    const f = await fetchFactory(gh.url, TOKEN, fetch, NOW);
    assert.equal(f.stuck, 2, "pull requests 1 and 4");
    assert.equal(f.stuckReason, "Timed out", "named by its run, though dispatched from main; the oldest first");
  } finally {
    await gh.close();
  }
});

test("fetchFactory: nothing stuck, no stuck reason", async () => {
  const gh = await startFakeGithub({ counts: { ...LIVE_COUNTS, [Q.build]: 0 }, pulls: [] });
  try {
    const f = await fetchFactory(gh.url, TOKEN, fetch, NOW);
    assert.equal(f.inReview, 0);
    assert.equal(f.stuck, 0);
    assert.equal(f.stuckReason, null);
  } finally {
    await gh.close();
  }
});

test("fetchFactory: the jobs running and waiting on machine.dev, the Mac and the VPS, the oldest wait each, and a machine.dev job queued over 10 minutes", async () => {
  const a = run(NOW, 30, { status: "in_progress", display_title: "Add a dark mode" });
  const b = run(NOW, 12, { status: "queued", display_title: "Deploy" });
  const gh = await startFakeGithub({
    counts: { ...LIVE_COUNTS, [Q.build]: 0 },
    runs: [a, b],
    jobs: {
      [a.id]: [
        job(NOW, 11, MACHINE, { name: "web" }), job(NOW, 3, MACHINE), job(NOW, 30, MACHINE, { status: "in_progress" }),
        job(NOW, 8, MAC, { name: "ios" }), job(NOW, 20, VPS, { status: "completed" }), job(NOW, 40, ["ubuntu-latest"]),
      ],
      [b.id]: [job(NOW, 12, ["machine/cpu=2/tenancy=spot"], { name: "test" }), job(NOW, 2, VPS, { status: "pending" })],
    },
  });
  try {
    const f = await fetchFactory(gh.url, TOKEN, fetch, NOW);
    assert.deepEqual(f.queues, {
      machine: { running: 1, queued: 3, oldestMs: 12 * MIN },
      mac: { running: 0, queued: 1, oldestMs: 8 * MIN },
      vps: { running: 0, queued: 1, oldestMs: 2 * MIN },
    });
    assert.deepEqual(f.late, { name: "test", run: "Deploy", waitMs: 12 * MIN }, "the longest waiting machine.dev job");
  } finally {
    await gh.close();
  }
});

test("fetchFactory: nothing late while machine.dev's jobs have waited 10 minutes or less; a slow Mac is never late", async () => {
  const a = run(NOW, 30, { status: "in_progress" });
  const gh = await startFakeGithub({ counts: { ...LIVE_COUNTS, [Q.build]: 0 }, runs: [a], jobs: { [a.id]: [job(NOW, 10, MACHINE), job(NOW, 40, MAC)] } });
  try {
    const f = await fetchFactory(gh.url, TOKEN, fetch, NOW);
    assert.equal(f.late, null);
    assert.deepEqual(f.queues.vps, { running: 0, queued: 0, oldestMs: null });
  } finally {
    await gh.close();
  }
});

test("fetchFactory: Chris is needed where the newest factory question is newer than his newest answer, a drawing until his yes follows the newest commit", async () => {
  const q = (at, mark = "") => comment("github-actions[bot]", `<!-- factory-question -->${mark}\nA question`, at);
  const item = (number, updated) => ({ number, title: `Item ${number}`, updated_at: `2026-12-05T0${updated}:00:00Z` });
  const gh = await startFakeGithub({
    counts: { ...LIVE_COUNTS, [Q.build]: 0 },
    asked: [item(1, 1), item(2, 2), item(3, 3), item(4, 4), item(5, 5), item(6, 6), item(7, 7), item(8, 8)],
    pulls: [pull("build/issue-6", { number: 6, head: { ref: "build/issue-6", sha: "aaa" } }), pull("build/issue-7", { number: 7, head: { ref: "build/issue-7", sha: "bbb" } })],
    commits: { aaa: "2026-12-05T08:00:00Z", bbb: "2026-12-05T09:30:00Z" },
    comments: {
      1: [q("2026-12-05T08:00:00Z")], // asked, never answered: needs him
      2: [q("2026-12-05T08:00:00Z"), comment("chrismdp", "Do it", "2026-12-05T08:10:00Z")], // he answered on GitHub
      3: [q("2026-12-05T08:00:00Z"), comment("chrismdp-factory[bot]", "<!-- chris-answer -->\nChris answered: yes", "2026-12-05T08:10:00Z")], // the app passed his answer on
      4: [comment("chrismdp", "Old answer", "2026-12-05T07:00:00Z"), q("2026-12-05T08:00:00Z")], // asked again since: needs him
      5: [q("2026-12-05T08:00:00Z"), comment("someone", "<!-- chris-answer -->\nyes", "2026-12-05T08:10:00Z"), comment("someone", "<!-- factory-question -->", "2026-12-05T08:20:00Z")], // others count for nothing: still needs him
      6: [q("2026-12-05T07:00:00Z", "<!-- drawing -->"), comment("chrismdp-factory[bot]", "<!-- chris-answer -->\nChris answered in See It Done: Yes, the drawing is right.", "2026-12-05T08:30:00Z")], // yes after the newest commit
      7: [q("2026-12-05T07:00:00Z", "<!-- drawing -->"), comment("chrismdp-factory[bot]", "<!-- chris-answer -->\nChris answered in See It Done: Yes, the drawing is right.", "2026-12-05T08:30:00Z")], // a commit since the yes: needs him
      8: [comment("chrismdp", "Labelled, never asked", "2026-12-05T08:00:00Z")], // no question: not counted
    },
  });
  try {
    const f = await fetchFactory(gh.url, TOKEN, fetch, NOW);
    assert.equal(f.needsMe, 4, "1, 4, 5 and 7");
    assert.deepEqual(f.needsMeItems.map((i) => i.number), [7, 5, 4], "the latest updated first, three at most");
    gh.failCommitsWith = 403;
    const noCommits = await fetchFactory(gh.url, TOKEN, fetch, NOW);
    assert.equal(noCommits.needsMe, 3, "commits that cannot be read: his yes after the question answers a drawing, and nothing else fails");
  } finally {
    await gh.close();
  }
});

test("fetchFactory: what is held behind another issue, the open issues, the oldest open pull request's age, the last sweep, the builds and fixes running and the factory's limits", async () => {
  const build = run(NOW, 5, { status: "in_progress", path: ".github/workflows/build.yml" });
  const land = run(NOW, 3, { status: "queued", path: ".github/workflows/land.yml" });
  const ci = run(NOW, 3, { status: "in_progress", path: ".github/workflows/ci.yml" });
  const at = (minutes) => new Date(NOW.getTime() - minutes * MIN).toISOString();
  const gh = await startFakeGithub({
    counts: { ...LIVE_COUNTS, [Q.build]: 0, [Q.held]: 2, [Q.open]: 14 },
    pulls: [pull("build/issue-1", { created_at: at(90) }), pull("chris/tidy", { created_at: at(30) })],
    runs: [build, land, ci], jobs: {},
    sweeps: [{ created_at: at(21), status: "completed" }],
    factoryFiles: { ".github/factory/sweep.sh": "MAX_STARTS=${MAX_STARTS:-6}\n", ".github/factory/factory.awml.yaml": "At most 6 builds or fixes at once: machine.dev runs 10 jobs" },
  });
  try {
    const f = await fetchFactory(gh.url, TOKEN, fetch, NOW);
    assert.deepEqual([f.held, f.openIssues, f.oldestPullMs, f.sweepAt, f.sweepLate, f.buildsFixes, f.limits],
      [2, 14, 90 * MIN, at(21), true, 2, { starts: 6, machine: 10 }]);
    gh.sweeps = [{ created_at: at(19), status: "completed" }];
    assert.equal((await fetchFactory(gh.url, TOKEN, fetch, NOW)).sweepLate, false, "a sweep in the last 20 minutes");
    gh.sweeps = [];
    gh.pulls = [];
    gh.factoryFiles = {};
    const quiet = await fetchFactory(gh.url, TOKEN, fetch, NOW);
    assert.deepEqual([quiet.sweepLate, quiet.oldestPullMs, quiet.limits], [false, null, { starts: null, machine: null }], "no pull request open: never late");
    gh.failFilesWith = 403;
    const noContents = await fetchFactory(gh.url, TOKEN, fetch, NOW);
    assert.deepEqual([noContents.limits, noContents.held], [{ starts: null, machine: null }, 2], "a token that cannot read files loses only the limits");
  } finally {
    await gh.close();
  }
});

test("fetchFactory fails on an HTTP error or a rate limit, naming the status and never the token", async () => {
  const gh = await startFakeGithub({ counts: LIVE_COUNTS });
  try {
    for (const status of [401, 403, 429, 500]) {
      gh.failWith = status;
      await assert.rejects(fetchFactory(gh.url, TOKEN, fetch, NOW), (err) => {
        assert.match(err.message, new RegExp(`HTTP ${status}`));
        assert.ok(!err.message.includes(TOKEN));
        return true;
      });
    }
  } finally {
    await gh.close();
  }
});

test("fetchFactory fails when GitHub cannot be reached or answers without a count or a list", async () => {
  await assert.rejects(fetchFactory("http://127.0.0.1:9", TOKEN), /GitHub/);
  const answer = (body) => async (url) => ({ ok: true, status: 200, json: async () => body(String(url)) });
  const other = (url) => (url.includes("/pulls") || url.includes("seeitdone/issues?") ? [] : url.includes("/contents/") ? {} : null);
  const noCount = answer((url) => other(url) ?? (url.includes("/actions/") ? { workflow_runs: [] } : { items: [] }));
  await assert.rejects(fetchFactory("https://api.github.test", TOKEN, noCount), /no total_count/);
  const noRuns = answer((url) => other(url) ?? (url.includes("/actions/") ? {} : { total_count: 0, items: [] }));
  await assert.rejects(fetchFactory("https://api.github.test", TOKEN, noRuns), /workflow runs has no list/);
});

test("the sample factory has every stage, something stuck with a reason, and the runners", () => {
  const f = factoryFixture();
  for (const k of [...STAGES, "stuck"]) assert.ok(Number.isInteger(f[k]), k);
  assert.ok(f.stuck > 0);
  assert.equal(typeof f.stuckReason, "string");
  for (const k of RUNNERS) assert.ok(Number.isInteger(f.queues[k].queued) && Number.isInteger(f.queues[k].running), k);
});

// --- The flow table: lead time and merges, the week, the month and all time ---------------

test("flowWindow: the last 7 x 24 hours, fetched from the UTC date of the week's start", () => {
  const w = flowWindow(new Date("2026-12-01T12:00:00Z"));
  assert.equal(new Date(w.week).toISOString(), "2026-11-24T12:00:00.000Z");
  assert.equal(w.since, "2026-11-24");
});

test("fetchFlow asks for issues closed as completed and pull requests merged since the week's UTC date, 100 a page", async () => {
  const now = new Date("2026-12-01T12:00:00Z");
  const gh = await startFakeGithub();
  try {
    assert.deepEqual(weekOf(await fetchFlow(gh.url, TOKEN, now)), { leadTimeMs: null, merged: 0 });
    const qs = gh.requests.map((r) => r.params);
    assert.deepEqual(qs.sort((a, b) => a.q.localeCompare(b.q)), [
      { q: "is:issue is:closed reason:completed closed:>=2026-11-24 repo:chrismdp/seeitdone", per_page: "100", page: "1" },
      { q: "is:pr is:merged merged:>=2026-11-24 repo:chrismdp/seeitdone", per_page: "100", page: "1" },
    ]);
    gh.requests.forEach(sentHeaders);
  } finally {
    await gh.close();
  }
});

test("fetchFlow: the median lead time and the merges in the last 7 days, filtered exactly by timestamp", async () => {
  const now = new Date("2026-12-01T12:00:00Z");
  const gh = await startFakeGithub({
    closed: [
      closedIssue("2026-12-01T09:00:00Z", 2),
      closedIssue("2026-12-01T00:30:00Z", 6),
      closedIssue("2026-11-30T13:00:00Z", 30),
      closedIssue("2026-11-30T11:00:00Z", 70),
      closedIssue("2026-11-24T13:00:00Z", 100), // inside the 7 days by an hour
      closedIssue("2026-11-24T11:00:00Z", 500), // fetched (same UTC date), but outside the 7 days
    ],
    merged: [
      mergedPull("2026-12-01T10:00:00Z"),
      mergedPull("2026-11-30T13:00:00Z"),
      mergedPull("2026-11-30T11:00:00Z"),
      mergedPull("2026-11-24T08:00:00Z"), // fetched, but outside the 7 days
    ],
  });
  try {
    // The median of 2, 6, 30, 70 and 100 h.
    assert.deepEqual(weekOf(await fetchFlow(gh.url, TOKEN, now)), { leadTimeMs: 30 * H, merged: 3 });
  } finally {
    await gh.close();
  }
});

test("fetchFlow reads every page of a long list", async () => {
  const now = new Date("2026-12-01T12:00:00Z");
  // 230 issues closed today, opened 1 to 230 minutes before: the median is 115.5 minutes.
  const closed = Array.from({ length: 230 }, (_, i) => closedIssue("2026-12-01T10:00:00Z", (i + 1) / 60));
  const merged = Array.from({ length: 101 }, () => mergedPull("2026-12-01T10:00:00Z"));
  const gh = await startFakeGithub({ closed, merged });
  try {
    const flow = weekOf(await fetchFlow(gh.url, TOKEN, now));
    assert.equal(flow.leadTimeMs, 115.5 * 60_000);
    assert.equal(flow.merged, 101);
    const pages = (word) => gh.requests.filter((r) => r.params.q?.includes(word)).map((r) => r.params.page);
    assert.deepEqual(pages("is:closed"), ["1", "2", "3"]);
    assert.deepEqual(pages("is:merged"), ["1", "2"]);
  } finally {
    await gh.close();
  }
});

test("fetchFlow counts a merged pull request by its closing time when the merge time is missing", async () => {
  const now = new Date("2026-12-01T12:00:00Z");
  const gh = await startFakeGithub({ merged: [{ number: 1, closed_at: "2026-12-01T10:00:00Z", pull_request: {} }] });
  try {
    assert.equal(weekOf(await fetchFlow(gh.url, TOKEN, now)).merged, 1);
  } finally {
    await gh.close();
  }
});

test("fetchFlow fails on an HTTP error, naming the status and never the token", async () => {
  const gh = await startFakeGithub();
  gh.failWith = 403;
  try {
    await assert.rejects(fetchFlow(gh.url, TOKEN, new Date()), (err) => {
      assert.match(err.message, /HTTP 403/);
      assert.ok(!err.message.includes(TOKEN));
      return true;
    });
  } finally {
    await gh.close();
  }
});

// --- Pull requests that change the factory's own workflows: left out of the flow ---------------

const tempFile = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), "workflow-prs-")), "workflow-prs.json");
const lookupsOf = (gh) => gh.requests.filter((r) => /\/(files|timeline)$/.test(r.path)).map((r) => r.path);

test("fetchFlow leaves out pull requests that change .github/workflows/ or .github/factory/ or only .github/, and issues they closed; an issue with no closing pull request stays in", async () => {
  const now = new Date("2026-12-01T12:00:00Z");
  const gh = await startFakeGithub({
    closed: [
      closedIssue("2026-12-01T09:00:02Z", 2, 10), // closed by #20, an ordinary change
      closedIssue("2026-12-01T10:00:02Z", 40, 11), // closed by #21, a workflow change
      closedIssue("2026-12-01T11:00:00Z", 6, 12), // closed by hand
    ],
    merged: [mergedPull("2026-12-01T09:00:00Z", 20), mergedPull("2026-12-01T10:00:00Z", 21), mergedPull("2026-12-01T10:30:00Z", 22),
      mergedPull("2026-12-01T10:40:00Z", 23), mergedPull("2026-12-01T10:50:00Z", 24), mergedPull("2026-12-01T10:55:00Z", 25)],
    files: {
      20: ["app/page.tsx"], 21: ["app/x.ts", ".github/workflows/build.yml"], 22: [".github/workflows/fix.yml"],
      23: [".github/factory/sweep.sh"], 24: [".github/CODEOWNERS"], 25: ["app/y.ts", ".github/factory/factory.awml.yaml"],
    },
    timelines: { 10: [mentionedBy(20, "2026-12-01T09:00:00Z")], 11: [mentionedBy(21, "2026-12-01T10:00:00Z")] },
  });
  try {
    // The median of 2 and 6 h; #20 only.
    assert.deepEqual(weekOf(await fetchFlow(gh.url, TOKEN, now)), { leadTimeMs: 4 * H, merged: 1 });
    lookupsOf(gh).forEach((p, i) => sentHeaders(gh.requests.find((r) => r.path === p)));
  } finally {
    await gh.close();
  }
});

test("the closing pull request is the one in the repository merged nearest the close, within 10 minutes", async () => {
  const now = new Date("2026-12-01T12:00:00Z");
  const gh = await startFakeGithub({
    closed: [closedIssue("2026-12-01T10:00:00Z", 3, 10), closedIssue("2026-12-01T11:00:00Z", 5, 11)],
    files: { 30: [".github/workflows/a.yml"], 31: ["README.md"], 32: [".github/workflows/b.yml"] },
    timelines: {
      // #30 mentions it but merged a day before; #31 merged as it closed: #31 closed it.
      10: [mentionedBy(30, "2026-11-30T10:00:00Z"), mentionedBy(31, "2026-12-01T09:59:58Z"), { event: "labeled" }],
      // Only another repository's pull request merged then: no closing pull request here.
      11: [mentionedBy(32, "2026-12-01T10:59:59Z", "someone/else")],
    },
  });
  try {
    assert.equal(weekOf(await fetchFlow(gh.url, TOKEN, now)).leadTimeMs, 4 * H, "both stay in: the median of 3 and 5 h");
  } finally {
    await gh.close();
  }
});

test("a pull request's files are read page by page, 100 a page", async () => {
  const now = new Date("2026-12-01T12:00:00Z");
  const many = [...Array.from({ length: 150 }, (_, i) => `src/f${i}.ts`), ".github/workflows/late.yml"];
  const gh = await startFakeGithub({ merged: [mergedPull("2026-12-01T10:00:00Z", 40)], files: { 40: many } });
  try {
    assert.equal(weekOf(await fetchFlow(gh.url, TOKEN, now)).merged, 0);
    assert.deepEqual(gh.requests.filter((r) => r.path.endsWith("/files")).map((r) => [r.params.per_page, r.params.page]), [["100", "1"], ["100", "2"]]);
  } finally {
    await gh.close();
  }
});

test("what was learned about each pull request and issue is kept in a file, so only new ones are asked about, across restarts", async () => {
  const now = new Date("2026-12-01T12:00:00Z");
  const file = tempFile();
  const gh = await startFakeGithub({
    closed: [closedIssue("2026-12-01T09:00:02Z", 2, 10)],
    merged: [mergedPull("2026-12-01T09:00:00Z", 20), mergedPull("2026-12-01T10:00:00Z", 21)],
    files: { 21: [".github/workflows/build.yml"] },
    timelines: { 10: [mentionedBy(20, "2026-12-01T09:00:00Z")] },
  });
  try {
    const flow = weekOf(await fetchFlow(gh.url, TOKEN, now, fetch, workflowLookups({ baseUrl: gh.url, token: TOKEN, file })));
    assert.equal(flow.merged, 1);
    assert.equal(lookupsOf(gh).length, 3, "#20's files, #21's files and #10's timeline");
    // A new feed, the same file: nothing asked again; a new pull request is.
    gh.requests.length = 0;
    gh.merged.push(mergedPull("2026-12-01T11:00:00Z", 22));
    const again = weekOf(await fetchFlow(gh.url, TOKEN, now, fetch, workflowLookups({ baseUrl: gh.url, token: TOKEN, file })));
    assert.equal(again.merged, 2);
    assert.deepEqual(lookupsOf(gh), ["/repos/chrismdp/seeitdone/pulls/22/files"]);
    assert.ok(!fs.readFileSync(file, "utf8").includes(TOKEN));
  } finally {
    await gh.close();
  }
});

test("a broken or missing lookups file is a fresh start", async () => {
  const file = tempFile();
  fs.writeFileSync(file, "{not json");
  const gh = await startFakeGithub({ merged: [mergedPull("2026-12-01T10:00:00Z", 20)] });
  try {
    const flow = weekOf(await fetchFlow(gh.url, TOKEN, new Date("2026-12-01T12:00:00Z"), fetch, workflowLookups({ baseUrl: gh.url, token: TOKEN, file })));
    assert.equal(flow.merged, 1);
    assert.equal(lookupsOf(gh).length, 1);
  } finally {
    await gh.close();
  }
});

test("fetchFlow fails when a pull request's files cannot be read, naming the status", async () => {
  const gh = await startFakeGithub({ merged: [mergedPull("2026-12-01T10:00:00Z", 20)] });
  gh.failLookupsWith = 502;
  try {
    await assert.rejects(fetchFlow(gh.url, TOKEN, new Date("2026-12-01T12:00:00Z")), /HTTP 502/);
  } finally {
    await gh.close();
  }
});

// --- The month and all time: the history, read once a day in chunks under GitHub's 1000 results ---

const noPause = { pause: async () => {} };
// The fake's repository was created on CREATED (its default).
const CREATED = "2026-05-01";
const flowOf = async (gh, now, options = noPause) => flowFigures(await fetchFlow(gh.url, TOKEN, now), await fetchHistory(gh.url, TOKEN, now, options));

test("flowFigures: the median lead time and the merges of the last 7 days, the last 30 days and all time, with the days each covers", async () => {
  const now = new Date("2026-12-01T12:00:00Z");
  const gh = await startFakeGithub({
    closed: [
      closedIssue("2026-12-01T09:00:00Z", 2),
      closedIssue("2026-11-01T13:00:00Z", 10), // inside the 30 days by an hour
      closedIssue("2026-11-01T11:00:00Z", 30), // all time only
    ],
    merged: [mergedPull("2026-12-01T10:00:00Z"), mergedPull("2026-11-24T11:00:00Z"), mergedPull("2026-11-01T11:00:00Z"), mergedPull("2026-10-22T12:00:00Z")],
  });
  try {
    assert.deepEqual(await flowOf(gh, now), {
      week: { leadTimeMs: 2 * H, merged: 1, days: 7 },
      month: { leadTimeMs: 6 * H, merged: 2, days: 30 },
      allTime: { leadTimeMs: 10 * H, merged: 4, days: 40 },
    });
  } finally {
    await gh.close();
  }
});

test("flowFigures: a day-old history still counts what merged since, once, and one too old to reach the week gives no month or all time", async () => {
  const merged = [mergedPull("2026-11-10T12:00:00Z"), mergedPull("2026-11-30T09:00:00Z")];
  const gh = await startFakeGithub({ merged });
  const allTime = async (read) => flowFigures(await fetchFlow(gh.url, TOKEN, new Date("2026-12-01T12:00:00Z")), read).allTime?.merged;
  try {
    const yesterday = await fetchHistory(gh.url, TOKEN, new Date("2026-11-30T12:00:00Z"), noPause);
    const old = await fetchHistory(gh.url, TOKEN, new Date("2026-11-24T11:00:00Z"), noPause);
    gh.merged.push(mergedPull("2026-12-01T09:00:00Z"));
    assert.equal(await allTime(yesterday), 3);
    assert.equal(await allTime(old), undefined, "merges between the two reads would be missing");
    assert.equal(await allTime(null), undefined);
    assert.equal(flowFigures(null, yesterday), null, "nothing without the week");
  } finally {
    await gh.close();
  }
});

test("flowFigures: a factory merging for less than a window covers only its own days, at least one", async () => {
  const now = new Date("2026-12-01T12:00:00Z");
  const gh = await startFakeGithub({ merged: [mergedPull("2026-12-01T11:00:00Z")] });
  const days = async () => { const f = await flowOf(gh, now); return [f.week.days, f.month.days, f.allTime.days]; };
  try {
    assert.deepEqual(await days(), [1, 1, 1], "a first merge an hour ago counts as a day");
    gh.merged = [mergedPull("2026-11-21T12:00:00Z")];
    assert.deepEqual(await days(), [7, 10, 10]);
    gh.merged = [];
    assert.deepEqual(await days(), [null, null, null]);
  } finally {
    await gh.close();
  }
});

test("fetchHistory reads the merges and the closes in chunks that each cover the time since the repository was created once", async () => {
  const now = new Date("2026-12-01T12:00:00Z");
  const gh = await startFakeGithub();
  try {
    await fetchHistory(gh.url, TOKEN, now, noPause);
    gh.requests.forEach(sentHeaders);
    for (const word of ["is:merged", "is:closed"]) {
      const ranges = gh.requests.filter((r) => r.params.q?.includes(word)).map((r) => {
        assert.equal(r.params.per_page, "100");
        assert.equal(r.params.page, "1");
        return /(?:closed|merged):(\S+)\.\.(\S+) /.exec(r.params.q).slice(1);
      });
      assert.equal(ranges[0][0], CREATED);
      assert.equal(ranges.at(-1)[1], "2026-12-01");
      for (let i = 1; i < ranges.length; i++) {
        assert.equal(Date.parse(ranges[i][0]) - Date.parse(ranges[i - 1][1]), DAY, "each chunk starts the day after the last ends");
      }
      assert.ok(ranges.length <= 8, `${ranges.length} chunks`);
    }
  } finally {
    await gh.close();
  }
});

test("fetchHistory leaves out pull requests that change .github/workflows/, and the issues they closed, unless told to count them", async () => {
  const now = new Date("2026-12-01T12:00:00Z");
  const gh = await startFakeGithub({
    closed: [closedIssue("2026-06-01T09:00:02Z", 10, 10), closedIssue("2026-07-01T09:00:02Z", 900, 11), closedIssue("2026-08-01T09:00:00Z", 20, 12)],
    merged: [mergedPull("2026-06-01T09:00:00Z", 20), mergedPull("2026-07-01T09:00:00Z", 21), mergedPull("2026-11-20T09:00:00Z", 22)],
    files: { 21: [".github/workflows/build.yml"] },
    timelines: { 10: [mentionedBy(20, "2026-06-01T09:00:00Z")], 11: [mentionedBy(21, "2026-07-01T09:00:00Z")] },
  });
  try {
    const { allTime } = await flowOf(gh, now);
    assert.equal(allTime.merged, 2, "#20 and #22");
    assert.equal(allTime.leadTimeMs, 15 * H, "the median of 10 and 20 h");
    const every = (await flowOf(gh, now, { ...noPause, lookups: null })).allTime;
    assert.deepEqual([every.merged, every.leadTimeMs], [3, 20 * H]);
  } finally {
    await gh.close();
  }
});

test("fetchHistory splits a chunk with more than GitHub's 1000 results, and reads every page", async () => {
  const now = new Date("2026-12-01T12:00:00Z");
  // 1500 closes in one chunk: 750 that took 1 h, 750 that took 3 h, on two days.
  const closed = [
    ...Array.from({ length: 750 }, () => closedIssue("2026-05-03T10:00:00Z", 1)),
    ...Array.from({ length: 750 }, () => closedIssue("2026-05-25T10:00:00Z", 3)),
  ];
  const gh = await startFakeGithub({ closed });
  try {
    assert.equal((await fetchHistory(gh.url, TOKEN, now, { ...noPause, lookups: null })).closes.length, 1500);
  } finally {
    await gh.close();
  }
});

test("fetchHistory pauses before every request after the first, the files and timelines it asks about included", async () => {
  const now = new Date("2026-12-01T12:00:00Z");
  const gh = await startFakeGithub({ closed: [closedIssue("2026-06-01T09:00:00Z", 10)], merged: [mergedPull("2026-06-01T08:00:00Z", 5)] });
  const pauses = [];
  try {
    await fetchHistory(gh.url, TOKEN, now, { pause: async (ms) => { pauses.push([ms, gh.requests.length]); } });
    assert.equal(pauses.length, gh.requests.length - 1);
    assert.equal(lookupsOf(gh).length, 2, "#5's files and #1's timeline");
    pauses.forEach(([ms, asked], i) => {
      assert.ok(ms >= 2000, `${ms} ms`);
      assert.equal(asked, i + 1, "one pause after each request but the last");
    });
  } finally {
    await gh.close();
  }
});

test("fetchHistory fails on an HTTP error, naming the status and never the token", async () => {
  const gh = await startFakeGithub();
  gh.failListsWith = 502;
  try {
    await assert.rejects(fetchHistory(gh.url, TOKEN, new Date("2026-12-01T12:00:00Z"), noPause), (err) => {
      assert.match(err.message, /HTTP 502/);
      assert.ok(!err.message.includes(TOKEN));
      return true;
    });
  } finally {
    await gh.close();
  }
});

test("leadTimeTrend: the week's lead time against the month's, faster or slower, and nothing without both", () => {
  assert.equal(leadTimeTrend(11 * H, 31 * H), "faster");
  assert.equal(leadTimeTrend(40 * H, 31 * H), "slower");
  assert.equal(leadTimeTrend(31 * H, 31 * H), null, "the same is neither");
  assert.equal(leadTimeTrend(null, 31 * H), null, "no issue closed this week");
  assert.equal(leadTimeTrend(11 * H, null), null);
});

test("mergedBehind: fewer merges a day this week than this month, and not without both", () => {
  const w = (merged, days) => ({ merged, days });
  assert.equal(mergedBehind(w(13, 7), w(60, 30)), true, "under 2 a day");
  assert.equal(mergedBehind(w(14, 7), w(60, 30)), false, "the month's pace is not behind");
  assert.equal(mergedBehind(w(20, 7), w(24, 12)), false, "a young month is over its own days");
  assert.equal(mergedBehind(w(0, null), w(0, null)), false);
  assert.equal(mergedBehind(w(1, 7), null), false);
  assert.equal(mergedBehind(null, w(1, 30)), false);
});

test("leadTimeText: minutes under an hour, hours under 48, then days to one decimal", () => {
  const M = 60_000;
  assert.equal(leadTimeText(40 * M), "40 m");
  assert.equal(leadTimeText(20 * 1000), "0 m");
  assert.equal(leadTimeText(59 * M), "59 m");
  assert.equal(leadTimeText(59.7 * M), "1 h", "rounds up into the next unit");
  assert.equal(leadTimeText(H), "1 h");
  assert.equal(leadTimeText(5 * H + 20 * M), "5 h");
  assert.equal(leadTimeText(47 * H), "47 h");
  assert.equal(leadTimeText(47.8 * H), "2.0 d");
  assert.equal(leadTimeText(48 * H), "2.0 d");
  assert.equal(leadTimeText(2.3 * DAY), "2.3 d");
  assert.equal(leadTimeText(null), null, "no closes: nothing to show");
});

test("the sample flow has every window", () => {
  const f = flowFixture();
  for (const w of ["week", "month", "allTime"]) {
    assert.ok(Number.isFinite(f[w].leadTimeMs), w);
    assert.ok(Number.isInteger(f[w].merged), w);
  }
});

// --- The control limits: one sample an hour of the five stages, needs me and the 7-day lead time

const now = new Date("2026-12-01T12:00:00Z");
const figures = (n, extra = {}) => ({ ...Object.fromEntries(FIGURES.map((k) => [k, n])), ...extra });
// One sample an hour up to now, oldest first: every figure 0 but building, from the counts.
const hourly = (counts, key = "building") => counts.map((c, i) => ({ t: now.getTime() - (counts.length - 1 - i) * H, v: 2, ...figures(0), [key]: c }));
const allFalse = Object.fromEntries(FIGURES.map((k) => [k, false]));

test("the sampled figures are the three stages and the 7-day lead time", () => {
  assert.deepEqual(STAGES, ["new", "building", "inReview"]);
  assert.deepEqual(FIGURES, ["new", "building", "inReview", "leadTime"]);
});

test("recordFactorySample keeps one sample of the figures an hour, for 14 days", () => {
  const t0 = now.getTime();
  let h = recordFactorySample([], t0, { ...figures(2), stuck: 1, stuckReason: "Something" });
  assert.deepEqual(h, [{ t: t0, v: 2, ...figures(2) }], "the sampled figures only, never stuck or its title");
  assert.equal(recordFactorySample(h, t0 + 59 * 60_000, figures(4)), h, "within the hour: unchanged");
  h = recordFactorySample(h, t0 + H, figures(4, { leadTime: null }));
  assert.equal(h.length, 2);
  assert.equal(h[1].leadTime, null, "no lead time is kept as none");
  h = recordFactorySample(h, t0 + 14 * DAY + 30 * 60_000, figures(5));
  assert.deepEqual(h.map((s) => s.new), [4, 5], "the first sample, over 14 days old, is dropped");
});

test("factoryLimits is the mean plus three population standard deviations of the last 14 days", () => {
  // Twelve 2s and twelve 4s: mean 3, standard deviation 1, limit 6.
  const set = hourly([...Array(12).fill(2), ...Array(12).fill(4)]);
  assert.deepEqual(factoryLimits(set, now).building, { mean: 3, limit: 6 });
  assert.deepEqual(factoryLimits(set, now).new, { mean: 0, limit: 0 }, "all zero: the limit is 0");
  // A sample over 14 days old does not count.
  const ancient = { t: now.getTime() - 15 * DAY, ...figures(0), building: 500 };
  assert.equal(factoryLimits([ancient, ...set], now).building.limit, 6);
});

test("factoryLimits has no limit until a figure has 24 samples in the window, and skips samples without it", () => {
  assert.deepEqual(factoryLimits(hourly(Array(23).fill(3)), now), Object.fromEntries(FIGURES.map((k) => [k, null])));
  assert.equal(factoryLimits(hourly(Array(24).fill(3)), now).building.limit, 3);
  const ancient = { t: now.getTime() - 15 * DAY, ...figures(3) };
  assert.equal(factoryLimits([ancient, ...hourly(Array(23).fill(3))], now).building, null, "an old sample does not make up the 24");
  const noLead = hourly(Array(30).fill(3)).map((s, i) => ({ ...s, leadTime: i < 10 ? null : 5 * H }));
  assert.equal(factoryLimits(noLead, now).leadTime, null, "20 samples with a lead time: no limit yet");
});

test("factoryOver: a figure is over only when strictly above its limit", () => {
  const limits = factoryLimits(hourly([...Array(12).fill(2), ...Array(12).fill(4)]), now);
  assert.equal(factoryOver(figures(0, { building: 6 }), limits).building, false, "at the limit");
  assert.deepEqual(factoryOver(figures(0, { building: 7 }), limits), { ...allFalse, building: true });
});

test("factoryOver: when every sample is the same, any count above it is over; no limit or no figure is never over", () => {
  const limits = factoryLimits(hourly(Array(24).fill(5)), now);
  assert.equal(factoryOver(figures(0, { building: 5 }), limits).building, false);
  assert.equal(factoryOver(figures(0, { building: 6 }), limits).building, true);
  assert.equal(factoryOver(figures(1), limits).new, true, "every new sample 0: 1 is over");
  assert.equal(factoryOver(figures(0, { leadTime: null }), limits).leadTime, false, "no lead time this week");
  assert.deepEqual(factoryOver(figures(99), factoryLimits([], now)), allFalse);
});

test("factoryLimits: the 7-day lead time has its own limit", () => {
  const set = hourly([...Array(12).fill(10 * H), ...Array(12).fill(14 * H)], "leadTime");
  assert.deepEqual(factoryLimits(set, now).leadTime, { mean: 12 * H, limit: 18 * H });
  assert.equal(factoryOver(figures(0, { leadTime: 19 * H }), factoryLimits(set, now)).leadTime, true);
});

// --- The history file: an old file never crashes the feed or gives a wrong limit -------------

test("migrateFactoryHistory keeps from an older file only the figures whose meaning is unchanged", () => {
  const rebuilt = [
    { t: 1, new: 4, refining: 9, ready: 8, building: 3, inReview: 2, needsMe: 1, leadTime: 5 * H },
    { t: 2, new: 3, refining: 7, ready: 6, building: 2, inReview: 1, needsMe: 0, leadTime: null },
  ];
  assert.deepEqual(migrateFactoryHistory(rebuilt), [
    { t: 1, v: 2, inReview: 2, leadTime: 5 * H },
    { t: 2, v: 2, inReview: 1, leadTime: null },
  ], "before the factory's rebuild: new, building and needs me were other searches");
  const oldest = [{ t: 1, needsMe: 1, refining: 9, readyToBuild: 8, building: 3, inReview: 2, stuck: 1 }];
  assert.deepEqual(migrateFactoryHistory(oldest), [{ t: 1, v: 2, inReview: 2 }]);
});

test("migrateFactoryHistory keeps a current file as it is, dropping unknown figures and broken samples", () => {
  const sample = { t: 5, v: 2, ...figures(2), leadTime: 3 * H };
  assert.deepEqual(migrateFactoryHistory([sample]), [sample]);
  assert.deepEqual(migrateFactoryHistory([{ ...sample, surprise: 4 }]), [sample]);
  assert.deepEqual(migrateFactoryHistory([null, 3, { t: "x", v: 2, building: 1 }, { v: 2, building: 2 }, sample]), [sample]);
  assert.deepEqual(migrateFactoryHistory([{ t: 6, v: 2, building: "7", new: null }]), [{ t: 6, v: 2, new: null }]);
  for (const junk of [null, {}, "text", 42, { samples: [] }]) assert.deepEqual(migrateFactoryHistory(junk), [], String(junk));
});

test("an older history file gives limits only for the figures it carried over", () => {
  const old = hourly(Array(24).fill(4)).map(({ v, ...s }) => ({ ...s, refining: 9, ready: 4, inReview: 2 }));
  const limits = factoryLimits(migrateFactoryHistory(old), now);
  assert.equal(limits.inReview.limit, 2);
  assert.equal(limits.building, null, "building's search changed: no limit from the old samples");
  assert.equal(limits.new, null);
});

// --- The queue warning line ------------------------------------------------------------------

test("factoryWarning: a stage over its limit, with its count and its usual (the rounded mean)", () => {
  // Building: twelve 7s and twelve 9s, mean 8, limit 11.
  const limits = factoryLimits(hourly([...Array(12).fill(7), ...Array(12).fill(9)]), now);
  assert.equal(factoryWarning(figures(0, { building: 14 }), limits), "Building piling up · 14, usually 8");
  assert.equal(factoryWarning(figures(0, { building: 11 }), limits), "", "at the limit: nothing");
  assert.equal(factoryWarning(figures(0), factoryLimits([], now)), "", "no limits: nothing");
});

test("factoryWarning: two or more over, biggest excess first, at most two, on one line", () => {
  const t = (i) => now.getTime() - (23 - i) * H;
  // new: mean 2.5, limit 4; building: mean 3, limit 6; in review: limit 2.
  const set = Array.from({ length: 24 }, (_, i) => ({
    t: t(i), ...figures(0), new: i % 2 ? 3 : 2, building: i % 2 ? 4 : 2, inReview: 2, needsMe: 0,
  }));
  const limits = factoryLimits(set, now);
  const over = figures(0, { new: 5, building: 12, inReview: 4, needsMe: 9, leadTime: null });
  // Excess: building 6, in review 2, new 1. Needs me is over, but it is not a stage.
  assert.equal(factoryWarning(over, limits), "Building piling up · 12, usually 3 · In review piling up · 4, usually 2");
  assert.equal(factoryWarning({ ...over, building: 0, inReview: 0 }, limits), "New piling up · 5, usually 3", "2.5 rounds to 3");
  assert.equal(factoryWarning(figures(0, { inReview: 3 }), limits), "In review piling up · 3, usually 2");
});

test("factoryRow: a factory's figures as its row shows them, by name", async () => {
  const { factoryRow } = await import("../lib/factory.js");
  const H = 60 * 60_000;
  const flow = { week: { leadTimeMs: 5 * H, merged: 2, days: 7 }, month: { leadTimeMs: 9 * H, merged: 35, days: 30 }, allTime: null };
  assert.deepEqual(factoryRow("AWML", { flow, workers: { running: 3, queued: 1, oldestMs: 11 * 60_000 }, limit: 10 }), {
    name: "AWML", stale: false, behind: true, trend: "faster",
    week: { merged: 2, lead: "5 h" }, month: { merged: 35, lead: "9 h" }, allTime: { merged: null, lead: null },
    running: 3, limit: 10, queued: 1, late: true,
  });
  const none = factoryRow("See It Done");
  assert.deepEqual([none.week.merged, none.week.lead, none.running, none.queued, none.late], [null, null, null, 0, false], "nothing read yet");
});
