// The doorbell takeover state machine. Pure: every function takes the time it should use.
//
// The camera fills the screen while the person sensor is on, and for HOLD_MS after it turns
// off or after the last ring, whichever is later. A ring anywhere in a visit labels the
// whole visit "doorbell", so the label never flips back while someone is still there.

export const HOLD_MS = 30_000;

export function initialTakeover() {
  return { personOn: false, holdUntil: 0, rang: false };
}

const isActive = (s, t) => s.personOn || t < s.holdUntil;

export function stepTakeover(s, event) {
  const { t } = event;
  // A visit that has ended leaves no label behind for the next one.
  const base = isActive(s, t) ? s : { ...s, rang: false };
  switch (event.type) {
    case "person":
      if (event.on) return { ...base, personOn: true };
      if (!base.personOn) return base;
      return { ...base, personOn: false, holdUntil: Math.max(base.holdUntil, t + HOLD_MS) };
    case "ring":
      return { ...base, rang: true, holdUntil: Math.max(base.holdUntil, t + HOLD_MS) };
    case "tick":
      return base;
    default:
      throw new Error(`unknown takeover event ${event.type}`);
  }
}

export function viewTakeover(s, t) {
  if (!isActive(s, t)) return { active: false, reason: null };
  return { active: true, reason: s.rang ? "doorbell" : "person" };
}

// When the view will change on its own (the end of a hold), or null if it will not.
export function nextTakeoverChange(s, t) {
  if (s.personOn || !isActive(s, t)) return null;
  return s.holdUntil;
}
