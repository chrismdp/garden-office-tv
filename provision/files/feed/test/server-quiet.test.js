// The feed's quiet-screen state: the exceptions board (with a test hook that raises and
// clears each rule), the portfolio, Chris's goals, and Chris's photos.
import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { startFeed } from "../server.js";
import { RULES } from "../lib/exceptions.js";
import { SCENARIOS } from "../lib/exception-scenarios.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const webRoot = path.resolve(here, "../../web");

function call(port, pathname, body) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { host: "127.0.0.1", port, path: pathname, method: body ? "POST" : "GET", headers: { Host: `127.0.0.1:${port}`, "Content-Type": "application/json" } },
      (res) => {
        const chunks = [];
        res.on("data", (chunk) => chunks.push(chunk));
        res.on("end", () => {
          const raw = Buffer.concat(chunks);
          const type = res.headers["content-type"] ?? "";
          resolve({ status: res.statusCode, type, raw, body: type.startsWith("application/json") ? JSON.parse(raw.toString("utf8")) : null });
        });
      },
    );
    req.on("error", reject);
    if (body) req.write(JSON.stringify(body));
    req.end();
  });
}

test("every rule has a test scene that raises it", () => {
  for (const [id, rule] of Object.entries(RULES)) {
    const fired = rule(SCENARIOS[id](new Date()));
    assert.equal(fired?.id, id, `scene for ${id}`);
  }
});

test("sample data raises no exceptions; the test hook raises and clears each rule, three at most", async () => {
  const feed = await startFeed({ env: {}, port: 0, webRoot, log: () => {} });
  try {
    let state = (await call(feed.port, "/api/state")).body;
    assert.deepEqual(state.exceptions, []);

    let r = await call(feed.port, "/test/exceptions", { rule: "car", on: true });
    assert.equal(r.status, 200);
    assert.deepEqual(r.body, [{ id: "car", rank: 8, text: "Car not plugged in", why: "Nothing on the charger overnight", urgent: false }]);

    for (const rule of ["stuck", "talk", "rain"]) await call(feed.port, "/test/exceptions", { rule, on: true });
    state = (await call(feed.port, "/api/state")).body;
    assert.deepEqual(state.exceptions.map((e) => e.id), ["rain", "car", "talk"], "ranked, three at most");

    await call(feed.port, "/test/exceptions", { rule: "car", on: false });
    state = (await call(feed.port, "/api/state")).body;
    assert.deepEqual(state.exceptions.map((e) => e.id), ["rain", "talk", "stuck"]);

    assert.equal((await call(feed.port, "/test/exceptions", { rule: "markets", on: true })).status, 400, "the portfolio table shows the markets now");

    assert.equal((await call(feed.port, "/test/exceptions", { rule: "teatime", on: true })).status, 400);
    r = await call(feed.port, "/test/exceptions", { clear: true });
    assert.deepEqual(r.body, []);
  } finally {
    await feed.close();
  }
});

test("without tokens the portfolio and the goals are sample data", async () => {
  const feed = await startFeed({ env: {}, port: 0, webRoot, log: () => {} });
  try {
    const state = (await call(feed.port, "/api/state")).body;
    assert.equal(state.markets.source, "sample");
    assert.equal(typeof state.markets.total.day, "number");
    assert.equal(state.goals.source, "sample");
    assert.equal(state.goals.ready, true);
    assert.equal(state.goals.stale, false);
    assert.ok(state.goals.today.length > 0 && state.goals.week.length > 0);
    assert.equal("reading" in state, false, "the reading list is gone");
  } finally {
    await feed.close();
  }
});

test("the feed lists Chris's photos and serves only those, on the local address", async () => {
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "ff-photos-"));
  fs.mkdirSync(path.join(stateDir, "photos"));
  const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xd9]);
  fs.writeFileSync(path.join(stateDir, "photos", "B1C2-D3.jpg"), jpeg);
  fs.writeFileSync(path.join(stateDir, "photos", "notes.txt"), "no");
  fs.writeFileSync(path.join(stateDir, "photos", ".hidden.jpg"), jpeg);
  fs.writeFileSync(path.join(stateDir, "secret.jpg"), jpeg);
  const feed = await startFeed({ env: {}, port: 0, webRoot, stateDir, log: () => {} });
  try {
    const state = (await call(feed.port, "/api/state")).body;
    assert.deepEqual(state.photos, ["/photos/B1C2-D3.jpg"]);
    const photo = await call(feed.port, "/photos/B1C2-D3.jpg");
    assert.equal(photo.status, 200);
    assert.equal(photo.type, "image/jpeg");
    assert.deepEqual(photo.raw, jpeg);
    for (const p of ["/photos/notes.txt", "/photos/.hidden.jpg", "/photos/..%2Fsecret.jpg", "/photos/../secret.jpg", "/photos/missing.jpg"]) {
      assert.equal((await call(feed.port, p)).status, 404, p);
    }
  } finally {
    await feed.close();
    fs.rmSync(stateDir, { recursive: true, force: true });
  }
});

test("with no photos the list is empty", async () => {
  const feed = await startFeed({ env: {}, port: 0, webRoot, log: () => {} });
  try {
    assert.deepEqual((await call(feed.port, "/api/state")).body.photos, []);
  } finally {
    await feed.close();
  }
});

test("with many projects the floor shows those being worked on and the most recently active, and counts no others", async () => {
  const projects = Array.from({ length: 14 }, (_, i) => ({
    id: `p${i}`, name: `P${i}`, archivedAt: null, queued: i === 12, workAsked: i === 13 ? { at: "2026-11-27T09:00:00Z" } : null,
  }));
  const tasks = projects.slice(0, 10).map((p, i) => ({ id: `t${i}`, projectId: p.id, doneAt: new Date(Date.UTC(2026, 10, 1 + i)).toISOString() }));
  const sid = http.createServer((req, res) => {
    const body = {
      "/api/projects": { projects },
      "/api/decisions": { decisions: [] },
      "/api/tasks": { tasks },
    }[req.url.split("?")[0]];
    res.writeHead(body ? 200 : 404, { "Content-Type": "application/json" });
    res.end(JSON.stringify(body ?? {}));
  });
  await new Promise((resolve) => sid.listen(0, "127.0.0.1", resolve));
  const feed = await startFeed({ env: { SID_URL: `http://127.0.0.1:${sid.address().port}`, SID_TOKEN: "t" }, port: 0, webRoot, log: () => {} });
  try {
    const state = (await call(feed.port, "/api/state")).body;
    const shown = state.world.projects.map((p) => p.id).sort();
    assert.deepEqual(shown, ["p12", "p13", "p3", "p4", "p5", "p6", "p7", "p8", "p9"].sort());
    assert.equal("overflow" in state.world, false);
    assert.deepEqual(state.goals, { source: "live", stale: false, ready: false }, "no goals while See It Done cannot give them");
  } finally {
    await feed.close();
    sid.close();
  }
});

test("the waiting decisions are cards, oldest first, two at most, named by project, never urgent; no decisions count", async () => {
  const day = 24 * 60 * 60_000;
  const t0 = Date.parse("2026-11-30T10:00:00Z");
  const asked = (days) => new Date(t0 - days * day).toISOString();
  const decisions = [
    { id: 1, question: "Pick the colour", projectId: "p1", createdAt: asked(2) },
    { id: 2, question: "Which supplier?", projectId: null, createdAt: asked(5) },
    { id: 3, question: "Ship it?", projectId: "p1", createdAt: asked(1) },
    { id: 4, question: "Later", projectId: null, createdAt: asked(1), snoozedUntil: asked(-1) },
  ];
  const sid = http.createServer((req, res) => {
    const body = {
      "/api/projects": { projects: [{ id: "p1", name: "Garden Shed", archivedAt: null }] },
      "/api/decisions": { decisions },
      "/api/tasks": { tasks: [] },
    }[req.url.split("?")[0]];
    res.writeHead(body ? 200 : 404, { "Content-Type": "application/json" });
    res.end(JSON.stringify(body ?? {}));
  });
  await new Promise((resolve) => sid.listen(0, "127.0.0.1", resolve));
  const feed = await startFeed({ env: { SID_URL: `http://127.0.0.1:${sid.address().port}`, SID_TOKEN: "t" }, port: 0, webRoot, log: () => {}, now: () => t0 });
  try {
    const state = (await call(feed.port, "/api/state")).body;
    assert.deepEqual(state.exceptions, [
      { id: "decision-2", rank: 12, text: "Which supplier?", why: "Waiting 5 days", urgent: false },
      { id: "decision-1", rank: 12, text: "Pick the colour", why: "Garden Shed \u00b7 +1 more decision", urgent: false },
    ]);
    assert.equal("decisionsWaiting" in state.world, false, "the screen no longer shows a count");
  } finally {
    await feed.close();
    sid.close();
  }
});

test("the feed shows Chris's goals from See It Done, grouped for the page; a failed fetch keeps them, logs once and goes stale", async () => {
  let goalsUp = true;
  const g = (id, title) => ({ id, title, state: "open", dueDate: null, projectName: "P", updatedAt: null });
  const groups = [
    { id: "missed", label: "Missed", goals: [g("g1", "Late one")] },
    { id: "today", label: "Today", goals: [g("g2", "Due today")] },
    { id: "month", label: "This month", goals: [g("g3", "This month's")] },
    { id: "later", label: "Later", goals: [g("g4", "Some day")] },
  ];
  const sid = http.createServer((req, res) => {
    const body = {
      "/api/projects": { projects: [] },
      "/api/decisions": { decisions: [] },
      "/api/tasks": { tasks: [] },
      "/api/goals": goalsUp ? { groups, hasOthers: false } : null,
    }[req.url.split("?")[0]];
    res.writeHead(body ? 200 : 503, { "Content-Type": "application/json" });
    res.end(JSON.stringify(body ?? {}));
  });
  await new Promise((resolve) => sid.listen(0, "127.0.0.1", resolve));
  let t = Date.parse("2026-11-30T10:00:00Z");
  const logs = [];
  const feed = await startFeed({ env: { SID_URL: `http://127.0.0.1:${sid.address().port}`, SID_TOKEN: "t" }, port: 0, webRoot, log: (l) => logs.push(l), now: () => t });
  try {
    const state = (await call(feed.port, "/api/state")).body;
    assert.deepEqual(state.goals, {
      source: "live", stale: false, ready: true,
      today: [{ title: "Late one", overdue: true }, { title: "Due today", overdue: false }],
      week: [], month: ["This month's"], quarter: [], year: [],
    });
    goalsUp = false;
    t += 60_000;
    await feed.poll();
    t += 60_000;
    await feed.poll();
    let goals = (await call(feed.port, "/api/state")).body.goals;
    assert.deepEqual(goals.today, state.goals.today, "the last good goals stay up");
    assert.equal(goals.stale, false);
    assert.equal(logs.filter((l) => l.includes("/api/goals")).length, 1, "the failure is logged once");
    t += 5 * 60_000;
    goals = (await call(feed.port, "/api/state")).body.goals;
    assert.equal(goals.stale, true, "stale after five minutes without a good fetch");
    assert.deepEqual(goals.month, ["This month's"]);
  } finally {
    await feed.close();
    sid.close();
  }
});

test("the feed reads the investments file in its state directory: the table and the big movers, never a card", async () => {
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "ff-markets-"));
  fs.writeFileSync(path.join(stateDir, "investments.json"), JSON.stringify({
    fetched_at: new Date().toISOString(), total: { day_change_pct: -3.1, week_change_pct: -2.04, all_time_pct: 11.96 },
    accounts: [{ name: "ISA", day_change_pct: -3.3, week_change_pct: -1.5, all_time_pct: 8 }],
    movers: [{ name: "Tencent", day_change_pct: -6.2 }, { name: "Global", day_change_pct: -2.9 }], headline: "China tech sell-off",
  }));
  const feed = await startFeed({ env: {}, port: 0, webRoot, stateDir, log: () => {} });
  try {
    const state = (await call(feed.port, "/api/state")).body;
    assert.equal(state.markets.source, "live");
    assert.deepEqual(state.markets.total, { week: -2, day: -3.1, allTime: 12 });
    assert.deepEqual(state.markets.accounts, [{ name: "ISA", week: -1.5, day: -3.3, allTime: 8 }]);
    assert.deepEqual(state.markets.movers, [{ name: "Tencent", day: -6.2 }]);
    assert.deepEqual(state.exceptions, []);
  } finally {
    await feed.close();
    fs.rmSync(stateDir, { recursive: true, force: true });
  }
});

test("an old investments file shows as stale, never as the sample; no file shows the sample, labelled so", async () => {
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "ff-markets-"));
  const file = path.join(stateDir, "investments.json");
  fs.writeFileSync(file, JSON.stringify({
    fetched_at: new Date(Date.now() - 6 * 24 * 3_600_000).toISOString(), total: { day_change_pct: -3.1 }, movers: [],
  }));
  const logs = [];
  const feed = await startFeed({ env: {}, port: 0, webRoot, stateDir, log: (l) => logs.push(l) });
  try {
    let state = (await call(feed.port, "/api/state")).body;
    assert.deepEqual(state.markets, { source: "stale", label: "Portfolio", dayLabel: "Today", total: { week: null, day: null, allTime: null }, accounts: [], movers: [] });
    assert.deepEqual(state.exceptions, []);
  } finally {
    await feed.close();
  }
  fs.rmSync(file);
  const empty = await startFeed({ env: {}, port: 0, webRoot, stateDir, log: () => {} });
  try {
    const state = (await call(empty.port, "/api/state")).body;
    assert.equal(state.markets.source, "sample");
    assert.equal(state.markets.label, "Portfolio · sample");
  } finally {
    await empty.close();
    fs.rmSync(stateDir, { recursive: true, force: true });
  }
});

test("the watchdog asks for a kiosk restart after 60 seconds without a heartbeat, but not during a takeover", async () => {
  let t = Date.parse("2026-11-28T12:00:00Z");
  const logs = [];
  const feed = await startFeed({ env: {}, port: 0, webRoot, log: (l) => logs.push(l), now: () => t });
  try {
    assert.deepEqual((await call(feed.port, "/api/watchdog", {})).body, { restart: false }, "no page yet");
    t += 10 * 60_000;
    assert.deepEqual((await call(feed.port, "/api/watchdog", {})).body, { restart: false }, "still no page, so nothing to restart");
    assert.equal((await call(feed.port, "/api/heartbeat", {})).status, 200);
    t += 30_000;
    assert.deepEqual((await call(feed.port, "/api/watchdog", {})).body, { restart: false });
    await call(feed.port, "/test/door", { event: "person-on" });
    t += 60_000;
    assert.deepEqual((await call(feed.port, "/api/watchdog", {})).body, { restart: false }, "the takeover is showing");
    await call(feed.port, "/test/door", { event: "clear" });
    assert.deepEqual((await call(feed.port, "/api/watchdog", {})).body, { restart: true });
    assert.ok(logs.some((l) => l.startsWith("watchdog: no heartbeat from the screen for 90 s")), logs.join("\n"));
    assert.deepEqual((await call(feed.port, "/api/watchdog", {})).body, { restart: false }, "once, then it waits");
  } finally {
    await feed.close();
  }
});
