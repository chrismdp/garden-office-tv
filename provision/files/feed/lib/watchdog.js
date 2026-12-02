// The screen's watchdog, as pure functions of the time. The page posts a heartbeat every 15
// seconds; a crashed or frozen page stops. Once the page has sent one, a silence of 60
// seconds asks for the kiosk to be restarted (factory-floor-watchdog does it, as root). A
// restart that does not bring the heartbeats back waits longer before the next: 2, 5 and 15
// minutes, then an hour each time. Heartbeats for ten minutes after a restart mean it
// helped, and the wait goes back to 60 seconds. Nothing restarts while the doorbell
// takeover shows.
//
// A feed that restarts while the page is already dead never hears a heartbeat at all. So no
// heartbeat for 120 seconds since the feed started, while the kiosk unit is running, counts
// as a dead page too, with the same back-off.

const MIN = 60_000;
export const BACKOFF_MS = [MIN, 2 * MIN, 5 * MIN, 15 * MIN, 60 * MIN];
export const HEALTHY_MS = 10 * MIN;
export const NEVER_BEAT_MS = 2 * MIN;

// startedAt: when the feed started (null: never treat silence from the start as dead).
export function initialWatchdog(startedAt = null) {
  return { startedAt, lastBeat: null, lastRestart: null, failures: 0 };
}

export function heartbeat(s, t) {
  const helped = s.lastRestart != null && t - s.lastRestart >= HEALTHY_MS;
  return { ...s, lastBeat: t, failures: helped ? 0 : s.failures };
}

// {state, restart, silentMs}: restart is true when the kiosk should be restarted now; the
// state then counts the restart. kiosk: whether kiosk.service is running.
export function watchdogCheck(s, t, { takeover, kiosk = false }) {
  let silentFrom = s.lastBeat;
  let since = s.lastBeat;
  if (silentFrom == null) {
    if (!kiosk || s.startedAt == null) return { state: s, restart: false, silentMs: null };
    // As if the page had beaten once, 60 seconds after the feed started.
    silentFrom = s.startedAt;
    since = s.startedAt + NEVER_BEAT_MS - BACKOFF_MS[0];
  }
  const silentMs = t - silentFrom;
  if (takeover) return { state: s, restart: false, silentMs };
  since = Math.max(since, s.lastRestart ?? -Infinity);
  const wait = BACKOFF_MS[Math.min(s.failures, BACKOFF_MS.length - 1)];
  if (t - since <= wait) return { state: s, restart: false, silentMs };
  return { state: { ...s, lastRestart: t, failures: s.failures + 1 }, restart: true, silentMs };
}
