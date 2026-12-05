// The cards from the Mac's facts file (meetings, travel, talks, agents, builds and posts) and
// the parcel at the door: each with its threshold edges, in London time, and the ranking.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  RANK, meetingRule, leaveRule, talkRule, agentRule, buildRule, postRule, parcelRule, loadRule, exceptionsFrom,
} from "../lib/exceptions.js";

const MIN = 60_000;
const H = 60 * MIN;
const at = (iso) => Date.parse(iso);
const facts = (extra) => ({ fresh: true, meetings: [], talksAway: [], agentsWaiting: [], buildsFailed: [], postsHot: [], load: [], ...extra });
const meeting = (start, extra = {}) => ({
  start: at(start), end: at(start) + H, title: "Design review", with: "Sarah", kind: "video", leaveBy: null, train: null, ...extra,
});

// --- The ranking --------------------------------------------------------------------------

test("the ranking, highest first: leave by under 10 min, meeting soon, leave by, agent, build, rain, parcel, car, busy machine, major news, talk, decisions, needs you, machine.dev queue, factory stuck, project stuck, post", () => {
  const order = ["leaveUrgent", "meeting", "leave", "agent", "build", "rain", "parcel", "car", "load", "news", "talk", "decisions", "needs", "queue", "factory", "stuck", "post"];
  const ranks = order.map((id) => RANK[id]);
  assert.deepEqual(Object.keys(RANK).sort(), [...order].sort(), "every rule ranked");
  assert.deepEqual(ranks, [...ranks].sort((a, b) => a - b), "highest first");
});

// --- Meeting soon -------------------------------------------------------------------------

test("meeting soon: from 10 minutes before the start until the start", () => {
  const now = new Date("2026-11-30T10:20:00Z");
  const f = (start, extra) => facts({ meetings: [meeting(start, extra)] });
  assert.equal(meetingRule({ facts: f("2026-11-30T10:30:01Z"), now }), null, "just over 10 minutes away");
  const ten = meetingRule({ facts: f("2026-11-30T10:30:00Z"), now });
  assert.deepEqual([ten.id, ten.rank, ten.text, ten.why], ["meeting", 2, "Meeting in 10 min · Sarah", "Video call at 10:30"]);
  assert.equal(meetingRule({ facts: f("2026-11-30T10:27:30Z"), now }).text, "Meeting in 7 min · Sarah", "whole minutes, rounded down");
  assert.equal(meetingRule({ facts: f("2026-11-30T10:20:40Z"), now }).text, "Meeting starting · Sarah", "under a minute");
  assert.equal(meetingRule({ facts: f("2026-11-30T10:20:00Z"), now }), null, "it drops off at the start");
  assert.equal(meetingRule({ facts: f("2026-11-30T10:25:00Z", { with: null, kind: "other" }), now }).text, "Meeting in 5 min · Design review", "the title without a with");
  assert.equal(meetingRule({ facts: f("2026-11-30T10:25:00Z", { kind: "other" }), now }).why, "Starts 10:25");
});

test("meeting soon: London time in summer, the earliest meeting, and in-person meetings only without a leave-by", () => {
  const now = new Date("2026-07-15T09:00:00Z");
  const m = meetingRule({ facts: facts({ meetings: [meeting("2026-07-15T09:08:00Z", { with: "Later" }), meeting("2026-07-15T09:04:00Z", { with: "Sooner" })] }), now });
  assert.deepEqual([m.text, m.why], ["Meeting in 4 min · Sooner", "Video call at 10:04"], "BST");
  const travel = facts({ meetings: [meeting("2026-07-15T09:05:00Z", { kind: "in_person", leaveBy: at("2026-07-15T08:40:00Z") })] });
  assert.equal(meetingRule({ facts: travel, now }), null, "the leave-by card covers it");
  const here = facts({ meetings: [meeting("2026-07-15T09:05:00Z", { kind: "in_person" })] });
  assert.equal(meetingRule({ facts: here, now }).why, "Starts 10:05");
});

test("meeting soon: nothing from stale or missing facts", () => {
  const now = new Date("2026-11-30T10:20:00Z");
  assert.equal(meetingRule({ facts: { ...facts({ meetings: [meeting("2026-11-30T10:25:00Z")] }), fresh: false }, now }), null);
  assert.equal(meetingRule({ facts: null, now }), null);
});

// --- Leave by -----------------------------------------------------------------------------

const train = (extra = {}) => ({ departs: at("2026-11-30T10:42:00Z"), expected: null, status: "on_time", delayMin: 0, platform: null, ...extra });
const visit = (leaveBy, extra = {}) => facts({ meetings: [meeting("2026-11-30T12:00:00Z", { kind: "in_person", with: "Acme", leaveBy: at(leaveBy), ...extra })] });

test("leave by: from 30 minutes before the leave-by until 10 minutes after it", () => {
  const now = new Date("2026-11-30T10:00:00Z");
  assert.equal(leaveRule({ facts: visit("2026-11-30T10:30:01Z"), now }), null, "just over 30 minutes");
  const l = leaveRule({ facts: visit("2026-11-30T10:30:00Z"), now });
  assert.deepEqual([l.id, l.rank, l.text, l.why, l.leaveAt], ["leave", RANK.leave, "Leave in 30 min · Acme", "Starts 12:00", at("2026-11-30T10:30:00Z")]);
  assert.equal(leaveRule({ facts: visit("2026-11-30T10:15:30Z"), now }).text, "Leave in 15 min · Acme");
  assert.equal(leaveRule({ facts: visit("2026-11-30T10:00:30Z"), now }).text, "Leave now · Acme", "under a minute");
  assert.equal(leaveRule({ facts: visit("2026-11-30T09:50:00Z"), now }).text, "Leave now · Acme", "10 minutes past it still shows");
  assert.equal(leaveRule({ facts: visit("2026-11-30T09:49:59Z"), now }), null, "then it goes");
});

test("leave by ranks highest of all while it is under 10 minutes", () => {
  const now = new Date("2026-11-30T10:00:00Z");
  assert.equal(leaveRule({ facts: visit("2026-11-30T10:10:00Z"), now }).rank, RANK.leave, "exactly 10 minutes");
  assert.equal(leaveRule({ facts: visit("2026-11-30T10:09:59Z"), now }).rank, RANK.leaveUrgent);
  assert.equal(leaveRule({ facts: visit("2026-11-30T09:55:00Z"), now }).rank, RANK.leaveUrgent, "and after the leave-by");
  assert.equal(RANK.leaveUrgent, 1);
});

test("leave by names the train and how it is running", () => {
  const now = new Date("2026-11-30T10:00:00Z");
  const l = (t) => leaveRule({ facts: visit("2026-11-30T10:15:00Z", { train: train(t) }), now });
  assert.deepEqual([l().text, l().why], ["Leave in 15 min · 10:42 train on time", null]);
  assert.equal(l({ status: "delayed", delayMin: 12 }).text, "Leave in 15 min · 10:42 train delayed 12 min");
  assert.equal(l({ status: "delayed", delayMin: null, expected: at("2026-11-30T10:49:00Z") }).text, "Leave in 15 min · 10:42 train delayed 7 min", "the delay from the expected time");
  assert.equal(l({ status: "cancelled" }).text, "Leave in 15 min · 10:42 train cancelled");
  assert.equal(l({ platform: "4" }).why, "Platform 4");
  const summer = leaveRule({ facts: visit("2026-07-15T09:15:00Z", { start: at("2026-07-15T11:00:00Z"), train: train({ departs: at("2026-07-15T09:42:00Z") }) }), now: new Date("2026-07-15T09:00:00Z") });
  assert.deepEqual([summer.text, summer.why], ["Leave in 15 min · 10:42 train on time", null], "BST");
});

// --- A talk away tomorrow -----------------------------------------------------------------

const talk = (start, title = "AI for engineering leaders") => facts({ talksAway: [{ start: at(start), title, where: "London" }] });

test("talk away: within 36 hours, shown from 08:00 to 21:00 London", () => {
  const now = new Date("2026-11-30T09:00:00Z");
  const t = talkRule({ facts: talk("2026-12-01T10:00:00Z"), now });
  assert.deepEqual([t.id, t.rank, t.text, t.why], ["talk", RANK.talk, "Talk tomorrow · AI for engineering leaders", "Bring a way to record it"]);
  assert.ok(talkRule({ facts: talk("2026-12-01T21:00:00Z"), now }), "exactly 36 hours");
  assert.equal(talkRule({ facts: talk("2026-12-01T21:00:01Z"), now }), null, "just over");
  assert.equal(talkRule({ facts: talk("2026-11-30T08:59:00Z"), now }), null, "already started");
  assert.equal(talkRule({ facts: talk("2026-11-30T15:00:00Z"), now }).text, "Talk today · AI for engineering leaders");
  assert.equal(talkRule({ facts: talk("2026-12-02T07:00:00Z"), now: new Date("2026-11-30T20:00:00Z") }).text, "Talk on Wednesday · AI for engineering leaders");
  assert.equal(talkRule({ facts: talk("2026-12-01T10:00:00Z"), now: new Date("2026-11-30T07:59:00Z") }), null, "before 08:00");
  assert.ok(talkRule({ facts: talk("2026-12-01T10:00:00Z"), now: new Date("2026-11-30T08:00:00Z") }), "08:00");
  assert.ok(talkRule({ facts: talk("2026-12-01T10:00:00Z"), now: new Date("2026-11-30T20:59:00Z") }), "20:59");
  assert.equal(talkRule({ facts: talk("2026-12-01T10:00:00Z"), now: new Date("2026-11-30T21:00:00Z") }), null, "21:00");
  // In summer 07:30 UTC is 08:30 BST.
  assert.ok(talkRule({ facts: talk("2026-07-16T10:00:00Z"), now: new Date("2026-07-15T07:30:00Z") }), "BST");
  assert.equal(talkRule({ facts: talk("2026-07-16T10:00:00Z"), now: new Date("2026-07-15T20:30:00Z") }), null, "21:30 BST");
});

// --- An agent waiting ---------------------------------------------------------------------

test("agent waiting: one card, the longest waiter, and how many others", () => {
  const now = new Date("2026-11-30T10:00:00Z");
  const agents = (...list) => facts({ agentsWaiting: list.map(([name, since, what = null]) => ({ name, since: at(since), what })) });
  const one = agentRule({ facts: agents(["Ada", "2026-11-30T09:25:00Z", "Which venue for Thursday?"]), now });
  assert.deepEqual([one.id, one.rank, one.text, one.why], ["agent", RANK.agent, "Ada waiting 35 min · Which venue for Thursday?", null]);
  const three = agentRule({ facts: agents(["Max", "2026-11-30T09:40:00Z"], ["Ruth", "2026-11-30T08:15:00Z", "Approve the draft"], ["Ada", "2026-11-30T09:25:00Z"]), now });
  assert.deepEqual([three.text, three.why], ["Ruth waiting 1 h 45 min · Approve the draft", "2 more waiting"]);
  assert.equal(agentRule({ facts: agents(["Ada", "2026-11-30T08:00:00Z"]), now }).text, "Ada waiting 2 h", "whole hours");
  assert.equal(agentRule({ facts: agents(["Ada", "2026-11-30T09:25:00Z"], ["Bo", "2026-11-30T09:30:00Z"]), now }).why, "1 more waiting");
  assert.equal(agentRule({ facts: facts(), now }), null);
});

// --- A build failed -----------------------------------------------------------------------

test("build failed: the newest failure, with when", () => {
  const now = new Date("2026-11-30T15:00:00Z");
  const builds = (...list) => facts({ buildsFailed: list.map(([repo, what, when]) => ({ repo, what, at: at(when) })) });
  const b = buildRule({ facts: builds(["seeitdone", "Deploy", "2026-11-30T14:32:00Z"]), now });
  assert.deepEqual([b.id, b.rank, b.text, b.why], ["build", RANK.build, "See It Done · Deploy failed", "At 14:32"]);
  assert.equal(buildRule({ facts: builds(["seeitdone", "Deploy", "2026-11-29T18:05:00Z"]), now }).why, "Yesterday 18:05");
  assert.equal(buildRule({ facts: builds(["seeitdone", "Deploy", "2026-11-28T16:00:00Z"]), now }).why, "Saturday 16:00");
  const two = buildRule({ facts: builds(["blog", "CI", "2026-11-30T09:00:00Z"], ["seeitdone", "Deploy", "2026-11-30T14:32:00Z"]), now });
  assert.deepEqual([two.text, two.why], ["See It Done · Deploy failed", "At 14:32 · 1 more"]);
  assert.equal(buildRule({ facts: builds(["seeitdone", "Deploy", "2026-11-28T14:59:00Z"]), now }), null, "older than 48 hours");
  assert.equal(buildRule({ facts: builds(["blog", null, "2026-11-30T09:00:00Z"]), now }).text, "Build failed · blog");
  assert.equal(buildRule({ facts: builds(["awml-registry", "CI", "2026-11-30T09:00:00Z"]), now }).text, "AWML · CI failed · awml-registry", "an AWML factory's, named");
  assert.equal(buildRule({ facts: builds(["awml", "CI", "2026-11-30T09:00:00Z"]), now }).text, "AWML · CI failed");
});

// --- A post taking off --------------------------------------------------------------------

test("post taking off: the facts file's hottest post, with its platform and today's reach", () => {
  const now = new Date("2026-11-30T15:00:00Z");
  const posts = (...list) => facts({ postsHot: list.map(([title, platform, metric, today, usual]) => ({ title, platform, metric, reach: today + 100, today, usual })) });
  const p = postRule({ facts: posts(["Most AI pilots fail because", "linkedin", "impressions", 1288, 47], ["B", "twitter", "impressions", 900, 40]), now });
  assert.deepEqual([p.id, p.rank, p.text, p.why], ["post", RANK.post, "Taking off on LinkedIn · Most AI pilots fail because", "+1,288 impressions today · 27× usual"]);
  assert.equal(postRule({ facts: posts(["A", "twitter", "impressions", 90, 41]), now }).text, "Taking off on X · A");
  assert.equal(postRule({ facts: posts(["A", "twitter", "impressions", 90, 41]), now }).why, "+90 impressions today · 2.2× usual");
  assert.equal(postRule({ facts: posts(["A", "youtube", "views", 800, 100]), now }).why, "+800 views today · 8.0× usual");
  assert.equal(postRule({ facts: posts(["A", "bluesky", "engagement", 5, 1]), now }).why, "+5 likes, reposts and replies today · 5.0× usual");
  assert.equal(postRule({ facts: posts(), now }), null);
});

// --- A parcel at the door -----------------------------------------------------------------

test("parcel: shown for two hours from the package camera's event, with its still", () => {
  const seen = at("2026-11-30T14:32:10Z");
  const parcel = { at: seen, image: "/parcel?at=1" };
  const p = parcelRule({ parcel, now: new Date(seen + 60_000) });
  assert.deepEqual([p.id, p.rank, p.text, p.why, p.image], ["parcel", RANK.parcel, "Parcel at the door", "Seen at 14:32", "/parcel?at=1"]);
  assert.ok(parcelRule({ parcel, now: new Date(seen + 2 * H - 1) }));
  assert.equal(parcelRule({ parcel, now: new Date(seen + 2 * H) }), null, "two hours on");
  assert.equal(parcelRule({ parcel: null, now: new Date(seen) }), null);
  assert.equal(parcelRule({ parcel: { at: seen, image: null }, now: new Date(seen) }).image, null, "no still yet");
});

// --- The board ----------------------------------------------------------------------------

test("the board ranks the new cards with the old ones, three at most, and marks those above rain", () => {
  const now = new Date("2026-11-30T10:00:00Z");
  const list = exceptionsFrom({
    now,
    facts: facts({
      meetings: [meeting("2026-11-30T10:06:00Z"), meeting("2026-11-30T12:00:00Z", { kind: "in_person", with: "Acme", leaveBy: at("2026-11-30T10:05:00Z") })],
      agentsWaiting: [{ name: "Ada", since: at("2026-11-30T09:25:00Z"), what: null }],
      postsHot: [{ title: "A post", platform: "linkedin", metric: "impressions", reach: 2000, today: 900, usual: 300 }],
    }),
  });
  assert.deepEqual(list.map((e) => [e.id, e.rank]), [["leave", 1], ["meeting", 2], ["agent", 4]]);
});

// --- A busy machine -----------------------------------------------------------------------

test("busy machine: the 5-minute load at or above the core count; the busiest for its size first", () => {
  const now = new Date("2026-12-04T22:00:00Z");
  const m = (name, one, five, fifteen, cores) => ({ name, one, five, fifteen, cores });
  const card = (...load) => loadRule({ facts: facts({ load }), now });
  assert.equal(card(m("VPS", 9, 3.99, 2, 4)), null, "just under its cores over 5 minutes, whatever the last minute");
  const at = card(m("VPS", 4.4, 4, 2.04, 4));
  assert.deepEqual([at.id, at.rank, at.text, at.why], ["load", RANK.load, "VPS busy", "4.4 / 4.0 / 2.0"], "the 1, 5 and 15-minute loads alone");
  const both = card(m("Mac", 13, 12.4, 8, 10), m("VPS", 9.6, 7.2, 4.1, 4));
  assert.equal(both.text, "VPS and Mac busy", "1.8 per core beats 1.24");
  assert.equal(both.why, "VPS 9.6 / 7.2 / 4.1 · Mac 13.0 / 12.4 / 8.0", "each named when there are two");
  assert.equal(card(m("Mac", 13, 12.4, 8, 10), m("VPS", 1, 1, 1, 4)).text, "Mac busy");
  assert.equal(loadRule({ facts: { ...facts({ load: [m("VPS", 9, 9, 9, 4)] }), fresh: false }, now }), null, "never on a stale file");
});
