// The screen's two quiet modes: the end of the working day (what was done, then a dim until
// morning) and a video call in progress.
import { test } from "node:test";
import assert from "node:assert/strict";
import { END_OF_DAY, DONE_SHOWN_MS, MORNING, eveningPhase, callInProgress } from "../lib/screen-mode.js";

const MIN = 60_000;
const at = (iso) => new Date(iso);

test("the end of the day is one setting: 18:00, the done count for 20 minutes, dim until 07:00", () => {
  assert.deepEqual(END_OF_DAY, { hour: 18, minute: 0 });
  assert.equal(DONE_SHOWN_MS, 20 * MIN);
  assert.deepEqual(MORNING, { hour: 7, minute: 0 });
});

test("on a weekday: the done count from 18:00, the dim from 18:20 until 07:00 the next morning", () => {
  // Monday 30 November 2026 (GMT, so London is UTC).
  assert.equal(eveningPhase(at("2026-11-30T17:59:59Z")), null);
  assert.equal(eveningPhase(at("2026-11-30T18:00:00Z")), "done");
  assert.equal(eveningPhase(at("2026-11-30T18:19:59Z")), "done");
  assert.equal(eveningPhase(at("2026-11-30T18:20:00Z")), "dim");
  assert.equal(eveningPhase(at("2026-11-30T23:59:00Z")), "dim");
  assert.equal(eveningPhase(at("2026-12-01T03:00:00Z")), "dim", "Tuesday's small hours");
  assert.equal(eveningPhase(at("2026-12-01T06:59:59Z")), "dim");
  assert.equal(eveningPhase(at("2026-12-01T07:00:00Z")), null, "morning");
});

test("in London time in summer", () => {
  // Wednesday 15 July 2026: 17:00 UTC is 18:00 BST.
  assert.equal(eveningPhase(at("2026-07-15T16:59:00Z")), null);
  assert.equal(eveningPhase(at("2026-07-15T17:00:00Z")), "done");
  assert.equal(eveningPhase(at("2026-07-15T17:20:00Z")), "dim");
  assert.equal(eveningPhase(at("2026-07-16T05:59:00Z")), "dim", "06:59 BST");
  assert.equal(eveningPhase(at("2026-07-16T06:00:00Z")), null, "07:00 BST");
});

test("weekdays only: Friday evening dims until Saturday 07:00; weekend evenings do not", () => {
  assert.equal(eveningPhase(at("2026-11-27T18:05:00Z")), "done", "Friday");
  assert.equal(eveningPhase(at("2026-11-28T06:00:00Z")), "dim", "Saturday before 07:00, after Friday");
  assert.equal(eveningPhase(at("2026-11-28T18:05:00Z")), null, "Saturday evening");
  assert.equal(eveningPhase(at("2026-11-29T21:00:00Z")), null, "Sunday evening");
  assert.equal(eveningPhase(at("2026-11-30T06:00:00Z")), null, "Monday before 07:00, after Sunday");
});

test("the end of the day can be set to another time", () => {
  assert.equal(eveningPhase(at("2026-11-30T17:35:00Z"), { hour: 17, minute: 30 }), "done");
  assert.equal(eveningPhase(at("2026-11-30T17:50:00Z"), { hour: 17, minute: 30 }), "dim");
});

test("a call is in progress from a video meeting's start to its end, on fresh facts only", () => {
  const meetings = [
    { start: Date.parse("2026-11-30T10:00:00Z"), end: Date.parse("2026-11-30T10:30:00Z"), kind: "video" },
    { start: Date.parse("2026-11-30T11:00:00Z"), end: Date.parse("2026-11-30T12:00:00Z"), kind: "in_person" },
  ];
  const facts = { fresh: true, meetings };
  assert.equal(callInProgress(facts, at("2026-11-30T09:59:59Z")), false);
  assert.equal(callInProgress(facts, at("2026-11-30T10:00:00Z")), true);
  assert.equal(callInProgress(facts, at("2026-11-30T10:29:59Z")), true);
  assert.equal(callInProgress(facts, at("2026-11-30T10:30:00Z")), false, "back at the end");
  assert.equal(callInProgress(facts, at("2026-11-30T11:30:00Z")), false, "not in person");
  assert.equal(callInProgress({ ...facts, fresh: false }, at("2026-11-30T10:10:00Z")), false);
  assert.equal(callInProgress(null, at("2026-11-30T10:10:00Z")), false);
});
