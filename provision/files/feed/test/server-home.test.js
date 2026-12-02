// The feed's house view: sample data until Home Assistant has a token, a test hook to step
// the sample through times of day and weather, and no sample values once a token exists.
import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { startFeed } from "../server.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const webRoot = path.resolve(here, "../../web");

function call(port, pathname, body) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { host: "127.0.0.1", port, path: pathname, method: body ? "POST" : "GET", headers: { Host: `127.0.0.1:${port}`, "Content-Type": "application/json" } },
      (res) => {
        let data = "";
        res.on("data", (chunk) => { data += chunk; });
        res.on("end", () => resolve({ status: res.statusCode, body: data ? JSON.parse(data) : null }));
      },
    );
    req.on("error", reject);
    if (body) req.write(JSON.stringify(body));
    req.end();
  });
}

test("without a Home Assistant token the house is sample data that the test hook can step", async () => {
  const feed = await startFeed({ env: {}, port: 0, webRoot, log: () => {} });
  try {
    const home = (await call(feed.port, "/api/state")).body.home;
    assert.equal(home.source, "sample");
    assert.equal(home.chrisHome, true);
    assert.equal(typeof home.battery.soc, "number");
    const solar = home.solar.level > 0 ? 1 : 0; // the sample's panels follow the real sun
    assert.equal(home.stats.length, 3 + solar, "the sample's solar while generating, battery, car and hot water");
    assert.match(home.stats[solar].text, /^Battery /);

    let r = await call(feed.port, "/test/home", { sky: "night", weather: "rainy", car: "charging", chris: "away" });
    assert.equal(r.status, 200);
    assert.equal(r.body.sky.phase, "night");
    assert.equal(r.body.weather.kind, "rainy");
    assert.equal(r.body.car.state, "charging");
    assert.equal(r.body.chrisHome, false);
    assert.equal((await call(feed.port, "/api/state")).body.home.sky.phase, "night", "the scene sticks");

    r = await call(feed.port, "/test/home", { sky: "teatime" });
    assert.equal(r.status, 400);

    r = await call(feed.port, "/test/home", { reset: true });
    assert.equal(r.status, 200);
    assert.equal(r.body.chrisHome, true);
    assert.equal(r.body.car.state, "plugged");
  } finally {
    await feed.close();
  }
});

test("with a Home Assistant token the house never shows sample values, even while offline", async () => {
  const feed = await startFeed({ env: { HA_URL: "http://127.0.0.1:9", HA_TOKEN: "x" }, port: 0, webRoot, log: () => {} });
  try {
    const home = (await call(feed.port, "/api/state")).body.home;
    assert.equal(home.source, "live");
    assert.deepEqual(home.battery, { soc: null, flow: null });
    assert.equal(home.car.state, null);
    assert.equal(home.weather, null);
    assert.deepEqual(home.stats, [], "no house line without live values");
    assert.ok(["night", "dawn", "day", "dusk"].includes(home.sky.phase), "the sky still follows the local sun");
    assert.equal((await call(feed.port, "/test/home", { sky: "night" })).status, 409);
  } finally {
    await feed.close();
  }
});
