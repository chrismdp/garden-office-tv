// Spotify Connect: librespot's events (factory-floor-spotify-event) reach the page as what is
// playing, while it plays; the page is only ever pointed at Spotify's own cover images.
import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { startFeed } from "../server.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const webRoot = path.resolve(here, "../../web");
const S = 1000;
const ART = (code) => `https://i.scdn.co/image/ab67616d0000${code}0123456789abcdef01234567`;

function post(port, body, host = `127.0.0.1:${port}`) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { host: "127.0.0.1", port, path: "/api/spotify", method: "POST", headers: { Host: host, "Content-Type": "application/json" } },
      (res) => { res.resume(); res.on("end", () => resolve(res.statusCode)); },
    );
    req.on("error", reject);
    req.end(JSON.stringify(body));
  });
}
async function shown(port) {
  const res = await fetch(`http://127.0.0.1:${port}/api/state`);
  return (await res.json()).spotify;
}

test("what librespot plays shows while it plays, through a pause's grace, and goes when it stops", async () => {
  let t = Date.parse("2026-12-02T20:00:00Z");
  const feed = await startFeed({ env: {}, port: 0, webRoot, log: () => {}, now: () => t });
  try {
    assert.equal(await shown(feed.port), null, "nothing before anything plays");

    // librespot gives every cover size, newline-separated, and the artists the same way.
    await post(feed.port, {
      event: "track_changed", name: "Weightless", artists: "Marconi Union\nSecond Artist",
      covers: [ART("4851"), ART("1e02"), ART("b273")].join("\n"), durationMs: "480000",
    });
    assert.equal(await shown(feed.port), null, "a track loaded is not yet playing");
    await post(feed.port, { event: "playing", positionMs: "0" });
    assert.deepEqual(await shown(feed.port), { title: "Weightless", by: "Marconi Union, Second Artist", art: ART("b273"), playing: true });

    // A pause holds for a few seconds, so a skip never blinks, then goes.
    await post(feed.port, { event: "paused", positionMs: "1000" });
    t += 5 * S;
    assert.equal((await shown(feed.port)).playing, false);
    t += 5 * S;
    assert.equal(await shown(feed.port), null);
    await post(feed.port, { event: "playing", positionMs: "1000" });
    assert.equal((await shown(feed.port)).playing, true);

    // librespot gone without a word: once the track is well overdue, it goes.
    t += 480 * S + 61 * S;
    assert.equal(await shown(feed.port), null);
    await post(feed.port, { event: "seeked", positionMs: "0" });
    assert.equal((await shown(feed.port)).playing, true);

    // Stopped (and the service's stop) clears it at once.
    await post(feed.port, { event: "stopped" });
    assert.equal(await shown(feed.port), null);
    await post(feed.port, { event: "playing", positionMs: "0" });
    assert.equal(await shown(feed.port), null, "playing with no track named shows nothing");
  } finally {
    await feed.close();
  }
});

test("the page is only pointed at Spotify's own images, and only local callers are heard", async () => {
  const t = Date.parse("2026-12-02T20:00:00Z");
  const feed = await startFeed({ env: {}, port: 0, webRoot, log: () => {}, now: () => t });
  try {
    for (const covers of [
      "https://evil.example/image/ab67616d0000b2730123456789abcdef01234567",
      "http://i.scdn.co/image/ab67616d0000b2730123456789abcdef01234567",
      `${ART("b273")}/../x`,
      "javascript:alert(1)",
    ]) {
      await post(feed.port, { event: "track_changed", name: "A", covers, durationMs: "1000" });
      await post(feed.port, { event: "playing", positionMs: "0" });
      assert.equal((await shown(feed.port)).art, null, covers);
    }
    assert.equal(await post(feed.port, { event: "stopped" }, "attacker.example"), 421);
    assert.ok(await shown(feed.port), "a request from another host name changes nothing");
  } finally {
    await feed.close();
  }
});
