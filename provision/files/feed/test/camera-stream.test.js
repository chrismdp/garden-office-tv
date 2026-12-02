// The camera stream the page asks the feed for: Home Assistant's MJPEG stream, either at
// full rate (the takeover) or one still every few seconds (standby while hidden).
import { test } from "node:test";
import assert from "node:assert/strict";
import { cameraStreamUrl } from "../lib/camera-stream.js";

const HA = "http://192.168.1.8:8123";
const CAM = "camera.front_door_high_resolution_channel";

test("without an interval the stream is Home Assistant's full-rate MJPEG stream", () => {
  assert.equal(cameraStreamUrl(HA, CAM, null).href, `${HA}/api/camera_proxy_stream/${CAM}`);
});

test("a whole number of seconds from 1 to 60 asks for one still that often", () => {
  assert.equal(cameraStreamUrl(HA, CAM, "2").href, `${HA}/api/camera_proxy_stream/${CAM}?interval=2`);
  assert.equal(cameraStreamUrl(HA, CAM, "60").search, "?interval=60");
});

test("anything else is ignored: the full-rate stream, never a passed-through value", () => {
  for (const bad of ["0", "61", "1.5", "-2", "abc", "2&x=1", " 2", "", "999999"]) {
    assert.equal(cameraStreamUrl(HA, CAM, bad).search, "", JSON.stringify(bad));
  }
});
