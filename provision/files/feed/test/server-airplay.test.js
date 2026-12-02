// AirPlay through the page. The feed asks go2rtc every moment whether UxPlay is publishing a
// mirrored picture, or a cast's picture is still arriving, tells the page (state.airplay), and
// relays the page's offer for that picture to go2rtc, only while one plays.
import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { startFeed } from "../server.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const webRoot = path.resolve(here, "../../web");
const POLL_MS = 20;

function request(port, pathname, { method = "GET", body } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { host: "127.0.0.1", port, path: pathname, method, headers: { Host: `127.0.0.1:${port}`, "Content-Type": "application/json" } },
      (res) => {
        let data = "";
        res.on("data", (chunk) => { data += chunk; });
        res.on("end", () => resolve({ status: res.statusCode, text: data }));
      },
    );
    req.on("error", reject);
    if (body != null) req.write(JSON.stringify(body));
    req.end();
  });
}
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(check, what, ms = 2000) {
  const end = Date.now() + ms;
  while (!(await check())) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await sleep(5);
  }
}

const PUBLISHING = { producers: [{ id: 3, format_name: "rtsp", medias: ["video, recvonly, H264"] }], consumers: null };
const IDLE = { producers: [], consumers: null };
// The cast relay stays connected after a cast ends: only its byte count says whether it plays.
const relay = (bytes) => ({ producers: [{ id: 5, format_name: "rtsp", medias: ["video, recvonly, H264"], receivers: [{ id: 6, codec: { codec_name: "h264", codec_type: "video" }, bytes }] }], consumers: null });

// go2rtc: its stream list for "airplay", and its WebRTC API.
function fakeGo2rtc() {
  const seen = [];
  const g = { streams: IDLE, cast: IDLE, seen };
  const server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (c) => { body += c; });
    req.on("end", () => {
      if (req.method === "GET" && req.url.startsWith("/api/streams?src=")) {
        res.writeHead(200, { "Content-Type": "application/json" });
        return res.end(JSON.stringify(req.url.endsWith("=cast") ? g.cast : g.streams));
      }
      seen.push({ method: req.method, url: req.url, type: req.headers["content-type"], body });
      res.writeHead(201, { "Content-Type": "application/sdp" });
      res.end("v=0\r\ns=answer\r\n");
    });
  });
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => {
    g.url = `http://127.0.0.1:${server.address().port}`;
    g.close = () => new Promise((r) => { server.closeAllConnections(); server.close(r); });
    resolve(g);
  }));
}

const airplay = async (feed) => JSON.parse((await request(feed.port, "/api/state")).text).airplay;
const airplayOn = async (feed) => (await airplay(feed))?.on;

test("the page hears when a phone starts and stops mirroring", async () => {
  const g = await fakeGo2rtc();
  const logs = [];
  const feed = await startFeed({ env: { DOOR_DECODER_URL: g.url }, port: 0, webRoot, log: (l) => logs.push(l), airplayPollMs: POLL_MS });
  try {
    assert.equal(await airplayOn(feed), false);
    g.streams = PUBLISHING;
    await until(async () => (await airplayOn(feed)) === true, "mirroring on");
    g.streams = IDLE;
    await until(async () => (await airplayOn(feed)) === false, "mirroring off");
    assert.deepEqual(logs.filter((l) => l.startsWith("airplay:")), ["airplay: a phone is mirroring", "airplay: mirroring ended"]);
  } finally {
    await feed.close();
    await g.close();
  }
});

test("the page's offer reaches go2rtc only while a phone mirrors", async () => {
  const g = await fakeGo2rtc();
  const feed = await startFeed({ env: { DOOR_DECODER_URL: g.url }, port: 0, webRoot, log: () => {}, airplayPollMs: POLL_MS });
  try {
    const before = await request(feed.port, "/api/airplay/offer", { method: "POST", body: { offer: "v=0\r\ns=offer\r\n" } });
    assert.equal(before.status, 409);
    assert.deepEqual(g.seen, []);

    g.streams = PUBLISHING;
    await until(async () => (await airplayOn(feed)) === true, "mirroring on");
    const res = await request(feed.port, "/api/airplay/offer", { method: "POST", body: { offer: "v=0\r\ns=offer\r\n" } });
    assert.equal(res.status, 200);
    assert.deepEqual(JSON.parse(res.text), { answer: "v=0\r\ns=answer\r\n" });
    assert.deepEqual(g.seen, [{ method: "POST", url: "/api/webrtc?src=airplay", type: "application/sdp", body: "v=0\r\ns=offer\r\n" }]);
    assert.equal((await request(feed.port, "/api/airplay/offer", { method: "POST", body: {} })).status, 400);

    // Demo mode hides everything live but a phone's picture: it still shows, and still plays.
    await request(feed.port, "/test/demo", { method: "POST", body: { minutes: 5 } });
    assert.equal(await airplayOn(feed), true);
    assert.equal((await request(feed.port, "/api/airplay/offer", { method: "POST", body: { offer: "v=0\r\ns=offer\r\n" } })).status, 200);
  } finally {
    await feed.close();
    await g.close();
  }
});

test("go2rtc not answering counts as nothing mirroring", async () => {
  const feed = await startFeed({ env: { DOOR_DECODER_URL: "http://127.0.0.1:9" }, port: 0, webRoot, log: () => {}, airplayPollMs: POLL_MS });
  try {
    await sleep(POLL_MS * 4);
    assert.equal(await airplayOn(feed), false);
    assert.equal((await request(feed.port, "/api/airplay/offer", { method: "POST", body: { offer: "v=0" } })).status, 409);
  } finally {
    await feed.close();
  }
});

test("a cast plays while its picture keeps arriving, and its offer goes to the cast stream", async () => {
  const g = await fakeGo2rtc();
  const logs = [];
  const feed = await startFeed({ env: { DOOR_DECODER_URL: g.url }, port: 0, webRoot, log: (l) => logs.push(l), airplayPollMs: POLL_MS, castIdleMs: POLL_MS * 5 });
  try {
    g.cast = relay(1000); // the relay, connected, before or after a cast: not playing
    await sleep(POLL_MS * 4);
    assert.equal(await airplayOn(feed), false);

    let bytes = 1000;
    const growing = setInterval(() => { bytes += 500; g.cast = relay(bytes); }, POLL_MS / 2);
    await until(async () => (await airplay(feed))?.src === "cast", "cast on");
    const res = await request(feed.port, "/api/airplay/offer", { method: "POST", body: { offer: "v=0\r\ns=offer\r\n" } });
    assert.equal(res.status, 200);
    assert.equal(g.seen.at(-1).url, "/api/webrtc?src=cast");

    clearInterval(growing); // the cast stops; the relay stays connected
    g.streams = PUBLISHING; // and the phone goes back to mirroring, which wins at once
    await until(async () => (await airplay(feed))?.src === "airplay", "mirroring wins");
    await sleep(POLL_MS * 6);
    g.streams = IDLE;
    await until(async () => (await airplayOn(feed)) === false, "all off");
    assert.deepEqual(logs.filter((l) => l.startsWith("airplay:")), [
      "airplay: a cast is playing", "airplay: cast ended", "airplay: a phone is mirroring", "airplay: mirroring ended",
    ]);
  } finally {
    await feed.close();
    await g.close();
  }
});

test("a new publisher of the same picture is told to the page, so it asks again", async () => {
  const g = await fakeGo2rtc();
  const feed = await startFeed({ env: { DOOR_DECODER_URL: g.url }, port: 0, webRoot, log: () => {}, airplayPollMs: POLL_MS });
  try {
    g.streams = PUBLISHING;
    await until(async () => (await airplay(feed))?.publisher === 3, "first publisher");
    g.streams = { producers: [{ ...PUBLISHING.producers[0], id: 9 }], consumers: null }; // UxPlay took over from another sender
    await until(async () => (await airplay(feed))?.publisher === 9, "new publisher");
    assert.equal((await airplay(feed)).src, "airplay");
  } finally {
    await feed.close();
    await g.close();
  }
});
