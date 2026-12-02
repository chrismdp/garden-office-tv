// The page's small decisions with logic in them (web/moments.js): when the decisions queue has
// just been cleared, what to do when the door video fails during a visit, and how a photo
// sits in its tile.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  queueCleared, initialDoorRetry, doorVideoFailed, doorVideoSteady, RECONNECT_TRIES, STEADY_AFTER_MS,
  isPortrait, photoFit, wantsPartner,
} from "../../web/moments.js";

test("the queue is cleared when the decisions waiting go from above zero to zero, never on start-up", () => {
  assert.equal(queueCleared(3, 0), true);
  assert.equal(queueCleared(1, 0), true);
  assert.equal(queueCleared(null, 0), false, "start-up: no count before");
  assert.equal(queueCleared(0, 0), false);
  assert.equal(queueCleared(3, 2), false);
  assert.equal(queueCleared(0, 2), false);
  assert.equal(queueCleared(3, null), false, "no count now");
});

test("a door video that fails mid-visit reconnects, and falls back to MJPEG only after two failed reconnects", () => {
  assert.equal(RECONNECT_TRIES, 2);
  let s = initialDoorRetry();
  let r = doorVideoFailed(s);
  assert.equal(r.action, "reconnect", "the stall");
  r = doorVideoFailed(r.state);
  assert.equal(r.action, "reconnect", "the first reconnect failed");
  r = doorVideoFailed(r.state);
  assert.equal(r.action, "fallback", "the second reconnect failed too");
  assert.equal(doorVideoFailed(r.state).action, "fallback", "and stays there for the visit");
});

test("a reconnect that runs steadily starts the count again", () => {
  assert.equal(STEADY_AFTER_MS, 10_000);
  let r = doorVideoFailed(initialDoorRetry());
  r = doorVideoFailed(r.state);
  const steady = doorVideoSteady(r.state);
  assert.equal(doorVideoFailed(steady).action, "reconnect");
});

// How a photo sits in its tile. Shapes are width over height. A tile on the right is about
// 568 x 456 (1.25), wider with cards showing, and 568 x 936 (0.61) with one photo alone.
const TILE = 568 / 456;

test("a photo about its tile's shape fills it, losing a sliver at the edges", () => {
  assert.equal(photoFit(3 / 2, TILE, false), "fill");
  assert.equal(photoFit(4 / 3, TILE, true), "fill", "a partner is not wanted");
  assert.equal(photoFit(1, TILE, false), "fill", "a square one");
  assert.equal(photoFit(3 / 4, 568 / 936, true), "fill", "a portrait one in a tall tile");
});

test("a portrait photo in a landscape tile pairs with another portrait, side by side", () => {
  assert.equal(photoFit(3 / 4, TILE, true), "pair");
  assert.equal(photoFit(9 / 16, TILE, true), "pair");
  assert.equal(photoFit(3 / 4, 568 / 330, true), "pair", "the tile made shorter by the cards");
  assert.equal(wantsPartner(3 / 4, TILE), true);
  assert.equal(wantsPartner(3 / 2, TILE), false);
});

test("without a second portrait it shows whole, over a blurred copy; so does any odd shape", () => {
  assert.equal(photoFit(3 / 4, TILE, false), "whole");
  assert.equal(photoFit(3, TILE, true), "whole", "a panorama is not a portrait, so never pairs");
  assert.equal(wantsPartner(3, TILE), false);
});

test("a portrait photo is one taller than it is wide", () => {
  assert.equal(isPortrait(3 / 4), true);
  assert.equal(isPortrait(1), false);
  assert.equal(isPortrait(4 / 3), false);
  assert.equal(isPortrait(NaN), false);
  assert.equal(isPortrait(null), false);
});
