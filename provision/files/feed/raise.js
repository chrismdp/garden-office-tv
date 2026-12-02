// Keeps the kiosk (Chromium) on top while the doorbell takeover is on, even when AirPlay
// mirroring (UxPlay's window) is showing, and gives the screen back to the mirror after.
// Runs as the kiosk user beside cage. `node raise.js --list` prints the toplevels.

import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { connectToplevels } from "./lib/wayland.js";

const FEED = process.env.FEED_URL ?? "http://127.0.0.1:4180";
const runtime = process.env.XDG_RUNTIME_DIR;
const log = (line) => console.log(line);

async function findSocket() {
  if (process.env.WAYLAND_DISPLAY) return path.join(runtime, process.env.WAYLAND_DISPLAY);
  for (let i = 0; i < 120; i++) {
    for (const name of fs.readdirSync(runtime).sort()) {
      if (/^wayland-\d+$/.test(name)) return path.join(runtime, name);
    }
    await new Promise((r) => setTimeout(r, 1000));
  }
  throw new Error(`no Wayland socket in ${runtime} after 120 seconds`);
}

const isKiosk = (t) => /chromium/i.test(t.appId);

const wl = connectToplevels(await findSocket());
wl.on("error", (err) => { log(`raise: ${err.message}`); process.exit(1); });
wl.on("close", () => { log("raise: compositor went away"); process.exit(1); });
await wl.ready();

if (process.argv.includes("--list")) {
  for (const t of wl.list()) log(`${t.activated ? "*" : " "} ${t.id} app_id=${JSON.stringify(t.appId)} title=${JSON.stringify(t.title)}`);
  wl.close();
  process.exit(0);
}

let takeover = false;

function apply(reason) {
  const all = wl.list();
  const kiosk = all.find(isKiosk);
  const others = all.filter((t) => !isKiosk(t));
  if (takeover) {
    if (kiosk && others.some((t) => t.activated)) {
      wl.activate(kiosk);
      log(`raise: kiosk raised over ${others.length} other window(s) (${reason})`);
    }
  } else if (reason === "takeover ended" && others.length > 0) {
    const newest = others[others.length - 1];
    wl.activate(newest);
    log(`raise: screen given back to app_id=${JSON.stringify(newest.appId)}`);
  }
}

wl.on("change", () => { if (takeover) apply("window change"); });

function listen() {
  const req = http.get(`${FEED}/events`, (res) => {
    let buf = "";
    res.setEncoding("utf8");
    res.on("data", (chunk) => {
      buf += chunk;
      let idx;
      while ((idx = buf.indexOf("\n\n")) >= 0) {
        const block = buf.slice(0, idx);
        buf = buf.slice(idx + 2);
        if (!block.startsWith("event: state")) continue;
        const line = block.split("\n").find((l) => l.startsWith("data: "));
        if (!line) continue;
        const active = Boolean(JSON.parse(line.slice(6)).takeover?.active);
        if (active !== takeover) {
          takeover = active;
          apply(active ? "takeover started" : "takeover ended");
        }
      }
    });
    res.on("end", retry);
    res.on("error", retry);
  });
  req.on("error", retry);
}

let retrying = false;
function retry() {
  if (retrying) return;
  retrying = true;
  setTimeout(() => { retrying = false; listen(); }, 2000);
}

log("raise: watching the takeover");
listen();
