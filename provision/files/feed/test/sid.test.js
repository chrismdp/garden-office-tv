import { test } from "node:test";
import assert from "node:assert/strict";
import { londonDay, summarise, createWorldSource, fetchWorld, fetchGoals, goalsFrom, STALE_AFTER_MS } from "../lib/sid.js";
import { goalsFixture } from "../lib/fixture.js";

test("londonDay uses London time in winter (GMT) and summer (BST)", () => {
  assert.equal(londonDay(new Date("2026-01-15T23:59:00Z")), "2026-01-15");
  assert.equal(londonDay(new Date("2026-07-01T23:30:00Z")), "2026-07-02", "23:30 UTC is 00:30 BST");
  assert.equal(londonDay(new Date("2026-07-01T22:59:00Z")), "2026-07-01");
});

const project = (id, extra = {}) => ({ id, name: `P${id}`, archivedAt: null, queued: false, workAsked: null, nextTask: null, ...extra });

test("summarise keeps active projects and marks queued or asked ones busy", () => {
  const world = summarise(
    {
      projects: [
        project("a"),
        project("b", { queued: true }),
        project("c", { workAsked: { at: "2026-11-27T09:00:00Z" } }),
        project("d", { archivedAt: "2026-11-01T00:00:00Z", queued: true }),
      ],
      decisions: [],
      tasks: [],
    },
    new Date("2026-11-27T12:00:00Z"),
  );
  assert.deepEqual(world.projects, [
    { id: "a", name: "Pa", busy: false },
    { id: "b", name: "Pb", busy: true },
    { id: "c", name: "Pc", busy: true },
  ]);
});

test("summarise leaves out decisions snoozed into the future", () => {
  const now = new Date("2026-11-27T12:00:00Z");
  const world = summarise(
    {
      projects: [],
      decisions: [
        { id: "1", question: "Q1", projectId: "a", snoozedUntil: null },
        { id: "2", question: "Q2", projectId: "a", snoozedUntil: "2026-11-28T09:00:00Z" },
        { id: "3", question: "Q3", projectId: null, snoozedUntil: "2026-11-27T11:59:00Z" },
        { id: "4", question: "Q4", projectId: "b" },
      ],
      tasks: [],
    },
    now,
  );
  assert.deepEqual(world.decisions.map((d) => d.id), ["1", "3", "4"]);
});

test("summarise counts tasks done today in London time", () => {
  const now = new Date("2026-07-02T08:00:00Z"); // 09:00 BST on 2 July
  const world = summarise(
    {
      projects: [],
      decisions: [],
      tasks: [
        { id: "t1", projectId: "a", doneAt: "2026-07-01T23:30:00Z" }, // 00:30 BST on 2 July: today
        { id: "t2", projectId: "a", doneAt: "2026-07-01T22:30:00Z" }, // 23:30 BST on 1 July: yesterday
        { id: "t3", projectId: "a", doneAt: "2026-07-02T07:59:00Z" },
        { id: "t4", projectId: "a", doneAt: null },
      ],
    },
    now,
  );
  assert.equal(world.tasksDoneToday, 2);
});

test("world source keeps the last good data and marks it stale after five minutes", () => {
  const src = createWorldSource({ startedAt: 0 });
  assert.deepEqual(src.view(0), { world: null, stale: false, lastGoodAt: null, error: null });
  src.succeed({ n: 1 }, 1000);
  src.fail(new Error("boom"), 61_000);
  assert.deepEqual(src.view(61_000), { world: { n: 1 }, stale: false, lastGoodAt: 1000, error: "boom" });
  assert.equal(src.view(1000 + STALE_AFTER_MS - 1).stale, false);
  assert.equal(src.view(1000 + STALE_AFTER_MS + 1).stale, true);
  assert.deepEqual(src.view(1000 + STALE_AFTER_MS + 1).world, { n: 1 });
  src.succeed({ n: 2 }, 400_000);
  assert.deepEqual(src.view(400_000), { world: { n: 2 }, stale: false, lastGoodAt: 400_000, error: null });
});

test("world source with no data ever goes stale five minutes after start", () => {
  const src = createWorldSource({ startedAt: 0 });
  src.fail(new Error("down"), 10);
  assert.equal(src.view(STALE_AFTER_MS + 1).stale, true);
  assert.equal(src.view(STALE_AFTER_MS + 1).world, null);
});

test("fetchWorld calls the three routes with the bearer token and fails on an HTTP error", async () => {
  const calls = [];
  const bodies = {
    "/api/projects": { projects: [project("a")] },
    "/api/decisions?state=open": { decisions: [] },
    "/api/tasks?state=done": { tasks: [] },
  };
  const fakeFetch = async (url, opts) => {
    const u = new URL(url);
    calls.push({ path: u.pathname + u.search, auth: opts.headers.Authorization });
    return { ok: true, status: 200, json: async () => bodies[u.pathname + u.search] };
  };
  const raw = await fetchWorld("https://sid.example/", "tok", fakeFetch);
  assert.equal(raw.projects.length, 1);
  assert.deepEqual(calls.map((c) => c.path).sort(), Object.keys(bodies).sort());
  assert.ok(calls.every((c) => c.auth === "Bearer tok"));

  const failing = async () => ({ ok: false, status: 401, json: async () => ({}) });
  await assert.rejects(fetchWorld("https://sid.example", "tok", failing), /401/);
});

test("summarise keeps what the exceptions need: when decisions were raised, the queue, and the last task done per project", () => {
  const now = new Date("2026-11-27T12:00:00Z");
  const world = summarise(
    {
      projects: [
        project("a", { queued: true, queuedAt: "2026-11-20T09:00:00Z" }),
        project("b"),
        project("c", { queued: true, queuedAt: "2026-11-26T09:00:00Z", archivedAt: "2026-11-27T00:00:00Z" }),
      ],
      decisions: [{ id: "1", question: "Q", projectId: "a", snoozedUntil: null, createdAt: "2026-11-18T10:00:00Z" }],
      tasks: [
        { id: "t1", projectId: "a", doneAt: "2026-11-21T10:00:00Z" },
        { id: "t2", projectId: "a", doneAt: "2026-11-22T10:00:00Z" },
        { id: "t3", projectId: "b", doneAt: "2026-11-19T10:00:00Z" },
        { id: "t4", projectId: null, doneAt: "2026-11-27T10:00:00Z" },
      ],
    },
    now,
  );
  assert.equal(world.decisions[0].createdAt, "2026-11-18T10:00:00Z");
  assert.deepEqual(world.queue, [{ id: "a", name: "Pa", queued: true, queuedAt: "2026-11-20T09:00:00Z" }]);
  assert.deepEqual(world.lastDoneAt, { a: "2026-11-22T10:00:00Z", b: "2026-11-19T10:00:00Z" });
});

const goal = (title, extra = {}) => ({ id: title, title, state: "open", dueDate: null, projectName: null, updatedAt: null, ...extra });
const group = (id, label, titles) => ({ id, label, goals: titles.map((t) => goal(t)) });

test("goalsFrom puts missed goals first in today, flagged overdue, then today's, in See It Done's order", () => {
  const goals = goalsFrom([
    group("missed", "Missed", ["Send the invoice", "Book the venue"]),
    group("today", "Today", ["Finish the slides", "Call the bank"]),
  ]);
  assert.deepEqual(goals.today, [
    { title: "Send the invoice", overdue: true },
    { title: "Book the venue", overdue: true },
    { title: "Finish the slides", overdue: false },
    { title: "Call the bank", overdue: false },
  ]);
  assert.deepEqual(goals.week, []);
  assert.deepEqual(goals.month, []);
  assert.deepEqual(goals.quarter, []);
  assert.deepEqual(goals.year, []);
});

test("goalsFrom gives the week, month, quarter and year as titles, each its own, and leaves out later", () => {
  const goals = goalsFrom([
    group("week", "This week", ["W1", "W2"]),
    group("month", "This month", ["M1"]),
    group("quarter", "This quarter", ["Q1", "Q2"]),
    group("year", "This year", ["Y1"]),
    group("later", "Later", ["L1"]),
  ]);
  assert.deepEqual({ ...goals, ids: undefined }, { today: [], week: ["W1", "W2"], month: ["M1"], quarter: ["Q1", "Q2"], year: ["Y1"], ids: undefined });
});

test("goalsFrom carries only what the page draws", () => {
  const goals = goalsFrom([{ id: "today", label: "Today", goals: [goal("Ship it", { projectName: "Client X", dueDate: "2026-11-30", updatedAt: "2026-11-29T10:00:00Z" })] }]);
  assert.deepEqual(goals.today, [{ title: "Ship it", overdue: false }]);
  assert.equal(JSON.stringify(goals).includes("Client X"), false);
});

test("fetchGoals reads Chris's goals with the bearer token and fails on an HTTP error or a body without groups", async () => {
  const seen = [];
  const reply = (status, body) => async (url, opts) => {
    const u = new URL(url);
    seen.push({ path: u.pathname + u.search, auth: opts.headers.Authorization });
    return { ok: status === 200, status, json: async () => body };
  };
  const groups = [group("today", "Today", ["A"])];
  assert.deepEqual(await fetchGoals("https://sid.example/", "tok", reply(200, { groups, hasOthers: false })), groups);
  assert.deepEqual(seen[0], { path: "/api/goals?show=mine", auth: "Bearer tok" });
  await assert.rejects(fetchGoals("https://sid.example", "tok", reply(500, {})), /500/);
  await assert.rejects(fetchGoals("https://sid.example", "tok", reply(404, {})), /404/);
  await assert.rejects(fetchGoals("https://sid.example", "tok", reply(200, { nope: 1 })), /no groups/);
});

test("a source's failure is news once per outage, so the feed logs it once and not every poll", () => {
  const src = createWorldSource({ startedAt: 0 });
  assert.equal(src.fail(new Error("down"), 1), true);
  assert.equal(src.fail(new Error("down"), 2), false);
  assert.equal(src.fail(new Error("timeout"), 3), true, "a different failure is news");
  src.succeed({ n: 1 }, 4);
  assert.equal(src.fail(new Error("timeout"), 5), true, "a new outage is news again");
});

test("the sample goals fill every group the page draws", () => {
  const goals = goalsFrom(goalsFixture());
  assert.ok(goals.today.some((g) => g.overdue) && goals.today.some((g) => !g.overdue));
  for (const k of ["week", "month", "quarter", "year"]) assert.ok(goals[k].length > 0, k);
});
