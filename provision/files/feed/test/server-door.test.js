// The door decoder's two routes on the feed. go2rtc on chris-mini asks for the camera at
// POST /api/door/whep, which the feed relays to Home Assistant; the page asks go2rtc for the
// decoded video at POST /api/door/offer, which the feed relays to go2rtc. Both work only
// while the takeover shows (and a few seconds after), and the feed ends the camera session
// when that window closes, so nothing decodes between takeovers.
import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { startFeed } from "../server.js";
import { startFakeHa } from "./fake-ha.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const webRoot = path.resolve(here, "../../web");
const STOP_AFTER_MS = 60;

function request(port, pathname, { method = "POST", type = "application/json", body } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { host: "127.0.0.1", port, path: pathname, method, headers: { Host: `127.0.0.1:${port}`, "Content-Type": type } },
      (res) => {
        let data = "";
        res.on("data", (chunk) => { data += chunk; });
        res.on("end", () => resolve({ status: res.statusCode, type: res.headers["content-type"] ?? "", text: data }));
      },
    );
    req.on("error", reject);
    if (body != null) req.write(typeof body === "string" ? body : JSON.stringify(body));
    req.end();
  });
}
const door = (port, event) => request(port, "/test/door", { body: { event } });
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(check, what, ms = 2000) {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await sleep(5);
  }
}

const OFFER = [
  "v=0", "o=- 1 2 IN IP4 0.0.0.0", "s=-", "t=0 0", "a=group:BUNDLE 0 1",
  "m=video 9 UDP/TLS/RTP/SAVPF 96 100", "c=IN IP4 0.0.0.0", "a=mid:0",
  "a=rtpmap:96 H264/90000", "a=rtpmap:100 H265/90000", "a=recvonly",
  "m=audio 9 UDP/TLS/RTP/SAVPF 101", "c=IN IP4 0.0.0.0", "a=mid:1", "a=rtpmap:101 opus/48000/2", "a=recvonly", "",
].join("\r\n");
const ANSWER = ["v=0", "s=-", "m=video 9 UDP/TLS/RTP/SAVPF 100", "a=mid:0", "a=rtpmap:100 H265/90000", "a=sendonly", ""].join("\r\n");

// Home Assistant answering a camera offer the way it does for the front door.
function answeringHa() {
  return startFakeHa({
    onCommand(msg, reply) {
      if (msg.type !== "camera/webrtc/offer") return reply({ type: "result", success: false, error: { message: "unknown" } });
      reply({ type: "result", success: true, result: null });
      reply({ type: "event", event: { type: "session", session_id: "s1" } });
      reply({ type: "event", event: { type: "answer", answer: ANSWER } });
      reply({ type: "event", event: { type: "candidate", candidate: { candidate: "candidate:1 1 tcp 1671430143 192.168.1.8 8555 typ host tcptype passive", sdpMLineIndex: 0 } } });
      reply({ type: "event", event: { type: "candidate", candidate: { candidate: "candidate:2 1 udp 1694498815 81.2.3.4 45979 typ srflx raddr 0.0.0.0 rport 0", sdpMLineIndex: 0 } } });
    },
  });
}

async function connectedFeed(ha, extraEnv = {}) {
  const logs = [];
  const feed = await startFeed({
    env: { HA_URL: ha.url, HA_TOKEN: "test-token", ...extraEnv },
    port: 0, webRoot, log: (line) => logs.push(line), doorStopAfterMs: STOP_AFTER_MS,
  });
  await until(() => logs.some((l) => l.startsWith("home assistant: connected")), "Home Assistant");
  return { feed, logs };
}

test("with no takeover, neither route reaches the camera or the decoder", async () => {
  const ha = await answeringHa();
  const { feed } = await connectedFeed(ha);
  try {
    const whep = await request(feed.port, "/api/door/whep", { type: "application/sdp", body: OFFER });
    assert.equal(whep.status, 409);
    const offer = await request(feed.port, "/api/door/offer", { body: { offer: "v=0\r\n" } });
    assert.equal(offer.status, 409);
    assert.ok(!ha.seen.some((m) => m.type === "camera/webrtc/offer"), "Home Assistant was not asked");
  } finally {
    await feed.close();
    await ha.close();
  }
});

test("with Home Assistant offline, the routes say so", async () => {
  const feed = await startFeed({ env: {}, port: 0, webRoot, log: () => {}, doorStopAfterMs: STOP_AFTER_MS });
  try {
    await door(feed.port, "person-on");
    assert.equal((await request(feed.port, "/api/door/whep", { type: "application/sdp", body: OFFER })).status, 503);
    assert.equal((await request(feed.port, "/api/door/offer", { body: { offer: "v=0\r\n" } })).status, 503);
  } finally {
    await feed.close();
  }
});

test("during a takeover the decoder gets the camera's H.265, and the session ends soon after the takeover", async () => {
  const ha = await answeringHa();
  const { feed, logs } = await connectedFeed(ha);
  try {
    await door(feed.port, "person-on");
    const res = await request(feed.port, "/api/door/whep", { type: "application/sdp", body: OFFER });
    assert.equal(res.status, 201);
    assert.match(res.type, /^application\/sdp/);
    assert.ok(res.text.includes("a=candidate:1 1 tcp 1671430143 192.168.1.8 8555 typ host tcptype passive\r\n"));
    assert.ok(!res.text.includes("srflx"));
    const asked = ha.seen.filter((m) => m.type === "camera/webrtc/offer");
    assert.equal(asked.length, 1);
    assert.equal(asked[0].entity_id, "camera.front_door_high_resolution_channel");
    assert.ok(asked[0].offer.includes("m=video 9 UDP/TLS/RTP/SAVPF 100\r\n"), "H.265 alone");
    assert.ok(logs.includes("door: Home Assistant answered (video H265)"), logs.join("\n"));

    // The takeover ends: the session stays for the fade-out, then Home Assistant is told.
    await door(feed.port, "clear");
    assert.ok(!ha.seen.some((m) => m.type === "unsubscribe_events" && m.subscription === asked[0].id), "not at once");
    await until(() => ha.seen.some((m) => m.type === "unsubscribe_events" && m.subscription === asked[0].id), "the session to end");
    assert.ok(logs.includes("door: takeover over; camera session ended"), logs.join("\n"));
    assert.equal((await request(feed.port, "/api/door/whep", { type: "application/sdp", body: OFFER })).status, 409);
  } finally {
    await feed.close();
    await ha.close();
  }
});

test("a second request from the decoder replaces the first camera session", async () => {
  const ha = await answeringHa();
  const { feed } = await connectedFeed(ha);
  try {
    await door(feed.port, "person-on");
    await request(feed.port, "/api/door/whep", { type: "application/sdp", body: OFFER });
    await request(feed.port, "/api/door/whep", { type: "application/sdp", body: OFFER });
    const asked = ha.seen.filter((m) => m.type === "camera/webrtc/offer");
    assert.equal(asked.length, 2);
    await until(() => ha.seen.some((m) => m.type === "unsubscribe_events" && m.subscription === asked[0].id), "the first session to end");
    assert.ok(!ha.seen.some((m) => m.type === "unsubscribe_events" && m.subscription === asked[1].id), "the second stays");
  } finally {
    await feed.close();
    await ha.close();
  }
});

test("Home Assistant's refusal reaches the decoder and the log", async () => {
  const ha = await startFakeHa({
    onCommand(msg, reply) {
      reply({ type: "result", success: true, result: null });
      reply({ type: "event", event: { type: "error", code: "webrtc_offer_failed", message: "camera offline" } });
    },
  });
  const { feed, logs } = await connectedFeed(ha);
  try {
    await door(feed.port, "ring");
    const res = await request(feed.port, "/api/door/whep", { type: "application/sdp", body: OFFER });
    assert.equal(res.status, 502);
    assert.match(res.text, /camera offline/);
    assert.ok(logs.includes("door: Home Assistant refused the camera (camera offline)"), logs.join("\n"));
  } finally {
    await feed.close();
    await ha.close();
  }
});

// go2rtc's own WebRTC API, as the page reaches it through the feed.
function fakeDecoder(handler) {
  const seen = [];
  const server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (c) => { body += c; });
    req.on("end", () => { seen.push({ method: req.method, url: req.url, type: req.headers["content-type"], body }); handler(req, res, body); });
  });
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve({ url: `http://127.0.0.1:${server.address().port}`, seen, close: () => new Promise((r) => server.close(r)) })));
}

test("during a takeover the page's offer goes to the decoder and its answer comes back", async () => {
  const ha = await answeringHa();
  const decoder = await fakeDecoder((req, res) => { res.writeHead(201, { "Content-Type": "application/sdp" }); res.end("v=0\r\ns=answer\r\n"); });
  const { feed } = await connectedFeed(ha, { DOOR_DECODER_URL: decoder.url });
  try {
    await door(feed.port, "person-on");
    const res = await request(feed.port, "/api/door/offer", { body: { offer: "v=0\r\ns=offer\r\n" } });
    assert.equal(res.status, 200);
    assert.deepEqual(JSON.parse(res.text), { answer: "v=0\r\ns=answer\r\n" });
    assert.deepEqual(decoder.seen, [{ method: "POST", url: "/api/webrtc?src=door", type: "application/sdp", body: "v=0\r\ns=offer\r\n" }]);
    assert.equal((await request(feed.port, "/api/door/offer", { body: {} })).status, 400);
  } finally {
    await feed.close();
    await decoder.close();
    await ha.close();
  }
});

test("a decoder failure is sent to the page in one line, and logged", async () => {
  const ha = await answeringHa();
  const decoder = await fakeDecoder((req, res) => { res.writeHead(500); res.end("exec/rtsp\n[in#0] Error opening input: Connection refused\n"); });
  const { feed, logs } = await connectedFeed(ha, { DOOR_DECODER_URL: decoder.url });
  try {
    await door(feed.port, "person-on");
    const res = await request(feed.port, "/api/door/offer", { body: { offer: "v=0\r\n" } });
    assert.equal(res.status, 502);
    assert.deepEqual(JSON.parse(res.text), { error: "the decoder failed (HTTP 500: exec/rtsp [in#0] Error opening input: Connection refused)" });
    assert.ok(logs.includes("door: the decoder failed (HTTP 500: exec/rtsp [in#0] Error opening input: Connection refused)"), logs.join("\n"));
  } finally {
    await feed.close();
    await decoder.close();
    await ha.close();
  }
});

test("with no decoder running, the page hears that at once", async () => {
  const ha = await answeringHa();
  const { feed, logs } = await connectedFeed(ha, { DOOR_DECODER_URL: "http://127.0.0.1:9" });
  try {
    await door(feed.port, "person-on");
    const res = await request(feed.port, "/api/door/offer", { body: { offer: "v=0\r\n" } });
    assert.equal(res.status, 502);
    assert.match(JSON.parse(res.text).error, /^the decoder is not reachable/);
    assert.ok(logs.some((l) => l.startsWith("door: the decoder is not reachable")), logs.join("\n"));
  } finally {
    await feed.close();
    await ha.close();
  }
});
