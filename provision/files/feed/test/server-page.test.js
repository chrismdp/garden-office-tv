// The page's own files: the bundled typeface is served from the feed, so the page makes no
// request anywhere else.
import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { startFeed } from "../server.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const webRoot = path.resolve(here, "../../web");

function get(port, pathname) {
  return new Promise((resolve, reject) => {
    http.get({ host: "127.0.0.1", port, path: pathname, headers: { Host: `127.0.0.1:${port}` } }, (res) => {
      const chunks = [];
      res.on("data", (c) => chunks.push(c));
      res.on("end", () => resolve({ status: res.statusCode, type: res.headers["content-type"], body: Buffer.concat(chunks) }));
    }).on("error", reject);
  });
}

test("the feed serves the bundled typeface as a font", async () => {
  const feed = await startFeed({ env: {}, port: 0, webRoot, log: () => {} });
  try {
    const r = await get(feed.port, "/inter-var.woff2");
    assert.equal(r.status, 200);
    assert.equal(r.type, "font/woff2");
    assert.ok(r.body.equals(fs.readFileSync(path.join(webRoot, "inter-var.woff2"))));
  } finally {
    await feed.close();
  }
});

test("the page and its scripts load nothing from another host", () => {
  for (const name of fs.readdirSync(webRoot).filter((n) => /\.(html|js)$/.test(n))) {
    const text = fs.readFileSync(path.join(webRoot, name), "utf8");
    const remote = text.match(/(?:src|href)\s*=\s*["']https?:|url\(\s*["']?https?:|fetch\(\s*["']https?:|@import/g);
    assert.equal(remote, null, `${name} reaches another host`);
  }
});
