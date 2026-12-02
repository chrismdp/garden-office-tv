// Sample house data in Home Assistant's subscribe_entities shape ({a: {entity: {s, a}}}),
// used until the Home Assistant token exists. It goes through the same applyEntities()
// as the real thing. Values are realistic for a late-autumn day; the sun follows the real
// clock unless a test scene fixes the time of day.
//
// Scenes (factory-floor-test): sky dawn|day|dusk|night|now, weather <HA condition>,
// car away|plugged|charging, chris home|away.

import { HOME } from "./home.js";
import { solarPosition, sunEvents } from "./sun.js";

export const SKY_SCENES = ["dawn", "day", "dusk", "night", "now"];
export const WEATHER_SCENES = [
  "sunny", "clear-night", "partlycloudy", "cloudy", "fog", "rainy", "pouring",
  "lightning-rainy", "snowy", "snowy-rainy", "windy",
];
export const CAR_SCENES = ["away", "plugged", "charging"];
export const CHRIS_SCENES = ["home", "away"];

const H = 3_600_000;
const DAY = 24 * H;

// A fixed time of day for a scene: elevation, and when the next sunrise and sunset are.
const SKY = {
  dawn: { elevation: -2.5, rise: 0.3 * H, set: 8.5 * H },
  day: { elevation: 30, rise: 20 * H, set: 4 * H },
  dusk: { elevation: -2.5, rise: 15.5 * H, set: 23.9 * H },
  night: { elevation: -35, rise: 8 * H, set: 16 * H },
};

const CLOUD_FACTOR = { sunny: 1, "clear-night": 1, partlycloudy: 0.7, windy: 0.7, cloudy: 0.35, fog: 0.3 };

function realSun(now) {
  const t = now.getTime();
  const { elevation } = solarPosition(now);
  const next = (key) => {
    for (const d of [0, 1, 2]) {
      const ev = sunEvents(new Date(t + d * DAY))[key];
      if (ev && ev.getTime() > t) return ev.getTime();
    }
    return t + DAY;
  };
  return { elevation, rise: next("sunrise") - t, set: next("sunset") - t };
}

export function homeFixture(now = new Date(), scene = {}) {
  const t = now.getTime();
  const sun = SKY[scene.sky] ?? realSun(now);
  const up = sun.elevation > 0;
  const weather = scene.weather ?? (up ? "partlycloudy" : "clear-night");
  const generation = up
    ? Math.round(5000 * 0.75 * Math.sin((sun.elevation * Math.PI) / 180) * (CLOUD_FACTOR[weather] ?? 0.25))
    : 0;
  const batteryIo = generation > 400 ? -(generation - 350) : 380; // Alpha ESS: - charging, + discharging
  const car = scene.car ?? "plugged";
  const zappi = {
    away: { plug: "EV Disconnected", status: "Paused", session: "0.0" },
    plugged: { plug: "EV Connected", status: "Paused", session: "6.4" },
    charging: { plug: "Charging", status: "Charging", session: "3.8" },
  }[car];
  const iso = (ms) => new Date(t + ms).toISOString().replace("Z", "+00:00");
  const sensor = (s, unit, name) => ({ s: String(s), a: { unit_of_measurement: unit, friendly_name: name } });
  return {
    a: {
      [HOME.sun]: {
        s: up ? "above_horizon" : "below_horizon",
        a: {
          next_rising: iso(sun.rise), next_setting: iso(sun.set),
          elevation: Math.round(sun.elevation * 100) / 100, azimuth: 180, rising: sun.rise < sun.set, friendly_name: "Sun",
        },
      },
      [HOME.weather]: {
        s: weather,
        a: { temperature: weather.startsWith("snowy") ? 0.6 : 8.4, temperature_unit: "°C", humidity: 86, friendly_name: "Forecast Home" },
      },
      [HOME.generation]: sensor(generation, "W", "Instantaneous Generation"),
      [HOME.pvToday]: sensor(up ? "2.7" : "4.1", "kWh", "Daily PV Generation"),
      [HOME.soc]: sensor(up ? "68.0" : "47.0", "%", "Instantaneous Battery SOC"),
      [HOME.batteryIo]: sensor(batteryIo, "W", "Instantaneous Battery I/O"),
      [HOME.plug]: { s: zappi.plug, a: { friendly_name: "Zappi Plug status" } },
      [HOME.zappi]: { s: zappi.status, a: { friendly_name: "Zappi Status" } },
      [HOME.session]: sensor(zappi.session, "kWh", "Zappi Charge added session"),
      [HOME.eddi]: { s: "Paused", a: { friendly_name: "Eddi Status" } },
      [HOME.eddiToday]: sensor("2.1", "kWh", "Eddi Energy used today"),
      [HOME.officeTemp]: sensor("21.4", "°C", "Office Sensor Temperature"),
      [HOME.officeHumidity]: sensor("58.0", "%", "Office Sensor Humidity"),
      [HOME.heater]: { s: "heat", a: { current_temperature: 21, temperature: 20, friendly_name: "Heater" } },
      [HOME.person]: { s: scene.chris === "away" ? "not_home" : "home", a: { friendly_name: "Chris" } },
    },
  };
}
