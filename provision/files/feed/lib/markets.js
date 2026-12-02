import { londonDay } from "./sid.js";

// How the portfolio is doing, from the real feed's file when it is there and fresh (see
// marketsFrom). Until a file arrives, this sample, in the same shape, with the "sample
// data" mark.
//
// Shape (portfolio/portfolio.py writes it): {fetched_at: iso, total: {day_change_pct,
// week_change_pct, all_time_pct}, accounts: [{name, day_change_pct, week_change_pct,
// all_time_pct}] (short names, in the screen's order, the two SIPPs as one), movers: [{name,
// day_change_pct}] (every holding's day move), headline: string or null}. Percentages only; a
// figure may be null.

const sampleAccount = (name, day, week, allTime) => ({ name, day_change_pct: day, week_change_pct: week, all_time_pct: allTime });

export function marketsFixture(now = new Date()) {
  return {
    fetched_at: now.toISOString(),
    total: { day_change_pct: 0.4, week_change_pct: 1.3, all_time_pct: 8.2 },
    accounts: [
      sampleAccount("ISA", 0.6, 1.8, 5.1),
      sampleAccount("SIPP", 0.3, 1.1, 9.8),
      sampleAccount("Company", -0.2, -0.6, 2.0),
    ],
    movers: [{ name: "Sample Co", day_change_pct: 1.2 }],
    headline: null,
  };
}

const weekdayFormat = new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/London", weekday: "long" });

// The day column is the last market close's. "Today" when the snapshot was fetched today
// (London); otherwise the day it belongs to, e.g. "Friday" on a Saturday. The sample is
// labelled as such above the table: it is no day's figure.
function dayLabel(markets, now) {
  const fetched = new Date(markets?.data?.fetched_at);
  if (markets?.source === "sample" || Number.isNaN(fetched.getTime()) || londonDay(fetched) === londonDay(now)) return "Today";
  return weekdayFormat.format(fetched);
}

// One decimal place, rounded the same way up and down (so +1.25 and -1.25 read alike), never
// -0; null for anything that is not a number.
function pct(value) {
  const n = typeof value === "number" ? value : value == null ? NaN : Number(value);
  if (!Number.isFinite(n)) return null;
  return (Math.sign(n) * Math.round(Math.abs(n) * 10)) / 10 || 0;
}
const figures = (row) => ({ week: pct(row?.week_change_pct), day: pct(row?.day_change_pct), allTime: pct(row?.all_time_pct) });
const named = (list) => (Array.isArray(list) ? list : []).filter((x) => typeof x?.name === "string" && x.name);

// The day's big movers, for the quiet line under the table: up to two holdings whose day move
// is 4% or more either way, biggest first. None on a quiet day, so no line.
const MOVER_MIN_PCT = 4;
const MOVERS_SHOWN = 2;
function bigMovers(list) {
  return named(list)
    .map((m) => ({ name: m.name, move: typeof m.day_change_pct === "number" ? m.day_change_pct : NaN }))
    .filter((m) => Math.abs(m.move) >= MOVER_MIN_PCT)
    .sort((a, b) => Math.abs(b.move) - Math.abs(a.move))
    .slice(0, MOVERS_SHOWN)
    .map((m) => ({ name: m.name, day: pct(m.move) }));
}

// What the page shows: today, the week and all time for the total and each account, to one
// decimal place, with the table's title, the day column's heading and the big movers. A stale
// file shows no figures, no accounts and no movers, and never the sample; the sample's
// movers are never shown.
export function marketsView(markets, now = new Date()) {
  const label = markets?.source === "sample" ? "Portfolio · sample" : "Portfolio";
  if (markets?.source === "stale") return { source: "stale", label, dayLabel: "Today", total: figures(null), accounts: [], movers: [] };
  const d = markets?.data;
  if (pct(d?.total?.day_change_pct) == null) return null;
  const accounts = named(d.accounts).map((a) => ({ name: a.name, ...figures(a) }));
  const movers = markets.source === "live" ? bigMovers(d.movers) : [];
  return { source: markets.source, label, dayLabel: dayLabel(markets, now), total: figures(d.total), accounts, movers };
}

// --- When the file is fresh -----------------------------------------------------------------
// The file holds the last close, so it stays fresh until the end of the next trading day after
// the London day of its fetched_at: a weekday that is not an England and Wales bank holiday
// (the London Stock Exchange shuts on those), and never more than four calendar days on.

const DAY_MS = 86_400_000;
const MAX_FRESH_DAYS = 4;
const isoDay = (ms) => new Date(ms).toISOString().slice(0, 10);
const dayMs = (iso) => Date.parse(`${iso}T00:00:00Z`);

// Easter Sunday in the Gregorian calendar (the anonymous algorithm), as a UTC midnight.
function easterSunday(y) {
  const a = y % 19, b = Math.floor(y / 100), c = y % 100, d = Math.floor(b / 4), e = b % 4;
  const f = Math.floor((b + 8) / 25), g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30, i = Math.floor(c / 4), k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451);
  const n = h + l - 7 * m + 114;
  return Date.UTC(y, Math.floor(n / 31) - 1, (n % 31) + 1);
}

// The first or last Monday of a month (month 1 to 12).
function monday(y, month, last) {
  let t = last ? Date.UTC(y, month, 0) : Date.UTC(y, month - 1, 1);
  while (new Date(t).getUTCDay() !== 1) t += last ? -DAY_MS : DAY_MS;
  return t;
}

// The England and Wales bank holidays of a year, as YYYY-MM-DD. A fixed holiday on a weekend
// moves to the next weekday that is not already one. One-off holidays are not known.
export function englandBankHolidays(y) {
  const days = new Set();
  const add = (t) => days.add(isoDay(t));
  const addFixed = (t) => {
    while ([0, 6].includes(new Date(t).getUTCDay()) || days.has(isoDay(t))) t += DAY_MS;
    add(t);
  };
  const easter = easterSunday(y);
  add(easter - 2 * DAY_MS); // Good Friday
  add(easter + DAY_MS); // Easter Monday
  add(monday(y, 5, false)); // early May
  add(monday(y, 5, true)); // spring
  add(monday(y, 8, true)); // summer
  addFixed(Date.UTC(y, 0, 1)); // New Year's Day
  // Christmas on a Sunday: Boxing Day on the Monday, Christmas moved to the Tuesday. Otherwise
  // Christmas first, so a Boxing Day at the weekend moves past it.
  const christmas = Date.UTC(y, 11, 25);
  if (new Date(christmas).getUTCDay() === 0) {
    add(christmas + DAY_MS);
    add(christmas + 2 * DAY_MS);
  } else {
    addFixed(christmas);
    addFixed(christmas + DAY_MS);
  }
  return days;
}

const isTradingDay = (t) => ![0, 6].includes(new Date(t).getUTCDay()) && !englandBankHolidays(new Date(t).getUTCFullYear()).has(isoDay(t));

// Fresh while today in London is no later than the next trading day after the fetched day.
export function marketsFresh(fetchedAt, now) {
  const fetched = new Date(fetchedAt);
  if (typeof fetchedAt !== "string" || Number.isNaN(fetched.getTime())) return false;
  const from = dayMs(londonDay(fetched));
  let until = from + DAY_MS;
  while (!isTradingDay(until) && until < from + MAX_FRESH_DAYS * DAY_MS) until += DAY_MS;
  return dayMs(londonDay(now)) <= until;
}

// The real portfolio feed writes /var/lib/factory-floor/investments.json in the shape
// above, every 30 minutes. Use it when it parses, has a day move and is fresh; a file that is
// old or unreadable is stale (shown as stale, never as the sample). The sample only stands in
// while no file has arrived. text: the file's contents, or null when missing.
export function marketsFrom(text, now) {
  if (text == null) return { source: "sample", data: marketsFixture(now) };
  let data;
  try { data = JSON.parse(text); } catch { return { source: "stale", data: null }; }
  if (!Number.isFinite(Number(data?.total?.day_change_pct))) return { source: "stale", data: null };
  if (!marketsFresh(data?.fetched_at, now)) return { source: "stale", data };
  return { source: "live", data };
}
