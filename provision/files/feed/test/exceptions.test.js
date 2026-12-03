// The exceptions board: what is out of the ordinary, ranked, at most three, and only from
// fresh data.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  MAX_SHOWN, londonTime, carRule, batteryRule, rainRule, decisionsRule, stuckRule, factoryRule, needsCards,
  exceptionsFrom, rankExceptions, forecastFrom, recordDecisionSample, usualOpenDecisions, RANK,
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

// --- The battery --------------------------------------------------------------------------

test("battery: below 20% between 15:00 and 19:00 London", () => {
  const at = (iso, soc) => batteryRule({ home: home({ soc }), now: new Date(iso) });
  assert.equal(at("2026-11-27T15:00:00Z", 20), null, "20% is not below 20%");
  assert.deepEqual(at("2026-11-27T15:00:00Z", 19), { id: "battery", rank: RANK.battery, text: "Battery at 19%", why: "Before the evening peak" });
  assert.equal(at("2026-11-27T14:59:00Z", 12), null);
  assert.ok(at("2026-11-27T18:59:00Z", 12));
  assert.equal(at("2026-11-27T19:00:00Z", 12), null);
  assert.ok(at("2026-07-15T14:00:00Z", 12), "15:00 BST");
  assert.equal(at("2026-07-15T18:00:00Z", 12), null, "19:00 BST");
  assert.equal(batteryRule({ home: home({ soc: 5, fresh: false }), now: new Date("2026-11-27T16:00:00Z") }), null);
  assert.equal(batteryRule({ home: home({ soc: null }), now: new Date("2026-11-27T16:00:00Z") }), null);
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
const world = (decisions, extra = {}) => ({ fresh: true, decisions, projects: [], lastDoneAt: {}, ...extra });
const decision = (ageDays) => ({ id: `d${ageDays}`, createdAt: new Date(decisionsNow.getTime() - ageDays * DAY).toISOString() });

test("decisions: any open decision older than seven days", () => {
  assert.equal(decisionsRule({ world: world([decision(7), decision(1)]), history: [], now: decisionsNow }), null, "exactly seven days");
  assert.deepEqual(
    decisionsRule({ world: world([decision(7.01), decision(1)]), history: [], now: decisionsNow }),
    { id: "decisions", rank: RANK.decisions, text: "1 decision over a week old", why: "Waiting 7 days" },
  );
  const old = decisionsRule({ world: world([decision(8), decision(9), decision(10), decision(30)]), history: [], now: decisionsNow });
  assert.deepEqual([old.text, old.why], ["4 decisions over a week old", "The oldest waiting 30 days"]);
});

const samples = (counts, now = decisionsNow) => counts.map((open, i) => ({ t: now.getTime() - (counts.length - i) * H, open }));

test("decisions: more than twice the usual open count", () => {
  const history = samples(Array(48).fill(3));
  const open = (n) => world(Array.from({ length: n }, () => decision(1)));
  assert.equal(decisionsRule({ world: open(6), history, now: decisionsNow }), null, "exactly twice");
  const many = decisionsRule({ world: open(7), history, now: decisionsNow });
  assert.deepEqual([many.text, many.why], ["7 decisions waiting", "Usually 3"]);
  // With a usual count of 0, more than 2 is unusual: a single new decision is not.
  const quiet = samples(Array(48).fill(0));
  assert.equal(decisionsRule({ world: open(2), history: quiet, now: decisionsNow }), null);
  assert.ok(decisionsRule({ world: open(3), history: quiet, now: decisionsNow }));
  // Under a day of samples says nothing about what is usual.
  assert.equal(decisionsRule({ world: open(9), history: samples(Array(23).fill(1)), now: decisionsNow }), null);
});

test("usualOpenDecisions is the median of the last 14 days of samples", () => {
  const recent = samples([1, 2, 3, 4, 100, 2, 2, ...Array(20).fill(2)]);
  const ancient = [{ t: decisionsNow.getTime() - 15 * DAY, open: 50 }];
  assert.equal(usualOpenDecisions([...ancient, ...recent], decisionsNow), 2);
  assert.equal(usualOpenDecisions(samples([1, 2]), decisionsNow), null);
});

test("recordDecisionSample keeps one sample an hour for 14 days", () => {
  const t0 = decisionsNow.getTime();
  let h = recordDecisionSample([], t0, 3);
  assert.deepEqual(h, [{ t: t0, open: 3 }]);
  assert.equal(recordDecisionSample(h, t0 + 59 * 60_000, 4), h, "within the hour: unchanged");
  h = recordDecisionSample(h, t0 + H, 4);
  assert.deepEqual(h, [{ t: t0, open: 3 }, { t: t0 + H, open: 4 }]);
  h = recordDecisionSample(h, t0 + 14 * DAY + 30 * 60_000, 5);
  assert.deepEqual(h.map((s) => s.open), [4, 5], "older than 14 days drops off");
});

test("decisions: stale or sample data raises nothing", () => {
  assert.equal(decisionsRule({ world: world([decision(30)], { fresh: false }), history: [], now: decisionsNow }), null);
  assert.equal(decisionsRule({ world: null, history: [], now: decisionsNow }), null);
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
  assert.deepEqual(factoryRule({ factory: factory(1, "Deploy keeps failing"), now }), { id: "factory", rank: RANK.factory, text: "Factory stuck \u00b7 Deploy keeps failing", why: null });
  assert.deepEqual(factoryRule({ factory: factory(3, "Deploy keeps failing"), now }), { id: "factory", rank: RANK.factory, text: "Factory stuck \u00b7 Deploy keeps failing", why: "+2 more stuck" });
  assert.deepEqual(factoryRule({ factory: factory(2, null), now }).text, "Factory stuck", "no title to give");
});

test("needs you: a card for each item that needs Chris, in the order given, its title as the why", () => {
  const now = decisionsNow;
  const needs = [{ number: 328, title: "The web and iPhone menus now show the same items" }, { number: 301, title: "Pick the goals view" }];
  assert.deepEqual(needsCards({ factory: factory(0, null, { needs }), now }), [
    { id: "needs-328", rank: RANK.needs, text: "#328 needs you", why: "The web and iPhone menus now show the same items" },
    { id: "needs-301", rank: RANK.needs, text: "#301 needs you", why: "Pick the goals view" },
  ]);
  assert.deepEqual(needsCards({ factory: factory(0, null, { needs: [] }), now }), [], "nothing needs Chris");
  assert.deepEqual(needsCards({ factory: factory(0, null, { needs, fresh: false }), now }), [], "sample or stale: nothing");
  assert.deepEqual(needsCards({ factory: null, now }), []);
  assert.ok(RANK.decisions < RANK.needs && RANK.needs < RANK.factory, "after the decisions, before the stuck factory");
});

test("needs you: the cards take their place among the others, at most three on the board", () => {
  const needs = [1, 2, 3, 4].map((n) => ({ number: n, title: `Ask ${n}` }));
  const board = exceptionsFrom({ now: decisionsNow, factory: factory(0, null, { needs }) });
  assert.deepEqual(board.map((c) => c.id), ["needs-1", "needs-2", "needs-3"]);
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
    { id: "battery", rank: RANK.battery, text: "b" },
    { id: "rain", rank: RANK.rain, text: "r again" },
    { id: "car", rank: RANK.car, text: "c" },
  ]);
  assert.equal(MAX_SHOWN, 3);
  assert.deepEqual(list.map((e) => e.id), ["rain", "car", "battery"]);
});

test("exceptionsFrom runs every rule and clears a rule when its condition ends", () => {
  const now = new Date("2026-11-27T22:30:00Z");
  const base = {
    now,
    home: home({ soc: 10 }),
    forecast: null,
    world: world([decision(8)], { projects: [project("Shed", 5)] }),
    history: [],
  };
  // At 22:30 the battery window is over; the other three show.
  assert.deepEqual(exceptionsFrom(base).map((e) => e.id), ["car", "decisions", "stuck"]);
  assert.deepEqual(exceptionsFrom({ ...base, home: home({ plug: "EV Connected" }) }).map((e) => e.id), ["decisions", "stuck"]);
});

test("stale or sample data everywhere raises nothing", () => {
  const now = new Date("2026-11-27T22:30:00Z");
  const list = exceptionsFrom({
    now,
    home: home({ fresh: false, soc: 5 }),
    forecast: { fetchedAt: now.getTime() - 2 * H, hourly: hourly("2026-11-27T22:00:00Z", ["rainy", "rainy"]) },
    world: world([decision(30)], { fresh: false, projects: [project("Shed", 9)] }),
    history: samples(Array(48).fill(0)),
  });
  assert.deepEqual(list, []);
});
