// The See It Done build factory, read straight from GitHub: the exact searches and headers
// sent, the counts read, the build/ branch filter on open pull requests, the stuck issue's
// title, the flow table's lead time and merges (London days, UTC fetches, pages), the control
// limits, the history migration and the queue warning line.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  fetchFactory, fetchFlow, fetchYear, workflowLookups, flowWindows, leadTimeText, leadTimeTrend, mergedBehind, mergedPerDay, recordFactorySample, migrateFactoryHistory,
  factoryLimits, factoryOver, factoryWarning, FIGURES, STAGES,
} from "../lib/factory.js";
import { factoryFixture, flowFixture, yearFixture } from "../lib/fixture.js";
import { startFakeGithub, LIVE_COUNTS, Q, pull, found, closedIssue, mergedPull, mentionedBy } from "./fake-github.js";

const TOKEN = "github-test-token";
const H = 60 * 60_000;
const DAY = 24 * H;

const sentHeaders = (r) => {
  assert.equal(r.headers.accept, "application/vnd.github+json");
  assert.equal(r.headers["x-github-api-version"], "2022-11-28");
  assert.equal(r.headers["user-agent"], "factory-floor");
  assert.equal(r.headers.authorization, `Bearer ${TOKEN}`);
};

test("fetchFactory sends the seven searches and the pull request list, with GitHub's headers and the token", async () => {
  const gh = await startFakeGithub({ counts: LIVE_COUNTS, pulls: [pull("build/233-x")] });
  try {
    await fetchFactory(gh.url, TOKEN);
    const searches = gh.requests.filter((r) => r.path === "/search/issues");
    assert.deepEqual(searches.map((r) => r.params.q).sort(), Object.values(Q).sort());
    assert.ok(!searches.some((r) => r.params.q.includes("review-requested")), "review requests are no longer asked");
    for (const r of searches) {
      const stuck = r.params.q === Q.stuck;
      const assigned = r.params.q === Q.assignedIssues || r.params.q === Q.assignedPulls;
      const order = stuck ? { sort: "created", order: "asc" } : assigned ? { sort: "updated", order: "desc" } : {};
      assert.deepEqual(r.params, { q: r.params.q, per_page: assigned ? "3" : "1", ...order }, r.params.q);
    }
    const lists = gh.requests.filter((r) => r.path === "/repos/chrismdp/seeitdone/pulls");
    assert.equal(lists.length, 1);
    assert.deepEqual(lists[0].params, { state: "open", per_page: "100" });
    assert.equal(gh.requests.length, 8, "nothing else is asked");
    gh.requests.forEach(sentHeaders);
  } finally {
    await gh.close();
  }
});

test("fetchFactory reads the five stages, needs me (assigned issues and pull requests) and the oldest stuck issue's title", async () => {
  const gh = await startFakeGithub({
    counts: { ...LIVE_COUNTS, [Q.assignedIssues]: 4, [Q.assignedPulls]: 3 },
    stuckTitle: "Deploy keeps failing on the migration",
    pulls: [pull("build/233-goals"), pull("build/240-queues"), pull("fix-readme"), pull("chris/build/x"), pull("builder")],
  });
  try {
    assert.deepEqual(await fetchFactory(gh.url, TOKEN), {
      needsMe: 7, needsMeItems: [{ number: 1, title: "An issue" }, { number: 1, title: "An issue" }], stuck: 1, stuckReason: "Deploy keeps failing on the migration",
      new: 4, refining: 5, ready: 8, building: 3, inReview: 2,
    });
  } finally {
    await gh.close();
  }
});

test("fetchFactory has no stuck reason when nothing is stuck", async () => {
  const gh = await startFakeGithub({ counts: { ...LIVE_COUNTS, [Q.stuck]: 0 }, pulls: [] });
  try {
    const f = await fetchFactory(gh.url, TOKEN);
    assert.equal(f.inReview, 0);
    assert.equal(f.stuck, 0);
    assert.equal(f.stuckReason, null);
  } finally {
    await gh.close();
  }
});

test("fetchFactory fails on an HTTP error or a rate limit, naming the status and never the token", async () => {
  const gh = await startFakeGithub({ counts: LIVE_COUNTS });
  try {
    for (const status of [401, 403, 429, 500]) {
      gh.failWith = status;
      await assert.rejects(fetchFactory(gh.url, TOKEN), (err) => {
        assert.match(err.message, new RegExp(`HTTP ${status}`));
        assert.ok(!err.message.includes(TOKEN));
        return true;
      });
    }
  } finally {
    await gh.close();
  }
});

test("fetchFactory fails when GitHub cannot be reached or answers without a count", async () => {
  await assert.rejects(fetchFactory("http://127.0.0.1:9", TOKEN), /GitHub/);
  const noCount = async (url) => ({ ok: true, status: 200, json: async () => (String(url).includes("/pulls") ? [] : { items: [] }) });
  await assert.rejects(fetchFactory("https://api.github.test", TOKEN, noCount), /no total_count/);
});

test("the sample factory has every stage, something stuck with a reason, and something waiting on Chris", () => {
  const f = factoryFixture();
  for (const k of [...STAGES, "needsMe", "stuck"]) assert.ok(Number.isInteger(f[k]), k);
  assert.ok(f.needsMe > 0 && f.stuck > 0);
  assert.equal(typeof f.stuckReason, "string");
});

test("fetchFactory: what needs Chris, issues and pull requests together, the latest updated first, at most three", async () => {
  const gh = await startFakeGithub({
    counts: { ...LIVE_COUNTS, [Q.assignedIssues]: 2, [Q.assignedPulls]: 3 },
    found: {
      [Q.assignedIssues]: [found(301, "Pick the goals view", "2026-12-03T09:00:00Z"), found(290, "Old ask", "2026-11-20T09:00:00Z")],
      [Q.assignedPulls]: [found(328, "The web and iPhone menus now show the same items", "2026-12-03T09:30:00Z"), found(320, "Tidy", "2026-12-01T09:00:00Z"), found(310, "Older", "2026-11-25T09:00:00Z")],
    },
  });
  try {
    const f = await fetchFactory(gh.url, TOKEN);
    assert.equal(f.needsMe, 5, "the count is every assigned item");
    assert.deepEqual(f.needsMeItems, [
      { number: 328, title: "The web and iPhone menus now show the same items" },
      { number: 301, title: "Pick the goals view" },
      { number: 320, title: "Tidy" },
    ]);
  } finally {
    await gh.close();
  }
});

test("fetchFactory: nothing assigned, nothing needs Chris", async () => {
  const gh = await startFakeGithub({ counts: { ...LIVE_COUNTS, [Q.assignedIssues]: 0, [Q.assignedPulls]: 0 } });
  try {
    const f = await fetchFactory(gh.url, TOKEN);
    assert.equal(f.needsMe, 0);
    assert.deepEqual(f.needsMeItems, []);
  } finally {
    await gh.close();
  }
});

// --- The flow table: lead time and merges, today (London) and the last 7 days ---------------

test("flowWindows: the last 24 hours and the last 7 x 24 hours, fetched from the UTC date of the week's start", () => {
  const w = flowWindows(new Date("2026-12-01T12:00:00Z"));
  assert.equal(new Date(w.today).toISOString(), "2026-11-30T12:00:00.000Z");
  assert.equal(new Date(w.week).toISOString(), "2026-11-24T12:00:00.000Z");
  assert.equal(w.since, "2026-11-24");
});

test("fetchFlow asks for issues closed as completed and pull requests merged since the earlier window's UTC date, 100 a page", async () => {
  const now = new Date("2026-12-01T12:00:00Z");
  const gh = await startFakeGithub();
  try {
    assert.deepEqual(await fetchFlow(gh.url, TOKEN, now), {
      today: { leadTimeMs: null, merged: 0 },
      week: { leadTimeMs: null, merged: 0 },
    });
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

test("fetchFlow: the median lead time and the merges in the last 24 hours and the last 7 days, filtered exactly by timestamp", async () => {
  const now = new Date("2026-12-01T12:00:00Z");
  const gh = await startFakeGithub({
    closed: [
      closedIssue("2026-12-01T09:00:00Z", 2),
      closedIssue("2026-12-01T00:30:00Z", 6),
      closedIssue("2026-11-30T13:00:00Z", 30), // inside the 24 hours by an hour
      closedIssue("2026-11-30T11:00:00Z", 70), // the week only
      closedIssue("2026-11-24T13:00:00Z", 100), // inside the 7 days by an hour
      closedIssue("2026-11-24T11:00:00Z", 500), // fetched (same UTC date), but outside the 7 days
    ],
    merged: [
      mergedPull("2026-12-01T10:00:00Z"),
      mergedPull("2026-11-30T13:00:00Z"),
      mergedPull("2026-11-30T11:00:00Z"), // the week only
      mergedPull("2026-11-24T08:00:00Z"), // fetched, but outside the 7 days
    ],
  });
  try {
    assert.deepEqual(await fetchFlow(gh.url, TOKEN, now), {
      today: { leadTimeMs: 6 * H, merged: 2 }, // the median of 2, 6 and 30 h
      week: { leadTimeMs: 30 * H, merged: 3 }, // the median of 2, 6, 30, 70 and 100 h
    });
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
    const flow = await fetchFlow(gh.url, TOKEN, now);
    assert.equal(flow.today.leadTimeMs, 115.5 * 60_000);
    assert.equal(flow.today.merged, 101);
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
    assert.equal((await fetchFlow(gh.url, TOKEN, now)).today.merged, 1);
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

test("fetchFlow leaves out pull requests that change .github/workflows/, and issues they closed; an issue with no closing pull request stays in", async () => {
  const now = new Date("2026-12-01T12:00:00Z");
  const gh = await startFakeGithub({
    closed: [
      closedIssue("2026-12-01T09:00:02Z", 2, 10), // closed by #20, an ordinary change
      closedIssue("2026-12-01T10:00:02Z", 40, 11), // closed by #21, a workflow change
      closedIssue("2026-12-01T11:00:00Z", 6, 12), // closed by hand
    ],
    merged: [mergedPull("2026-12-01T09:00:00Z", 20), mergedPull("2026-12-01T10:00:00Z", 21), mergedPull("2026-12-01T10:30:00Z", 22)],
    files: { 20: ["app/page.tsx"], 21: ["app/x.ts", ".github/workflows/build.yml"], 22: [".github/workflows/fix.yml"] },
    timelines: { 10: [mentionedBy(20, "2026-12-01T09:00:00Z")], 11: [mentionedBy(21, "2026-12-01T10:00:00Z")] },
  });
  try {
    assert.deepEqual(await fetchFlow(gh.url, TOKEN, now), {
      today: { leadTimeMs: 4 * H, merged: 1 }, // the median of 2 and 6 h; #20 only
      week: { leadTimeMs: 4 * H, merged: 1 },
    });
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
    assert.equal((await fetchFlow(gh.url, TOKEN, now)).today.leadTimeMs, 4 * H, "both stay in: the median of 3 and 5 h");
  } finally {
    await gh.close();
  }
});

test("a pull request's files are read page by page, 100 a page", async () => {
  const now = new Date("2026-12-01T12:00:00Z");
  const many = [...Array.from({ length: 150 }, (_, i) => `src/f${i}.ts`), ".github/workflows/late.yml"];
  const gh = await startFakeGithub({ merged: [mergedPull("2026-12-01T10:00:00Z", 40)], files: { 40: many } });
  try {
    assert.equal((await fetchFlow(gh.url, TOKEN, now)).today.merged, 0);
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
    const flow = await fetchFlow(gh.url, TOKEN, now, fetch, workflowLookups({ baseUrl: gh.url, token: TOKEN, file }));
    assert.equal(flow.today.merged, 1);
    assert.equal(lookupsOf(gh).length, 3, "#20's files, #21's files and #10's timeline");
    // A new feed, the same file: nothing asked again; a new pull request is.
    gh.requests.length = 0;
    gh.merged.push(mergedPull("2026-12-01T11:00:00Z", 22));
    const again = await fetchFlow(gh.url, TOKEN, now, fetch, workflowLookups({ baseUrl: gh.url, token: TOKEN, file }));
    assert.equal(again.today.merged, 2);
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
    const flow = await fetchFlow(gh.url, TOKEN, new Date("2026-12-01T12:00:00Z"), fetch, workflowLookups({ baseUrl: gh.url, token: TOKEN, file }));
    assert.equal(flow.today.merged, 1);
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

// --- The year: read once a day, the issues in chunks under GitHub's 1000 results ---------------

const noPause = { pause: async () => {} };

test("fetchYear: the median lead time of the 365 days' closes, the merges in them, and the days since the first merge", async () => {
  const now = new Date("2026-12-01T12:00:00Z");
  const gh = await startFakeGithub({
    closed: [
      closedIssue("2026-12-01T09:00:00Z", 2),
      closedIssue("2026-06-01T09:00:00Z", 10),
      closedIssue("2025-12-01T13:00:00Z", 30), // inside the 365 days by an hour
      closedIssue("2025-12-01T11:00:00Z", 500), // fetched (same UTC date), but outside
    ],
    merged: [mergedPull("2026-11-30T10:00:00Z"), mergedPull("2026-11-17T12:00:00Z"), mergedPull("2026-12-01T10:00:00Z")],
  });
  try {
    assert.deepEqual(await fetchYear(gh.url, TOKEN, now, noPause), { leadTimeMs: 10 * H, merged: 3, days: 14 });
  } finally {
    await gh.close();
  }
});

test("fetchYear reads the merges and the closes in chunks that each cover the year once", async () => {
  const now = new Date("2026-12-01T12:00:00Z");
  const gh = await startFakeGithub();
  try {
    await fetchYear(gh.url, TOKEN, now, noPause);
    gh.requests.forEach(sentHeaders);
    for (const word of ["is:merged", "is:closed"]) {
      const ranges = gh.requests.filter((r) => r.params.q.includes(word)).map((r) => {
        assert.equal(r.params.per_page, "100");
        assert.equal(r.params.page, "1");
        return /(?:closed|merged):(\S+)\.\.(\S+) /.exec(r.params.q).slice(1);
      });
      assert.equal(ranges[0][0], "2025-12-01");
      assert.equal(ranges.at(-1)[1], "2026-12-01");
      for (let i = 1; i < ranges.length; i++) {
        assert.equal(Date.parse(ranges[i][0]) - Date.parse(ranges[i - 1][1]), DAY, "each chunk starts the day after the last ends");
      }
      assert.ok(ranges.length <= 14, `${ranges.length} chunks`);
    }
  } finally {
    await gh.close();
  }
});

test("fetchYear leaves out pull requests that change .github/workflows/, and the issues they closed", async () => {
  const now = new Date("2026-12-01T12:00:00Z");
  const gh = await startFakeGithub({
    closed: [closedIssue("2026-06-01T09:00:02Z", 10, 10), closedIssue("2026-07-01T09:00:02Z", 900, 11), closedIssue("2026-08-01T09:00:00Z", 20, 12)],
    merged: [mergedPull("2026-06-01T09:00:00Z", 20), mergedPull("2026-07-01T09:00:00Z", 21), mergedPull("2026-11-20T09:00:00Z", 22)],
    files: { 21: [".github/workflows/build.yml"] },
    timelines: { 10: [mentionedBy(20, "2026-06-01T09:00:00Z")], 11: [mentionedBy(21, "2026-07-01T09:00:00Z")] },
  });
  try {
    const year = await fetchYear(gh.url, TOKEN, now, noPause);
    assert.equal(year.merged, 2, "#20 and #22");
    assert.equal(year.leadTimeMs, 15 * H, "the median of 10 and 20 h");
  } finally {
    await gh.close();
  }
});

test("fetchYear splits a chunk with more than GitHub's 1000 results, and reads every page", async () => {
  const now = new Date("2026-12-01T12:00:00Z");
  // 1500 closes in one chunk of the year: 750 that took 1 h, 750 that took 3 h, on two days.
  const closed = [
    ...Array.from({ length: 750 }, () => closedIssue("2026-05-20T10:00:00Z", 1)),
    ...Array.from({ length: 750 }, () => closedIssue("2026-06-10T10:00:00Z", 3)),
  ];
  const gh = await startFakeGithub({ closed });
  try {
    assert.equal((await fetchYear(gh.url, TOKEN, now, noPause)).leadTimeMs, 2 * H, "all 1500 read: the median of 1 h and 3 h");
  } finally {
    await gh.close();
  }
});

test("fetchYear pauses before every request after the first, the files and timelines it asks about included", async () => {
  const now = new Date("2026-12-01T12:00:00Z");
  const gh = await startFakeGithub({ closed: [closedIssue("2026-06-01T09:00:00Z", 10)], merged: [mergedPull("2026-06-01T08:00:00Z", 5)] });
  const pauses = [];
  try {
    await fetchYear(gh.url, TOKEN, now, { pause: async (ms) => { pauses.push([ms, gh.requests.length]); } });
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

test("fetchYear: no merges and no closes in the year give nothing to show", async () => {
  const gh = await startFakeGithub();
  try {
    assert.deepEqual(await fetchYear(gh.url, TOKEN, new Date("2026-12-01T12:00:00Z"), noPause), { leadTimeMs: null, merged: 0, days: null });
  } finally {
    await gh.close();
  }
});

test("fetchYear: the days are at least one and at most 365", async () => {
  const now = new Date("2026-12-01T12:00:00Z");
  const gh = await startFakeGithub({ merged: [mergedPull("2026-12-01T11:00:00Z")] });
  try {
    assert.equal((await fetchYear(gh.url, TOKEN, now, noPause)).days, 1, "a first merge an hour ago counts as a day");
    gh.merged = [mergedPull("2025-12-01T08:00:00Z")]; // fetched (same UTC date), from before the 365 days
    assert.equal((await fetchYear(gh.url, TOKEN, now, noPause)).days, 365);
  } finally {
    await gh.close();
  }
});

test("fetchYear fails on an HTTP error, naming the status and never the token", async () => {
  const gh = await startFakeGithub();
  gh.failListsWith = 502;
  try {
    await assert.rejects(fetchYear(gh.url, TOKEN, new Date("2026-12-01T12:00:00Z"), noPause), (err) => {
      assert.match(err.message, /HTTP 502/);
      assert.ok(!err.message.includes(TOKEN));
      return true;
    });
  } finally {
    await gh.close();
  }
});

test("the sample year has a lead time, merges and days", () => {
  const y = yearFixture();
  assert.ok(Number.isFinite(y.leadTimeMs));
  assert.ok(Number.isInteger(y.merged));
  assert.ok(y.days > 0);
});

test("leadTimeTrend: today's lead time against the 7 days', faster or slower, and nothing without both", () => {
  const H = 60 * 60_000;
  assert.equal(leadTimeTrend(11 * H, 31 * H), "faster");
  assert.equal(leadTimeTrend(40 * H, 31 * H), "slower");
  assert.equal(leadTimeTrend(31 * H, 31 * H), null, "the same is neither");
  assert.equal(leadTimeTrend(null, 31 * H), null, "no issue closed today");
  assert.equal(leadTimeTrend(11 * H, null), null);
});

test("mergedPerDay: the 7 days' merges as a whole-number daily average", () => {
  assert.equal(mergedPerDay(123, 14), 9, "over a given number of days");
  assert.equal(mergedPerDay(5, null), null, "no days, no average");
  assert.equal(mergedPerDay(155), 22);
  assert.equal(mergedPerDay(0), 0);
  assert.equal(mergedPerDay(3), 0);
  assert.equal(mergedPerDay(4), 1, "a half rounds up");
  assert.equal(mergedPerDay(null), null, "no count, no average");
});

test("mergedBehind: today's merges below the 7 days' daily average, and not without both", () => {
  assert.equal(mergedBehind(1, 14), true, "under 2 a day");
  assert.equal(mergedBehind(2, 14), false, "the average is not behind");
  assert.equal(mergedBehind(3, 14), false);
  assert.equal(mergedBehind(0, 3), true, "none today against some this week");
  assert.equal(mergedBehind(0, 0), false, "a quiet week asks for nothing");
  assert.equal(mergedBehind(null, 14), false);
  assert.equal(mergedBehind(1, null), false);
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

test("the sample flow has both windows", () => {
  const f = flowFixture();
  for (const w of ["today", "week"]) {
    assert.ok(Number.isFinite(f[w].leadTimeMs), w);
    assert.ok(Number.isInteger(f[w].merged), w);
  }
});

// --- The control limits: one sample an hour of the five stages, needs me and the 7-day lead time

const now = new Date("2026-12-01T12:00:00Z");
const figures = (n, extra = {}) => ({ ...Object.fromEntries(FIGURES.map((k) => [k, n])), ...extra });
// One sample an hour up to now, oldest first: every figure 0 but ready, from the counts.
const hourly = (counts, key = "ready") => counts.map((c, i) => ({ t: now.getTime() - (counts.length - 1 - i) * H, ...figures(0), [key]: c }));
const allFalse = Object.fromEntries(FIGURES.map((k) => [k, false]));

test("the sampled figures are the five stages, needs me and the 7-day lead time", () => {
  assert.deepEqual(STAGES, ["new", "refining", "ready", "building", "inReview"]);
  assert.deepEqual(FIGURES, ["new", "refining", "ready", "building", "inReview", "needsMe", "leadTime"]);
});

test("recordFactorySample keeps one sample of the figures an hour, for 14 days", () => {
  const t0 = now.getTime();
  let h = recordFactorySample([], t0, { ...figures(2), stuck: 1, stuckReason: "Something" });
  assert.deepEqual(h, [{ t: t0, ...figures(2) }], "the sampled figures only, never stuck or its title");
  assert.equal(recordFactorySample(h, t0 + 59 * 60_000, figures(4)), h, "within the hour: unchanged");
  h = recordFactorySample(h, t0 + H, figures(4, { leadTime: null }));
  assert.equal(h.length, 2);
  assert.equal(h[1].leadTime, null, "no lead time is kept as none");
  h = recordFactorySample(h, t0 + 14 * DAY + 30 * 60_000, figures(5));
  assert.deepEqual(h.map((s) => s.needsMe), [4, 5], "the first sample, over 14 days old, is dropped");
});

test("factoryLimits is the mean plus three population standard deviations of the last 14 days", () => {
  // Twelve 2s and twelve 4s: mean 3, standard deviation 1, limit 6.
  const set = hourly([...Array(12).fill(2), ...Array(12).fill(4)]);
  assert.deepEqual(factoryLimits(set, now).ready, { mean: 3, limit: 6 });
  assert.deepEqual(factoryLimits(set, now).needsMe, { mean: 0, limit: 0 }, "all zero: the limit is 0");
  // A sample over 14 days old does not count.
  const ancient = { t: now.getTime() - 15 * DAY, ...figures(0), ready: 500 };
  assert.equal(factoryLimits([ancient, ...set], now).ready.limit, 6);
});

test("factoryLimits has no limit until a figure has 24 samples in the window, and skips samples without it", () => {
  assert.deepEqual(factoryLimits(hourly(Array(23).fill(3)), now), Object.fromEntries(FIGURES.map((k) => [k, null])));
  assert.equal(factoryLimits(hourly(Array(24).fill(3)), now).ready.limit, 3);
  const ancient = { t: now.getTime() - 15 * DAY, ...figures(3) };
  assert.equal(factoryLimits([ancient, ...hourly(Array(23).fill(3))], now).ready, null, "an old sample does not make up the 24");
  const noLead = hourly(Array(30).fill(3)).map((s, i) => ({ ...s, leadTime: i < 10 ? null : 5 * H }));
  assert.equal(factoryLimits(noLead, now).leadTime, null, "20 samples with a lead time: no limit yet");
});

test("factoryOver: a figure is over only when strictly above its limit", () => {
  const limits = factoryLimits(hourly([...Array(12).fill(2), ...Array(12).fill(4)]), now);
  assert.equal(factoryOver(figures(0, { ready: 6 }), limits).ready, false, "at the limit");
  assert.deepEqual(factoryOver(figures(0, { ready: 7 }), limits), { ...allFalse, ready: true });
});

test("factoryOver: when every sample is the same, any count above it is over; no limit or no figure is never over", () => {
  const limits = factoryLimits(hourly(Array(24).fill(5)), now);
  assert.equal(factoryOver(figures(0, { ready: 5 }), limits).ready, false);
  assert.equal(factoryOver(figures(0, { ready: 6 }), limits).ready, true);
  assert.equal(factoryOver(figures(1), limits).needsMe, true, "every needs-me sample 0: 1 is over");
  assert.equal(factoryOver(figures(0, { leadTime: null }), limits).leadTime, false, "no lead time this week");
  assert.deepEqual(factoryOver(figures(99), factoryLimits([], now)), allFalse);
});

test("factoryLimits: the 7-day lead time has its own limit", () => {
  const set = hourly([...Array(12).fill(10 * H), ...Array(12).fill(14 * H)], "leadTime");
  assert.deepEqual(factoryLimits(set, now).leadTime, { mean: 12 * H, limit: 18 * H });
  assert.equal(factoryOver(figures(0, { leadTime: 19 * H }), factoryLimits(set, now)).leadTime, true);
});

// --- The history file: an old file never crashes the feed or gives a wrong limit -------------

test("migrateFactoryHistory keeps the figures whose search is unchanged from an old file and drops the rest", () => {
  const old = [
    { t: 1, needsMe: 1, refining: 9, readyToBuild: 8, building: 3, inReview: 2, stuck: 1 },
    { t: 2, needsMe: 0, refining: 7, readyToBuild: 6, building: 2, inReview: 1, stuck: 0 },
  ];
  assert.deepEqual(migrateFactoryHistory(old), [
    { t: 1, ready: 8, building: 3, inReview: 2 },
    { t: 2, ready: 6, building: 2, inReview: 1 },
  ], "ready, building and in review are the same searches; needs me, refining and stuck changed or are not sampled");
});

test("migrateFactoryHistory keeps a new file as it is, dropping unknown figures and broken samples", () => {
  const sample = { t: 5, ...figures(2), leadTime: 3 * H };
  assert.deepEqual(migrateFactoryHistory([sample]), [sample]);
  assert.deepEqual(migrateFactoryHistory([{ ...sample, surprise: 4 }]), [sample]);
  assert.deepEqual(migrateFactoryHistory([null, 3, { t: "x", ready: 1 }, { ready: 2 }, sample]), [sample]);
  assert.deepEqual(migrateFactoryHistory([{ t: 6, ready: "7", building: null }]), [{ t: 6, building: null }]);
  for (const junk of [null, {}, "text", 42, { samples: [] }]) assert.deepEqual(migrateFactoryHistory(junk), [], String(junk));
});

test("an old history file gives limits only for the figures it carried over", () => {
  const old = hourly(Array(24).fill(4)).map((s) => ({ t: s.t, needsMe: 0, refining: 9, readyToBuild: 4, building: 3, inReview: 2, stuck: 0 }));
  const limits = factoryLimits(migrateFactoryHistory(old), now);
  assert.equal(limits.ready.limit, 4);
  assert.equal(limits.building.limit, 3);
  assert.equal(limits.refining, null, "refining's search changed: no limit from the old samples");
  assert.equal(limits.needsMe, null);
  assert.equal(limits.new, null);
});

// --- The queue warning line ------------------------------------------------------------------

test("factoryWarning: a stage over its limit, with its count and its usual (the rounded mean)", () => {
  // Ready: twelve 7s and twelve 9s, mean 8, limit 11.
  const limits = factoryLimits(hourly([...Array(12).fill(7), ...Array(12).fill(9)]), now);
  assert.equal(factoryWarning(figures(0, { ready: 14 }), limits), "Ready piling up · 14, usually 8");
  assert.equal(factoryWarning(figures(0, { ready: 11 }), limits), "", "at the limit: nothing");
  assert.equal(factoryWarning(figures(0), factoryLimits([], now)), "", "no limits: nothing");
});

test("factoryWarning: two or more over, biggest excess first, at most two, on one line", () => {
  const t = (i) => now.getTime() - (23 - i) * H;
  // new: mean 2.5, limit 4; refining: mean 3, limit 6; building: limit 1; in review: limit 2.
  const set = Array.from({ length: 24 }, (_, i) => ({
    t: t(i), ...figures(0), new: i % 2 ? 3 : 2, refining: i % 2 ? 4 : 2, building: 1, inReview: 2, needsMe: 0,
  }));
  const limits = factoryLimits(set, now);
  const over = figures(0, { new: 5, refining: 12, building: 4, inReview: 2, needsMe: 9, leadTime: null });
  // Excess: refining 6, building 3, new 1. Needs me is over, but it is not a stage.
  assert.equal(factoryWarning(over, limits), "Refining piling up · 12, usually 3 · Building piling up · 4, usually 1");
  assert.equal(factoryWarning({ ...over, refining: 0, building: 0 }, limits), "New piling up · 5, usually 3", "2.5 rounds to 3");
  assert.equal(factoryWarning(figures(0, { inReview: 3 }), limits), "In review piling up · 3, usually 2");
});
