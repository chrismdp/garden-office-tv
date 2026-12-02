// What the feed writes to its log about the camera: Home Assistant's side of the WebRTC
// signalling, and one-line notes from the page. Never an SDP, a candidate or a token.
import { test } from "node:test";
import assert from "node:assert/strict";
import { signallingNote, pageCameraLine } from "../lib/camera-log.js";

const answer = (lines) => ["v=0", "o=- 1 1 IN IP4 0.0.0.0", ...lines, ""].join("\r\n");

test("an answer is logged with the video codec Home Assistant chose", () => {
  const sdp = answer([
    "m=video 9 UDP/TLS/RTP/SAVPF 102 108",
    "c=IN IP4 0.0.0.0",
    "a=ice-pwd:secretish",
    "a=rtpmap:102 H264/90000",
    "a=fmtp:102 packetization-mode=1;profile-level-id=42001f",
    "a=rtpmap:108 H265/90000",
  ]);
  const note = signallingNote({ type: "answer", answer: sdp });
  assert.equal(note, "door: Home Assistant answered (video H264)");
  assert.ok(!note.includes("secretish"));
});

test("an answer with no video codec says so", () => {
  assert.equal(signallingNote({ type: "answer", answer: answer(["m=audio 9 UDP/TLS/RTP/SAVPF 111", "a=rtpmap:111 opus/48000/2"]) }),
    "door: Home Assistant answered (no video)");
  assert.equal(signallingNote({ type: "answer", answer: 42 }), "door: Home Assistant answered (no video)");
});

test("an error from Home Assistant is logged as it came, on one line", () => {
  const message = "webrtc: streams: codecs not matched: audio:AAC, audio:OPUS, video:H265 => video:VP8, video:VP9, video:H264, video:AV1";
  assert.equal(signallingNote({ type: "error", code: "webrtc_offer_failed", message }), `door: Home Assistant refused the camera (${message})`);
  assert.equal(signallingNote({ type: "error", code: "x\ny" }), "door: Home Assistant refused the camera (x y)");
});

test("candidates and the session id are not logged", () => {
  assert.equal(signallingNote({ type: "candidate", candidate: { candidate: "candidate:1 1 udp 1 192.168.1.8 1 typ host" } }), null);
  assert.equal(signallingNote({ type: "session", session_id: "abc" }), null);
  assert.equal(signallingNote(null), null);
});

test("a note from the page is one bounded line of text", () => {
  assert.equal(pageCameraLine("webrtc: first frame after 840 ms"), "camera: webrtc: first frame after 840 ms");
  assert.equal(pageCameraLine("two\nlines\u0007"), "camera: two lines");
  assert.equal(pageCameraLine("x".repeat(500)).length, "camera: ".length + 240);
  for (const bad of [undefined, null, 3, {}, "", "  \n "]) assert.equal(pageCameraLine(bad), null, JSON.stringify(bad));
});
