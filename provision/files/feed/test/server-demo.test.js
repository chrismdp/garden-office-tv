// Demo mode, for photographing the screen: while it is on, nothing live reaches the page (Home
// Assistant, the facts file, the portfolio, Chris's photos, the cameras, the door), a phone's
// AirPlay picture still shows, and it ends by itself.
import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { startFeed } from "../server.js";
import { RANK } from "../lib/exceptions.js";
import { startFakeHa } from "./fake-ha.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const webRoot = path.resolve(here, "../../web");
const MIN = 60_000;
const SECRET = "Zebedee"; // planted in every live source; never in the demo's state

function call(port, pathname, body) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { host: "127.0.0.1", port, path: pathname, method: body ? "POST" : "GET", headers: { Host: `127.0.0.1:${port}`, "Content-Type": "application/json" } },
      (res) => {
        const chunks = [];
        res.on("data", (chunk) => chunks.push(chunk));
        res.on("end", () => {
          const raw = Buffer.concat(chunks).toString("utf8");
          resolve({ status: res.statusCode, raw, body: (res.headers["content-type"] ?? "").startsWith("application/json") ? JSON.parse(raw) : null });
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

test("demo mode shows only made-up data and stock photos, refuses the live pictures, and ends by itself", async () => {
  // Monday 30 November 2026, 10:00 London: a call in progress, a parcel and an agent waiting.
  let t = Date.parse("2026-11-30T10:00:00Z");
  const iso = (ms) => new Date(ms).toISOString();
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "ff-demo-"));
  const demoDir = fs.mkdtempSync(path.join(os.tmpdir(), "ff-demo-photos-"));
  fs.mkdirSync(path.join(stateDir, "photos"));
  fs.writeFileSync(path.join(stateDir, "photos", `${SECRET}-family.jpg`), "family");
  fs.writeFileSync(path.join(demoDir, "lake.jpg"), "lake");
  fs.writeFileSync(path.join(stateDir, "facts.json"), JSON.stringify({
    generated_at: iso(t - MIN),
    meetings: [{ start: iso(t - 5 * MIN), end: iso(t + 25 * MIN), title: `${SECRET} call`, with: SECRET, kind: "video" }],
    agents_waiting: [{ name: SECRET, since: iso(t - 35 * MIN), what: SECRET }],
  }));
  fs.writeFileSync(path.join(stateDir, "investments.json"), JSON.stringify({
    fetched_at: iso(t - MIN),
    total: { day_change_pct: 33.3, week_change_pct: 33.3, all_time_pct: 33.3 },
    accounts: [{ name: SECRET, day_change_pct: 1, week_change_pct: 1, all_time_pct: 1 }],
    movers: [{ name: SECRET, day_change_pct: 9 }],
  }));
  const ha = await startFakeHa();
  const feed = await startFeed({
    env: { HA_URL: ha.url, HA_TOKEN: "test-token", DEMO_PHOTOS_DIR: demoDir },
    port: 0, webRoot, stateDir, log: () => {}, now: () => t,
  });
  try {
    await until(async () => (await call(feed.port, "/api/state")).body.ha.connected, "Home Assistant");
    ha.push({ a: { "sensor.office_sensor_temperature": { s: "33.3", a: { friendly_name: SECRET } } } });
    await call(feed.port, "/test/door", { event: "ring" });
    await call(feed.port, "/test/exceptions", { rule: "agent", on: true });
    await call(feed.port, "/api/spotify", { event: "track_changed", name: SECRET, artists: SECRET, durationMs: "200000" });
    await call(feed.port, "/api/spotify", { event: "playing", positionMs: "0" });
    assert.equal((await call(feed.port, "/api/display", { title: "For the screen", text: `Ring ${SECRET}` })).status, 200);
    let state = (await call(feed.port, "/api/state")).raw;
    assert.ok(state.includes(SECRET) && state.includes("33.3"), "the live state carries the planted values");
    assert.equal(JSON.parse(state).takeover.active, true);

    // On, for 10 minutes.
    let r = await call(feed.port, "/test/demo", { minutes: 10 });
    assert.equal(r.status, 200);
    assert.deepEqual(r.body, { on: true, until: iso(t + 10 * MIN) });
    state = (await call(feed.port, "/api/state")).raw;
    assert.ok(!state.includes(SECRET) && !state.includes("33.3"), "nothing live in the demo's state");
    const demo = JSON.parse(state);
    assert.ok(demo.demo);
    assert.deepEqual(demo.photos, ["/demo-photos/lake.jpg"]);
    assert.equal(demo.screen.evening, null, "the full screen, whatever the time");
    await call(feed.port, "/test/screen", { evening: "night" });
    assert.equal((await call(feed.port, "/api/state")).body.screen.evening, "night", "the night clock, to photograph");
    await call(feed.port, "/test/screen", { evening: "auto" });
    assert.equal(demo.takeover.active, false, "the door stays hidden");
    assert.equal(demo.spotify, null, "nor what Chris is listening to");
    assert.deepEqual(demo.exceptions, [
      { id: "load", rank: RANK.load, text: "VPS and Mac busy", why: "VPS 7.8 / 6.4 / 3.2 · Mac 14.2 / 11.5 / 9.8", urgent: false },
      { id: "decision-d-d1", rank: RANK.decisions, text: "AWML needs your answer on #58: Keep the old step names?", why: "AWML: build", urgent: false },
      { id: "needs-214", rank: RANK.needs, text: "See It Done #214 needs you", why: "Add a dark mode to the settings page", urgent: false },
    ], "busy machines, a made-up decision and a made-up ask");
    assert.deepEqual(demo.factory.factories.map((r) => [r.name, r.week, r.month, r.allTime, r.behind, r.trend]), [
      ["See It Done", { merged: 147, lead: "9 h" }, { merged: 705, lead: "11 h" }, { merged: 2380, lead: "14 h" }, true, "faster"],
      ["AWML", { merged: 34, lead: "6 h" }, { merged: 96, lead: "5 h" }, { merged: 312, lead: "5 h" }, false, "slower"],
    ], "the table in both its colours");
    assert.deepEqual(Object.keys(demo.factory).sort(), ["buildsFixes", "factories", "flow", "held", "limits", "oldestPullMs", "openIssues", "ready", "runners", "source", "stale", "sweepAt", "sweepLate", "warning"], "nothing the screen no longer shows");
    for (const period of ["today", "week", "month"]) assert.equal(demo.goals[period].length, 3, `three goals ${period}`);
    assert.equal(demo.screen.call, false);
    for (const part of [demo.world, demo.home, demo.goals, demo.factory, demo.markets]) assert.equal(part.source, "live", "no sample mark");
    assert.equal((await call(feed.port, "/demo-photos/lake.jpg")).raw, "lake");

    // The live pictures are refused while it is on.
    for (const [p, body] of [
      [`/photos/${SECRET}-family.jpg`], ["/camera.mjpeg"], ["/parcel"],
      ["/api/door/offer", { offer: "v=0" }],
    ]) {
      assert.equal((await call(feed.port, p, body)).status, 404, p);
    }

    assert.equal((await call(feed.port, "/test/demo", { minutes: 0 })).status, 400);
    assert.equal((await call(feed.port, "/test/demo", { minutes: 121 })).status, 400);

    // It ends by itself.
    t += 10 * MIN;
    state = (await call(feed.port, "/api/state")).raw;
    assert.ok(state.includes(SECRET), "live again");
    assert.equal(JSON.parse(state).demo, null);
    assert.equal((await call(feed.port, `/photos/${SECRET}-family.jpg`)).raw, "family");

    // And with off.
    await call(feed.port, "/test/demo", {});
    assert.ok(JSON.parse((await call(feed.port, "/api/state")).raw).demo, "on for the default time");
    r = await call(feed.port, "/test/demo", { off: true });
    assert.deepEqual(r.body, { on: false, until: null });
    assert.ok((await call(feed.port, "/api/state")).raw.includes(SECRET));
  } finally {
    await feed.close();
    await ha.close();
    fs.rmSync(stateDir, { recursive: true, force: true });
    fs.rmSync(demoDir, { recursive: true, force: true });
  }
});
