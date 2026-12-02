// systemd stops the feed with SIGTERM: it must close its servers and its Home Assistant
// socket and exit promptly, even with the page's event stream open.
import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));

test("SIGTERM with a page connected and a request in flight stops the feed within two seconds", async () => {
  const port = 41_000 + Math.floor(Math.random() * 2000);
  const child = spawn(process.execPath, [path.resolve(here, "../server.js")], {
    env: { FEED_PORT: String(port), FEED_WEB_ROOT: path.resolve(here, "../../web"), HA_URL: "http://127.0.0.1:9", HA_TOKEN: "x" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let out = "";
  child.stdout.on("data", (d) => { out += d; });
  const exited = new Promise((resolve) => child.on("exit", (code, signal) => resolve({ code, signal })));
  for (let i = 0; i < 50 && !out.includes("listening"); i++) await new Promise((r) => setTimeout(r, 50));
  assert.ok(out.includes("listening"), "the feed started");
  // Hold the event stream open, as the page does.
  await new Promise((resolve) => {
    const req = http.get({ host: "127.0.0.1", port, path: "/events?client=t", headers: { Host: `127.0.0.1:${port}` } }, (res) => res.once("data", resolve));
    req.on("error", () => {});
  });
  // And a request still in flight (as a camera stream is): a body that never finishes.
  const slow = http.request({ host: "127.0.0.1", port, path: "/test/home", method: "POST", headers: { Host: `127.0.0.1:${port}`, "Content-Length": "100" } });
  slow.on("error", () => {});
  slow.write("{");
  await new Promise((r) => setTimeout(r, 100));
  const t0 = Date.now();
  child.kill("SIGTERM");
  const result = await Promise.race([exited, new Promise((r) => setTimeout(() => r("timeout"), 2000))]);
  if (result === "timeout") child.kill("SIGKILL");
  assert.notEqual(result, "timeout", "still running two seconds after SIGTERM");
  assert.equal(result.code, 0);
  assert.ok(Date.now() - t0 < 2000);
});
