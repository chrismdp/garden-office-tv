// Small decisions the page makes for itself, kept apart so they can be tested.

// The decisions queue has just been cleared: the count went from above zero to zero. With no
// count before (start-up) it was not "cleared", so the moment never plays on start-up.
export function queueCleared(before, now) {
  return Number.isFinite(before) && before > 0 && now === 0;
}

// The door video during a visit: when it fails (no picture, an error, or its frames stop),
// reconnect it (a new offer, so go2rtc starts ffmpeg afresh and waits for the next keyframe)
// while the MJPEG stream covers. Fall back to MJPEG for the rest of the visit only once two
// reconnects in a row have failed. A video that runs steadily for STEADY_AFTER_MS starts the
// count again.
export const RECONNECT_TRIES = 2;
export const STEADY_AFTER_MS = 10_000;

export function initialDoorRetry() {
  return { failed: 0 };
}

export function doorVideoFailed(s) {
  const failed = s.failed + 1;
  return { state: { failed }, action: failed <= RECONNECT_TRIES ? "reconnect" : "fallback" };
}

export function doorVideoSteady() {
  return initialDoorRetry();
}

// How a photo sits in its tile, from their shapes (width over height; a photo's is read once it
// has loaded, with its EXIF rotation applied). About the tile's shape (within FILL_WITHIN of
// it), it fills the tile, losing a sliver at the edges. A portrait one that does not fit
// pairs with a second portrait, the two side by side filling the tile; with no second
// portrait to hand, or any other odd shape (a panorama), it shows whole over a blurred copy.
export const FILL_WITHIN = 1.25;

export const isPortrait = (shape) => Number.isFinite(shape) && shape < 1;

export function photoFit(shape, tileShape, partner) {
  const ratio = shape / tileShape;
  if (ratio < FILL_WITHIN && ratio > 1 / FILL_WITHIN) return "fill";
  return isPortrait(shape) && partner ? "pair" : "whole";
}

export const wantsPartner = (shape, tileShape) => photoFit(shape, tileShape, true) === "pair";
