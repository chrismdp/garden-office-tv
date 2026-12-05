// The exceptions board: what is out of the ordinary, ranked, at most three, and only from
// fresh data.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  MAX_SHOWN, londonTime, carRule, rainRule, decisionCards, stuckRule, factoryRule, queueRule,
  exceptionsFrom, rankExceptions, forecastFrom, RANK,
} from "../lib/exceptions.js";

const H = 3_600_000;
const DAY = 24 * H;

// --- London time --------------------------------------------------------------------------

test("londonTime reads the clock in London across the clock change", () => {
  assert.deepEqual(londonTime(new Date("2026-01-15T22:00:00Z")), { hour: 22, minute: 0 }, "GMT in winter");
  assert.deepEqual(londonTime(new Date("2026-07-15T21:00:00Z")), { hour: 22, minute: 0 }, "BST in summer");
  // The clocks go back at 02:00 BST on 25 October 2026: 00:30 UTC is 01:30 BST, 01:30 UTC is 01:30 GMT.
  assert.deepEqual(londonTime(new Date("2026-10-25T00:30:00Z")), { hour: 1, minute: 30 });
  assert.deepEqual(londonTime(new Date("2026-10-25T01:30:00Z")), { hour: 1, minute: 30 });
  // The clocks go forward at 01:00 GMT on 29 March 2026.
  assert.deepEqual(londonTime(new Date("2026-03-29T00:59:00Z")), { hour: 0, minute: 59 });
  assert.deepEqual(londonTime(new Date("2026-03-29T01:00:00Z")), { hour: 2, minute: 0 });
});

// --- The car ------------------------------------------------------------------------------

const home = (extra = {}) => ({ fresh: true, plug: "EV Disconnected", chrisHome: true, soc: 60, weather: "cloudy", ...extra });

test("car: not plugged in from 22:00 London while Chris is home", () => {
  assert.equal(carRule({ home: home(), now: new Date("2026-11-27T21:59:00Z") }), null, "21:59 GMT");
  assert.deepEqual(carRule({ home: home(), now: new Date("2026-11-27T22:00:00Z") }), { id: "car", rank: RANK.car, text: "Car not plugged in", why: "Nothing on the charger overnight" });
  assert.ok(carRule({ home: home(), now: new Date("2026-11-28T03:00:00Z") }), "still in the night");
  assert.equal(carRule({ home: home(), now: new Date("2026-11-28T06:00:00Z") }), null, "clears at 06:00");
  // Summer: 22:00 BST is 21:00 UTC.
  assert.ok(carRule({ home: home(), now: new Date("2026-07-15T21:00:00Z") }));
  assert.equal(carRule({ home: home(), now: new Date("2026-07-15T20:59:00Z") }), null);
});

test("car: plugged in, Chris away, or no fresh data raises nothing", () => {
  const late = new Date("2026-11-27T23:00:00Z");
  assert.equal(carRule({ home: home({ plug: "EV Connected" }), now: late }), null);
  assert.equal(carRule({ home: home({ chrisHome: false }), now: late }), null);
  assert.equal(carRule({ home: home({ fresh: false }), now: late }), null);
  assert.equal(carRule({ home: home({ plug: null }), now: late }), null);
});

// --- Rain ---------------------------------------------------------------------------------

const hourly = (startIso, conditions) => conditions.map((condition, i) => ({
  datetime: new Date(Date.parse(startIso) + i * H).toISOString(), condition,
}));
const rainNow = new Date("2026-11-27T10:40:00Z");

test("rain: dry now and rain in the next hour of the forecast", () => {
  const forecast = { fetchedAt: rainNow.getTime() - 5 * 60_000, hourly: hourly("2026-11-27T10:00:00Z", ["cloudy", "rainy", "rainy"]) };
  assert.deepEqual(rainRule({ home: home(), forecast, now: rainNow }), { id: "rain", rank: RANK.rain, text: "Rain in 20 min", why: "Dry now" });
  const pouring = { ...forecast, hourly: hourly("2026-11-27T10:00:00Z", ["cloudy", "pouring"]) };
  assert.equal(rainRule({ home: home(), forecast: pouring, now: rainNow }).text, "Heavy rain in 20 min");
  const thisHour = { ...forecast, hourly: hourly("2026-11-27T10:00:00Z", ["rainy", "cloudy"]) };
  assert.equal(rainRule({ home: home(), forecast: thisHour, now: rainNow }).text, "Rain due now");
});

test("rain: nothing when it is raining already, rain is more than an hour off, or the forecast is old", () => {
  const forecast = { fetchedAt: rainNow.getTime(), hourly: hourly("2026-11-27T10:00:00Z", ["cloudy", "rainy"]) };
  assert.equal(rainRule({ home: home({ weather: "rainy" }), forecast, now: rainNow }), null);
  assert.equal(rainRule({ home: home({ weather: "pouring" }), forecast, now: rainNow }), null);
  const later = { ...forecast, hourly: hourly("2026-11-27T10:00:00Z", ["cloudy", "cloudy", "rainy"]) };
  // 12:00 is 80 minutes after 10:40.
  assert.equal(rainRule({ home: home(), forecast: later, now: rainNow }), null);
  assert.ok(rainRule({ home: home(), forecast: later, now: new Date("2026-11-27T11:00:00Z") }), "exactly an hour off counts");
  assert.equal(rainRule({ home: home(), forecast: { ...forecast, fetchedAt: rainNow.getTime() - 31 * 60_000 }, now: rainNow }), null);
  assert.equal(rainRule({ home: home({ fresh: false }), forecast, now: rainNow }), null);
  assert.equal(rainRule({ home: home(), forecast: null, now: rainNow }), null);
});

test("forecastFrom reads weather.get_forecasts' answer and keeps only the time and condition", () => {
  const result = { response: { "weather.forecast_home": { forecast: [
    { datetime: "2026-11-27T11:00:00+00:00", condition: "rainy", temperature: 8, precipitation: 1.2 },
    { datetime: "bad", condition: "rainy" },
  ] } } };
  assert.deepEqual(forecastFrom(result, "weather.forecast_home", 1000), {
    fetchedAt: 1000, hourly: [{ datetime: "2026-11-27T11:00:00+00:00", condition: "rainy" }],
  });
  assert.equal(forecastFrom({}, "weather.forecast_home", 1000), null);
});

// --- Decisions ----------------------------------------------------------------------------

const decisionsNow = new Date("2026-11-27T12:00:00Z");
const world = (decisions, extra = {}) => ({ fresh: true, decisions, projects: [], projectNames: {}, lastDoneAt: {}, ...extra });
const decision = (ageDays, question = `Question ${ageDays}`, projectId = null) => ({
  id: `d${ageDays}`, question, projectId, createdAt: new Date(decisionsNow.getTime() - ageDays * DAY).toISOString(),
});

test("decisions: a card for each waiting decision, its question, oldest first, two at most", () => {
  const cards = decisionCards({ world: world([decision(1, "Pick a venue", "p1"), decision(9, "Which plan?", "p2")], { projectNames: { p1: "Garden Shed", p2: "Tax" } }), now: decisionsNow });
  assert.deepEqual(cards, [
    { id: "decision-d9", rank: RANK.decisions, text: "Which plan?", why: "Tax" },
    { id: "decision-d1", rank: RANK.decisions, text: "Pick a venue", why: "Garden Shed" },
  ]);
  assert.deepEqual(decisionCards({ world: world([]), now: decisionsNow }), [], "none waiting: no card");
});

test("decisions: a factory's question names its factory from its project's name, so See It Done's and AWML's are told apart", () => {
  const ask = (question, project) => decisionCards({ world: world([decision(1, question, "p1")], { projectNames: { p1: project } }), now: decisionsNow })[0].text;
  assert.equal(ask("The factory needs your answer on #471: Use Astra", "See It Done: build"), "See It Done needs your answer on #471: Use Astra");
  assert.equal(ask("The factory needs your answer on #12: Rename it", "AWML: build"), "AWML needs your answer on #12: Rename it");
  assert.equal(ask("The factory needs your answer", "Garden Shed"), "The factory needs your answer", "no factory named: left as asked");
  assert.equal(ask("Which plan?", "Tax: 2026"), "Which plan?", "not a factory's question");
});

test("decisions: with more than two, the second card says how many more", () => {
  const cards = decisionCards({ world: world([decision(1), decision(2), decision(3), decision(4)]), now: decisionsNow });
  assert.deepEqual(cards.map((c) => c.id), ["decision-d4", "decision-d3"]);
  assert.equal(cards[1].why, "Waiting 3 days \u00b7 +2 more decisions");
  const three = decisionCards({ world: world([decision(1), decision(2), decision(3)]), now: decisionsNow });
  assert.equal(three[1].why, "Waiting 2 days \u00b7 +1 more decision");
});

test("decisions: without a known project, the why is how long it has waited", () => {
  const why = (days) => decisionCards({ world: world([decision(days, "Q", "gone")]), now: decisionsNow })[0].why;
  assert.equal(why(0.2), "Asked today");
  assert.equal(why(1.5), "Waiting 1 day");
  assert.equal(why(12), "Waiting 12 days");
});

test("decisions: stale or sample data raises nothing, and the cards are not urgent", () => {
  assert.deepEqual(decisionCards({ world: world([decision(30)], { fresh: false }), now: decisionsNow }), []);
  assert.deepEqual(decisionCards({ world: null, now: decisionsNow }), []);
  assert.ok(RANK.decisions > RANK.rain, "below rain: hidden in call mode, dimmed in the evening");
  assert.ok(RANK.decisions > RANK.agent && RANK.decisions > RANK.meeting && RANK.decisions > RANK.leave);
});

test("decisions: the cards take their place on the board, below what is more pressing", () => {
  const late = { name: "server", run: "Ask", waitMs: 11 * 60_000 };
  const board = exceptionsFrom({ now: decisionsNow, world: world([decision(1), decision(2), decision(3)]), factory: factory(0, null, { late }) });
  assert.deepEqual(board.map((c) => c.id), ["decision-d3", "decision-d2", "queue"]);
});

test("decisions: a See It Done decision about #471 stands in for its \"#471 needs you\"; an AWML one about #471 does not", () => {
  const ask = (project) => exceptionsFrom({ now: decisionsNow,
    world: world([decision(1, "The factory needs your answer on #471: Use Astra", "p1")], { projectNames: { p1: project } }),
    factory: factory(0, null, { needs: [{ number: 471, title: "Use Astra" }, { number: 47, title: "Other" }] }) }).map((c) => c.id);
  assert.deepEqual(ask("See It Done: build"), ["decision-d1", "needs-47"]);
  assert.deepEqual(ask("AWML: build"), ["decision-d1", "needs-471", "needs-47"]);
});

// --- Stuck projects -----------------------------------------------------------------------

const project = (name, queuedDaysAgo) => ({
  id: name.toLowerCase(), name, queued: true,
  queuedAt: new Date(decisionsNow.getTime() - queuedDaysAgo * DAY).toISOString(),
});

test("stuck: queued for more than three days with no task done since", () => {
  const w = (projects, lastDoneAt = {}) => world([], { projects, lastDoneAt });
  assert.equal(stuckRule({ world: w([project("Shed", 3)]), now: decisionsNow }), null, "exactly three days");
  assert.deepEqual(stuckRule({ world: w([project("Shed", 3.5)]), now: decisionsNow }), { id: "stuck", rank: RANK.stuck, text: "Stuck 3 days \u00b7 Shed", why: "Queued with no task done" });
  const done = { shed: new Date(decisionsNow.getTime() - 1 * DAY).toISOString() };
  assert.equal(stuckRule({ world: w([project("Shed", 5)], done), now: decisionsNow }), null, "a task done since it was queued");
  const before = { shed: new Date(decisionsNow.getTime() - 6 * DAY).toISOString() };
  assert.ok(stuckRule({ world: w([project("Shed", 5)], before), now: decisionsNow }), "a task done before it was queued does not count");
  assert.equal(stuckRule({ world: w([{ ...project("Shed", 9), queued: false }]), now: decisionsNow }), null, "not queued");
  const three = stuckRule({ world: w([project("Shed", 4), project("Tax", 9), project("Bike", 5)]), now: decisionsNow });
  assert.deepEqual([three.text, three.why], ["Stuck 9 days \u00b7 Tax", "Queued with no task done, and 2 more"]);
  assert.equal(stuckRule({ world: { ...w([project("Shed", 9)]), fresh: false }, now: decisionsNow }), null);
});

// --- The build factory --------------------------------------------------------------------

const factory = (stuck, stuckReason, extra = {}) => ({ fresh: true, stuck, stuckReason, ...extra });

test("factory: an issue stuck in the build factory raises a card with its title, and how many more", () => {
  const now = decisionsNow;
  assert.equal(factoryRule({ factory: factory(0, null), now }), null, "nothing stuck");
  assert.deepEqual(factoryRule({ factory: factory(1, "Deploy keeps failing"), now }), { id: "factory", rank: RANK.factory, text: "See It Done stuck \u00b7 Deploy keeps failing", why: null });
  assert.deepEqual(factoryRule({ factory: factory(3, "Deploy keeps failing"), now }), { id: "factory", rank: RANK.factory, text: "See It Done stuck \u00b7 Deploy keeps failing", why: "+2 more stuck" });
  assert.deepEqual(factoryRule({ factory: factory(2, null), now }).text, "See It Done stuck", "no title to give");
});

test("queue: a machine.dev job queued over 10 minutes raises a card with its wait, its job and its run; only on fresh figures", () => {
  const late = { name: "server", run: "Add a dark mode", waitMs: 12.5 * 60_000 };
  assert.equal(queueRule({ factory: factory(0, null, { late: null }) }), null, "nothing late");
  assert.deepEqual(queueRule({ factory: factory(0, null, { late }) }), { id: "queue", rank: RANK.queue, text: "See It Done job queued 12 min on machine.dev", why: "server \u00b7 Add a dark mode" });
  assert.equal(queueRule({ factory: { ...factory(0, null, { late }), fresh: false } }), null, "stale figures raise nothing");
});

test("factory: sample, stale or missing figures raise nothing, and the card is not urgent", () => {
  const now = decisionsNow;
  assert.equal(factoryRule({ factory: factory(2, "X", { fresh: false }), now }), null);
  assert.equal(factoryRule({ factory: null, now }), null);
  assert.equal(factoryRule({ now }), null);
  assert.ok(RANK.factory > RANK.rain, "below rain: hidden in call mode, dimmed in the evening");
  assert.ok(RANK.factory > RANK.parcel && RANK.factory > RANK.meeting, "below the parcel and the meeting cards");
  assert.equal(Math.abs(RANK.factory - RANK.stuck), 1, "beside the stuck-project card");
});

// --- Ranking and the cap ------------------------------------------------------------------

test("rankExceptions ranks, keeps one per rule and shows at most three", () => {
  const list = rankExceptions([
    { id: "stuck", rank: RANK.stuck, text: "s" },
    { id: "decisions", rank: RANK.decisions, text: "d" },
    { id: "rain", rank: RANK.rain, text: "r" },
    { id: "parcel", rank: RANK.parcel, text: "p" },
    { id: "rain", rank: RANK.rain, text: "r again" },
    { id: "car", rank: RANK.car, text: "c" },
  ]);
  assert.equal(MAX_SHOWN, 3);
  assert.deepEqual(list.map((e) => e.id), ["rain", "parcel", "car"]);
});

test("exceptionsFrom runs every rule and clears a rule when its condition ends", () => {
  const now = new Date("2026-11-27T22:30:00Z");
  const base = {
    now,
    home: home({ soc: 10 }),
    forecast: null,
    world: world([decision(8)], { projects: [project("Shed", 5)] }),
  };
  // A nearly empty battery raises nothing: it runs low after a saving session, which is fine.
  assert.deepEqual(exceptionsFrom(base).map((e) => e.id), ["car", "decision-d8", "stuck"]);
  assert.deepEqual(exceptionsFrom({ ...base, home: home({ plug: "EV Connected" }) }).map((e) => e.id), ["decision-d8", "stuck"]);
});

test("stale or sample data everywhere raises nothing", () => {
  const now = new Date("2026-11-27T22:30:00Z");
  const list = exceptionsFrom({
    now,
    home: home({ fresh: false, soc: 5 }),
    forecast: { fetchedAt: now.getTime() - 2 * H, hourly: hourly("2026-11-27T22:00:00Z", ["rainy", "rainy"]) },
    world: world([decision(30)], { fresh: false, projects: [project("Shed", 9)] }),
  });
  assert.deepEqual(list, []);
});
