// Demo mode, for photographing the screen: the whole state the page draws, made up. Nothing in
// it comes from Home Assistant, See It Done, GitHub, the Mac's files or the cameras, so nothing
// of Chris's can show. A phone's AirPlay picture (a mirrored screen or a cast) still shows:
// what he puts on it is his own choice for the photo. It goes through the same views as the real data, marked
// live (so no "Sample data" mark and no dimming), and the page draws a generic house for it.
//
// Every name here is invented.

import { summarise, goalsFrom } from "./sid.js";
import { assignSlots, pickShown } from "./slots.js";
import { leadTimeText, leadTimeTrend, mergedBehind, mergedPerDay, factoryRow } from "./factory.js";
import { decisionCards, needsCards, queueRule, loadRule, rankExceptions, aboveRain } from "./exceptions.js";
import { applyEntities, homeView } from "./home.js";
import { homeFixture } from "./home-fixture.js";
import { marketsView } from "./markets.js";
import { initialTakeover, viewTakeover } from "./takeover.js";
import { usageView } from "./usage.js";
import { demoVoice } from "./voice.js";

export const DEMO_MINUTES = 15; // how long demo mode lasts when no time is given
export const DEMO_MAX_MINUTES = 120;
// Stock photo names in the demo set: no dots but the extension, no slashes.
export const DEMO_PHOTO = /^[a-z0-9][a-z0-9_-]*\.jpe?g$/i;

const MIN = 60_000;
const H = 60 * MIN;
const SLOT_COUNT = 9;

// See It Done's API shapes, as lib/fixture.js has them.
function demoWorld(now) {
  const t = now.getTime();
  const iso = (ms) => new Date(ms).toISOString();
  const p = (id, name, extra = {}) => ({ id, name, archivedAt: null, queued: false, workAsked: null, nextTask: null, ...extra });
  const projects = [
    p("d-1", "Onboarding Redesign", { queued: true }),
    p("d-2", "Spring Workshop"),
    p("d-3", "Customer Interviews"),
    p("d-4", "Pricing Page"),
    p("d-5", "Newsletter"),
    p("d-6", "Mobile App"),
    p("d-7", "AWML: build"),
  ];
  const decisions = [
    // An AWML factory's question, so the cards show it apart from the See It Done factory's ask.
    { id: "d-d1", question: "The factory needs your answer on #58: Keep the old step names?", projectId: "d-7", createdAt: iso(t - 2 * 24 * H), snoozedUntil: null },
  ];
  const tasks = [];
  for (let i = 0; i < 9; i++) tasks.push({ id: `d-t${i}`, projectId: projects[i % 6].id, doneAt: iso(t - (12 + i * 23) * MIN) });
  return { projects, decisions, tasks };
}

const DEMO_GOALS = [
  { id: "missed", goals: ["Send the workshop invitations"] },
  { id: "today", goals: ["Review the onboarding prototype", "Reply to the podcast invitation"] },
  { id: "week", goals: ["Interview five customers", "Publish the new pricing page", "Plan the spring workshop agenda"] },
  { id: "month", goals: ["Launch the mobile beta", "Write two case studies", "Hire a part-time designer"] },
  { id: "quarter", goals: ["Run the spring workshop", "Grow the newsletter to 5,000 readers"] },
  { id: "year", goals: ["Ship version 2.0", "Speak at three conferences"] },
].map((g) => ({ id: g.id, goals: g.goals.map((title) => ({ title })) }));

function demoMarkets(now) {
  const row = (name, day, week, month, allTime) => ({ name, day_change_pct: day, week_change_pct: week, month_change_pct: month, all_time_pct: allTime });
  return {
    fetched_at: now.toISOString(),
    total: { day_change_pct: 0.6, week_change_pct: 1.9, all_time_pct: 14.2 },
    accounts: [row("ISA", 0.8, 2.4, 3.1, 11.6), row("SIPP", 0.5, 1.7, 2.6, 17.3), row("Company", -0.3, 0.4, -1.2, 6.8)],
    movers: [{ name: "Northwind Energy", day_change_pct: 5.3 }, { name: "Globex", day_change_pct: -4.1 }],
    headline: null,
  };
}

// The factory line in both its colours: fewer changes in the last 24 hours than the week's daily
// average (red), and a lead time faster than the week's (green). Under it the runner queues, with
// a machine.dev job queued long enough to show red.
function demoFactory(now) {
  const today = { leadTimeMs: 6 * H, merged: 3 };
  const week = { leadTimeMs: 9 * H, merged: 147 };
  const year = { leadTimeMs: 11 * H, merged: 6570, days: 365 };
  const shown = (w) => ({ leadTime: leadTimeText(w.leadTimeMs), merged: w.merged });
  return {
    source: "live", stale: false, ready: true,
    warning: "",
    buildsFixes: 4, limits: { starts: 6, machine: 10 }, openIssues: 14, oldestPullMs: 13 * H, held: 2,
    sweepAt: new Date(now.getTime() - 6 * MIN).toISOString(), sweepLate: false,
    runners: { machine: { running: 7, queued: 1, oldestMs: 11 * MIN }, mac: { running: 1, queued: 0, oldestMs: null }, vps: { running: 1, queued: 0, oldestMs: null } },
    // Both factories side by side: See It Done's machine.dev with a job queued past 10 minutes, in red.
    factories: [
      factoryRow("See It Done", { flow: { today, week }, workers: { running: 7, queued: 1, oldestMs: 11 * MIN }, limit: 10 }),
      factoryRow("AWML", { flow: { today: { leadTimeMs: 2 * H, merged: 4 }, week: { leadTimeMs: 5 * H, merged: 21 } }, workers: { running: 2, queued: 0, oldestMs: null } }),
    ],
    flow: {
      stale: false, ready: true,
      today: shown(today),
      week: { ...shown(week), mergedPerDay: mergedPerDay(week.merged) },
      year: { leadTime: leadTimeText(year.leadTimeMs), mergedPerDay: mergedPerDay(year.merged, year.days) },
      trend: leadTimeTrend(today.leadTimeMs, week.leadTimeMs),
      mergedBehind: mergedBehind(today.merged, week.merged),
    },
  };
}

// Claude's and Codex's usage line in its colours: Claude's session full until a time an hour and
// a half away (red) and its week high (amber); Codex with a week only, as its plan has.
function demoUsage(now) {
  const at = (ms) => new Date(now.getTime() + ms).toISOString();
  const usage = {
    claude: { session: { used_pct: 100, resets_at: at(90 * MIN) }, week: { used_pct: 83, resets_at: at(2 * 24 * H) } },
    codex: { session: null, week: { used_pct: 38, resets_at: at(4 * 24 * H) } },
  };
  return usageView({ fresh: true, usage }, now);
}

// The cards: a made-up question from an AWML factory, a made-up ask from the See It Done factory, a late machine.dev job and a busy VPS and Mac, through
// the real rules.
function demoExceptions(world, now) {
  const projectNames = Object.fromEntries(world.projects.map((p) => [p.id, p.name]));
  const cards = [
    ...decisionCards({ world: { fresh: true, decisions: world.decisions, projectNames }, now }),
    ...needsCards({ factory: { fresh: true, needs: [{ number: 214, title: "Add a dark mode to the settings page" }] } }),
    queueRule({ factory: { fresh: true, late: { name: "server", run: "Add a dark mode to the settings page", waitMs: 11 * MIN } } }),
    loadRule({ facts: { fresh: true, load: [{ name: "VPS", one: 7.8, five: 6.4, fifteen: 3.2, cores: 4 }, { name: "Mac", one: 14.2, five: 11.5, fifteen: 9.8, cores: 10 }] } }),
  ];
  return rankExceptions(cards).map(({ id, rank, text, why }) => ({ id, rank, text, why, urgent: aboveRain({ rank }) }));
}

// The state the page draws in demo mode, in the shape of the feed's snapshot. photos: the
// stock landscapes' names. airplay: the live AirPlay state, passed through.
// evening: the screen's phase to show, from the test hook ("night" for the night clock); demo
// mode is otherwise always the full, bright screen, whatever the time.
export function demoSnapshot(now, { photos = [], until = null, airplay = { on: false, src: null, publisher: null }, evening = null } = {}) {
  const world = summarise(demoWorld(now), now);
  const placed = assignSlots({}, pickShown(world.projects, world.lastDoneAt, SLOT_COUNT), SLOT_COUNT);
  return {
    demo: { until },
    ha: { connected: true, reason: null },
    home: homeView(applyEntities({}, homeFixture(now, {})), { now, source: "live", useHaSun: true }),
    takeover: viewTakeover(initialTakeover(), now.getTime()),
    airplay,
    spotify: null, // what Chris is listening to is his own
    voice: demoVoice(now), // the voice panel, for a few seconds each minute
    camera: { ready: false, stillFresh: false, liveFresh: false },
    world: {
      source: "live",
      stale: false,
      ready: true,
      slotCount: SLOT_COUNT,
      projects: world.projects
        .filter((p) => p.id in placed.slots)
        .map((p) => ({ id: p.id, name: p.name, busy: p.busy, slot: placed.slots[p.id] })),
      tasksDoneToday: world.tasksDoneToday,
    },
    exceptions: demoExceptions(world, now),
    facts: { source: "live" },
    screen: { call: false, evening, doneToday: world.tasksDoneToday },
    markets: marketsView({ source: "live", data: demoMarkets(now) }, now),
    goals: { source: "live", stale: false, ready: true, ...goalsFrom(DEMO_GOALS) },
    factory: demoFactory(now),
    usage: demoUsage(now),
    photos: photos.map((name) => `/demo-photos/${name}`),
  };
}

// How long a request for demo mode lasts, in minutes: the default when none is given, whole
// minutes from 1 to the most; null for anything else.
export function demoMinutes(value) {
  if (value === undefined || value === null) return DEMO_MINUTES;
  return Number.isInteger(value) && value >= 1 && value <= DEMO_MAX_MINUTES ? value : null;
}
