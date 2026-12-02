// The moving part of the sky: clouds drifting very slowly behind the house, and fine rain
// or snow falling in front of it. Each is an element moved with a CSS transform from a
// slow timer (no per-frame loop): two frames a second for clouds alone, eight while
// rain or snow falls, nothing at all on a clear, still day. In call mode everything moves at
// half speed and half as often.

import { cloudSpecs, cloudSvg, cloudWidth } from "./house.js";

const CLOUD_MS = 500;
const PRECIP_MS = 125;
const RAIN_TILE = { w: 150, h: 200 };
const SNOW_TILE = { w: 340, h: 340 };

const svgUrl = (svg) => `url("data:image/svg+xml,${encodeURIComponent(svg)}")`;

function seeded(seed) {
  return () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
}

// Fine slanted streaks, a few to a tile.
function rainTile(count, alpha) {
  const rnd = seeded(5);
  const lines = [];
  for (let i = 0; i < count; i++) {
    const x = rnd() * RAIN_TILE.w;
    const y = rnd() * RAIN_TILE.h;
    const len = 18 + rnd() * 16;
    for (const dy of [0, -RAIN_TILE.h, RAIN_TILE.h]) {
      lines.push(`<line x1="${x.toFixed(1)}" y1="${(y + dy).toFixed(1)}" x2="${(x - len * 0.18).toFixed(1)}" y2="${(y + dy + len).toFixed(1)}"/>`);
    }
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${RAIN_TILE.w}" height="${RAIN_TILE.h}"><g stroke="#e6edf5" stroke-opacity="${alpha}" stroke-width="1.3" stroke-linecap="round">${lines.join("")}</g></svg>`;
}

function snowTile(count) {
  const rnd = seeded(9);
  const flakes = [];
  for (let i = 0; i < count; i++) {
    const x = rnd() * SNOW_TILE.w;
    const y = rnd() * SNOW_TILE.h;
    const r = 1.6 + rnd() * 1.8;
    for (const dy of [0, -SNOW_TILE.h, SNOW_TILE.h]) flakes.push(`<circle cx="${x.toFixed(1)}" cy="${(y + dy).toFixed(1)}" r="${r.toFixed(1)}"/>`);
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${SNOW_TILE.w}" height="${SNOW_TILE.h}"><g fill="#f4f6fa" fill-opacity="0.8">${flakes.join("")}</g></svg>`;
}

export function createWeather({ clouds: cloudLayer, precip: precipLayer, width }) {
  let key = "";
  let clouds = []; // {el, spec, w}
  let fall = null; // {el, speed, drift, tile}
  let timer = null;
  let paused = false;
  // The sky's own clock, in seconds: it runs at `rate`, and a change of rate carries on from
  // where it was, so nothing jumps.
  let rate = 1;
  let base = 0;
  let baseAt = performance.now();
  const skyTime = (now) => base + ((now - baseAt) / 1000) * rate;

  function place(now) {
    const t = skyTime(now);
    const sky = width();
    for (const c of clouds) {
      // Each cloud wraps at minus its own width, so it leaves and enters wholly off the sky.
      const span = sky + c.w;
      const x = ((c.spec.x * span + c.spec.speed * t) % span) - c.w;
      c.el.style.transform = `translate3d(${x.toFixed(2)}px, ${c.spec.y.toFixed(0)}px, 0)`;
    }
    if (fall) {
      const y = (fall.speed * t) % fall.tile.h;
      const x = (fall.drift * t) % fall.tile.w;
      fall.el.style.transform = `translate3d(${x.toFixed(2)}px, ${y.toFixed(2)}px, 0)`;
    }
  }

  function schedule() {
    clearInterval(timer);
    timer = null;
    if (paused || (!clouds.length && !fall)) return;
    timer = setInterval(() => place(performance.now()), (fall ? PRECIP_MS : CLOUD_MS) / rate);
  }

  return {
    // Redraw for the house's state; only rebuilds when the weather or time of day changes.
    update(home) {
      const next = JSON.stringify([home?.sky?.phase, home?.weather]);
      if (next === key) return;
      key = next;
      cloudLayer.replaceChildren();
      clouds = cloudSpecs(home).map((spec) => {
        const el = document.createElement("div");
        el.className = "cloud";
        el.innerHTML = cloudSvg(spec);
        cloudLayer.append(el);
        return { el, spec, w: cloudWidth(spec) };
      });
      precipLayer.replaceChildren();
      fall = null;
      const w = home?.weather;
      if (w?.precip) {
        const el = document.createElement("div");
        el.className = "fall";
        const dark = home?.sky?.dark;
        if (w.precip === "snow") {
          el.style.backgroundImage = svgUrl(snowTile(24));
          el.style.backgroundSize = `${SNOW_TILE.w}px ${SNOW_TILE.h}px`;
          fall = { el, speed: 22, drift: 5, tile: SNOW_TILE };
        } else {
          const alpha = (dark ? 0.26 : 0.32) * (w.heavy ? 1.2 : 1);
          const tile = rainTile(w.heavy ? 13 : w.precip === "sleet" ? 6 : 8, alpha.toFixed(2));
          el.style.backgroundImage = svgUrl(tile);
          el.style.backgroundSize = `${RAIN_TILE.w}px ${RAIN_TILE.h}px`;
          fall = { el, speed: w.heavy ? 110 : 80, drift: 0, tile: RAIN_TILE };
        }
        precipLayer.append(el);
      }
      precipLayer.classList.toggle("fog", Boolean(w?.fog));
      place(performance.now());
      schedule();
    },
    // Slower and calmer (call mode): 0.5 for half speed, 1 for normal.
    setRate(next) {
      if (next === rate) return;
      const now = performance.now();
      base = skyTime(now);
      baseAt = now;
      rate = next;
      schedule();
    },
    // Nothing moves behind the doorbell takeover.
    pause(on) {
      if (on === paused) return;
      paused = on;
      schedule();
    },
  };
}
