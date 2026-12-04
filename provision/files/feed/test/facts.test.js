// The facts file from the Mac's collector: read whole, fresh for 10 minutes after its
// generated_at, and only well-formed entries kept.
import { test } from "node:test";
import assert from "node:assert/strict";
import { factsFrom, FACTS_FRESH_MS } from "../lib/facts.js";

const now = new Date("2026-11-30T10:00:00Z");
const file = (extra = {}) => JSON.stringify({
  generated_at: "2026-11-30T09:58:00+00:00",
  meetings: [], talks_away: [], agents_waiting: [], builds_failed: [], posts_hot: [],
  ...extra,
});

test("no file is no facts and no mark", () => {
  assert.deepEqual(factsFrom(null, now), { source: "none", fresh: false });
});

test("a file up to 10 minutes old is fresh; older, or unreadable, is stale", () => {
  assert.equal(FACTS_FRESH_MS, 10 * 60_000);
  assert.equal(factsFrom(file({ generated_at: "2026-11-30T09:50:00Z" }), now).source, "live", "exactly 10 minutes");
  const old = factsFrom(file({ generated_at: "2026-11-30T09:49:59Z" }), now);
  assert.deepEqual([old.source, old.fresh], ["stale", false]);
  assert.equal(factsFrom("{not json", now).source, "stale");
  assert.equal(factsFrom(file({ generated_at: "yesterday" }), now).source, "stale");
  assert.equal(factsFrom(JSON.stringify([1, 2]), now).source, "stale");
});

test("fresh facts keep only well-formed entries, with times as milliseconds", () => {
  const f = factsFrom(file({
    meetings: [
      { start: "2026-11-30T10:30:00Z", end: "2026-11-30T11:00:00Z", title: "Design review", with: "Sarah", kind: "video", leave_by: null, train: null },
      { start: "not a time", end: "2026-11-30T11:00:00Z", title: "Broken", kind: "video" },
      { start: "2026-11-30T12:00:00Z", end: "2026-11-30T13:00:00Z", title: "Lunch", with: null, kind: "teleport" },
      {
        start: "2026-11-30T14:00:00Z", end: "2026-11-30T15:00:00Z", title: "Client visit", with: "Acme", kind: "in_person",
        leave_by: "2026-11-30T12:50:00Z",
        train: { from: "Guildford", to: "Waterloo", departs: "2026-11-30T13:02:00Z", expected: null, status: "delayed", delay_min: 12, platform: "2" },
      },
    ],
    agents_waiting: [{ name: "Ada", since: "2026-11-30T09:20:00Z", what: "Reply to Sam" }, { name: "", since: "2026-11-30T09:00:00Z" }],
    posts_hot: [
      { title: "Most AI pilots fail", since: "2026-11-30T08:00:00Z", platform: "linkedin", metric: "impressions", reach: 2400, today: 900, usual: 300 },
      { title: "x", platform: "linkedin", metric: "impressions", reach: 5, today: 5, usual: 0 },
      { title: "y", platform: "myspace", metric: "impressions", reach: 50, today: 50, usual: 5 },
    ],
  }), now);
  assert.equal(f.source, "live");
  assert.equal(f.fresh, true);
  assert.deepEqual(f.meetings.map((m) => m.title), ["Design review", "Lunch", "Client visit"]);
  assert.equal(f.meetings[0].start, Date.parse("2026-11-30T10:30:00Z"));
  assert.equal(f.meetings[1].kind, "other", "an unknown kind counts as other");
  assert.equal(f.meetings[2].leaveBy, Date.parse("2026-11-30T12:50:00Z"));
  assert.deepEqual(f.meetings[2].train, {
    departs: Date.parse("2026-11-30T13:02:00Z"), expected: null, status: "delayed", delayMin: 12, platform: "2",
  });
  assert.deepEqual(f.agentsWaiting, [{ name: "Ada", since: Date.parse("2026-11-30T09:20:00Z"), what: "Reply to Sam" }]);
  assert.deepEqual(f.postsHot, [{ title: "Most AI pilots fail", platform: "linkedin", metric: "impressions", reach: 2400, today: 900, usual: 300 }]);
  assert.deepEqual([f.talksAway, f.buildsFailed], [[], []]);
});

test("missing lists are empty", () => {
  const f = factsFrom(JSON.stringify({ generated_at: "2026-11-30T09:59:00Z" }), now);
  assert.deepEqual([f.meetings, f.talksAway, f.agentsWaiting, f.buildsFailed, f.postsHot, f.load], [[], [], [], [], [], []]);
});

test("each machine's load: three averages and a core count, VPS then Mac, a malformed one left out", () => {
  const f = factsFrom(file({ load: { mac: { avg: [3.1, 2.5, 2], cores: 10 }, vps: { avg: [1, "x", 1], cores: 4 } } }), now);
  assert.deepEqual(f.load, [{ name: "Mac", one: 3.1, five: 2.5, fifteen: 2, cores: 10 }]);
  const both = factsFrom(file({ load: { mac: { avg: [1, 1, 1], cores: 8 }, vps: { avg: [2, 2, 2], cores: 0 } } }), now);
  assert.deepEqual(both.load.map((m) => m.name), ["Mac"], "no cores, no card");
  assert.deepEqual(factsFrom(file({ load: { vps: { avg: [2, 2, 2], cores: 4 }, mac: { avg: [1, 1, 1], cores: 8 } } }), now).load.map((m) => m.name), ["VPS", "Mac"]);
});
