// The voice satellite's state on the screen: only while it listens, thinks or speaks.
import { test } from "node:test";
import assert from "node:assert/strict";
import { voiceView, demoVoice } from "../lib/voice.js";

test("Assist satellite states become what the panel says, and anything else hides it", () => {
  assert.equal(voiceView("listening"), "listening");
  assert.equal(voiceView("processing"), "thinking");
  assert.equal(voiceView("responding"), "speaking");
  for (const s of ["idle", "unavailable", "unknown", undefined, null]) assert.equal(voiceView(s), null, String(s));
  assert.equal(voiceView("listening", false), null, "Home Assistant out of reach: nothing");
});

test("demo mode shows the panel for the last 10 seconds of each minute, and nothing the rest of it", () => {
  const at = (s) => demoVoice(new Date(Date.UTC(2026, 11, 7, 17, 0, s)));
  assert.equal(at(0), null);
  assert.equal(at(49), null);
  assert.equal(at(50), "listening");
  assert.equal(at(59), "listening");
});

test("the feed's state follows the TV's Assist satellite in Home Assistant, and drops it when Home Assistant goes", async () => {
  const { startFeed } = await import("../server.js");
  const { startFakeHa } = await import("./fake-ha.js");
  const { ENTITIES } = await import("../lib/ha-events.js");
  const path = await import("node:path");
  const { fileURLToPath } = await import("node:url");
  const webRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../web");
  const ha = await startFakeHa();
  const feed = await startFeed({ env: { HA_URL: ha.url, HA_TOKEN: "test-token" }, port: 0, webRoot, log: () => {} });
  const state = async () => (await (await fetch(`http://127.0.0.1:${feed.port}/api/state`)).json());
  const until = async (check, what) => {
    for (let i = 0; i < 100; i++) { if (await check()) return; await new Promise((r) => setTimeout(r, 20)); }
    assert.fail(`timed out waiting for ${what}`);
  };
  try {
    await until(async () => (await state()).ha.connected, "Home Assistant");
    assert.equal((await state()).voice, null);
    ha.push({ a: { [ENTITIES.voice]: { s: "listening" } } });
    await until(async () => (await state()).voice === "listening", "listening");
    ha.push({ c: { [ENTITIES.voice]: { "+": { s: "responding" } } } });
    await until(async () => (await state()).voice === "speaking", "speaking");
    ha.push({ c: { [ENTITIES.voice]: { "+": { s: "idle" } } } });
    await until(async () => (await state()).voice === null, "idle");
  } finally {
    await feed.close();
    await ha.close();
  }
});
