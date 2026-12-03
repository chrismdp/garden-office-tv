// The house around the factory: the sky (sun and weather), solar panels, battery, car
// charger, hot water and whether Chris is home, and the garden office itself (its own
// temperature and humidity, and what its heater is set to), from Home Assistant's subscribe_entities
// messages.
//
// The store keeps, per entity, the state and only the attributes listed in ATTRS. The page
// gets homeView(): a few small, rounded fields, never Home Assistant's attributes.

import { solarPosition } from "./sun.js";

// The entity names that carry a device's serial number, or a person's name, come from
// /etc/factory-floor/home.env on the box (installed by apply.sh from the Mac's
// ~/.config/factory-floor/home.env), so the repository holds none. Without it, these
// placeholders are used.
const env = process.env;
const ALPHA = env.HA_ALPHA_ESS || "sensor.alpha_ess_energy_statistics_al0000000000000_al0000000000000";
const ZAPPI = env.HA_ZAPPI || "sensor.zappi_myenergi_zappi_10000000";
const EDDI = env.HA_EDDI || "sensor.eddi_myenergi_eddi_20000000";

export const HOME = {
  sun: "sun.sun",
  weather: "weather.forecast_home",
  generation: `${ALPHA}_instantaneous_generation`, // W, 5 kW peak array
  pvToday: `${ALPHA}_daily_pv_generation`, // kWh
  soc: `${ALPHA}_instantaneous_battery_soc`, // %
  batteryIo: `${ALPHA}_instantaneous_battery_i_o`, // W, Alpha ESS sign: + discharging, - charging
  plug: `${ZAPPI}_plug_status`,
  zappi: `${ZAPPI}_status`,
  session: `${ZAPPI}_charge_added_session`, // kWh
  eddi: `${EDDI}_status`,
  eddiToday: `${EDDI}_energy_used_today`, // kWh
  person: env.HA_PERSON || "person.me",
  officeTemp: "sensor.office_sensor_temperature", // °C, the Tuya sensor in the garden office
  officeHumidity: "sensor.office_sensor_humidity", // %
  heater: "climate.heater", // the office's Tuya heater: "heat" or "off"
};

export const HOME_WATCHED = Object.values(HOME);

const ATTRS = {
  [HOME.sun]: ["elevation", "next_rising", "next_setting"],
  [HOME.weather]: ["temperature"],
  [HOME.heater]: ["current_temperature", "temperature"],
};

const pick = (entity, attrs) => {
  const out = {};
  for (const k of ATTRS[entity] ?? []) if (attrs && k in attrs) out[k] = attrs[k];
  return out;
};

// Apply one subscribe_entities event: "a" adds full states, "c" changes ("+" new values,
// "-" removed attributes), "r" removes entities. Returns a new store.
export function applyEntities(store, msg) {
  const next = { ...store };
  for (const [entity, st] of Object.entries(msg.a ?? {})) {
    if (!HOME_WATCHED.includes(entity) || !st) continue;
    next[entity] = { s: String(st.s ?? ""), a: pick(entity, st.a) };
  }
  for (const [entity, diff] of Object.entries(msg.c ?? {})) {
    if (!HOME_WATCHED.includes(entity) || !next[entity]) continue;
    const cur = { s: next[entity].s, a: { ...next[entity].a } };
    if (diff["+"] && "s" in diff["+"]) cur.s = String(diff["+"].s);
    Object.assign(cur.a, pick(entity, diff["+"]?.a));
    for (const k of diff["-"]?.a ?? []) delete cur.a[k];
    next[entity] = cur;
  }
  for (const entity of msg.r ?? []) delete next[entity];
  return next;
}

// --- Mappings ------------------------------------------------------------------------------

const UNKNOWN = new Set(["unknown", "unavailable", ""]);
const known = (s) => typeof s === "string" && !UNKNOWN.has(s);
const num = (s) => {
  if (s == null || (typeof s === "string" && !known(s))) return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
};

// Day once the sun is 3 degrees up, night once it is 6 below (civil twilight), and dawn or
// dusk in between depending on whether it is climbing.
export function skyPhase(elevation, rising) {
  if (elevation >= 3) return "day";
  if (elevation <= -6) return "night";
  return rising ? "dawn" : "dusk";
}

const TWILIGHT_MS = 3 * 3_600_000;

// sun.sun gives the elevation and the next sunrise and sunset. Below the horizon the next
// event is always a sunrise, so it is dawn when that is near; above it, dusk when the
// sunset is near.
export function sunFromHa(entry, now) {
  if (!entry || !known(entry.s)) return null;
  const elevation = num(entry.a?.elevation);
  if (elevation == null) return null;
  const t = now.getTime();
  const rise = Date.parse(entry.a.next_rising);
  const set = Date.parse(entry.a.next_setting);
  let rising;
  if (entry.s === "below_horizon") rising = Number.isFinite(rise) ? rise - t < TWILIGHT_MS : solarPosition(now).rising;
  else rising = Number.isFinite(set) ? set - t >= TWILIGHT_MS : solarPosition(now).rising;
  return { elevation, rising };
}

const WEATHER = {
  sunny: [0, null, false],
  "clear-night": [0, null, false],
  partlycloudy: [1, null, false],
  windy: [1, null, false],
  "windy-variant": [2, null, false],
  cloudy: [3, null, false],
  exceptional: [2, null, false],
  fog: [2, null, false],
  rainy: [2, "rain", false],
  pouring: [3, "rain", true],
  lightning: [3, null, false],
  "lightning-rainy": [3, "rain", true],
  hail: [3, "rain", true],
  snowy: [2, "snow", false],
  "snowy-rainy": [3, "sleet", false],
};

export function weatherFrom(state) {
  const w = WEATHER[state];
  if (!w) return null;
  return { kind: state, clouds: w[0], precip: w[1], heavy: w[2], fog: state === "fog" };
}

// Alpha ESS reports the battery's power as pbat: positive while it discharges into the
// house, negative while it charges. Under 50 W either way counts as resting.
export function batteryFlow(watts) {
  if (watts == null || !Number.isFinite(watts)) return null;
  if (watts <= -50) return "charging";
  if (watts >= 50) return "discharging";
  return "idle";
}

// The Zappi charger: plug status "EV Disconnected" means no car on the charger (a car at
// home but unplugged looks the same: there is no sensor for the car itself).
export function carFrom(plug, status) {
  if (!known(plug)) return null;
  if (plug === "EV Disconnected") return "away";
  if (plug === "Charging" || status === "Charging" || status === "Boosting") return "charging";
  return "plugged";
}

// The myenergi Eddi diverts spare power to the hot water tank's immersion. Its tank probes
// read 127 °C, the Eddi's "no probe" value, so only its status says the tank is hot.
export function waterFrom(status) {
  if (!known(status)) return null;
  if (status === "Diverting" || status === "Boosting") return "heating";
  if (status === "Max temp reached") return "hot";
  return "idle";
}

export function presenceFrom(state) {
  if (!known(state)) return null;
  return state === "home";
}

// The panels count as generating from 50 W.
const GENERATING_W = 50;

// Panel glow steps for the 5 kW array.
export function solarLevel(watts) {
  if (watts == null || watts < GENERATING_W) return 0;
  if (watts < 1000) return 1;
  if (watts < 2000) return 2;
  if (watts < 3500) return 3;
  return 4;
}

const round1 = (n) => (n == null ? null : Math.round(n * 10) / 10);
const kwh = (n) => `+${n >= 10 ? Math.round(n) : n.toFixed(1)} kWh`;

// The house right now in words, for one quiet line on the house: what the panels make while
// they generate, the battery, the car and the hot water, each left out when its sensor is
// unknown. Each part has a short form without its detail, for when the whole line will not
// fit its tile. Never a car percentage: Home Assistant has no sensor for the car's own charge.
// The car on the charger is good news, shown green on the TV.
export function houseStats({ solarW = null, battery, car, water }) {
  const out = [];
  const add = (text, short = text, good = false) => out.push(good ? { text, short, good } : { text, short });
  if (solarW != null && solarW >= GENERATING_W) add(`Solar ${(solarW / 1000).toFixed(1)} kW`, "Solar");
  if (battery?.soc != null) {
    const charge = `Battery ${battery.soc}%`;
    if (battery.flow === "charging") add(`${charge}, charging`, charge);
    else add(charge);
  }
  if (car?.state === "away") add("Car unplugged");
  else if (car?.state === "charging") add(car.sessionKwh == null ? "Car charging" : `Car charging, ${kwh(car.sessionKwh)}`, "Car charging", true);
  else if (car?.state === "plugged") add(car.full ? "Car full" : "Car plugged in", undefined, true);
  if (water?.state === "heating") add("Hot water heating");
  else if (water?.state === "hot") add("Hot water ready");
  else if (water?.state === "idle" && water.todayKwh != null) {
    if (water.todayKwh > 0) add(`Hot water ${kwh(water.todayKwh)} today`, `Hot water ${kwh(water.todayKwh)}`);
    else add("Immersion off");
  }
  return out;
}

// The garden office, where the TV is: the room's temperature to a tenth of a degree, its
// humidity, and what the heater is set to, whether it is on (its mode is "heat") and whether
// it is heating. The heater reports no hvac_action and has no power sensor, so heating is
// read the way its own thermostat decides: on, with its own thermometer below its setting.
// Each is null when its sensor is unknown.
export function officeFrom(store) {
  const temp = num(store[HOME.officeTemp]?.s);
  const humidity = num(store[HOME.officeHumidity]?.s);
  const h = store[HOME.heater];
  let heater = null;
  if (h && known(h.s)) {
    const setting = round1(num(h.a?.temperature));
    const reading = num(h.a?.current_temperature);
    const on = h.s !== "off";
    heater = { setting, on, heating: on && setting != null && reading != null && reading < setting };
  }
  return { temperature: round1(temp), humidity: humidity == null ? null : Math.round(humidity), heater };
}

// What the page draws. useHaSun: trust sun.sun (Home Assistant connected, or the sample);
// otherwise the sun comes from the local calculation.
export function homeView(store, { now, source, useHaSun }) {
  const sun = (useHaSun && sunFromHa(store[HOME.sun], now)) || solarPosition(now);
  const elevation = Math.round(sun.elevation * 2) / 2;
  const temp = num(store[HOME.weather]?.a?.temperature);
  const soc = num(store[HOME.soc]?.s);
  const battery = { soc: soc == null ? null : Math.round(soc), flow: batteryFlow(num(store[HOME.batteryIo]?.s)) };
  const carState = carFrom(store[HOME.plug]?.s, store[HOME.zappi]?.s);
  const car = {
    state: carState,
    sessionKwh: round1(num(store[HOME.session]?.s)),
    full: carState === "plugged" && store[HOME.zappi]?.s === "Completed",
  };
  const water = { state: waterFrom(store[HOME.eddi]?.s), todayKwh: round1(num(store[HOME.eddiToday]?.s)) };
  const solarW = num(store[HOME.generation]?.s);
  return {
    source,
    sky: { elevation, phase: skyPhase(sun.elevation, sun.rising), dark: sun.elevation < 0 },
    weather: weatherFrom(store[HOME.weather]?.s),
    temperature: temp == null ? null : Math.round(temp),
    solar: { level: solarLevel(solarW), todayKwh: round1(num(store[HOME.pvToday]?.s)) },
    battery,
    car,
    water,
    chrisHome: presenceFrom(store[HOME.person]?.s),
    stats: houseStats({ solarW, battery, car, water }),
    office: officeFrom(store),
  };
}

// What the exception rules read (lib/exceptions.js): the car's plug, whether Chris is home
// and the weather now. fresh: Home Assistant is connected with a token.
export function homeFacts(store, fresh) {
  const plug = store[HOME.plug]?.s;
  const weather = store[HOME.weather]?.s;
  return {
    fresh: Boolean(fresh),
    plug: known(plug) ? plug : null,
    chrisHome: presenceFrom(store[HOME.person]?.s),
    weather: known(weather) ? weather : null,
  };
}
