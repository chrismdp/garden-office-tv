// The build factory on the feed: the queues read from GitHub every 2 minutes and the flow
// table every 15 minutes, the samples without a token, the last good figures kept through a
// failure (logged once, stale after 15 minutes for the queues and 30 for the flow), the stuck
// card from live figures only, the control limits from the hourly samples in
// factory-history.json, and the queue warning line.
import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { startFeed } from "../server.js";
import { FIGURES } from "../lib/factory.js";
import { RANK } from "../lib/exceptions.js";
import { startFakeGithub, LIVE_COUNTS, Q, pull, comment, closedIssue, mergedPull, mentionedBy } from "./fake-github.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const webRoot = path.resolve(here, "../../web");

function state(port) {
  return new Promise((resolve, reject) => {
    http.get({ host: "127.0.0.1", port, path: "/api/state", headers: { Host: `127.0.0.1:${port}` } }, (res) => {
      let data = "";
      res.on("data", (c) => { data += c; });
      res.on("end", () => resolve(JSON.parse(data)));
    }).on("error", reject);
  });
}

const M = 60_000;
const H = 60 * M;
const NONE_OVER = Object.fromEntries(FIGURES.map((k) => [k, false]));
const T0 = Date.parse("2026-12-01T10:00:00Z");
const flowAsks = (gh) => gh.requests.filter((r) => r.params.q?.includes("is:closed") && !r.params.q.includes("..") && !r.params.q.includes("awml") && r.params.page === "1").length;
// The history's reads, counted by its first chunk of merges (the fake's repository dates from 1 May 2026).
const historyAsks = (gh) => gh.requests.filter((r) => /is:merged merged:2026-05-01\.\./.test(r.params.q ?? "") && r.params.page === "1").length;
const seeItDone = async (feed) => (await state(feed.port)).factory.factories[0];
const github = (gh, extra = {}) => ({ GITHUB_TOKEN: "gh-token", GITHUB_API_URL: gh.url, GITHUB_PAUSE_MS: "0", ...extra });
const tempDir = () => fs.mkdtempSync(path.join(os.tmpdir(), "factory-flow-"));
// 24 hourly samples ending an hour before T0, every figure from `values`.
const seeded = (values) => Array.from({ length: 24 }, (_, i) => ({
  t: T0 - (24 - i) * H, v: 2, new: 0, building: 0, inReview: 0, leadTime: 5 * H, ...values,
}));

test("with a GitHub token the feed shows what needs Chris, Stuck, the queues, the runners, the factory's state and the flow table, and raises their cards", async () => {
  const gh = await startFakeGithub({
    counts: { ...LIVE_COUNTS, [Q.build]: 3, [Q.held]: 2 },
    asked: [{ number: 7, title: "Pick a colour", updated_at: "2026-12-01T09:00:00Z" }],
    comments: { 7: [comment("chrismdp", "Blue", "2026-12-01T08:00:00Z"), comment("github-actions[bot]", "<!-- factory-question -->\nWhich colour?", "2026-12-01T09:00:00Z")] },
    sweeps: [{ created_at: "2026-12-01T09:30:00Z", status: "completed" }],
    factoryFiles: { ".github/factory/sweep.sh": "set -e\nMAX_STARTS=${MAX_STARTS:-6}\n", ".github/factory/factory.awml.yaml": 'label: "At most 6 builds or fixes at once: machine.dev runs 10 jobs"' },
    stuckTitle: "Goals migration fails on the live database",
    pulls: [pull("build/233-goals"), pull("build/240-queues"), pull("tidy-readme")],
    closed: [closedIssue("2026-12-01T09:00:00Z", 5), closedIssue("2026-11-28T09:00:00Z", 55), closedIssue("2026-11-10T09:00:00Z", 75), closedIssue("2026-09-10T09:00:00Z", 100)],
    merged: [mergedPull("2026-12-01T08:00:00Z"), mergedPull("2026-11-30T08:00:00Z"), mergedPull("2026-11-29T08:00:00Z"), mergedPull("2026-11-10T08:00:00Z"), mergedPull("2026-09-10T08:00:00Z")],
  });
  const logs = [];
  const feed = await startFeed({ env: github(gh), port: 0, webRoot, log: (l) => logs.push(l), now: () => T0 });
  await feed.flowRead();
  try {
    await feed.historyRead();
    const s = await state(feed.port);
    assert.deepEqual(s.factory, {
      source: "live", stale: false, ready: true,
      needsMe: 1, stuck: 3, stuckReason: "Goals migration fails on the live database",
      held: 2, openIssues: 11, oldestPullMs: T0 - Date.parse("2026-06-01T00:00:00Z"), sweepAt: "2026-12-01T09:30:00Z",
      sweepLate: true, buildsFixes: 0, limits: { starts: 6, machine: 10 },
      queues: { new: 4, building: 3, inReview: 2 },
      runners: { machine: { running: 0, queued: 0, oldestMs: null }, mac: { running: 0, queued: 0, oldestMs: null }, vps: { running: 0, queued: 0, oldestMs: null } },
      over: NONE_OVER,
      warning: "",
      flow: { stale: false, ready: true },
      factories: [
        { name: "See It Done", stale: false, week: { merged: 3, lead: "30 h" }, month: { merged: 4, lead: "2.3 d" }, allTime: { merged: 5, lead: "2.7 d" }, behind: false, trend: "faster", running: 0, limit: 10, queued: 0, late: false },
        { name: "AWML", stale: false, week: { merged: null, lead: null }, month: { merged: null, lead: null }, allTime: { merged: null, lead: null }, behind: false, trend: null, running: null, limit: null, queued: 0, late: false }, // this fake has no AWML
      ],
    });
    assert.deepEqual(s.exceptions, [
      { id: "needs-7", rank: RANK.needs, text: "See It Done #7 needs you", why: "Pick a colour", urgent: false },
      { id: "factory", rank: RANK.factory, text: "See It Done stuck · Goals migration fails on the live database", why: "+2 more stuck", urgent: false },
    ]);
    assert.ok(logs.some((l) => l.includes("github configured")), "the start says GitHub is configured");
  } finally {
    await feed.close();
    await gh.close();
  }
});

test("the flow table is read every 15 minutes, not every minute", async () => {
  const gh = await startFakeGithub({ counts: LIVE_COUNTS, closed: [closedIssue("2026-12-01T09:00:00Z", 5)] });
  let t = T0;
  const feed = await startFeed({ env: github(gh), port: 0, webRoot, log: () => {}, now: () => t });
  await feed.flowRead();
  try {
    assert.equal(flowAsks(gh), 1, "asked once at the start");
    for (let i = 1; i < 15; i++) { t = T0 + i * M; await feed.poll(); await feed.flowRead(); }
    assert.equal(flowAsks(gh), 1, "not again within the 15 minutes");
    assert.equal(gh.requests.filter((r) => r.params.q === Q.build).length, 8, "the queues every 2 minutes: at 0, 2, 4 ... 14");
    t = T0 + 15 * M;
    await feed.poll(); await feed.flowRead();
    assert.equal(flowAsks(gh), 2, "again at 15 minutes");
  } finally {
    await feed.close();
    await gh.close();
  }
});

test("the history is read once a day, at the start and 24 hours on", async () => {
  const gh = await startFakeGithub({ counts: LIVE_COUNTS, merged: [mergedPull("2026-12-01T08:00:00Z")] });
  let t = T0;
  const feed = await startFeed({ env: github(gh), port: 0, webRoot, log: () => {}, now: () => t });
  await feed.flowRead();
  try {
    await feed.historyRead();
    assert.equal(historyAsks(gh), 1, "asked once at the start");
    for (const at of [15 * M, 6 * H, 23 * H + 59 * M]) { t = T0 + at; await feed.poll(); await feed.flowRead(); await feed.historyRead(); }
    assert.equal(historyAsks(gh), 1, "not again within the day");
    t = T0 + 24 * H;
    await feed.poll(); await feed.flowRead();
    await feed.historyRead();
    assert.equal(historyAsks(gh), 2, "again a day on");
  } finally {
    await feed.close();
    await gh.close();
  }
});

test("a failed history read keeps the last month and all-time figures, is logged once, and is tried again an hour later", async () => {
  const gh = await startFakeGithub({ counts: LIVE_COUNTS, closed: [closedIssue("2026-11-20T09:00:00Z", 20)], merged: [mergedPull("2026-11-20T08:00:00Z")] });
  let t = T0;
  const logs = [];
  const feed = await startFeed({ env: github(gh), port: 0, webRoot, log: (l) => logs.push(l), now: () => t });
  await feed.flowRead();
  try {
    await feed.historyRead();
    const good = (await state(feed.port)).factory.factories[0];
    assert.deepEqual([good.month, good.allTime], [{ merged: 1, lead: "20 h" }, { merged: 1, lead: "20 h" }]);
    gh.failListsWith = 502;
    t = T0 + 24 * H;
    await feed.poll(); await feed.flowRead();
    await feed.historyRead();
    t = T0 + 24 * H + 30 * M;
    await feed.poll(); await feed.flowRead();
    await feed.historyRead();
    assert.deepEqual((await seeItDone(feed)).allTime, good.allTime, "the last good history stays up");
    assert.equal(historyAsks(gh), 2, "not tried again within the hour");
    assert.equal(logs.filter((l) => l.startsWith("github history:")).length, 1, "the failure is logged once");
    gh.failListsWith = null;
    gh.closed = [closedIssue("2026-11-20T09:00:00Z", 40)];
    t = T0 + 25 * H;
    await feed.poll(); await feed.flowRead();
    await feed.historyRead();
    assert.equal(historyAsks(gh), 3, "tried again an hour on");
    assert.equal((await seeItDone(feed)).allTime.lead, "40 h");
  } finally {
    await feed.close();
    await gh.close();
  }
});

test("the queues are read every 2 minutes, not every minute, failures included", async () => {
  const gh = await startFakeGithub({ counts: LIVE_COUNTS });
  let t = T0;
  const feed = await startFeed({ env: github(gh), port: 0, webRoot, log: () => {}, now: () => t });
  await feed.flowRead();
  const asks = () => gh.requests.filter((r) => r.params.q === Q.build).length;
  try {
    assert.equal(asks(), 1, "asked once at the start");
    t = T0 + M; await feed.poll(); await feed.flowRead();
    assert.equal(asks(), 1, "not again within the 2 minutes");
    gh.failWith = 403;
    t = T0 + 2 * M;
    await feed.poll(); await feed.flowRead();
    assert.equal(asks(), 2, "again at 2 minutes");
    t = T0 + 3 * M;
    await feed.poll(); await feed.flowRead();
    assert.equal(asks(), 2, "a failed read is not tried again the next minute");
  } finally {
    await feed.close();
    await gh.close();
  }
});

test("a failed GitHub poll keeps the last figures, is logged once, goes stale after 15 minutes and takes the card down", async () => {
  const gh = await startFakeGithub({ counts: { ...LIVE_COUNTS, [Q.build]: 1 }, stuckTitle: "Stuck one", pulls: [pull("build/1")] });
  let t = T0;
  const logs = [];
  const feed = await startFeed({ env: github(gh), port: 0, webRoot, log: (l) => logs.push(l), now: () => t });
  await feed.flowRead();
  try {
    const good = (await state(feed.port)).factory;
    assert.equal(good.stuck, 1);
    gh.failWith = 403; // rate limited
    t += 5 * 60_000;
    await feed.poll(); await feed.flowRead();
    t += 5 * 60_000;
    await feed.poll(); await feed.flowRead();
    let s = await state(feed.port);
    assert.deepEqual(s.factory, good, "the last good figures stay up");
    assert.ok(s.exceptions.some((e) => e.id === "factory"), "still fresh: the stuck card stays");
    const failures = logs.filter((l) => l.startsWith("github:") && l.includes("HTTP 403"));
    assert.equal(failures.length, 1, "the failure is logged once");
    t += 6 * 60_000;
    s = await state(feed.port);
    assert.equal(s.factory.stale, true, "stale after 15 minutes without a good poll");
    assert.equal(s.factory.stuck, 1);
    assert.deepEqual(s.exceptions, [], "stale figures raise no card");
    gh.failWith = null;
    t += 5 * 60_000;
    await feed.poll(); await feed.flowRead();
    s = await state(feed.port);
    assert.equal(s.factory.stale, false);
    assert.ok(logs.includes("github: reachable again"));
  } finally {
    await feed.close();
    await gh.close();
  }
});

test("a failed flow read keeps the last flow figures, is logged once, and goes stale after 30 minutes", async () => {
  const gh = await startFakeGithub({ counts: LIVE_COUNTS, closed: [closedIssue("2026-12-01T09:00:00Z", 5)] });
  let t = T0;
  const logs = [];
  const feed = await startFeed({ env: github(gh), port: 0, webRoot, log: (l) => logs.push(l), now: () => t });
  await feed.flowRead();
  try {
    const good = await seeItDone(feed);
    assert.equal(good.week.lead, "5 h");
    // The flow's searches fail; the queues' keep working.
    gh.failListsWith = 502;
    t = T0 + 15 * M;
    await feed.poll(); await feed.flowRead();
    t = T0 + 30 * M;
    await feed.poll(); await feed.flowRead();
    let s = await state(feed.port);
    assert.deepEqual(s.factory.factories[0].week, good.week, "the last good flow stays up, not yet stale");
    assert.equal(s.factory.stale, false);
    const failures = logs.filter((l) => l.startsWith("github flow:"));
    assert.equal(failures.length, 1, "the failure is logged once");
    t = T0 + 31 * M;
    await feed.poll(); await feed.flowRead();
    s = await state(feed.port);
    assert.equal(s.factory.flow.stale, true, "stale after 30 minutes without a good read");
    assert.equal(s.factory.factories[0].week.lead, "5 h");
    gh.failListsWith = null;
    gh.closed = [];
    t = T0 + 45 * M;
    await feed.poll(); await feed.flowRead();
    s = await state(feed.port);
    assert.equal(s.factory.flow.stale, false);
    assert.equal(s.factory.factories[0].week.lead, null, "no closes this week: nothing");
    assert.ok(logs.includes("github flow: reachable again"));
  } finally {
    await feed.close();
    await gh.close();
  }
});

test("before the first good GitHub poll there are no figures", async () => {
  const gh = await startFakeGithub({ counts: LIVE_COUNTS });
  gh.failWith = 500;
  const feed = await startFeed({ env: github(gh), port: 0, webRoot, log: () => {} });
  await feed.flowRead();
  try {
    const { factories, ...factory } = (await state(feed.port)).factory;
    assert.deepEqual(factory, { source: "live", stale: false, ready: false, flow: { stale: false, ready: false } });
    assert.deepEqual(factories.map((r) => [r.name, r.week.merged, r.week.lead, r.running]), [["See It Done", null, null, null], ["AWML", null, null, null]]);
  } finally {
    await feed.close();
    await gh.close();
  }
});

test("without a GitHub token the factory and the flow are samples, which raise no card, no red and no warning", async () => {
  const logs = [];
  const stateDir = tempDir();
  const t0 = T0;
  let t = t0;
  const feed = await startFeed({ env: {}, port: 0, webRoot, stateDir, log: (l) => logs.push(l), now: () => t });
  await feed.flowRead();
  try {
    for (let i = 1; i <= 30; i++) { t = t0 + i * H; await feed.poll(); await feed.flowRead(); }
    const s = await state(feed.port);
    assert.equal(s.factory.source, "sample");
    assert.equal(s.factory.ready, true);
    assert.equal(s.factory.stale, false);
    assert.ok(s.factory.stuck > 0);
    assert.equal(s.factory.flow.ready, true);
    assert.equal(typeof s.factory.factories[0].allTime.lead, "string");
    assert.deepEqual(s.factory.over, NONE_OVER);
    assert.equal(s.factory.warning, "");
    assert.deepEqual(s.exceptions, []);
    assert.equal(fs.existsSync(path.join(stateDir, "factory-history.json")), false, "samples are never sampled");
    assert.ok(logs.some((l) => l.includes("github not configured")));
  } finally {
    await feed.close();
    fs.rmSync(stateDir, { recursive: true, force: true });
  }
});

// --- The control limits and the warning line: an hourly sample of the live figures ----------

test("a figure is over its control limit from the 24th hourly sample, and the samples survive a feed restart", async () => {
  const stateDir = tempDir();
  const gh = await startFakeGithub({ counts: LIVE_COUNTS, pulls: [pull("build/1"), pull("build/2")], closed: [closedIssue("2026-12-01T09:00:00Z", 5)] });
  let t = T0;
  const env = github(gh);
  let feed = await startFeed({ env, port: 0, webRoot, stateDir, log: () => {}, now: () => t });
  await feed.flowRead();
  try {
    for (let i = 1; i <= 22; i++) { t = T0 + i * H; await feed.poll(); await feed.flowRead(); } // 23 samples
    gh.counts = { ...LIVE_COUNTS, [Q.build]: 20 };
    t += 30 * M;
    await feed.poll(); await feed.flowRead(); // within the hour: no sample
    let s = await state(feed.port);
    assert.deepEqual(s.factory.over, NONE_OVER, "23 samples: no limit yet");
    assert.equal(s.factory.warning, "");
    gh.counts = LIVE_COUNTS;
    t = T0 + 23 * H;
    await feed.poll(); await feed.flowRead(); // the 24th, every one the same
    assert.deepEqual((await state(feed.port)).factory.over, NONE_OVER, "at the limit is not over");
    await feed.close();

    const saved = JSON.parse(fs.readFileSync(path.join(stateDir, "factory-history.json"), "utf8"));
    assert.equal(saved.length, 24);
    assert.deepEqual(saved[23], { t: T0 + 23 * H, v: 2, new: 4, building: 8, inReview: 2, leadTime: 5 * H });

    gh.counts = { ...LIVE_COUNTS, [Q.build]: 14, [Q.new]: 6 };
    t += 10 * M;
    feed = await startFeed({ env, port: 0, webRoot, stateDir, log: () => {}, now: () => t });
    await feed.flowRead();
    s = await state(feed.port);
    assert.deepEqual(s.factory.over, { ...NONE_OVER, building: true, new: true }, "the samples were read back at start");
    assert.equal(s.factory.warning, "Building piling up · 14, usually 8 · New piling up · 6, usually 4");

    gh.failWith = 500;
    t += 16 * M;
    await feed.poll(); await feed.flowRead();
    s = await state(feed.port);
    assert.equal(s.factory.stale, true);
    assert.deepEqual(s.factory.over, NONE_OVER, "stale figures are never over");
    assert.equal(s.factory.warning, "", "and stale figures give no warning");
    assert.equal(JSON.parse(fs.readFileSync(path.join(stateDir, "factory-history.json"), "utf8")).length, 24, "a failed poll is not sampled");
  } finally {
    await feed.close();
    await gh.close();
    fs.rmSync(stateDir, { recursive: true, force: true });
  }
});

test("the warning names up to two stages over their limits, biggest excess first; the 7-day lead time turns red over its own", async () => {
  const stateDir = tempDir();
  // Every sample the same, so each limit is its usual: new 2, building 1, in review 1,
  // and a 5-hour lead time.
  fs.writeFileSync(path.join(stateDir, "factory-history.json"), JSON.stringify(seeded({ new: 2, building: 1, inReview: 1 })));
  const gh = await startFakeGithub({
    counts: { ...LIVE_COUNTS, [Q.new]: 4, [Q.build]: 6 },
    pulls: [pull("build/1"), pull("build/2"), pull("build/3"), pull("build/4")],
    closed: [closedIssue("2026-11-30T09:00:00Z", 9)],
  });
  const feed = await startFeed({ env: github(gh), port: 0, webRoot, stateDir, log: () => {}, now: () => T0 });
  await feed.flowRead();
  try {
    const s = await state(feed.port);
    // Over by: building 5, in review 3, new 2. The third is left out.
    assert.deepEqual(s.factory.over, { ...NONE_OVER, new: true, building: true, inReview: true, leadTime: true });
    assert.equal(s.factory.factories[0].week.lead, "9 h", "a 9-hour week against a steady 5 hours");
    assert.equal(s.factory.warning, "Building piling up · 6, usually 1 · In review piling up · 4, usually 1");
  } finally {
    await feed.close();
    await gh.close();
    fs.rmSync(stateDir, { recursive: true, force: true });
  }
});

test("a history file from before the factory's rebuild does not crash the feed: in review and the lead time keep their samples, the rest restart", async () => {
  const stateDir = tempDir();
  const old = Array.from({ length: 24 }, (_, i) => ({ t: T0 - (24 - i) * H, new: 1, refining: 30, ready: 8, building: 0, inReview: 2, needsMe: 0, leadTime: 5 * H }));
  fs.writeFileSync(path.join(stateDir, "factory-history.json"), JSON.stringify(old));
  const gh = await startFakeGithub({ counts: { ...LIVE_COUNTS, [Q.new]: 9, [Q.build]: 9 }, pulls: [pull("build/1"), pull("build/2"), pull("build/3")] });
  const feed = await startFeed({ env: github(gh), port: 0, webRoot, stateDir, log: () => {}, now: () => T0 });
  await feed.flowRead();
  try {
    const s = await state(feed.port);
    assert.deepEqual(s.factory.over, { ...NONE_OVER, inReview: true }, "in review keeps its old samples; new and building have none yet");
    assert.equal(s.factory.warning, "In review piling up · 3, usually 2");
    const saved = JSON.parse(fs.readFileSync(path.join(stateDir, "factory-history.json"), "utf8"));
    assert.equal(saved.length, 25);
    assert.deepEqual(saved[0], { t: old[0].t, v: 2, inReview: 2, leadTime: 5 * H }, "written back in the new shape");
  } finally {
    await feed.close();
    await gh.close();
    fs.rmSync(stateDir, { recursive: true, force: true });
  }
});

test("a broken history file starts afresh", async () => {
  const stateDir = tempDir();
  fs.writeFileSync(path.join(stateDir, "factory-history.json"), "{ not json");
  const gh = await startFakeGithub({ counts: LIVE_COUNTS });
  const feed = await startFeed({ env: github(gh), port: 0, webRoot, stateDir, log: () => {}, now: () => T0 });
  await feed.flowRead();
  try {
    assert.deepEqual((await state(feed.port)).factory.over, NONE_OVER);
    assert.equal(JSON.parse(fs.readFileSync(path.join(stateDir, "factory-history.json"), "utf8")).length, 1);
  } finally {
    await feed.close();
    await gh.close();
    fs.rmSync(stateDir, { recursive: true, force: true });
  }
});

test("the feed leaves workflow changes out of every window, and keeps what it learned in its state directory across a restart", async () => {
  const stateDir = tempDir();
  const gh = await startFakeGithub({
    counts: LIVE_COUNTS,
    closed: [closedIssue("2026-12-01T09:00:02Z", 5, 10), closedIssue("2026-12-01T08:00:02Z", 50, 11)],
    merged: [mergedPull("2026-12-01T09:00:00Z", 20), mergedPull("2026-12-01T08:00:00Z", 21)],
    files: { 21: [".github/workflows/build.yml"] },
    timelines: { 10: [mentionedBy(20, "2026-12-01T09:00:00Z")], 11: [mentionedBy(21, "2026-12-01T08:00:00Z")] },
  });
  const lookups = () => gh.requests.filter((r) => /\/(files|timeline)$/.test(r.path)).length;
  let feed = await startFeed({ env: github(gh), port: 0, webRoot, stateDir, log: () => {}, now: () => T0 });
  await feed.flowRead();
  try {
    await feed.historyRead();
    const row = await seeItDone(feed);
    assert.deepEqual([row.week, row.allTime], [{ lead: "5 h", merged: 1 }, { lead: "5 h", merged: 1 }]);
    assert.equal(lookups(), 4, "each pull request and issue asked about once, the flow and the history together");
    await feed.close();
    gh.requests.length = 0;
    feed = await startFeed({ env: github(gh), port: 0, webRoot, stateDir, log: () => {}, now: () => T0 });
    await feed.flowRead();
    await feed.historyRead();
    assert.equal(lookups(), 0, "nothing asked again after a restart");
    assert.deepEqual((await seeItDone(feed)).week, { lead: "5 h", merged: 1 });
  } finally {
    await feed.close();
    await gh.close();
    fs.rmSync(stateDir, { recursive: true, force: true });
  }
});

test("a failed lookup keeps the last flow figures", async () => {
  const gh = await startFakeGithub({ counts: LIVE_COUNTS, merged: [mergedPull("2026-12-01T09:00:00Z", 20)] });
  let t = T0;
  const logs = [];
  const feed = await startFeed({ env: github(gh), port: 0, webRoot, log: (l) => logs.push(l), now: () => t });
  await feed.flowRead();
  try {
    await feed.historyRead();
    assert.equal((await seeItDone(feed)).week.merged, 1);
    gh.merged.push(mergedPull("2026-12-01T10:05:00Z", 21));
    gh.failLookupsWith = 502;
    t = T0 + 15 * M;
    await feed.poll(); await feed.flowRead();
    assert.equal((await seeItDone(feed)).week.merged, 1, "the last good figures stay up");
    assert.ok(logs.some((l) => l.startsWith("github flow:") && l.includes("HTTP 502")));
  } finally {
    await feed.close();
    await gh.close();
  }
});
