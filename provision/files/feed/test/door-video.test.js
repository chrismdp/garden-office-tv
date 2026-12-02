// When the door video may run. The feed lets the decoder reach the camera only while the
// takeover shows and for a few seconds after (the page fades out and closes its video in
// under a second); then it ends the camera session, so nothing decodes between takeovers.
import { test } from "node:test";
import assert from "node:assert/strict";
import { initialDoorVideo, stepDoorVideo, nextDoorVideoChange, STOP_AFTER_MS } from "../lib/door-video.js";

const run = (steps) => steps.reduce((s, step) => stepDoorVideo(s, step), initialDoorVideo());

test("closed at start, with nothing to wait for", () => {
  const s = initialDoorVideo();
  assert.equal(s.open, false);
  assert.equal(nextDoorVideoChange(s), null);
});

test("opens on the takeover's first event", () => {
  const s = run([{ active: true, t: 1000 }]);
  assert.equal(s.open, true);
  assert.equal(nextDoorVideoChange(s), null, "no timer while the takeover shows");
});

test("stays open a few seconds after the takeover ends, then closes", () => {
  let s = run([{ active: true, t: 0 }, { active: false, t: 40_000 }]);
  assert.equal(s.open, true);
  assert.equal(nextDoorVideoChange(s), 40_000 + STOP_AFTER_MS);
  assert.ok(STOP_AFTER_MS >= 1000 && STOP_AFTER_MS <= 5000, "a few seconds");
  s = stepDoorVideo(s, { active: false, t: 40_000 + STOP_AFTER_MS - 1 });
  assert.equal(s.open, true, "the page is still fading out");
  s = stepDoorVideo(s, { active: false, t: 40_000 + STOP_AFTER_MS });
  assert.equal(s.open, false);
  assert.equal(nextDoorVideoChange(s), null);
});

test("a takeover that starts again before it closes keeps it open, with no stop pending", () => {
  const s = run([{ active: true, t: 0 }, { active: false, t: 10_000 }, { active: true, t: 11_000 }]);
  assert.equal(s.open, true);
  assert.equal(nextDoorVideoChange(s), null);
});

test("repeated quiet steps do not push the close back", () => {
  const s = run([{ active: true, t: 0 }, { active: false, t: 10_000 }, { active: false, t: 11_000 }, { active: false, t: 12_000 }]);
  assert.equal(nextDoorVideoChange(s), 10_000 + STOP_AFTER_MS);
});

test("no takeover, no video", () => {
  const s = run([{ active: false, t: 0 }, { active: false, t: 60_000 }]);
  assert.equal(s.open, false);
  assert.equal(nextDoorVideoChange(s), null);
});
