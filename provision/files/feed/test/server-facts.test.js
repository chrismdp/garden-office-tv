// The feed's new inputs: the Mac's facts file (meetings, travel, talks, agents, builds,
// posts) in its state directory, the package camera's parcel from Home Assistant, the screen's
// modes (end of day, call mode), the test hooks that raise each of them, and the watchdog's
// never-a-heartbeat case.
import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { startFeed } from "../server.js";
import { startFakeHa } from "./fake-ha.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const webRoot = path.resolve(here, "../../web");
const MIN = 60_000;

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
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(check, what, ms = 2000) {
  const end = Date.now() + ms;
  while (!(await check())) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await sleep(10);
  }
}
const iso = (t) => new Date(t).toISOString();

function withFacts(facts) {
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "ff-facts-"));
  if (facts) fs.writeFileSync(path.join(stateDir, "facts.json"), JSON.stringify(facts));
  return stateDir;
}

test("the feed reads facts.json in its state directory: the cards, their ranks, and call mode", async () => {
  // Monday 30 November 2026, 10:00 London.
  const t = Date.parse("2026-11-30T10:00:00Z");
  const stateDir = withFacts({
    generated_at: iso(t - 2 * MIN),
    meetings: [
      { start: iso(t - 5 * MIN), end: iso(t + 25 * MIN), title: "Stand-up", with: "Team", kind: "video", leave_by: null, train: null },
      { start: iso(t + 7 * MIN), end: iso(t + 37 * MIN), title: "Design review", with: "Sarah", kind: "video", leave_by: null, train: null },
      {
        start: iso(t + 120 * MIN), end: iso(t + 180 * MIN), title: "Client visit", with: "Acme", kind: "in_person", leave_by: iso(t + 8 * MIN),
        train: { from: "Guildford", to: "Waterloo", departs: iso(t + 42 * MIN), expected: iso(t + 54 * MIN), status: "delayed", delay_min: 12, platform: "2" },
      },
    ],
    agents_waiting: [{ name: "Ada", since: iso(t - 35 * MIN), what: "Which venue?" }],
    posts_hot: [{ title: "Most AI pilots fail", since: iso(t - 3 * 60 * MIN), platform: "linkedin", metric: "impressions", reach: 2400, today: 900, usual: 300 }],
  });
  const feed = await startFeed({ env: {}, port: 0, webRoot, stateDir, log: () => {}, now: () => t });
  try {
    const state = (await call(feed.port, "/api/state")).body;
    assert.deepEqual(state.facts, { source: "live" });
    assert.deepEqual(state.exceptions, [
      { id: "leave", rank: 1, text: "Leave in 8 min · 10:42 train delayed 12 min", why: "Platform 2", urgent: true, leaveAt: t + 8 * MIN },
      { id: "meeting", rank: 2, text: "Meeting in 7 min · Sarah", why: "Video call at 10:07", urgent: true },
      { id: "agent", rank: 4, text: "Ada waiting 35 min · Which venue?", why: null, urgent: true },
    ]);
    assert.equal(state.screen.call, true, "the stand-up is in progress");
    assert.equal(state.screen.evening, null);
  } finally {
    await feed.close();
    fs.rmSync(stateDir, { recursive: true, force: true });
  }
});

test("a stale facts file raises nothing and says so; no file says nothing", async () => {
  const t = Date.parse("2026-11-30T10:00:00Z");
  const stateDir = withFacts({
    generated_at: iso(t - 11 * MIN),
    meetings: [{ start: iso(t - 5 * MIN), end: iso(t + 25 * MIN), title: "Stand-up", with: null, kind: "video" }],
    agents_waiting: [{ name: "Ada", since: iso(t - 35 * MIN), what: null }],
  });
  const feed = await startFeed({ env: {}, port: 0, webRoot, stateDir, log: () => {}, now: () => t });
  try {
    const state = (await call(feed.port, "/api/state")).body;
    assert.deepEqual(state.facts, { source: "stale" });
    assert.deepEqual(state.exceptions, []);
    assert.equal(state.screen.call, false);
  } finally {
    await feed.close();
    fs.rmSync(stateDir, { recursive: true, force: true });
  }
  const none = await startFeed({ env: {}, port: 0, webRoot, stateDir: withFacts(null), log: () => {}, now: () => t });
  try {
    assert.deepEqual((await call(none.port, "/api/state")).body.facts, { source: "none" });
  } finally {
    await none.close();
  }
});

test("night from 20:00; the voice assistant wakes the full screen for three hours, or brings night on early", async () => {
  let t = Date.parse("2026-11-30T21:00:00Z");
  const feed = await startFeed({ env: {}, port: 0, webRoot, log: () => {}, now: () => t });
  const evening = async () => (await call(feed.port, "/api/state")).body.screen.evening;
  try {
    assert.equal(await evening(), "night");
    let r = await call(feed.port, "/api/screen", { mode: "full" });
    assert.deepEqual([r.status, r.body], [200, { screen: "full", fullUntil: "2026-12-01T00:00:00.000Z" }]);
    assert.equal(await evening(), null);
    t = Date.parse("2026-12-01T00:00:00Z");
    assert.equal(await evening(), "night", "back after three hours");
    t = Date.parse("2026-12-01T19:00:00Z");
    r = await call(feed.port, "/api/screen", { mode: "night" });
    assert.deepEqual(r.body, { screen: "night", fullUntil: null });
    t = Date.parse("2026-12-02T07:00:00Z");
    assert.equal(await evening(), null, "morning");
    t = Date.parse("2026-12-02T21:00:00Z");
    await call(feed.port, "/api/screen", { mode: "full" });
    await call(feed.port, "/api/screen", { mode: "auto" });
    assert.equal(await evening(), "night");
    assert.equal((await call(feed.port, "/api/screen", { mode: "off" })).status, 400);
  } finally {
    await feed.close();
  }
});

test("the end of the day: the done count from 18:00, then the dim", async () => {
  let t = Date.parse("2026-11-30T18:05:00Z");
  const feed = await startFeed({ env: {}, port: 0, webRoot, log: () => {}, now: () => t });
  try {
    let screen = (await call(feed.port, "/api/state")).body.screen;
    assert.equal(screen.evening, "done");
    assert.equal(typeof screen.doneToday, "number", "the sample's count");
    t = Date.parse("2026-11-30T18:25:00Z");
    screen = (await call(feed.port, "/api/state")).body.screen;
    assert.equal(screen.evening, "dim");
  } finally {
    await feed.close();
  }
});

test("the test hooks raise each new card, and set call mode and the evening", async () => {
  const logs = [];
  const feed = await startFeed({ env: {}, port: 0, webRoot, log: (l) => logs.push(l) });
  try {
    for (const rule of ["leave", "meeting", "agent", "build", "talk", "post", "parcel"]) {
      const r = await call(feed.port, "/test/exceptions", { rule, on: true });
      assert.equal(r.status, 200, rule);
      assert.ok(r.body.some((e) => e.id === rule) || r.body.length === 3, `${rule} raised`);
      await call(feed.port, "/test/exceptions", { clear: true });
    }
    let r = await call(feed.port, "/test/exceptions", { rule: "parcel", on: true });
    const parcel = r.body.find((e) => e.id === "parcel");
    assert.equal(parcel.text, "Parcel at the door");
    const still = await call(feed.port, parcel.image);
    assert.equal(still.status, 200, "a sample still without Home Assistant");
    assert.equal(still.type, "image/svg+xml");

    r = await call(feed.port, "/test/screen", { call: "on", evening: "dim" });
    assert.equal(r.status, 200);
    let state = (await call(feed.port, "/api/state")).body;
    assert.deepEqual([state.screen.call, state.screen.evening], [true, "dim"]);
    await call(feed.port, "/test/screen", { call: "off", evening: "off" });
    state = (await call(feed.port, "/api/state")).body;
    assert.deepEqual([state.screen.call, state.screen.evening], [false, null]);
    await call(feed.port, "/test/screen", { evening: "night" });
    assert.equal((await call(feed.port, "/api/state")).body.screen.evening, "night");
    await call(feed.port, "/test/screen", { call: "auto", evening: "auto" });
    assert.equal((await call(feed.port, "/test/screen", { call: "maybe" })).status, 400);
    assert.equal((await call(feed.port, "/test/screen", { decisions: 4 })).status, 400, "the decisions count is no longer a setting");
  } finally {
    await feed.close();
  }
});

test("a parcel seen by the package camera shows its card with a still, for a new event only", async () => {
  const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 0xff, 0xd9]);
  const asked = [];
  const ha = await startFakeHa({
    onHttp(req, res) {
      asked.push({ url: req.url, auth: req.headers.authorization });
      if (req.url !== "/api/camera_proxy/camera.front_door_package_camera") { res.writeHead(404); return res.end(); }
      res.writeHead(200, { "Content-Type": "image/jpeg" });
      res.end(jpeg);
    },
  });
  const logs = [];
  const feed = await startFeed({ env: { HA_URL: ha.url, HA_TOKEN: "test-token" }, port: 0, webRoot, log: (l) => logs.push(l) });
  try {
    await until(() => logs.some((l) => l.startsWith("home assistant: connected")), "Home Assistant");
    const state = async () => (await call(feed.port, "/api/state")).body;
    ha.push({ a: { "event.hall_front_door_package": { s: iso(Date.now() - 30_000) } } });
    await sleep(100);
    assert.equal((await state()).exceptions.some((e) => e.id === "parcel"), false, "the state at connect is history");
    const seen = Date.now() - 2000;
    ha.push({ c: { "event.hall_front_door_package": { "+": { s: iso(seen) } } } });
    await until(async () => (await state()).exceptions.find((e) => e.id === "parcel")?.image, "the parcel card with its still");
    const card = (await state()).exceptions.find((e) => e.id === "parcel");
    assert.equal(card.urgent, false);
    assert.deepEqual(asked.map((a) => a.auth), ["Bearer test-token"], "one still, with the token");
    const still = await call(feed.port, card.image);
    assert.equal(still.type, "image/jpeg");
    assert.deepEqual(still.raw, jpeg);
    assert.ok(logs.some((l) => l.startsWith("parcel: the package camera saw a parcel")), logs.join("\n"));
  } finally {
    await feed.close();
    await ha.close();
  }
});

test("the watchdog restarts a kiosk whose page never sent a heartbeat to this feed", async () => {
  let t = Date.parse("2026-11-28T12:00:00Z");
  const logs = [];
  const feed = await startFeed({ env: {}, port: 0, webRoot, log: (l) => logs.push(l), now: () => t });
  try {
    t += 2 * MIN;
    assert.deepEqual((await call(feed.port, "/api/watchdog", { kiosk: true })).body, { restart: false }, "120 seconds");
    t += 5000;
    assert.deepEqual((await call(feed.port, "/api/watchdog", { kiosk: false })).body, { restart: false }, "the kiosk is not running");
    assert.deepEqual((await call(feed.port, "/api/watchdog", { kiosk: true })).body, { restart: true });
    assert.ok(logs.some((l) => l.startsWith("watchdog: no heartbeat from the screen since the feed started 125 s ago")), logs.join("\n"));
  } finally {
    await feed.close();
  }
});
