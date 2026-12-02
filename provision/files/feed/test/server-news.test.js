// Major news on the feed: the BBC News homepage read every 5 minutes when NEWS_URL is set, the
// card while a story fills the billboard (for its first three hours, counted from when the
// feed first saw it, kept in news.json across a restart), the last good read kept through a
// failure (logged once, stale after 15 minutes), and no reads at all without NEWS_URL.
import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { startFeed } from "../server.js";
import { bbcPage, billboard, startFakeBbc } from "./fake-bbc.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const webRoot = path.resolve(here, "../../web");
const M = 60_000;
const T0 = Date.parse("2026-12-02T14:00:00Z");

function state(port) {
  return new Promise((resolve, reject) => {
    http.get({ host: "127.0.0.1", port, path: "/api/state", headers: { Host: `127.0.0.1:${port}` } }, (res) => {
      let data = "";
      res.on("data", (c) => { data += c; });
      res.on("end", () => resolve(JSON.parse(data)));
    }).on("error", reject);
  });
}

const storm = billboard({ headline: "Sample storm closes every airport", url: "/news/live/abc", live: true });
const newsCards = (s) => s.exceptions.filter((e) => e.id === "news");

test("a story in the billboard raises the major news card; an empty one raises none", async () => {
  let page = { body: bbcPage(storm) };
  const bbc = await startFakeBbc(() => page);
  let t = T0;
  const logs = [];
  const feed = await startFeed({ env: { NEWS_URL: bbc.url }, port: 0, webRoot, log: (l) => logs.push(l), now: () => t });
  try {
    assert.deepEqual(newsCards(await state(feed.port)), [
      { id: "news", rank: 10, text: "Major news · Sample storm closes every airport", why: "Leading BBC News since 14:00", urgent: false },
    ]);
    page = { body: bbcPage(billboard(null)) };
    t = T0 + 5 * M;
    await feed.poll();
    assert.deepEqual(newsCards(await state(feed.port)), []);
    assert.ok(logs.some((l) => l.includes("bbc news") && l.includes("Sample storm")), "the story is logged");
  } finally {
    await feed.close();
    await bbc.close();
  }
});

test("the page is read every 5 minutes, failures included, and the card goes after three hours", async () => {
  let page = { body: bbcPage(storm) };
  const bbc = await startFakeBbc(() => page);
  let t = T0;
  const feed = await startFeed({ env: { NEWS_URL: bbc.url }, port: 0, webRoot, log: () => {}, now: () => t });
  try {
    for (let i = 1; i < 5; i++) { t = T0 + i * M; await feed.poll(); }
    assert.equal(bbc.requests, 1, "not again within the 5 minutes");
    page = { status: 503, body: "busy" };
    t = T0 + 5 * M;
    await feed.poll();
    t = T0 + 6 * M;
    await feed.poll();
    assert.equal(bbc.requests, 2, "a failed read is not tried again the next minute");
    assert.equal(newsCards(await state(feed.port)).length, 1, "the last good read stays up");
    page = { body: bbcPage(storm) };
    t = T0 + 3 * 60 * M;
    await feed.poll();
    assert.deepEqual(newsCards(await state(feed.port)), [], "three hours after it first led");
  } finally {
    await feed.close();
    await bbc.close();
  }
});

test("a failing page goes stale after 15 minutes and takes the card with it, logged once", async () => {
  let page = { body: bbcPage(storm) };
  const bbc = await startFakeBbc(() => page);
  let t = T0;
  const logs = [];
  const feed = await startFeed({ env: { NEWS_URL: bbc.url }, port: 0, webRoot, log: (l) => logs.push(l), now: () => t });
  try {
    page = { body: "<html>no data</html>" };
    for (let i = 1; i <= 16; i++) { t = T0 + i * M; await feed.poll(); }
    assert.deepEqual(newsCards(await state(feed.port)), []);
    assert.equal(logs.filter((l) => l.includes("BBC News page has no page data")).length, 1);
  } finally {
    await feed.close();
    await bbc.close();
  }
});

test("when a story first led survives a restart", async () => {
  const bbc = await startFakeBbc(() => ({ body: bbcPage(storm) }));
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "news-"));
  try {
    const first = await startFeed({ env: { NEWS_URL: bbc.url }, port: 0, webRoot, stateDir, log: () => {}, now: () => T0 });
    await first.close();
    const t = T0 + 3 * 60 * M;
    const second = await startFeed({ env: { NEWS_URL: bbc.url }, port: 0, webRoot, stateDir, log: () => {}, now: () => t });
    try {
      assert.deepEqual(newsCards(await state(second.port)), [], "still three hours from 14:00, not from the restart");
    } finally {
      await second.close();
    }
  } finally {
    await bbc.close();
    fs.rmSync(stateDir, { recursive: true, force: true });
  }
});

test("without NEWS_URL the page is never read", async () => {
  const bbc = await startFakeBbc(() => ({ body: bbcPage(storm) }));
  const feed = await startFeed({ env: {}, port: 0, webRoot, log: () => {}, now: () => T0 });
  try {
    assert.deepEqual(newsCards(await state(feed.port)), []);
    assert.equal(bbc.requests, 0);
  } finally {
    await feed.close();
    await bbc.close();
  }
});
