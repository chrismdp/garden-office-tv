import { test } from "node:test";
import assert from "node:assert/strict";
import { entityChanges, createDoorEvents, ENTITIES } from "../lib/ha-events.js";

test("entityChanges reads initial adds and later changes from subscribe_entities", () => {
  assert.deepEqual(entityChanges({ a: { "binary_sensor.x": { s: "off", a: { device_class: "occupancy" } } } }), [
    { entity: "binary_sensor.x", state: "off", initial: true },
  ]);
  assert.deepEqual(entityChanges({ c: { "binary_sensor.x": { "+": { s: "on", lc: 1 } } } }), [
    { entity: "binary_sensor.x", state: "on", initial: false },
  ]);
  assert.deepEqual(entityChanges({ c: { "binary_sensor.x": { "+": { a: { foo: 1 } } } } }), [], "attribute-only change");
});

test("doorEvents maps the person sensor, including its initial state", () => {
  const doorEvents = createDoorEvents();
  const t = 5;
  assert.deepEqual(doorEvents({ entity: ENTITIES.person, state: "on", initial: true }, t), [{ type: "person", on: true, t }]);
  assert.deepEqual(doorEvents({ entity: ENTITIES.person, state: "off", initial: false }, t), [{ type: "person", on: false, t }]);
  assert.deepEqual(doorEvents({ entity: ENTITIES.person, state: "unavailable", initial: false }, t), [{ type: "person", on: false, t }]);
});

test("the doorbell sensor rings when it turns on, never from its initial state", () => {
  const doorEvents = createDoorEvents();
  const t = 5;
  assert.deepEqual(doorEvents({ entity: ENTITIES.doorbellSensor, state: "on", initial: false }, t), [{ type: "ring", t }]);
  assert.deepEqual(doorEvents({ entity: ENTITIES.doorbellSensor, state: "on", initial: true }, t), []);
  assert.deepEqual(doorEvents({ entity: ENTITIES.doorbellSensor, state: "off", initial: false }, t), []);
});

// An event entity's state is the time of its last event. It rings only for a time newer than
// any seen before (the one at connect included) and within 60 seconds of now.
const event = (state, initial = false) => ({ entity: ENTITIES.doorbellEvent, state, initial });
const at = (iso) => Date.parse(iso);

test("the doorbell event rings for a new press", () => {
  const doorEvents = createDoorEvents();
  assert.deepEqual(doorEvents(event("2026-11-27T09:00:00.000+00:00", true), at("2026-11-27T10:00:00Z")), [], "the last press before we connected");
  const t = at("2026-11-27T10:00:01Z");
  assert.deepEqual(doorEvents(event("2026-11-27T10:00:00.123+00:00"), t), [{ type: "ring", t }]);
  assert.deepEqual(doorEvents(event("2026-11-27T10:00:30.000+00:00"), t + 30_000), [{ type: "ring", t: t + 30_000 }], "a second press");
});

test("the doorbell event does not ring when it comes back from unavailable with the old time", () => {
  const doorEvents = createDoorEvents();
  const t = at("2026-11-27T10:00:00Z");
  doorEvents(event("2026-11-27T09:00:00.000+00:00", true), t);
  assert.deepEqual(doorEvents(event("unavailable"), t + 1000), []);
  assert.deepEqual(doorEvents(event("2026-11-27T09:00:00.000+00:00"), t + 2000), [], "restored, not pressed");
  assert.deepEqual(doorEvents(event("2026-11-27T08:00:00.000+00:00"), t + 3000), [], "an older time");
});

test("the doorbell event does not ring for a time more than 60 seconds from now", () => {
  const doorEvents = createDoorEvents();
  const t = at("2026-11-27T10:00:00Z");
  // Unavailable at connect, then restored to a press from ten minutes ago.
  doorEvents(event("unavailable", true), t);
  assert.deepEqual(doorEvents(event("2026-11-27T09:50:00.000+00:00"), t + 1000), []);
  assert.deepEqual(doorEvents(event("2026-11-27T09:59:10.000+00:00"), t), [{ type: "ring", t }], "50 seconds ago still counts");
  assert.deepEqual(doorEvents(event("2026-11-27T10:05:00.000+00:00"), t), [], "five minutes in the future");
  assert.deepEqual(doorEvents(event("not a time"), t), []);
});

test("a reconnect's initial state counts as seen", () => {
  const doorEvents = createDoorEvents();
  const t = at("2026-11-27T10:00:00Z");
  doorEvents(event("2026-11-27T09:00:00.000+00:00", true), t);
  // Pressed while we were away, then reconnected: history, not a ring.
  assert.deepEqual(doorEvents(event("2026-11-27T09:59:50.000+00:00", true), t), []);
  assert.deepEqual(doorEvents(event("2026-11-27T09:59:50.000+00:00"), t + 1000), [], "the same press again");
});

// The package camera's event: a parcel seen at the door. The same rule as the doorbell's
// event: only a time newer than any seen, within 60 seconds of now.
test("the package event reports a parcel for a new detection only", () => {
  const doorEvents = createDoorEvents();
  const pkg = (state, initial = false) => ({ entity: ENTITIES.package, state, initial });
  const t = at("2026-11-27T10:00:00Z");
  assert.equal(ENTITIES.package, "event.hall_front_door_package");
  assert.deepEqual(doorEvents(pkg("unknown", true), t), [], "never fired");
  assert.deepEqual(doorEvents(pkg("2026-11-27T09:59:58.500+00:00"), t), [{ type: "package", t, at: at("2026-11-27T09:59:58.500Z") }]);
  assert.deepEqual(doorEvents(pkg("unavailable"), t + 1000), []);
  assert.deepEqual(doorEvents(pkg("2026-11-27T09:59:58.500+00:00"), t + 2000), [], "restored, not seen again");
  assert.deepEqual(doorEvents(pkg("2026-11-27T09:50:00.000+00:00"), t + 3000), [], "an older time");
  const later = createDoorEvents();
  assert.deepEqual(later(pkg("2026-11-27T09:58:00.000+00:00"), t), [], "two minutes old");
  assert.deepEqual(later(pkg("2026-11-27T09:59:00.000+00:00", true), t), [], "the state at connect is history");
});
