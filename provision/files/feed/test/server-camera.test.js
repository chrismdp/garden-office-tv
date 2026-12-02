// The page's camera note on the feed: a note from the page goes in the feed's log as one
// bounded line.
import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { startFeed } from "../server.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const webRoot = path.resolve(here, "../../web");

function post(port, pathname, body) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { host: "127.0.0.1", port, path: pathname, method: "POST", headers: { Host: `127.0.0.1:${port}`, "Content-Type": "application/json" } },
      (res) => {
        let data = "";
        res.on("data", (chunk) => { data += chunk; });
        res.on("end", () => resolve({ status: res.statusCode, body: data ? JSON.parse(data) : null }));
      },
    );
    req.on("error", reject);
    req.write(JSON.stringify(body));
    req.end();
  });
}

test("a camera note from the page goes in the feed's log, one line", async () => {
  const logs = [];
  const feed = await startFeed({ env: {}, port: 0, webRoot, log: (line) => logs.push(line) });
  try {
    assert.equal((await post(feed.port, "/api/camera/log", { line: "webrtc failed (codecs not matched)\nstaying on MJPEG" })).status, 200);
    assert.ok(logs.includes("camera: webrtc failed (codecs not matched) staying on MJPEG"), logs.join("\n"));
    const before = logs.length;
    assert.equal((await post(feed.port, "/api/camera/log", { line: 42 })).status, 400);
    assert.equal((await post(feed.port, "/api/camera/log", {})).status, 400);
    assert.equal(logs.length, before, "nothing logged for a bad note");
  } finally {
    await feed.close();
  }
});
