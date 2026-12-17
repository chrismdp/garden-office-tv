// The exceptions board: what is out of the ordinary right now, as pure functions from the
// feed's state to a ranked list of at most three. Each rule has a stable id, a rank (1 is
// shown first), a short line saying what is unusual (text, sentence case) and a shorter
// one saying why it is on the board (why, or null), and fires only on fresh data: never on sample
// data, stale data or data it does not have. A rule clears itself when its condition ends,
// because the list is worked out afresh from the current state every time.

import { londonDay } from "./sid.js";

export const MAX_SHOWN = 3;

const MIN = 60_000;
const H = 60 * MIN;
const DAY = 24 * H;

// Highest first. A leave-by card ranks as leaveUrgent while it is under 10 minutes, and as
// leave before that. Cards ranked above rain stay bright through the evening dim and show in
// call mode.
export const RANK = {
  leaveUrgent: 1, meeting: 2, leave: 3, agent: 4, build: 5, rain: 6, parcel: 7, car: 8, load: 9,
  news: 10, talk: 11, decisions: 12, needs: 13, queue: 14, factory: 15, stuck: 16, post: 17,
};
export const aboveRain = (card) => card.rank < RANK.rain;

export const FORECAST_FRESH_MS = 30 * MIN;
const STUCK_MS = 3 * DAY;
const MEETING_SOON_MS = 10 * MIN;
const LEAVE_FROM_MS = 30 * MIN;
const LEAVE_URGENT_MS = 10 * MIN;
const LEAVE_AFTER_MS = 10 * MIN;
const TALK_WITHIN_MS = 36 * H;
const BUILD_WITHIN_MS = 48 * H;
export const PARCEL_FOR_MS = 2 * H;

const londonFormat = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Europe/London", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
});

// The wall-clock time in London (GMT in winter, BST in summer).
export function londonTime(date) {
  const parts = Object.fromEntries(londonFormat.formatToParts(date).map((p) => [p.type, p.value]));
  return { hour: Number(parts.hour), minute: Number(parts.minute) };
}

const pad = (n) => String(n).padStart(2, "0");
// A time as 24-hour London clock time, "10:42".
const clock = (t) => { const c = londonTime(new Date(t)); return `${pad(c.hour)}:${pad(c.minute)}`; };
const weekdayFormat = new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/London", weekday: "long" });
// Whole calendar days from now's London day to t's: 0 today, 1 tomorrow, -1 yesterday.
const daysAway = (t, now) => Math.round((Date.parse(londonDay(new Date(t))) - Date.parse(londonDay(now))) / DAY);
const minutesOfDay = (date) => { const t = londonTime(date); return t.hour * 60 + t.minute; };
const ex = (id, text, why = null) => ({ id, rank: RANK[id], text, why });

// Which build factory a card comes from, so the See It Done factory and the AWML factories are
// told apart at a glance: by repository for a failed build, by the project's name ("See It Done:
// build") for a decision a factory asks in See It Done. The figures in lib/factory.js are all
// See It Done's.
export const SEE_IT_DONE = "See It Done";
export const FACTORY_REPOS = { seeitdone: SEE_IT_DONE, awml: "AWML", "awml-registry": "AWML" };

// --- The house ----------------------------------------------------------------------------
// home: {fresh, plug, chrisHome, weather}; fresh only while Home Assistant is
// connected with a token (never the sample house).

// The car is not on the charger from 22:00 until 06:00 London while Chris is home.
export function carRule({ home, now }) {
  if (!home?.fresh || home.chrisHome !== true || home.plug !== "EV Disconnected") return null;
  const m = minutesOfDay(now);
  if (m < 22 * 60 && m >= 6 * 60) return null;
  return ex("car", "Car not plugged in", "Nothing on the charger overnight");
}

const RAINING = new Set(["rainy", "pouring", "lightning-rainy", "snowy-rainy", "hail"]);
const RAIN_SOON = new Set(["rainy", "pouring", "lightning-rainy"]);

// It is dry now, and the hourly forecast has rain in the next hour: the hour now running
// or one starting within 60 minutes.
export function rainRule({ home, forecast, now }) {
  if (!home?.fresh || !home.weather || RAINING.has(home.weather)) return null;
  if (!forecast || now.getTime() - forecast.fetchedAt > FORECAST_FRESH_MS) return null;
  const t = now.getTime();
  const next = forecast.hourly
    .map((f) => ({ start: Date.parse(f.datetime), condition: f.condition }))
    .filter((f) => RAIN_SOON.has(f.condition) && f.start + H > t && f.start - t <= H)
    .sort((a, b) => a.start - b.start)[0];
  if (!next) return null;
  const rain = next.condition === "pouring" ? "Heavy rain" : "Rain";
  if (next.start <= t) return ex("rain", `${rain} due now`, "Dry now");
  return ex("rain", `${rain} in ${Math.round((next.start - t) / MIN)} min`, "Dry now");
}

// weather.get_forecasts answers {response: {<entity>: {forecast: [...]}}}. Keep the time
// and condition of each hour, nothing else.
export function forecastFrom(result, entity, t) {
  const list = result?.response?.[entity]?.forecast;
  if (!Array.isArray(list)) return null;
  return {
    fetchedAt: t,
    hourly: list
      .filter((f) => typeof f?.datetime === "string" && Number.isFinite(Date.parse(f.datetime)) && typeof f.condition === "string")
      .map((f) => ({ datetime: f.datetime, condition: f.condition })),
  };
}

// --- See It Done --------------------------------------------------------------------------
// world: {fresh, decisions: [{id, question, projectId, createdAt}], projectNames: {id: name},
// projects: [{id, name, queued, queuedAt}], lastDoneAt: {projectId: iso}}; fresh only for live,
// not stale, See It Done data.

// The waiting decisions, oldest first, as at most two cards: each its question, and why it is
// there, its project's name or, with no project known, how long it has waited. The second
// card's why ends with how many more are waiting.
const DECISIONS_SHOWN = 2;
export function decisionCards({ world, now }) {
  if (!world?.fresh) return [];
  const t = now.getTime();
  const waiting = [...world.decisions].sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt));
  const more = waiting.length - DECISIONS_SHOWN;
  return waiting.slice(0, DECISIONS_SHOWN).map((d, i) => {
    const days = Math.floor((t - Date.parse(d.createdAt)) / DAY);
    const waited = !(days >= 1) ? "Asked today" : `Waiting ${days} ${days === 1 ? "day" : "days"}`;
    const project = world.projectNames?.[d.projectId];
    const why = project || waited;
    const tail = i === DECISIONS_SHOWN - 1 && more > 0 ? ` \u00b7 +${more} more ${more === 1 ? "decision" : "decisions"}` : "";
    return { ...ex("decisions", namedFactory(d.question || "A decision", project), why + tail), id: `decision-${d.id}` };
  });
}

// A factory's question starts "The factory ..."; it names its factory from its project's name
// before the colon ("See It Done: build" gives "See It Done needs your answer on #471: ...").
function namedFactory(question, project) {
  const factory = /^([^:]+):/.exec(project ?? "")?.[1]?.trim();
  return factory && /^The factory\b/.test(question) ? question.replace(/^The factory\b/, factory) : question;
}

// A project queued for work for more than three days with no task done in it since.
export function stuckRule({ world, now }) {
  if (!world?.fresh) return null;
  const t = now.getTime();
  const stuck = world.projects
    .filter((p) => p.queued && p.queuedAt && t - Date.parse(p.queuedAt) > STUCK_MS)
    .filter((p) => { const done = Date.parse(world.lastDoneAt?.[p.id] ?? ""); return !(done >= Date.parse(p.queuedAt)); })
    .sort((a, b) => Date.parse(a.queuedAt) - Date.parse(b.queuedAt));
  if (!stuck.length) return null;
  const days = Math.floor((t - Date.parse(stuck[0].queuedAt)) / DAY);
  const more = stuck.length > 1 ? `, and ${stuck.length - 1} more` : "";
  // The day count first: a long name is cut short on the card, never the count.
  return ex("stuck", `Stuck ${days} days · ${stuck[0].name}`, `Queued with no task done${more}`);
}

// --- The build factory ----------------------------------------------------------------------
// factory: {fresh, stuck, stuckReason, late}; fresh only for live GitHub figures that are not stale.

// Work in See It Done's build factory is stuck (an issue labelled build with no run about it in
// 30 minutes, or a pull request whose last land failed): the oldest one's title, and how many more.
export function factoryRule({ factory }) {
  if (!factory?.fresh || !(factory.stuck > 0)) return null;
  const what = factory.stuckReason ? `${SEE_IT_DONE} stuck \u00b7 ${factory.stuckReason}` : `${SEE_IT_DONE} stuck`;
  return ex("factory", what, factory.stuck > 1 ? `+${factory.stuck - 1} more stuck` : null);
}

// --- The Mac's facts file ------------------------------------------------------------------
// facts: factsFrom()'s view of the file (lib/facts.js), times in milliseconds; fresh only
// while the file is under 10 minutes old.

const who = (m) => m.with ?? m.title;

// A meeting starts within 10 minutes (a video call or any meeting with no journey to it),
// until it starts.
export function meetingRule({ facts, now }) {
  if (!facts?.fresh) return null;
  const t = now.getTime();
  const next = facts.meetings
    .filter((m) => m.leaveBy == null && m.start > t && m.start - t <= MEETING_SOON_MS)
    .sort((a, b) => a.start - b.start)[0];
  if (!next) return null;
  const mins = Math.floor((next.start - t) / MIN);
  const when = mins < 1 ? "Meeting starting" : `Meeting in ${mins} min`;
  return ex("meeting", `${when} \u00b7 ${who(next)}`, next.kind === "video" ? `Video call at ${clock(next.start)}` : `Starts ${clock(next.start)}`);
}

function trainLine(train) {
  const running = {
    on_time: "on time",
    cancelled: "cancelled",
    delayed: (() => {
      const late = train.delayMin ?? (train.expected != null ? Math.round((train.expected - train.departs) / MIN) : null);
      return late > 0 ? `delayed ${late} min` : "delayed";
    })(),
  }[train.status];
  return `${clock(train.departs)} train ${running}`;
}

// An in-person meeting's leave-by is within 30 minutes, and until 10 minutes after it. Under
// 10 minutes to go it ranks above every other card. leaveAt is for the card's countdown line.
export function leaveRule({ facts, now }) {
  if (!facts?.fresh) return null;
  const t = now.getTime();
  const next = facts.meetings
    .filter((m) => m.leaveBy != null && m.leaveBy - t <= LEAVE_FROM_MS && t - m.leaveBy <= LEAVE_AFTER_MS)
    .sort((a, b) => a.leaveBy - b.leaveBy)[0];
  if (!next) return null;
  const left = next.leaveBy - t;
  const when = left >= MIN ? `Leave in ${Math.floor(left / MIN)} min` : "Leave now";
  const what = next.train ? trainLine(next.train) : who(next);
  // With a train, the line already carries the time that matters; the why stays short so it
  // never squeezes the train's running out of view.
  const why = next.train ? (next.train.platform ? `Platform ${next.train.platform}` : null) : `Starts ${clock(next.start)}`;
  return { ...ex("leave", `${when} \u00b7 ${what}`, why), rank: left < LEAVE_URGENT_MS ? RANK.leaveUrgent : RANK.leave, leaveAt: next.leaveBy };
}

// A talk away from the office starts within 36 hours: shown from 08:00 to 21:00 London, so it
// is seen in time to pack a way to record it.
export function talkRule({ facts, now }) {
  if (!facts?.fresh) return null;
  const m = minutesOfDay(now);
  if (m < 8 * 60 || m >= 21 * 60) return null;
  const t = now.getTime();
  const next = facts.talksAway.filter((k) => k.start > t && k.start - t <= TALK_WITHIN_MS).sort((a, b) => a.start - b.start)[0];
  if (!next) return null;
  const days = daysAway(next.start, now);
  const when = days === 0 ? "Talk today" : days === 1 ? "Talk tomorrow" : `Talk on ${weekdayFormat.format(new Date(next.start))}`;
  return ex("talk", `${when} \u00b7 ${next.title}`, "Bring a way to record it");
}

const duration = (ms) => {
  const mins = Math.max(0, Math.floor(ms / MIN));
  if (mins < 60) return `${mins} min`;
  const h = Math.floor(mins / 60);
  return mins % 60 ? `${h} h ${mins % 60} min` : `${h} h`;
};

// An agent or session waiting on Chris: one card, the longest waiter, and how many others.
export function agentRule({ facts, now }) {
  if (!facts?.fresh || !facts.agentsWaiting.length) return null;
  const [first, ...rest] = [...facts.agentsWaiting].sort((a, b) => a.since - b.since);
  const what = first.what ? ` \u00b7 ${first.what}` : "";
  return ex("agent", `${first.name} waiting ${duration(now.getTime() - first.since)}${what}`, rest.length ? `${rest.length} more waiting` : null);
}

// A CI or deploy run failed in the last 48 hours: the newest, with when.
export function buildRule({ facts, now }) {
  if (!facts?.fresh) return null;
  const t = now.getTime();
  const [last, ...rest] = facts.buildsFailed.filter((b) => t - b.at <= BUILD_WITHIN_MS).sort((a, b) => b.at - a.at);
  if (!last) return null;
  const days = daysAway(last.at, now);
  const day = days === 0 ? "At" : days === -1 ? "Yesterday" : weekdayFormat.format(new Date(last.at));
  const more = rest.length ? ` \u00b7 ${rest.length} more` : "";
  const factory = FACTORY_REPOS[last.repo];
  // The repository only where the factory's name does not already say it: "AWML · CI failed · awml-registry".
  const where = factory?.replace(/ /g, "").toLowerCase() === last.repo ? "" : ` \u00b7 ${last.repo}`;
  const text = factory ? `${factory} \u00b7 ${last.what ?? "Build"} failed${where}` : `${last.what ?? "Build"} failed \u00b7 ${last.repo}`;
  return { ...ex("build", text, `${day} ${clock(last.at)}${more}`), repo: last.repo };
}

// A post in its first week that the facts file names hot (gaining reach today three standard
// deviations faster than his other posts there did on the same day): the hottest, which comes first.
const PLATFORM_NAMES = { linkedin: "LinkedIn", twitter: "X", youtube: "YouTube", bluesky: "Bluesky" };
const REACH_WORDS = { impressions: "impressions", views: "views", engagement: "likes, reposts and replies" };
export function postRule({ facts }) {
  const hot = facts?.fresh && facts.postsHot[0];
  if (!hot) return null;
  const gained = `+${hot.today.toLocaleString("en-GB")} ${REACH_WORDS[hot.metric] ?? hot.metric} today`;
  const times = hot.today / hot.usual;
  return ex("post", `Taking off on ${PLATFORM_NAMES[hot.platform]} \u00b7 ${hot.title}`,
    `${gained} \u00b7 ${times >= 10 ? Math.round(times) : times.toFixed(1)}\u00d7 usual`);
}

// --- The machines' load ----------------------------------------------------------------------
// facts.load: [{name, one, five, fifteen, cores}], the VPS's and the Mac's load averages.

// A machine is busy while its 5-minute load average is at or above its core count: more work
// waiting than cores to run it, for minutes rather than a blip. One card, "Mac busy" or "Mac and
// VPS busy", the busiest for its size first; the why is each busy machine's 1, 5 and 15-minute
// load, "76.9 / 98.9 / 97.8", named when there are two (Chris knows what they mean).
export function loadRule({ facts }) {
  if (!facts?.fresh || !facts.load?.length) return null;
  const busy = facts.load.filter((m) => m.five >= m.cores).sort((a, b) => b.five / b.cores - a.five / a.cores);
  if (!busy.length) return null;
  const three = (m) => [m.one, m.five, m.fifteen].map((v) => v.toFixed(1)).join(" / ");
  const why = busy.length === 1 ? three(busy[0]) : busy.map((m) => `${m.name} ${three(m)}`).join(" \u00b7 ");
  return ex("load", `${busy.map((m) => m.name).join(" and ")} busy`, why);
}

// --- A major story on BBC News ------------------------------------------------------------
// news: {fresh, story: {headline, url, live} or null, since} from lib/news.js; fresh only for
// a read of the BBC News homepage that is not stale. since: when the feed first saw this story
// in the billboard (trackStory).

// A billboard story stays up for hours, sometimes days: the card shows for its first three.
export const NEWS_FOR_MS = 3 * H;

// A story in the BBC News billboard, for its first three hours there.
export function newsRule({ news, now }) {
  if (!news?.fresh || !news.story || !(now.getTime() - news.since < NEWS_FOR_MS)) return null;
  return { ...ex("news", news.story.headline, `Leading BBC News since ${clock(news.since)}`), url: news.story.url ?? null };
}

// Which story leads and since when, {key, since}, or null with none. A story is known by its
// link, so a rewritten headline is the same story; a new link starts the clock again.
export function trackStory(tracked, read, t) {
  const story = read?.story;
  if (!story) return null;
  const key = story.url ?? story.headline;
  return tracked?.key === key ? tracked : { key, since: t };
}

// A machine.dev job queued over 10 minutes: machine.dev drops it at 15. The longest waiting, with
// the job and its run's name.
export function queueRule({ factory }) {
  const late = factory?.fresh ? factory.late : null;
  if (!late) return null;
  const why = [late.name, late.run].filter(Boolean).join(" \u00b7 ");
  return ex("queue", `${SEE_IT_DONE} job queued ${Math.floor(late.waitMs / MIN)} min on machine.dev`, why || null);
}

// --- What needs Chris in the build factory -------------------------------------------------
// factory.needs: [{number, title}], the issues and pull requests whose newest factory question is
// newer than his newest answer, the latest updated first. A card for each, "#328 needs you", its
// title as the why. Live figures only.
export function needsCards({ factory }) {
  if (!factory?.fresh || !Array.isArray(factory.needs)) return [];
  return factory.needs.map((n) => ({ ...ex("needs", `${SEE_IT_DONE} #${n.number} needs you`, n.title || null), id: `needs-${n.number}` }));
}

// --- The parcel at the door -----------------------------------------------------------------
// parcel: {at, image} from the package camera's event (Home Assistant), or null. Shown for two
// hours: Home Assistant does not say when the parcel has been taken in.
export function parcelRule({ parcel, now }) {
  if (!parcel || now.getTime() - parcel.at >= PARCEL_FOR_MS) return null;
  return { ...ex("parcel", "Parcel at the door", `Seen at ${clock(parcel.at)}`), image: parcel.image ?? null };
}

// --- The board ----------------------------------------------------------------------------

export const RULES = {
  leave: leaveRule, meeting: meetingRule, agent: agentRule, build: buildRule, rain: rainRule, parcel: parcelRule,
  car: carRule, load: loadRule, talk: talkRule, queue: queueRule, factory: factoryRule, stuck: stuckRule, post: postRule,
  news: newsRule,
};

// Rank first, one line per rule, at most three.
export function rankExceptions(list) {
  const seen = new Set();
  return [...list]
    .sort((a, b) => a.rank - b.rank)
    .filter((e) => (seen.has(e.id) ? false : seen.add(e.id)))
    .slice(0, MAX_SHOWN);
}

// input: {now, home, forecast, world, history, facts, parcel, factory, news}. Each rule gives one
// card or none; the decisions and what needs Chris give a card for each, the decisions two at most.
// A See It Done decision that asks about #471 already says it needs him: no "#471 needs you" as well.
export function exceptionsFrom(input) {
  const decisions = decisionCards(input);
  const asked = (n) => decisions.some((d) => d.text.startsWith(`${SEE_IT_DONE} `) && new RegExp(`#${n.number}\\b`).test(d.text));
  const needs = needsCards({ factory: input.factory && { ...input.factory, needs: input.factory.needs?.filter((n) => !asked(n)) } });
  return rankExceptions([...Object.values(RULES).map((rule) => rule(input)).filter(Boolean), ...decisions, ...needs]);
}
