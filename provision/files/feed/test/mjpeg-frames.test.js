// The feed counts the frames of each MJPEG stream it relays, so the page can tell a picture
// that is still coming from one that stopped.
import { test } from "node:test";
import assert from "node:assert/strict";
import { boundaryOf, createFrameCounter, framesFresh, FRAME_FRESH_MS } from "../lib/mjpeg-frames.js";

const part = (body) => `--frame\r\nContent-Type: image/jpeg\r\n\r\n${body}\r\n`;

test("boundaryOf reads the boundary from Home Assistant's content type", () => {
  assert.equal(boundaryOf("multipart/x-mixed-replace;boundary=frame"), "frame");
  assert.equal(boundaryOf('multipart/x-mixed-replace; boundary="--abc"'), "--abc");
  assert.equal(boundaryOf("image/jpeg"), null);
  assert.equal(boundaryOf(undefined), null);
});

test("the counter counts one frame for each part, however the stream is cut into chunks", () => {
  const stream = Buffer.from(part("JPEG1") + part("JPEG2") + part("JPEG3"));
  for (const size of [1, 3, 7, 1000]) {
    const count = createFrameCounter("frame");
    let total = 0;
    for (let i = 0; i < stream.length; i += size) total += count(stream.subarray(i, i + size));
    assert.equal(total, 3, `chunks of ${size}`);
  }
});

test("Home Assistant's own framing counts too: its boundary already starts with two dashes", () => {
  // aiohttp sends "boundary=--frameboundary" and then "--frameboundary" before each part.
  const ha = (body) => `--frameboundary\r\nContent-Type: image/jpeg\r\nContent-Length: 5\r\n\r\n${body}\r\n`;
  const count = createFrameCounter(boundaryOf("multipart/x-mixed-replace; boundary=--frameboundary"));
  assert.equal(count(Buffer.from(ha("JPEG1") + ha("JPEG2"))), 2);
});

test("without a boundary every chunk counts as a sign of life", () => {
  const count = createFrameCounter(null);
  assert.equal(count(Buffer.from("anything")), 1);
  assert.equal(count(Buffer.alloc(0)), 0);
});

test("a stream is fresh for six seconds after its last frame", () => {
  assert.equal(FRAME_FRESH_MS, 6000);
  assert.equal(framesFresh(null, 10_000), false, "no frame yet");
  assert.equal(framesFresh(10_000, 16_000), true);
  assert.equal(framesFresh(10_000, 16_001), false);
});
