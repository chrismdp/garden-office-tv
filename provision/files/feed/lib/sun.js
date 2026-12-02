// The sun's height, worked out locally, for when Home Assistant's sun.sun is not available.
//
// Low-precision solar position (the US Naval Observatory's approximate formulas, good to a
// few arc-minutes): day number from J2000, the sun's ecliptic longitude, its declination
// and right ascension, local sidereal time, then the hour angle gives the elevation.
// Sunrise and sunset are where the elevation crosses -0.833 degrees (refraction and the
// sun's radius), found by stepping through the day a minute at a time.

export const LOCAL = { lat: 52, lon: -1 }; // southern England

const RAD = Math.PI / 180;
const DAY_MS = 86_400_000;

export function solarPosition(date, { lat, lon } = LOCAL) {
  const d = date.getTime() / DAY_MS - 10957.5; // days since 2000-01-01 12:00 UTC
  const g = (357.529 + 0.98560028 * d) * RAD; // mean anomaly
  const q = 280.459 + 0.98564736 * d; // mean longitude
  const L = (q + 1.915 * Math.sin(g) + 0.020 * Math.sin(2 * g)) * RAD; // ecliptic longitude
  const e = (23.439 - 0.00000036 * d) * RAD; // obliquity
  const ra = Math.atan2(Math.cos(e) * Math.sin(L), Math.cos(L));
  const dec = Math.asin(Math.sin(e) * Math.sin(L));
  const gmst = 18.697374558 + 24.06570982441908 * d; // hours
  let h = ((gmst * 15 + lon) * RAD - ra) % (2 * Math.PI);
  if (h > Math.PI) h -= 2 * Math.PI;
  if (h < -Math.PI) h += 2 * Math.PI;
  const phi = lat * RAD;
  const elevation = Math.asin(Math.sin(phi) * Math.sin(dec) + Math.cos(phi) * Math.cos(dec) * Math.cos(h)) / RAD;
  return { elevation, rising: h < 0 }; // before the sun crosses the meridian it is climbing
}

const HORIZON = -0.833;

// Sunrise and sunset on the UTC day of date (in England both always fall inside it).
export function sunEvents(date, where = LOCAL) {
  const start = Math.floor(date.getTime() / DAY_MS) * DAY_MS;
  let sunrise = null;
  let sunset = null;
  let prev = solarPosition(new Date(start), where).elevation;
  for (let m = 1; m <= 1440; m++) {
    const t = start + m * 60_000;
    const el = solarPosition(new Date(t), where).elevation;
    if (prev < HORIZON && el >= HORIZON && !sunrise) sunrise = new Date(t);
    if (prev >= HORIZON && el < HORIZON && !sunset) sunset = new Date(t);
    prev = el;
  }
  return { sunrise, sunset };
}
