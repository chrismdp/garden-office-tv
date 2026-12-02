// The screen's watchdog: the page sends a heartbeat every 15 seconds; when none has come for
// 60 seconds, after the page has loaded once, the kiosk restarts. It backs off when restarts
// do not help, and never restarts while the doorbell takeover shows.
import { test } from "node:test";
import assert from "node:assert/strict";
import { initialWatchdog, heartbeat, watchdogCheck, BACKOFF_MS, HEALTHY_MS, NEVER_BEAT_MS } from "../lib/watchdog.js";

const S = 1000;
const MIN = 60 * S;
const check = (s, t, takeover = false, kiosk = false) => watchdogCheck(s, t, { takeover, kiosk });

// Steps the watchdog with no heartbeats, checking every 5 seconds, and returns the times it
// asked for a restart.
function restartsBetween(s, from, to) {
  const at = [];
  for (let t = from; t <= to; t += 5 * S) {
    const r = check(s, t);
    s = r.state;
    if (r.restart) at.push(t);
  }
  return { at, state: s };
}

test("nothing restarts before the page has sent its first heartbeat", () => {
  const { at } = restartsBetween(initialWatchdog(), 0, 30 * MIN);
  assert.deepEqual(at, []);
});

test("a page sending heartbeats every 15 seconds is never restarted", () => {
  let s = initialWatchdog();
  for (let t = 0; t < 30 * MIN; t += 5 * S) {
    if (t % (15 * S) === 0) s = heartbeat(s, t);
    const r = check(s, t);
    assert.equal(r.restart, false, `at ${t}`);
    s = r.state;
  }
});

test("60 seconds without a heartbeat restarts the kiosk once", () => {
  const s = heartbeat(initialWatchdog(), 0);
  assert.equal(check(s, 60 * S).restart, false, "exactly 60 seconds");
  const r = check(s, 60 * S + 1);
  assert.equal(r.restart, true);
  assert.equal(check(r.state, 65 * S).restart, false, "not again straight away");
});

test("restarts that do not help back off: 2, 5, 15, then 60 minutes apart", () => {
  assert.deepEqual(BACKOFF_MS, [MIN, 2 * MIN, 5 * MIN, 15 * MIN, 60 * MIN]);
  const { at } = restartsBetween(heartbeat(initialWatchdog(), 0), 0, 4 * 60 * MIN);
  const gaps = at.slice(1).map((t, i) => t - at[i]);
  assert.equal(at[0], 65 * S, "the first check after 60 seconds");
  assert.deepEqual(gaps.slice(0, 5).map((g) => Math.ceil(g / MIN)), [3, 6, 16, 61, 61], "each wait, to the next 5-second check");
});

test("a page that comes back and dies again keeps backing off", () => {
  let s = heartbeat(initialWatchdog(), 0);
  let t = 65 * S;
  let r = check(s, t);
  assert.equal(r.restart, true);
  s = heartbeat(r.state, t + 10 * S); // back for a minute, then gone again
  s = heartbeat(s, t + 70 * S);
  assert.equal(check(s, t + 70 * S + 61 * S).restart, false, "60 seconds is not enough now");
  assert.equal(check(s, t + 70 * S + 2 * MIN + S).restart, true, "two minutes is");
});

test("a restart that helps (ten minutes of heartbeats) resets the back-off", () => {
  assert.equal(HEALTHY_MS, 10 * MIN);
  let s = heartbeat(initialWatchdog(), 0);
  let r = check(s, 65 * S);
  assert.equal(r.restart, true);
  s = r.state;
  let t = 65 * S;
  for (let beat = t + 15 * S; beat <= t + 11 * MIN; beat += 15 * S) s = heartbeat(s, beat);
  const last = t + 11 * MIN;
  assert.equal(check(s, last + 61 * S).restart, true, "back to 60 seconds");
});

test("never during a doorbell takeover; afterwards as usual", () => {
  const s = heartbeat(initialWatchdog(), 0);
  assert.equal(check(s, 5 * MIN, true).restart, false);
  assert.equal(check(s, 5 * MIN + 5 * S, false).restart, true);
});

// The feed restarted while the page was already dead: the new feed never hears a heartbeat.
test("with no heartbeat at all for 120 seconds since the feed started, while the kiosk runs, the kiosk restarts", () => {
  assert.equal(NEVER_BEAT_MS, 2 * MIN);
  const s = initialWatchdog(0);
  assert.equal(check(s, 2 * MIN, false, true).restart, false, "exactly 120 seconds");
  const r = check(s, 2 * MIN + 1, false, true);
  assert.equal(r.restart, true);
  assert.equal(r.silentMs, 2 * MIN + 1, "silent since the feed started");
  assert.equal(check(r.state, 2 * MIN + 5 * S, false, true).restart, false, "not again straight away");
});

test("with no heartbeat ever, nothing restarts while the kiosk unit is not running", () => {
  const s = initialWatchdog(0);
  assert.equal(check(s, 30 * MIN, false, false).restart, false);
});

test("with no heartbeat ever, restarts back off the same way and never during a takeover", () => {
  let s = initialWatchdog(0);
  assert.equal(check(s, 5 * MIN, true, true).restart, false, "the takeover is showing");
  const at = [];
  for (let t = 0; t <= 2 * 60 * MIN; t += 5 * S) {
    const r = check(s, t, false, true);
    s = r.state;
    if (r.restart) at.push(t);
  }
  const gaps = at.slice(1).map((t, i) => t - at[i]);
  assert.equal(at[0], 2 * MIN + 5 * S);
  assert.deepEqual(gaps.slice(0, 3).map((g) => Math.ceil(g / MIN)), [3, 6, 16]);
});

test("a heartbeat after start-up puts the watchdog back on its usual 60 seconds", () => {
  const s = heartbeat(initialWatchdog(0), 30 * S);
  assert.equal(check(s, 30 * S + 61 * S, false, true).restart, true);
});
