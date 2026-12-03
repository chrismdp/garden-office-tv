// The feed holds the tokens; nothing the page can fetch, and nothing it logs, may contain them.
import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { startFeed } from "../server.js";
import { startFakeGithub, LIVE_COUNTS } from "./fake-github.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const webRoot = path.resolve(here, "../../web");
const HA_SECRET = "ha-sentinel-0f9e8d7c6b5a";
const SID_SECRET = "sid-sentinel-1a2b3c4d5e6f";
const GITHUB_SECRET = "github_pat_sentinel_9z8y7x6w5v";

function fakeSeeItDone() {
  const seen = [];
  const server = http.createServer((req, res) => {
    seen.push(req.headers.authorization);
    if (req.headers.authorization !== `Bearer ${SID_SECRET}`) { res.writeHead(401); res.end(); return; }
    const body = {
      "/api/projects": { projects: [{ id: "p1", name: "Shed", archivedAt: null, queued: true, workAsked: null }] },
      "/api/decisions": { decisions: [{ id: "d1", question: "Q", projectId: "p1", snoozedUntil: null }] },
      "/api/tasks": { tasks: [{ id: "t1", projectId: "p1", doneAt: new Date().toISOString() }] },
    }[req.url.split("?")[0]];
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify(body));
  });
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve({ server, seen })));
}

function get(port, pathname, { method = "GET", host, body, firstChunkOnly = false } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { host: "127.0.0.1", port, path: pathname, method, headers: { Host: host ?? `127.0.0.1:${port}`, "Content-Type": "application/json" } },
      (res) => {
        let data = "";
        res.on("data", (chunk) => {
          data += chunk;
          if (firstChunkOnly) { req.destroy(); resolve({ status: res.statusCode, body: data }); }
        });
        res.on("end", () => resolve({ status: res.statusCode, body: data }));
      },
    );
    req.on("error", (err) => (firstChunkOnly ? null : reject(err)));
    if (body) req.write(JSON.stringify(body));
    req.end();
  });
}

test("no token appears in anything the page can fetch or in the logs", async () => {
  const sid = await fakeSeeItDone();
  const gh = await startFakeGithub({ counts: LIVE_COUNTS });
  const logs = [];
  let t = Date.now();
  const feed = await startFeed({
    now: () => t,
    env: {
      HA_URL: "http://127.0.0.1:9", // nothing listens: Home Assistant stays offline
      HA_TOKEN: HA_SECRET,
      SID_URL: `http://127.0.0.1:${sid.server.address().port}`,
      SID_TOKEN: SID_SECRET,
      GITHUB_TOKEN: GITHUB_SECRET,
      GITHUB_API_URL: gh.url,
    },
    port: 0,
    webRoot,
    log: (line) => logs.push(line),
  });
  try {
    const paths = ["/", "/healthz", "/api/state", "/camera.mjpeg", "/nope", "/../server.js"];
    for (const f of fs.readdirSync(webRoot)) paths.push(`/${f}`);
    const responses = [];
    for (const p of paths) responses.push(await get(feed.port, p));
    responses.push(await get(feed.port, "/events?client=x", { firstChunkOnly: true }));
    responses.push(await get(feed.port, "/test/door", { method: "POST", body: { event: "ring" } }));
    responses.push(await get(feed.port, "/test/home", { method: "POST", body: { sky: "night" } }));
    responses.push(await get(feed.port, "/api/door/offer", { method: "POST", body: { offer: "v=0" } }));
    responses.push(await get(feed.port, "/api/door/whep", { method: "POST", body: "v=0" }));

    for (const r of responses) {
      assert.ok(!r.body.includes(HA_SECRET), "HA token in a response");
      assert.ok(!r.body.includes(SID_SECRET), "See It Done token in a response");
      assert.ok(!r.body.includes(GITHUB_SECRET), "GitHub token in a response");
    }
    // A failing GitHub poll logs its failure: that line names no token either.
    gh.failWith = 401;
    t += 5 * 60_000; // the next GitHub read
    await feed.poll();
    const all = logs.join("\n");
    assert.ok(all.includes("github: "), "the GitHub failure was logged");
    assert.ok(!all.includes(HA_SECRET) && !all.includes(SID_SECRET) && !all.includes(GITHUB_SECRET), "token in the logs");

    // The live data really came through with the token.
    assert.ok(sid.seen.every((a) => a === `Bearer ${SID_SECRET}`));
    const state = JSON.parse(responses[2].body);
    assert.equal(state.world.source, "live");
    assert.ok(state.exceptions.some((e) => e.id === "decision-d1" && e.text === "Q"), "the decision came through");
    assert.equal(state.ha.connected, false);
    assert.ok(gh.requests.every((r) => r.headers.authorization === `Bearer ${GITHUB_SECRET}`));
    assert.equal(state.factory.source, "live");
    assert.equal(state.factory.queues.refining, 5);
    assert.equal(state.factory.flow.ready, true, "the flow's searches carried the token too");
    assert.ok(gh.requests.some((r) => r.params.q?.includes("is:merged")));
  } finally {
    await feed.close();
    sid.server.close();
    await gh.close();
  }
});

test("requests with another Host name are refused", async () => {
  const feed = await startFeed({ env: {}, port: 0, webRoot, log: () => {} });
  try {
    assert.equal((await get(feed.port, "/api/state", { host: "evil.example:80" })).status, 421);
    assert.equal((await get(feed.port, "/api/state", { host: `localhost:${feed.port}` })).status, 200);
  } finally {
    await feed.close();
  }
});

test("with no token files the feed serves sample data and reports home offline", async () => {
  const logs = [];
  const feed = await startFeed({ env: {}, port: 0, webRoot, log: (l) => logs.push(l) });
  try {
    const state = JSON.parse((await get(feed.port, "/api/state")).body);
    assert.equal(state.world.source, "sample");
    assert.equal(state.world.projects.length, 8);
    assert.deepEqual(state.ha, { connected: false, reason: "no token" });
    const hook = JSON.parse((await get(feed.port, "/test/door", { method: "POST", body: { event: "person-on" } })).body);
    assert.deepEqual(hook, { active: true, reason: "person" });
  } finally {
    await feed.close();
  }
});
