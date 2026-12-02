// The screen's quiet modes, as pure functions of the time (London) and the facts file.
//
// End of the day: at END_OF_DAY on a weekday the left column shows how many tasks were done
// today, for DONE_SHOWN_MS; then the screen dims until MORNING. The phase is "done", "dim" or
// null. A dim that starts on a Friday evening lasts until Saturday at MORNING; weekend
// evenings stay bright.
//
// Call mode: a video meeting from the facts file is in progress, from its start to its end.

export const END_OF_DAY = { hour: 18, minute: 0 }; // the one place the time is set
export const DONE_SHOWN_MS = 20 * 60_000;
export const MORNING = { hour: 7, minute: 0 };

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
  if (seconds < morning) return isWeekday((day + 6) % 7) ? "dim" : null;
  if (!isWeekday(day) || seconds < end) return null;
  return seconds < end + DONE_SHOWN_MS / 1000 ? "done" : "dim";
}

export function callInProgress(facts, now) {
  if (!facts?.fresh) return false;
  const t = now.getTime();
  return facts.meetings.some((m) => m.kind === "video" && m.start <= t && t < m.end);
}
