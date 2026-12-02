// When the door video may run. Pure: every step takes the time it should use.
//
// The decoder on chris-mini (go2rtc and ffmpeg) reaches the camera only through the feed, and
// the feed lets it only while the takeover shows and for STOP_AFTER_MS after it ends: the page
// fades out over 600 ms and closes its video then. When the window closes the feed ends the
// camera session, which stops anything still decoding, so nothing decodes between takeovers.

export const STOP_AFTER_MS = 3000;

export function initialDoorVideo() {
  return { open: false, closeAt: null };
}

// active: does the takeover show at time t?
export function stepDoorVideo(s, { active, t }, stopAfterMs = STOP_AFTER_MS) {
  if (active) return s.open && s.closeAt == null ? s : { open: true, closeAt: null };
  if (!s.open) return s;
  if (s.closeAt == null) return { open: true, closeAt: t + stopAfterMs };
  return t >= s.closeAt ? initialDoorVideo() : s;
}

// When the window will close on its own, or null.
export function nextDoorVideoChange(s) {
  return s.closeAt;
}
