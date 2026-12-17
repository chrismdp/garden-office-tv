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
import { tailnetAddress, phoneHost } from "../lib/phone.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const webRoot = path.resolve(here, "../../web");

function call(port, pathname, { method = "GET", host = `chris-mini:${port}` } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: "127.0.0.1", port, path: pathname, method, headers: { Host: host } }, (res) => {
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
