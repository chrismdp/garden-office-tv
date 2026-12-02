import { test } from "node:test";
import assert from "node:assert/strict";
import { solarPosition, sunEvents, LOCAL } from "../lib/sun.js";

const minutesApart = (a, b) => Math.abs(a.getTime() - b.getTime()) / 60_000;

test("the local fallback stands at 52 degrees north in southern England", () => {
  assert.equal(LOCAL.lat, 52);
  assert.ok(LOCAL.lon < 0 && LOCAL.lon > -3);
});

test("sunrise and sunset on the longest day are close to the published times", () => {
  const { sunrise, sunset } = sunEvents(new Date("2026-06-21T12:00:00Z"));
  assert.ok(minutesApart(sunrise, new Date("2026-06-21T03:45:00Z")) < 10, `sunrise ${sunrise.toISOString()}`);
  assert.ok(minutesApart(sunset, new Date("2026-06-21T20:28:00Z")) < 10, `sunset ${sunset.toISOString()}`);
});

test("sunrise and sunset on the shortest day are close to the published times", () => {
  const { sunrise, sunset } = sunEvents(new Date("2026-12-21T12:00:00Z"));
  assert.ok(minutesApart(sunrise, new Date("2026-12-21T08:09:00Z")) < 10, `sunrise ${sunrise.toISOString()}`);
  assert.ok(minutesApart(sunset, new Date("2026-12-21T15:55:00Z")) < 10, `sunset ${sunset.toISOString()}`);
});

test("the sun is highest near midday and well below the horizon at midnight", () => {
  const noon = solarPosition(new Date("2026-03-20T12:05:00Z"));
  assert.ok(noon.elevation > 36 && noon.elevation < 40, `equinox noon ${noon.elevation}`);
  const midnight = solarPosition(new Date("2026-11-27T00:00:00Z"));
  assert.ok(midnight.elevation < -50, `midnight ${midnight.elevation}`);
});

test("the sun is rising in the morning and setting in the afternoon", () => {
  assert.equal(solarPosition(new Date("2026-11-27T08:00:00Z")).rising, true);
  assert.equal(solarPosition(new Date("2026-11-27T15:30:00Z")).rising, false);
});
