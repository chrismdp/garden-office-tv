import { test } from "node:test";
import assert from "node:assert/strict";
import {
  HOME, HOME_WATCHED, applyEntities, skyPhase, sunFromHa, weatherFrom, batteryFlow, carFrom,
  presenceFrom, solarLevel, homeView, homeFacts, waterFrom, houseStats, officeFrom,
} from "../lib/home.js";
import { homeFixture } from "../lib/home-fixture.js";
import { execFileSync } from "node:child_process";

const NOW = new Date("2026-11-27T12:00:00Z");
const iso = (ms) => new Date(NOW.getTime() + ms).toISOString();
const H = 3_600_000;

test("the watch list is exactly the house entities from the brief", () => {
  assert.deepEqual([...HOME_WATCHED].sort(), [
    "climate.heater",
    "person.me",
    "sensor.alpha_ess_energy_statistics_al0000000000000_al0000000000000_daily_pv_generation",
    "sensor.alpha_ess_energy_statistics_al0000000000000_al0000000000000_instantaneous_battery_i_o",
    "sensor.alpha_ess_energy_statistics_al0000000000000_al0000000000000_instantaneous_battery_soc",
    "sensor.alpha_ess_energy_statistics_al0000000000000_al0000000000000_instantaneous_generation",
    "sensor.eddi_myenergi_eddi_20000000_energy_used_today",
    "sensor.eddi_myenergi_eddi_20000000_status",
    "sensor.office_sensor_humidity",
    "sensor.office_sensor_temperature",
    "sensor.zappi_myenergi_zappi_10000000_charge_added_session",
    "sensor.zappi_myenergi_zappi_10000000_plug_status",
    "sensor.zappi_myenergi_zappi_10000000_status",
    "sun.sun",
    "weather.forecast_home",
  ]);
});

test("the box's home.env names the serial-numbered entities and the person, so the repository holds none", () => {
  const out = execFileSync(process.execPath, ["--input-type=module", "-e",
    'import { HOME } from "./lib/home.js"; console.log(JSON.stringify([HOME.soc, HOME.plug, HOME.eddi, HOME.person]));'], {
    cwd: new URL("..", import.meta.url),
    env: { ...process.env, HA_ALPHA_ESS: "sensor.alpha_x", HA_ZAPPI: "sensor.zappi_x", HA_EDDI: "sensor.eddi_x", HA_PERSON: "person.someone" },
  });
  assert.deepEqual(JSON.parse(out), [
    "sensor.alpha_x_instantaneous_battery_soc", "sensor.zappi_x_plug_status", "sensor.eddi_x_status", "person.someone",
  ]);
});

test("applyEntities keeps only the state and the attributes the screen uses", () => {
  const store = applyEntities({}, {
    a: {
      "sun.sun": { s: "above_horizon", a: { elevation: 12.3, azimuth: 180, next_rising: "x", next_setting: "y", friendly_name: "Sun" }, lc: 1 },
      "weather.forecast_home": { s: "rainy", a: { temperature: 7.6, humidity: 90, forecast: [1, 2] } },
      "light.kitchen": { s: "on", a: {} },
    },
  });
  assert.deepEqual(store, {
    "sun.sun": { s: "above_horizon", a: { elevation: 12.3, next_rising: "x", next_setting: "y" } },
    "weather.forecast_home": { s: "rainy", a: { temperature: 7.6 } },
  });
});

test("applyEntities applies state changes, attribute-only changes and removed attributes", () => {
  let store = applyEntities({}, { a: { "sun.sun": { s: "above_horizon", a: { elevation: 10, next_rising: "r" } } } });
  store = applyEntities(store, { c: { "sun.sun": { "+": { a: { elevation: 9.5, azimuth: 200 }, lu: 2 } } } });
  assert.deepEqual(store["sun.sun"], { s: "above_horizon", a: { elevation: 9.5, next_rising: "r" } });
  store = applyEntities(store, { c: { "sun.sun": { "+": { s: "below_horizon" }, "-": { a: ["next_rising"] } } } });
  assert.deepEqual(store["sun.sun"], { s: "below_horizon", a: { elevation: 9.5 } });
  store = applyEntities(store, { r: ["sun.sun"] });
  assert.equal(store["sun.sun"], undefined);
});

test("skyPhase: night, dawn, day and dusk from the elevation and direction", () => {
  assert.equal(skyPhase(-20, true), "night");
  assert.equal(skyPhase(-7, false), "night");
  assert.equal(skyPhase(-3, true), "dawn");
  assert.equal(skyPhase(1, true), "dawn");
  assert.equal(skyPhase(1, false), "dusk");
  assert.equal(skyPhase(-5, false), "dusk");
  assert.equal(skyPhase(3, true), "day");
  assert.equal(skyPhase(14, false), "day");
});

test("sunFromHa reads the elevation and works out rising from the next sunrise and sunset", () => {
  const below = (rise, set, elevation = -3) => ({ s: "below_horizon", a: { elevation, next_rising: iso(rise), next_setting: iso(set) } });
  const above = (rise, set, elevation = 2) => ({ s: "above_horizon", a: { elevation, next_rising: iso(rise), next_setting: iso(set) } });
  assert.deepEqual(sunFromHa(below(0.3 * H, 8 * H), NOW), { elevation: -3, rising: true }, "before sunrise");
  assert.deepEqual(sunFromHa(below(15 * H, 23.9 * H), NOW), { elevation: -3, rising: false }, "after sunset");
  assert.deepEqual(sunFromHa(above(23.5 * H, 7 * H), NOW), { elevation: 2, rising: true }, "just after sunrise");
  assert.deepEqual(sunFromHa(above(16 * H, 0.5 * H), NOW), { elevation: 2, rising: false }, "just before sunset");
  assert.equal(sunFromHa(undefined, NOW), null);
  assert.equal(sunFromHa({ s: "unavailable", a: {} }, NOW), null);
});

test("weatherFrom maps Home Assistant conditions to what the sky draws", () => {
  assert.deepEqual(weatherFrom("sunny"), { kind: "sunny", clouds: 0, precip: null, heavy: false, fog: false });
  assert.deepEqual(weatherFrom("clear-night"), { kind: "clear-night", clouds: 0, precip: null, heavy: false, fog: false });
  assert.equal(weatherFrom("partlycloudy").clouds, 1);
  assert.equal(weatherFrom("cloudy").clouds, 3);
  assert.deepEqual(weatherFrom("rainy"), { kind: "rainy", clouds: 2, precip: "rain", heavy: false, fog: false });
  assert.deepEqual(weatherFrom("pouring"), { kind: "pouring", clouds: 3, precip: "rain", heavy: true, fog: false });
  assert.deepEqual(weatherFrom("lightning-rainy"), { kind: "lightning-rainy", clouds: 3, precip: "rain", heavy: true, fog: false });
  assert.equal(weatherFrom("snowy").precip, "snow");
  assert.equal(weatherFrom("snowy-rainy").precip, "sleet");
  assert.equal(weatherFrom("fog").fog, true);
  assert.equal(weatherFrom("unavailable"), null);
  assert.equal(weatherFrom(undefined), null);
});

test("batteryFlow uses Alpha ESS's sign: negative watts charge the battery, positive discharge it", () => {
  assert.equal(batteryFlow(-850), "charging");
  assert.equal(batteryFlow(620), "discharging");
  assert.equal(batteryFlow(20), "idle");
  assert.equal(batteryFlow(-30), "idle");
  assert.equal(batteryFlow(null), null);
  assert.equal(batteryFlow(Number.NaN), null);
});

test("carFrom: the Zappi's plug and status say whether the car is on the drive and charging", () => {
  assert.equal(carFrom("EV Disconnected", "Paused"), "away");
  assert.equal(carFrom("EV Connected", "Paused"), "plugged");
  assert.equal(carFrom("Waiting for EV", "Paused"), "plugged");
  assert.equal(carFrom("EV ready to charge", "Completed"), "plugged");
  assert.equal(carFrom("Charging", "Charging"), "charging");
  assert.equal(carFrom("EV Connected", "Boosting"), "charging");
  assert.equal(carFrom("EV Disconnected", "Charging"), "away", "unplugged wins over a stale status");
  assert.equal(carFrom("unavailable", "Paused"), null);
  assert.equal(carFrom(undefined, undefined), null);
});

test("waterFrom: the Eddi's status says whether the immersion is heating the tank or it is hot", () => {
  assert.equal(waterFrom("Diverting"), "heating");
  assert.equal(waterFrom("Boosting"), "heating");
  assert.equal(waterFrom("Max temp reached"), "hot");
  assert.equal(waterFrom("Paused"), "idle");
  assert.equal(waterFrom("Stopped"), "idle");
  assert.equal(waterFrom("unavailable"), null);
  assert.equal(waterFrom("unknown"), null);
  assert.equal(waterFrom(undefined), null);
});

const stats = (o) => houseStats({
  battery: { soc: null, flow: null }, car: { state: null, sessionKwh: null, full: false }, water: { state: null, todayKwh: null }, ...o,
});
const texts = (o) => stats(o).map((p) => p.text);
const part = (o) => {
  const out = stats(o);
  assert.equal(out.length, 1);
  return out[0];
};

test("houseStats: the battery's charge, and that it is charging", () => {
  assert.deepEqual(part({ battery: { soc: 4, flow: "idle" } }), { text: "Battery 4%", short: "Battery 4%" });
  assert.deepEqual(part({ battery: { soc: 62, flow: "charging" } }), { text: "Battery 62%, charging", short: "Battery 62%" });
  assert.deepEqual(texts({ battery: { soc: 80, flow: "discharging" } }), ["Battery 80%"]);
  assert.deepEqual(texts({ battery: { soc: 55, flow: null } }), ["Battery 55%"], "no direction: the charge alone");
  assert.deepEqual(stats({ battery: { soc: null, flow: "charging" } }), [], "no charge: no battery");
});

test("houseStats: the car on the Zappi, never a percentage, and good (green) while on the charger", () => {
  const car = (state, sessionKwh, full = false) => part({ car: { state, sessionKwh, full } });
  assert.deepEqual(car("away", 15.5), { text: "Car unplugged", short: "Car unplugged" });
  assert.deepEqual(car("charging", 15.5), { text: "Car charging, +16 kWh", short: "Car charging", good: true });
  assert.deepEqual(car("charging", 3.8), { text: "Car charging, +3.8 kWh", short: "Car charging", good: true });
  assert.deepEqual(car("charging", null), { text: "Car charging", short: "Car charging", good: true });
  assert.deepEqual(car("plugged", 6.4), { text: "Car plugged in", short: "Car plugged in", good: true });
  assert.deepEqual(car("plugged", 22, true), { text: "Car full", short: "Car full", good: true });
  assert.deepEqual(stats({ car: { state: null, sessionKwh: 6.4, full: false } }), [], "plug unknown: no car");
  for (const p of [car("away", 15.5), car("charging", 15.5), car("plugged", 6.4), car("plugged", 22, true)]) {
    assert.doesNotMatch(p.text + p.short, /%/, "never a car percentage");
  }
});

test("houseStats: the hot water from the Eddi, never the tank's probe", () => {
  const water = (state, todayKwh) => stats({ water: { state, todayKwh } });
  assert.deepEqual(water("heating", 0.4), [{ text: "Hot water heating", short: "Hot water heating" }]);
  assert.deepEqual(water("hot", 3.2), [{ text: "Hot water ready", short: "Hot water ready" }]);
  assert.deepEqual(water("idle", 2.1), [{ text: "Hot water +2.1 kWh today", short: "Hot water +2.1 kWh" }]);
  assert.deepEqual(water("idle", 0), [{ text: "Immersion off", short: "Immersion off" }]);
  assert.deepEqual(water("idle", null), [], "today's energy unknown: no hot water");
  assert.deepEqual(water(null, 2.1), [], "status unknown: no hot water");
});

test("houseStats: the panels' output while they generate 50 W or more, in kW to one decimal", () => {
  const solar = (watts) => stats({ solarW: watts });
  assert.deepEqual(solar(2400), [{ text: "Solar 2.4 kW", short: "Solar" }]);
  assert.deepEqual(solar(2449), [{ text: "Solar 2.4 kW", short: "Solar" }]);
  assert.deepEqual(solar(50), [{ text: "Solar 0.1 kW", short: "Solar" }], "50 W is generating");
  assert.deepEqual(solar(4980), [{ text: "Solar 5.0 kW", short: "Solar" }]);
  assert.deepEqual(solar(49), [], "below 50 W: no solar");
  assert.deepEqual(solar(0), []);
  assert.deepEqual(solar(null), [], "unknown: no solar");
  assert.deepEqual(stats({}), [], "not given: no solar");
});

test("houseStats: solar, battery, car and hot water in that order", () => {
  assert.deepEqual(texts({
    battery: { soc: 4, flow: "idle" }, car: { state: "away", sessionKwh: 15.5, full: false }, water: { state: "idle", todayKwh: 0 },
  }), ["Battery 4%", "Car unplugged", "Immersion off"]);
  assert.deepEqual(texts({
    solarW: 1830, battery: { soc: 62, flow: "charging" }, car: { state: "plugged", sessionKwh: 6.4, full: false }, water: { state: "hot", todayKwh: 3 },
  }), ["Solar 1.8 kW", "Battery 62%, charging", "Car plugged in", "Hot water ready"]);
});

test("homeView: the house's line starts with the panels' output from the same generation sensor as the glow", () => {
  const view = (watts) => homeView(applyEntities({}, { a: {
    [HOME.generation]: { s: watts, a: {} }, [HOME.soc]: { s: "71", a: {} },
  } }), { now: NOW, source: "live", useHaSun: true });
  assert.deepEqual(view("2412").stats.map((p) => p.text), ["Solar 2.4 kW", "Battery 71%"]);
  assert.equal(view("2412").solar.level, 3);
  assert.deepEqual(view("30").stats.map((p) => p.text), ["Battery 71%"]);
  assert.deepEqual(view("unavailable").stats.map((p) => p.text), ["Battery 71%"]);
});

test("homeView: the car is full when the Zappi says the charge is complete and it is still plugged in", () => {
  const view = (plug, status) => homeView(applyEntities({}, { a: {
    [HOME.plug]: { s: plug, a: {} }, [HOME.zappi]: { s: status, a: {} }, [HOME.session]: { s: "21.7", a: {} },
  } }), { now: NOW, source: "live", useHaSun: true });
  assert.equal(view("EV Connected", "Completed").car.full, true);
  assert.deepEqual(view("EV Connected", "Completed").stats.map((p) => p.text), ["Car full"]);
  assert.equal(view("EV Connected", "Completed").car.state, "plugged", "the picture still shows the car");
  assert.equal(view("EV Disconnected", "Completed").car.full, false);
  assert.deepEqual(view("EV Disconnected", "Completed").stats.map((p) => p.text), ["Car unplugged"]);
  assert.equal(view("EV Connected", "Paused").car.full, false);
});

test("homeView leaves out any part whose sensor is unavailable or unknown", () => {
  const store = applyEntities({}, { a: {
    [HOME.soc]: { s: "unavailable", a: {} },
    [HOME.batteryIo]: { s: "-900", a: {} },
    [HOME.plug]: { s: "unknown", a: {} },
    [HOME.zappi]: { s: "Charging", a: {} },
    [HOME.eddi]: { s: "Paused", a: {} },
    [HOME.eddiToday]: { s: "unavailable", a: {} },
  } });
  assert.deepEqual(homeView(store, { now: NOW, source: "live", useHaSun: true }).stats, []);
});

test("presenceFrom: home is home, anything else known is away, unknown is unknown", () => {
  assert.equal(presenceFrom("home"), true);
  assert.equal(presenceFrom("not_home"), false);
  assert.equal(presenceFrom("Work"), false);
  assert.equal(presenceFrom("unknown"), null);
  assert.equal(presenceFrom("unavailable"), null);
  assert.equal(presenceFrom(undefined), null);
});

test("solarLevel steps the panel glow with generation on the 5 kW array", () => {
  assert.equal(solarLevel(0), 0);
  assert.equal(solarLevel(40), 0);
  assert.equal(solarLevel(300), 1);
  assert.equal(solarLevel(1500), 2);
  assert.equal(solarLevel(2600), 3);
  assert.equal(solarLevel(4200), 4);
  assert.equal(solarLevel(null), 0);
});

test("homeView picks the fields the page needs from the store", () => {
  const store = applyEntities({}, {
    a: {
      [HOME.sun]: { s: "above_horizon", a: { elevation: 12.26, next_rising: iso(20 * H), next_setting: iso(3 * H) } },
      [HOME.weather]: { s: "rainy", a: { temperature: 7.6 } },
      [HOME.generation]: { s: "1830", a: { unit_of_measurement: "W" } },
      [HOME.pvToday]: { s: "4.27", a: {} },
      [HOME.soc]: { s: "76.4", a: {} },
      [HOME.batteryIo]: { s: "-1200", a: {} },
      [HOME.plug]: { s: "Charging", a: {} },
      [HOME.zappi]: { s: "Charging", a: {} },
      [HOME.session]: { s: "3.84", a: {} },
      [HOME.person]: { s: "not_home", a: {} },
      [HOME.eddi]: { s: "Diverting", a: {} },
      [HOME.eddiToday]: { s: "1.26", a: {} },
    },
  });
  assert.deepEqual(homeView(store, { now: NOW, source: "live", useHaSun: true }), {
    source: "live",
    sky: { elevation: 12.5, phase: "day", dark: false },
    weather: { kind: "rainy", clouds: 2, precip: "rain", heavy: false, fog: false },
    temperature: 8,
    solar: { level: 2, todayKwh: 4.3 },
    battery: { soc: 76, flow: "charging" },
    car: { state: "charging", sessionKwh: 3.8, full: false },
    water: { state: "heating", todayKwh: 1.3 },
    chrisHome: false,
    stats: [
      { text: "Solar 1.8 kW", short: "Solar" },
      { text: "Battery 76%, charging", short: "Battery 76%" },
      { text: "Car charging, +3.8 kWh", short: "Car charging", good: true },
      { text: "Hot water heating", short: "Hot water heating" },
    ],
    office: { temperature: null, humidity: null, heater: null },
  });
});

test("homeView falls back to the local sun when Home Assistant's is missing or not to be trusted", () => {
  const store = applyEntities({}, { a: { [HOME.sun]: { s: "above_horizon", a: { elevation: 40, next_rising: iso(20 * H), next_setting: iso(3 * H) } } } });
  const night = new Date("2026-11-27T23:00:00Z");
  assert.equal(homeView(store, { now: night, source: "live", useHaSun: false }).sky.phase, "night");
  assert.equal(homeView({}, { now: night, source: "live", useHaSun: true }).sky.phase, "night");
  const empty = homeView({}, { now: night, source: "live", useHaSun: true });
  assert.deepEqual(
    { weather: empty.weather, temperature: empty.temperature, battery: empty.battery, car: empty.car, water: empty.water, chrisHome: empty.chrisHome, stats: empty.stats },
    { weather: null, temperature: null, battery: { soc: null, flow: null }, car: { state: null, sessionKwh: null, full: false }, water: { state: null, todayKwh: null }, chrisHome: null, stats: [] },
  );
});

test("the fixture is in Home Assistant's subscribe_entities shape and steps through scenes", () => {
  const msg = homeFixture(NOW, {});
  for (const id of HOME_WATCHED) {
    assert.equal(typeof msg.a[id]?.s, "string", `${id} has a string state`);
    assert.equal(typeof msg.a[id]?.a, "object", `${id} has attributes`);
  }
  const view = (o) => homeView(applyEntities({}, homeFixture(NOW, o)), { now: NOW, source: "sample", useHaSun: true });
  assert.equal(view({ sky: "night" }).sky.phase, "night");
  assert.equal(view({ sky: "dawn" }).sky.phase, "dawn");
  assert.equal(view({ sky: "dusk" }).sky.phase, "dusk");
  assert.equal(view({ sky: "day" }).sky.phase, "day");
  assert.equal(view({ sky: "night" }).solar.level, 0, "no generation at night");
  assert.equal(view({ weather: "pouring" }).weather.kind, "pouring");
  assert.equal(view({ car: "charging" }).car.state, "charging");
  assert.equal(view({ car: "away" }).car.state, "away");
  assert.equal(view({ chris: "away" }).chrisHome, false);
  assert.equal(view({}).chrisHome, true);
  assert.deepEqual(view({ sky: "night", car: "away" }).stats.map((p) => p.text), ["Battery 47%", "Car unplugged", "Hot water +2.1 kWh today"]);
});

test("homeFacts gives the exception rules the plug, presence and weather, fresh only when live", () => {
  const store = applyEntities({}, homeFixture(NOW, { car: "away" }));
  assert.deepEqual(homeFacts(store, true), { fresh: true, plug: "EV Disconnected", chrisHome: true, weather: "partlycloudy" });
  assert.equal(homeFacts(store, false).fresh, false);
  assert.deepEqual(homeFacts({}, true), { fresh: true, plug: null, chrisHome: null, weather: null });
});

test("applyEntities keeps the heater's setting and its own thermometer, nothing else", () => {
  const store = applyEntities({}, {
    a: { "climate.heater": { s: "heat", a: { current_temperature: 22, temperature: 19, hvac_modes: ["off", "heat"], swing_mode: "on" } } },
  });
  assert.deepEqual(store["climate.heater"], { s: "heat", a: { current_temperature: 22, temperature: 19 } });
});

test("officeFrom: the office's temperature and humidity, and what the heater is set to and whether it is on", () => {
  const store = {
    "sensor.office_sensor_temperature": { s: "22.14", a: {} },
    "sensor.office_sensor_humidity": { s: "60.4", a: {} },
    "climate.heater": { s: "heat", a: { current_temperature: 22, temperature: 19 } },
  };
  assert.deepEqual(officeFrom(store), { temperature: 22.1, humidity: 60, heater: { setting: 19, on: true, heating: false } });
  store["climate.heater"] = { s: "off", a: { current_temperature: 17.6, temperature: 20.5 } };
  assert.deepEqual(officeFrom(store).heater, { setting: 20.5, on: false, heating: false }, "its setting, not its own thermometer");
});

test("officeFrom: the heater is heating only while it is on and its own thermometer is below its setting", () => {
  const heater = (s, current, setting) =>
    officeFrom({ "climate.heater": { s, a: { current_temperature: current, temperature: setting } } }).heater.heating;
  assert.equal(heater("heat", 18, 19), true);
  assert.equal(heater("heat", 19, 19), false, "at its setting it has stopped");
  assert.equal(heater("heat", 20, 19), false, "on, but warm enough: not running");
  assert.equal(heater("off", 15, 19), false);
  assert.equal(heater("heat", undefined, 19), false, "no reading: not claimed as heating");
});

test("officeFrom leaves out what is unknown or unavailable", () => {
  assert.deepEqual(officeFrom({}), { temperature: null, humidity: null, heater: null });
  const store = {
    "sensor.office_sensor_temperature": { s: "unavailable", a: {} },
    "sensor.office_sensor_humidity": { s: "unknown", a: {} },
    "climate.heater": { s: "unavailable", a: {} },
  };
  assert.deepEqual(officeFrom(store), { temperature: null, humidity: null, heater: null });
  store["climate.heater"] = { s: "heat", a: {} };
  assert.deepEqual(officeFrom(store).heater, { setting: null, on: true, heating: false }, "on, with no setting");
});

test("homeView carries the office, and the sample has one", () => {
  const sample = applyEntities({}, homeFixture(NOW));
  const office = homeView(sample, { now: NOW, source: "sample", useHaSun: true }).office;
  assert.equal(typeof office.temperature, "number");
  assert.equal(typeof office.humidity, "number");
  assert.equal(typeof office.heater.setting, "number");
  assert.deepEqual(homeView({}, { now: NOW, source: "live", useHaSun: false }).office, { temperature: null, humidity: null, heater: null });
});
