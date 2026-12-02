import { test } from "node:test";
import assert from "node:assert/strict";
import { assignSlots, pickShown } from "../lib/slots.js";

test("new projects take the lowest free spots in order", () => {
  assert.deepEqual(assignSlots({}, ["a", "b", "c"], 4), { slots: { a: 0, b: 1, c: 2 }, overflow: [] });
});

test("a project keeps its spot from one poll to the next", () => {
  const first = assignSlots({}, ["a", "b", "c"], 4).slots;
  assert.deepEqual(assignSlots(first, ["c", "b", "a"], 4).slots, { a: 0, b: 1, c: 2 });
});

test("a removed project frees its spot for the next new one", () => {
  const first = assignSlots({}, ["a", "b", "c"], 4).slots;
  assert.deepEqual(assignSlots(first, ["a", "c", "d", "e"], 4).slots, { a: 0, c: 2, d: 1, e: 3 });
});

test("projects beyond the spot count overflow", () => {
  assert.deepEqual(assignSlots({}, ["a", "b", "c"], 2), { slots: { a: 0, b: 1 }, overflow: ["c"] });
});

test("spots out of range in old data are ignored", () => {
  assert.deepEqual(assignSlots({ a: 7 }, ["a"], 2).slots, { a: 0 });
});

test("pickShown: projects being worked on first, then the most recently active, never more than the spots", () => {
  const projects = [
    { id: "idle-old", busy: false },
    { id: "busy-1", busy: true },
    { id: "idle-new", busy: false },
    { id: "idle-never", busy: false },
    { id: "busy-2", busy: true },
    { id: "idle-mid", busy: false },
  ];
  const lastDoneAt = {
    "idle-old": "2026-11-01T10:00:00Z",
    "idle-new": "2026-11-27T10:00:00Z",
    "idle-mid": "2026-11-20T10:00:00Z",
    "busy-2": "2026-11-27T11:00:00Z",
  };
  assert.deepEqual(pickShown(projects, lastDoneAt, 4), ["busy-2", "busy-1", "idle-new", "idle-mid"]);
  assert.deepEqual(pickShown(projects, lastDoneAt, 9), ["busy-2", "busy-1", "idle-new", "idle-mid", "idle-old", "idle-never"]);
  assert.deepEqual(pickShown(projects, lastDoneAt, 1), ["busy-2"], "more busy than spots: the most recently active");
});
