import { test } from "node:test";
import assert from "node:assert/strict";
import { initialTakeover, stepTakeover, viewTakeover, nextTakeoverChange, HOLD_MS } from "../lib/takeover.js";

const run = (events) => events.reduce(stepTakeover, initialTakeover());

test("idle at start", () => {
  assert.deepEqual(viewTakeover(initialTakeover(), 0), { active: false, reason: null });
});

test("person on starts a takeover labelled as a person", () => {
  const s = run([{ type: "person", on: true, t: 1000 }]);
  assert.deepEqual(viewTakeover(s, 1000), { active: true, reason: "person" });
  assert.equal(nextTakeoverChange(s, 1000), null, "no timer while the sensor is on");
});

test("person off holds the feed for 30 seconds, then ends", () => {
  const s = run([{ type: "person", on: true, t: 0 }, { type: "person", on: false, t: 5000 }]);
  assert.equal(viewTakeover(s, 5000 + HOLD_MS - 1).active, true);
  assert.equal(nextTakeoverChange(s, 5000), 5000 + HOLD_MS);
  assert.equal(viewTakeover(s, 5000 + HOLD_MS).active, false);
});

test("person off without having been on starts nothing", () => {
  const s = run([{ type: "person", on: false, t: 0 }]);
  assert.equal(viewTakeover(s, 0).active, false);
  assert.equal(nextTakeoverChange(s, 0), null);
});

test("a ring shows the doorbell for 30 seconds", () => {
  const s = run([{ type: "ring", t: 0 }]);
  assert.deepEqual(viewTakeover(s, 0), { active: true, reason: "doorbell" });
  assert.equal(viewTakeover(s, HOLD_MS - 1).active, true);
  assert.equal(viewTakeover(s, HOLD_MS).active, false);
});

test("a ring during the hold extends it and relabels it as the doorbell", () => {
  const s = run([
    { type: "person", on: true, t: 0 },
    { type: "person", on: false, t: 10_000 },
    { type: "ring", t: 30_000 },
  ]);
  assert.deepEqual(viewTakeover(s, 30_000), { active: true, reason: "doorbell" });
  assert.equal(viewTakeover(s, 10_000 + HOLD_MS + 1).active, true, "old hold end no longer applies");
  assert.equal(viewTakeover(s, 30_000 + HOLD_MS).active, false);
});

test("a ring while the person is on keeps the takeover until 30 seconds after they leave", () => {
  const s = run([
    { type: "person", on: true, t: 0 },
    { type: "ring", t: 1000 },
    { type: "person", on: false, t: 60_000 },
  ]);
  assert.deepEqual(viewTakeover(s, 59_000), { active: true, reason: "doorbell" });
  assert.equal(viewTakeover(s, 60_000 + HOLD_MS - 1).active, true);
  assert.equal(viewTakeover(s, 60_000 + HOLD_MS).active, false);
});

test("the person coming back during the hold keeps the feed up", () => {
  const s = run([
    { type: "person", on: true, t: 0 },
    { type: "person", on: false, t: 1000 },
    { type: "person", on: true, t: 20_000 },
  ]);
  assert.equal(viewTakeover(s, 1000 + HOLD_MS + 5000).active, true);
  assert.equal(nextTakeoverChange(s, 20_000), null);
});

test("a new visit after the takeover ended starts with a fresh label", () => {
  const s = run([
    { type: "ring", t: 0 },
    { type: "tick", t: HOLD_MS + 1 },
    { type: "person", on: true, t: HOLD_MS + 10_000 },
  ]);
  assert.deepEqual(viewTakeover(s, HOLD_MS + 10_000), { active: true, reason: "person" });
});

test("a new visit is labelled fresh even without a tick in between", () => {
  const s = run([{ type: "ring", t: 0 }, { type: "person", on: true, t: HOLD_MS + 10_000 }]);
  assert.deepEqual(viewTakeover(s, HOLD_MS + 10_000), { active: true, reason: "person" });
});
