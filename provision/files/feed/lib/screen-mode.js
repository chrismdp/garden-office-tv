// The screen's quiet modes, as pure functions of the time (London) and the facts file.
//
// End of the day: at END_OF_DAY on a weekday the left column shows how many tasks were done
// today, for DONE_SHOWN_MS; then the screen dims until night. Weekend evenings stay bright
// until night.
//
// Night: every day from NIGHT until MORNING the screen shows only a dim clock, drifting, so
// the TV can stay on all night without marking the panel. The phase is "done", "dim",
// "night" or null.
//
// Asked: the voice assistant can wake the full screen for AWAKE_MS (working late), or put
// night mode on early until the next MORNING.
//
// Call mode: a video meeting from the facts file is in progress, from its start to its end.

export const END_OF_DAY = { hour: 18, minute: 0 }; // the one place the time is set
export const DONE_SHOWN_MS = 20 * 60_000;
export const MORNING = { hour: 7, minute: 0 };
export const NIGHT = { hour: 20, minute: 0 };
export const AWAKE_MS = 3 * 60 * 60_000;

const londonFormat = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Europe/London", weekday: "short", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
});
const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const isWeekday = (day) => day >= 1 && day <= 5;

function london(date) {
  const p = Object.fromEntries(londonFormat.formatToParts(date).map((x) => [x.type, x.value]));
  return { day: DAYS.indexOf(p.weekday), seconds: Number(p.hour) * 3600 + Number(p.minute) * 60 + Number(p.second) };
}

export function eveningPhase(now, endOfDay = END_OF_DAY) {
  const { day, seconds } = london(now);
  const end = endOfDay.hour * 3600 + endOfDay.minute * 60;
  const morning = MORNING.hour * 3600 + MORNING.minute * 60;
  const night = NIGHT.hour * 3600 + NIGHT.minute * 60;
  if (seconds < morning || seconds >= night) return "night";
  if (!isWeekday(day) || seconds < end) return null;
  return seconds < end + DONE_SHOWN_MS / 1000 ? "done" : "dim";
}

// The phase once what was asked by voice is applied. asked is null, or {mode, at}: "full"
// (the whole screen, bright, for AWAKE_MS from at) or "night" (until the first MORNING after at).
export function askedPhase(phase, asked, now) {
  if (!asked) return phase;
  const t = now.getTime();
  if (asked.mode === "full") return t - asked.at < AWAKE_MS ? null : phase;
  if (asked.mode === "night") return morningSince(asked.at, t) ? phase : "night";
  return phase;
}

// Whether MORNING (London) has come since the time at, by the time t.
function morningSince(at, t) {
  if (t - at >= 24 * 3600_000) return true;
  const a = london(new Date(at));
  const n = london(new Date(t));
  const morning = MORNING.hour * 3600 + MORNING.minute * 60;
  if (a.day === n.day) return a.seconds < morning && n.seconds >= morning;
  return n.seconds >= morning;
}

export function callInProgress(facts, now) {
  if (!facts?.fresh) return false;
  const t = now.getTime();
  return facts.meetings.some((m) => m.kind === "video" && m.start <= t && t < m.end);
}
