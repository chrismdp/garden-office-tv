// Reading go2rtc's answer about the "airplay" stream: is a phone mirroring right now? UxPlay
// publishes the mirrored picture to go2rtc only while a phone mirrors, so a publisher with
// video means yes. The page plays (and moves) the picture only while this says yes.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mirroring, videoBytes } from "../lib/airplay.js";

// go2rtc 1.9.15's GET /api/streams?src=airplay, as seen with a publisher and after it left.
const PUBLISHING = {
  producers: [{
    id: 3, format_name: "rtsp", protocol: "rtsp+tcp", remote_addr: "127.0.0.1:47594",
    medias: ["video, recvonly, H264"],
    receivers: [{ id: 4, codec: { codec_name: "h264", codec_type: "video" }, bytes: 194211, packets: 180 }],
  }],
  consumers: null,
};

test("a publisher sending video means a phone is mirroring", () => {
  assert.equal(mirroring(PUBLISHING), true);
});

test("no publisher, or one without video, means nothing is mirroring", () => {
  for (const streams of [
    { producers: null, consumers: null }, // never published since go2rtc started
    { producers: [], consumers: null }, // the publisher left
    { producers: [{ id: 1, medias: ["audio, recvonly, OPUS"] }], consumers: null },
    { producers: [{ id: 1 }], consumers: null }, // still connecting: no media yet
    {}, null, "not json", [],
  ]) assert.equal(mirroring(streams), false, JSON.stringify(streams));
});

test("a cast relay's video bytes are read, and nothing to read gives null", () => {
  assert.equal(videoBytes(PUBLISHING), 194211);
  for (const streams of [{ producers: null }, { producers: [] }, { producers: [{ id: 1, medias: ["video, recvonly, H264"] }] }, null, "x"]) {
    assert.equal(videoBytes(streams), null, JSON.stringify(streams));
  }
});
