// How the portfolio is doing (today, the week and all time, for the total and each account, and
// the day's big movers): the real file on chris-mini when it is there and fresh, the sample
// otherwise.
import { test } from "node:test";
import assert from "node:assert/strict";
import { marketsFrom, marketsView, marketsFixture, marketsFresh, englandBankHolidays } from "../lib/markets.js";

const H = 3_600_000;
const now = new Date("2026-11-28T12:00:00Z");
const file = (fetchedAt, extra = {}) => JSON.stringify({
  fetched_at: fetchedAt,
  total: { day_change_pct: -1.234, week_change_pct: 2.06, all_time_pct: 14.95 },
  accounts: [
    { name: "ISA", day_change_pct: -1.25, week_change_pct: 0.04, all_time_pct: -3.7 },
    { name: "Company", day_change_pct: null, week_change_pct: null, all_time_pct: 0 },
  ],
  history: [0.5, -0.4], movers: [{ name: "Tencent", day_change_pct: -6.2 }], headline: null, ...extra,
});
const noFigures = { week: null, day: null, allTime: null };

test("marketsFrom uses the file while it is fresh", () => {
  const m = marketsFrom(file("2026-11-27T22:00:08Z"), now);
  assert.equal(m.source, "live");
  assert.equal(m.data.total.day_change_pct, -1.234);
  assert.deepEqual(marketsView(m, now), {
    source: "live", label: "Portfolio", dayLabel: "Friday",
    total: { week: 2.1, day: -1.2, allTime: 15 },
    accounts: [{ name: "ISA", week: 0, day: -1.3, allTime: -3.7 }, { name: "Company", week: null, day: null, allTime: 0 }],
    movers: [{ name: "Tencent", day: -6.2 }],
  });
});

test("marketsView rounds every figure to one decimal place, and shows what it cannot read as nothing", () => {
  const m = { source: "live", data: { fetched_at: "2026-11-28T09:00:00Z", total: { day_change_pct: 0.05, week_change_pct: "x", all_time_pct: -0.04 },
    accounts: [{ name: "ISA", day_change_pct: -0.04, week_change_pct: 12.349, all_time_pct: 123.45 }, { day_change_pct: 1 }, "nope", null] } };
  const v = marketsView(m, now);
  assert.deepEqual(v.total, { week: null, day: 0.1, allTime: 0 });
  assert.deepEqual(v.accounts, [{ name: "ISA", week: 12.3, day: 0, allTime: 123.5 }], "only accounts with a name");
});

test("a file from before the accounts were added shows the total's day alone", () => {
  const m = { source: "live", data: { fetched_at: "2026-11-28T09:00:00Z", total: { day_change_pct: 0.41 }, history: [0.41] } };
  const v = marketsView(m, now);
  assert.deepEqual(v.total, { week: null, day: 0.4, allTime: null });
  assert.deepEqual(v.accounts, []);
});

test("marketsFrom marks an old file stale: no number, no path, never the sample", () => {
  const m = marketsFrom(file("2026-11-24T22:00:00Z"), now);
  assert.equal(m.source, "stale");
  assert.deepEqual(marketsView(m, now), { source: "stale", label: "Portfolio", dayLabel: "Today", total: noFigures, accounts: [], movers: [] });
});

test("marketsFrom marks a file it cannot read stale too: a file has arrived", () => {
  for (const text of ["{not json", JSON.stringify({ fetched_at: now.toISOString() }), file("yesterday")]) {
    const m = marketsFrom(text, now);
    assert.equal(m.source, "stale", text);
    assert.deepEqual(marketsView(m, now).total, noFigures, text);
  }
});

test("marketsFrom shows the sample only when no file has arrived, labelled as the sample", () => {
  const m = marketsFrom(null, now);
  assert.equal(m.source, "sample");
  assert.deepEqual(m.data, marketsFixture(now));
  const v = marketsView(m, now);
  assert.equal(v.label, "Portfolio · sample");
  assert.equal(v.dayLabel, "Today");
  assert.deepEqual(v.accounts.map((a) => a.name), ["ISA", "SIPP", "Company"]);
  for (const row of [v.total, ...v.accounts]) for (const k of ["week", "day", "allTime"]) assert.equal(typeof row[k], "number", k);
});

// The day's big movers: up to two holdings that moved 4% or more either way, biggest first.
const movers = (list) => marketsView({ source: "live", data: { fetched_at: "2026-11-28T09:00:00Z", total: { day_change_pct: 0.4 }, movers: list } }, now).movers;

test("the movers line names up to two holdings that moved 4% or more either way, biggest first", () => {
  assert.deepEqual(movers([
    { name: "Bonds", day_change_pct: 0.1 },
    { name: "Nvidia", day_change_pct: -4.24 },
    { name: "Global", day_change_pct: 1.3 },
    { name: "Alphabet", day_change_pct: 5.56 },
    { name: "Tencent", day_change_pct: -4.1 },
  ]), [{ name: "Alphabet", day: 5.6 }, { name: "Nvidia", day: -4.2 }]);
  assert.deepEqual(movers([{ name: "Rio", day_change_pct: 4 }, { name: "BP", day_change_pct: -4 }]),
    [{ name: "Rio", day: 4 }, { name: "BP", day: -4 }], "exactly 4% counts, either way");
});

test("a day with no holding moving 4% or more has no movers line", () => {
  assert.deepEqual(movers([{ name: "Global", day_change_pct: 3.99 }, { name: "China", day_change_pct: -3.9 }]), []);
  assert.deepEqual(movers([]), []);
  assert.deepEqual(movers(undefined), []);
  assert.deepEqual(movers([null, "x", { name: "", day_change_pct: 9 }, { name: "Odd", day_change_pct: "lots" }, { day_change_pct: 7 }]), [], "only named holdings with a move");
});

test("stale data and the sample have no movers line", () => {
  assert.deepEqual(marketsView(marketsFrom(file("2026-11-24T22:00:00Z", { movers: [{ name: "Tencent", day_change_pct: -9 }] }), now), now).movers, []);
  assert.deepEqual(marketsView(marketsFrom(null, now), now).movers, []);
});

// The file holds the last close, so it stays fresh until the end of the next trading day
// (a weekday in London that is not a bank holiday), and never more than four calendar days.
const fresh = (fetchedAt, at) => marketsFresh(fetchedAt, new Date(at));

test("Friday's close stays fresh over the weekend and until the end of Monday", () => {
  assert.equal(fresh("2026-11-27T22:00:08Z", "2026-11-28T12:00:00Z"), true, "Saturday");
  assert.equal(fresh("2026-11-27T22:00:08Z", "2026-11-29T12:00:00Z"), true, "Sunday");
  assert.equal(fresh("2026-11-27T22:00:08Z", "2026-11-30T23:59:00Z"), true, "late on Monday");
  assert.equal(fresh("2026-11-27T22:00:08Z", "2026-12-01T00:01:00Z"), false, "Tuesday");
});

test("a weekday's close stays fresh until the end of the next day", () => {
  assert.equal(fresh("2026-11-25T22:00:00Z", "2026-11-26T23:59:00Z"), true, "Thursday");
  assert.equal(fresh("2026-11-25T22:00:00Z", "2026-11-27T00:01:00Z"), false, "Friday");
});

test("a bank holiday Monday carries Friday's close to the end of Tuesday, in London time", () => {
  // 31 August 2026 is the summer bank holiday; London is on BST (UTC+1).
  assert.equal(fresh("2026-08-28T21:00:00Z", "2026-09-01T22:30:00Z"), true, "23:30 on Tuesday in London");
  assert.equal(fresh("2026-08-28T21:00:00Z", "2026-09-01T23:30:00Z"), false, "00:30 on Wednesday in London");
});

test("freshness never runs past four calendar days, as over Easter", () => {
  // Good Friday 3 April and Easter Monday 6 April 2026: Thursday's close lasts to the end of Monday.
  assert.equal(fresh("2026-04-02T21:00:00Z", "2026-04-06T22:30:00Z"), true);
  assert.equal(fresh("2026-04-02T21:00:00Z", "2026-04-06T23:30:00Z"), false);
});

test("freshness refuses a time it cannot read", () => {
  assert.equal(fresh("yesterday", "2026-11-28T12:00:00Z"), false);
  assert.equal(fresh(undefined, "2026-11-28T12:00:00Z"), false);
});

test("the England and Wales bank holidays, with weekend substitutes", () => {
  assert.deepEqual([...englandBankHolidays(2026)].sort(), [
    "2026-01-01", "2026-04-03", "2026-04-06", "2026-05-04", "2026-05-25", "2026-08-31", "2026-12-25", "2026-12-28",
  ]);
  assert.deepEqual([...englandBankHolidays(2027)].sort(), [
    "2027-01-01", "2027-03-26", "2027-03-29", "2027-05-03", "2027-05-31", "2027-08-30", "2027-12-27", "2027-12-28",
  ]);
  assert.ok(englandBankHolidays(2022).has("2022-01-03"), "New Year's Day on a Saturday moves to Monday");
  assert.deepEqual([...englandBankHolidays(2022)].filter((d) => d >= "2022-12").sort(), ["2022-12-26", "2022-12-27"], "Christmas on a Sunday");
  assert.deepEqual([...englandBankHolidays(2021)].filter((d) => d >= "2021-12").sort(), ["2021-12-27", "2021-12-28"], "Christmas on a Saturday");
});

// The day column is the last close's. Saturday 28 November 2026; the snapshot is Friday's.
const dayLabel = (fetchedAt, at) => marketsView({ source: "live", data: { fetched_at: fetchedAt, total: { day_change_pct: 0.4 } } }, new Date(at)).dayLabel;

test("the day column says Today once today's snapshot has arrived", () => {
  assert.equal(dayLabel("2026-11-27T22:00:08.208531+00:00", "2026-11-27T22:30:00Z"), "Today");
  assert.equal(dayLabel("2026-11-27T08:00:00Z", "2026-11-27T23:59:00Z"), "Today");
});

test("the day column names the snapshot's day when it is not today, as on a Saturday", () => {
  assert.equal(dayLabel("2026-11-27T22:00:08.208531+00:00", "2026-11-28T12:00:00Z"), "Friday");
  assert.equal(dayLabel("2026-11-27T22:00:08Z", "2026-11-28T00:00:30Z"), "Friday");
  assert.equal(dayLabel("2026-11-26T22:00:00Z", "2026-11-27T07:00:00Z"), "Thursday");
});

test("the day column goes by the day in London, in summer time too", () => {
  // 23:30 UTC on Thursday 2 July is 00:30 on Friday in London (BST).
  assert.equal(dayLabel("2026-07-02T23:30:00Z", "2026-07-03T12:00:00Z"), "Today");
  // 23:30 UTC on Friday 27 November is still Friday in London (GMT).
  assert.equal(dayLabel("2026-11-27T23:30:00Z", "2026-11-28T00:10:00Z"), "Friday");
});
