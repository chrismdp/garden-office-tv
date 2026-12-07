// Turn Home Assistant subscribe_entities messages into door events for the takeover.

export const ENTITIES = {
  person: "binary_sensor.front_door_person_detected",
  doorbellSensor: "binary_sensor.front_door_doorbell",
  doorbellEvent: "event.front_door_doorbell",
  camera: "camera.front_door_high_resolution_channel",
  // UniFi Protect's package detection on the doorbell's second, downward camera. Its event
  // has one type, "detected"; nothing in Home Assistant says when the parcel has gone.
  package: "event.hall_front_door_package",
  packageCamera: "camera.front_door_package_camera",
  // The TV's own voice satellite (factory-floor-voice): listening, thinking or speaking.
  voice: "assist_satellite.garden_office_tv_assist_satellite",
};

export const WATCHED = [ENTITIES.person, ENTITIES.doorbellSensor, ENTITIES.doorbellEvent, ENTITIES.package, ENTITIES.voice];

// subscribe_entities sends {a: {...}} with full states (first the initial ones) and
// {c: {id: {"+": {s: ...}}}} with changes. Only the state ("s") matters here.
export function entityChanges(msg) {
  const out = [];
  for (const [entity, st] of Object.entries(msg.a ?? {})) {
    if (st && "s" in st) out.push({ entity, state: st.s, initial: true });
  }
  for (const [entity, diff] of Object.entries(msg.c ?? {})) {
    const plus = diff?.["+"];
    if (plus && "s" in plus) out.push({ entity, state: plus.s, initial: false });
  }
  return out;
}

const isTimestamp = (s) => typeof s === "string" && /^\d{4}-\d\d-\d\dT/.test(s) && !Number.isNaN(Date.parse(s));

// An event entity's state is the time of its last event, and Home Assistant restores that
// time when the entity comes back from "unavailable": a change to a time is not by itself a
// new event. An event counts only when its time is newer than any seen for that entity
// (the one at connect included) and within this long of now.
export const EVENT_WITHIN_MS = 60_000;

// Door events from entity changes: the person sensor and rings for the takeover, and a
// parcel seen ({type: "package", t, at}) for its card. Keeps the last event time seen for each event entity, so
// make one per Home Assistant client and feed it every change, initial states included.
export function createDoorEvents() {
  const lastEventAt = new Map();

  // True when an event entity's change is a new event that has just happened.
  function newEvent({ entity, state, initial }, t) {
    if (!isTimestamp(state)) return false;
    const at = Date.parse(state);
    const seen = lastEventAt.get(entity);
    if (seen !== undefined && at <= seen) return false;
    lastEventAt.set(entity, at);
    return !initial && Math.abs(t - at) <= EVENT_WITHIN_MS;
  }

  return function doorEvents(change, t) {
    const { entity, state, initial } = change;
    if (entity.startsWith("event.")) {
      if (!newEvent(change, t)) return [];
      if (entity === ENTITIES.doorbellEvent) return [{ type: "ring", t }];
      if (entity === ENTITIES.package) return [{ type: "package", t, at: Date.parse(state) }];
      return [];
    }
    if (entity === ENTITIES.person) return [{ type: "person", on: state === "on", t }];
    if (initial) return []; // the last ring before we connected is history, not a ring
    if (entity === ENTITIES.doorbellSensor && state === "on") return [{ type: "ring", t }];
    return [];
  };
}
