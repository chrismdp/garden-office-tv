// The phone's view: the page and the state on their own port, to tailnet callers only, with
// no photos, cameras or writes.
import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { startFeed } from "../server.js";
import { tailnetAddress, phoneHost, nextHeaterSetting } from "../lib/phone.js";
import { HOME } from "../lib/home.js";
import { startFakeHa } from "./fake-ha.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const webRoot = path.resolve(here, "../../web");

function call(port, pathname, { method = "GET", host = `chris-mini:${port}`, origin } = {}) {
  return new Promise((resolve, reject) => {
    const headers = { Host: host, ...(origin ? { Origin: origin } : {}) };
    const req = http.request({ host: "127.0.0.1", port, path: pathname, method, headers }, (res) => {
      const chunks = [];
      res.on("data", (chunk) => chunks.push(chunk));
      res.on("end", () => resolve({ status: res.statusCode, raw: Buffer.concat(chunks).toString("utf8") }));
    });
    req.on("error", reject);
    req.end();
  });
}

function firstEvent(port) {
  return new Promise((resolve, reject) => {
    const req = http.get({ host: "127.0.0.1", port, path: "/events", headers: { Host: `chris-mini:${port}` } }, (res) => {
      let raw = "";
      res.on("data", (chunk) => {
        raw += chunk;
        const m = /data: (.*)\n\n/.exec(raw);
        if (m) { req.destroy(); resolve(JSON.parse(m[1])); }
      });
    });
    req.on("error", reject);
  });
}

async function withFeed(options, fn) {
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "ff-phone-"));
  fs.mkdirSync(path.join(stateDir, "photos"));
  fs.writeFileSync(path.join(stateDir, "photos", "family.jpg"), "family");
  const feed = await startFeed({ env: {}, port: 0, phonePort: 0, phoneHostName: "127.0.0.1", stateDir, webRoot, log: () => {}, ...options });
  try { await fn(feed); } finally { await feed.close(); }
}

test("only tailnet addresses and the names a tailnet device uses get the phone's view", () => {
  for (const ok of ["100.64.0.1", "100.101.102.103", "100.127.255.255", "::ffff:100.100.1.2", "fd7a:115c:a1e0::1", "fd7a:115c:a1e0:ab12::42"]) {
    assert.ok(tailnetAddress(ok), ok);
  }
  for (const no of ["127.0.0.1", "::1", "::ffff:127.0.0.1", "192.168.1.20", "10.0.0.5", "100.63.255.255", "100.128.0.1", "fd00::1", "", undefined]) {
    assert.ok(!tailnetAddress(no), String(no));
  }
  for (const ok of ["chris-mini:4182", "chris-mini.tail1234.ts.net:4182", "100.101.102.103:4182", "[fd7a:115c:a1e0::1]:4182"]) {
    assert.ok(phoneHost(ok, 4182), ok);
  }
  for (const no of ["evil.example.com:4182", "chris-mini.ts.net.evil.com:4182", "chris-mini:4180", "chris-mini", "192.168.1.20:4182", "[::1]:4182", undefined]) {
    assert.ok(!phoneHost(no, 4182), String(no));
  }
});

test("the phone's port serves the page and the state, without photos, cameras or writes", async () => {
  await withFeed({ phoneCaller: () => true }, async (feed) => {
    const p = feed.phonePort;
    assert.notEqual(p, feed.port);

    const page = await call(p, "/");
    assert.equal(page.status, 200);
    assert.match(page.raw, /<html/);

    // The screen's own state names the photo; the phone's does not, and will not serve it.
    const tv = JSON.parse((await call(feed.port, "/api/state", { host: `127.0.0.1:${feed.port}` })).raw);
    assert.deepEqual(tv.photos, ["/photos/family.jpg"]);
    const state = JSON.parse((await call(p, "/api/state")).raw);
    assert.equal(state.phone, true);
    assert.deepEqual(state.photos, []);
    assert.equal(state.camera.ready, false);
    const event = await firstEvent(p);
    assert.equal(event.phone, true);
    assert.deepEqual(event.photos, []);

    for (const refused of ["/photos/family.jpg", "/camera.mjpeg", "/parcel", "/demo-photos/lake.jpg"]) {
      assert.equal((await call(p, refused)).status, 404, refused);
    }
    for (const [method, route] of [["POST", "/api/heartbeat"], ["POST", "/api/screen"], ["POST", "/test/demo"], ["POST", "/api/display"], ["DELETE", "/api/display"], ["POST", "/api/door/offer"]]) {
      assert.equal((await call(p, route, { method })).status, 404, `${method} ${route}`);
    }
    // Another site's name for this machine (DNS rebinding) is turned away.
    assert.equal((await call(p, "/api/state", { host: `evil.example.com:${p}` })).status, 421);
  });
});

test("a caller off the tailnet gets nothing from the phone's port", async () => {
  await withFeed({ phoneCaller: () => false }, async (feed) => {
    await assert.rejects(call(feed.phonePort, "/api/state"));
  });
});

test("without PHONE_PORT there is no phone listener", async () => {
  const feed = await startFeed({ env: {}, port: 0, webRoot, log: () => {} });
  try { assert.equal(feed.phonePort, null); } finally { await feed.close(); }
});

test("a tap on the heater toggles it between 19° and 12°", () => {
  assert.equal(nextHeaterSetting(19), 12);
  assert.equal(nextHeaterSetting(21), 12);
  assert.equal(nextHeaterSetting(12), 19);
  assert.equal(nextHeaterSetting(18.5), 19);
  assert.equal(nextHeaterSetting(null), 19);
});

test("the phone's own page can set the heater, and nothing else can", async () => {
  const ha = await startFakeHa();
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  try {
    await withFeed({ env: { HA_URL: ha.url, HA_TOKEN: "x" }, phoneCaller: () => true }, async (feed) => {
      const p = feed.phonePort;
      for (let i = 0; i < 200 && !ha.seen.some((m) => m.type === "subscribe_entities"); i++) await sleep(10);
      ha.push({ a: { [HOME.heater]: { s: "heat", a: { temperature: 19, current_temperature: 18 } } } });
      await sleep(50);
      const calls = () => ha.seen.filter((m) => m.type === "call_service" && m.domain === "climate");

      // Another site's page, no Origin at all, the TV's own port: refused, Home Assistant untouched.
      assert.equal((await call(p, "/api/heater", { method: "POST", origin: "http://evil.example.com" })).status, 403);
      assert.equal((await call(p, "/api/heater", { method: "POST" })).status, 403);
      assert.equal((await call(feed.port, "/api/heater", { method: "POST", host: `127.0.0.1:${feed.port}` })).status, 404);
      assert.equal(calls().length, 0);

      const r = await call(p, "/api/heater", { method: "POST", origin: `http://chris-mini:${p}` });
      assert.equal(r.status, 200);
      assert.deepEqual(JSON.parse(r.raw), { temperature: 12 });
      assert.equal(calls().length, 1);
      assert.equal(calls()[0].service, "set_temperature");
      assert.deepEqual(calls()[0].target, { entity_id: HOME.heater });
      assert.deepEqual(calls()[0].service_data, { temperature: 12 });
    });
  } finally {
    await ha.close();
  }
});

test("on the phone each card, goal, factory and usage figure links to its own page, and nothing else does", async () => {
  const { cardHref, withLinks, sidWebUrl } = await import("../lib/phone.js");
  const web = sidWebUrl("https://api.example.com/");
  assert.equal(web, "https://example.com");
  assert.equal(sidWebUrl("http://api.example.com"), null, "never a plain http page");
  assert.equal(cardHref({ id: "decision-t42" }, web), "https://example.com/tasks/t42");
  assert.equal(cardHref({ id: "decision-g1~t42" }, web), "https://example.com/tasks/g1~t42");
  assert.equal(cardHref({ id: "decision-t42" }, null), null);
  assert.equal(cardHref({ id: "needs-214" }, web), "https://github.com/chrismdp/seeitdone/issues/214");
  assert.equal(cardHref({ id: "build", repo: "awml-registry" }, web), "https://github.com/chrismdp/awml-registry/actions");
  assert.equal(cardHref({ id: "build", repo: "../evil" }, web), null);
  assert.equal(cardHref({ id: "news", url: "https://www.bbc.co.uk/news/x" }, web), "https://www.bbc.co.uk/news/x");
  for (const url of ["javascript:alert(1)", "http://www.bbc.co.uk/news/x", 'https://x" onclick="y']) {
    assert.equal(cardHref({ id: "news", url }, web), null, url);
  }
  for (const id of ["car", "rain", "parcel", "load", "meeting"]) assert.equal(cardHref({ id }, web), null, id);

  const linked = withLinks({
    goals: { today: [{ title: "A" }], week: ["B"], ids: { today: ["t1"], week: [null] } },
    factory: { factories: [{ name: "See It Done" }, { name: "AWML" }] },
    usage: { tools: [{ name: "Claude" }, { name: "Codex" }] },
  }, web);
  assert.deepEqual(linked.goals.hrefs, { today: ["https://example.com/tasks/t1"], week: [null] });
  assert.deepEqual(linked.factory.factories.map((r) => r.href), ["https://github.com/chrismdp/seeitdone/pulls", "https://github.com/chrismdp/awml/pulls"]);
  assert.deepEqual(linked.usage.tools.map((t) => t.href), ["https://claude.ai/settings/usage", "https://chatgpt.com/codex/settings/usage"]);
});
