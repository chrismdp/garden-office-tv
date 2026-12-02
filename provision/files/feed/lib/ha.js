// A Home Assistant WebSocket client that keeps itself connected.
// It reports connection changes, the raw subscribe_entities events ("entities") and the
// state changes in them ("entity") for the watched entities, and lets the
// server send commands (WebRTC signalling) and subscriptions on the same socket.
//
// The token is only ever placed in the auth message. Nothing here logs message bodies.

import { EventEmitter } from "node:events";
import { entityChanges } from "./ha-events.js";

const PING_EVERY_MS = 20_000;
const PONG_WITHIN_MS = 10_000;

export function createHaClient({ url, token, entities, log }) {
  const emitter = new EventEmitter();
  const wsUrl = url.replace(/^http/, "ws").replace(/\/+$/, "") + "/api/websocket";
  let ws = null;
  let nextId = 1;
  let connected = false;
  let stopped = false;
  let rejected = false;
  let backoff = 1000;
  let pingTimer = null;
  let pongTimer = null;
  const pending = new Map(); // id -> {resolve, reject}
  const subscriptions = new Map(); // id -> handler(event)

  const setConnected = (value, reason) => {
    if (connected === value) return;
    connected = value;
    emitter.emit("connection", { connected, reason: reason ?? null });
  };

  const send = (msg) => ws.send(JSON.stringify(msg));

  function command(msg) {
    if (!connected) return Promise.reject(new Error("Home Assistant is not connected"));
    const id = nextId++;
    return new Promise((resolve, reject) => {
      pending.set(id, { resolve, reject });
      send({ ...msg, id });
    });
  }

  // Subscribe-style command: returns {id, done} where done resolves on the result message.
  function subscribe(msg, onEvent) {
    if (!connected) return { id: null, done: Promise.reject(new Error("Home Assistant is not connected")) };
    const id = nextId++;
    subscriptions.set(id, onEvent);
    const done = new Promise((resolve, reject) => pending.set(id, { resolve, reject }));
    send({ ...msg, id });
    return { id, done };
  }

  function unsubscribe(id) {
    if (!subscriptions.delete(id) || !connected) return;
    command({ type: "unsubscribe_events", subscription: id }).catch(() => {});
  }

  function cleanup(reason) {
    clearInterval(pingTimer);
    clearTimeout(pongTimer);
    for (const { reject } of pending.values()) reject(new Error("Home Assistant connection closed"));
    pending.clear();
    for (const handler of subscriptions.values()) handler({ type: "closed" });
    subscriptions.clear();
    setConnected(false, reason);
  }

  function schedule() {
    if (stopped || rejected) return;
    const wait = backoff;
    backoff = Math.min(backoff * 2, 30_000);
    setTimeout(connect, wait);
  }

  function connect() {
    if (stopped) return;
    let socket;
    try {
      socket = new WebSocket(wsUrl);
    } catch (err) {
      log(`home assistant: cannot open socket (${err.message})`);
      schedule();
      return;
    }
    ws = socket;
    let closedOnce = false;
    const onGone = (reason) => {
      if (closedOnce) return;
      closedOnce = true;
      if (ws === socket) ws = null;
      cleanup(reason);
      schedule();
    };

    socket.addEventListener("message", (ev) => {
      let msg;
      try { msg = JSON.parse(ev.data); } catch { return; }
      switch (msg.type) {
        case "auth_required":
          socket.send(JSON.stringify({ type: "auth", access_token: token }));
          return;
        case "auth_ok": {
          backoff = 1000;
          log(`home assistant: connected (version ${msg.ha_version})`);
          setConnected(true);
          pingTimer = setInterval(() => {
            command({ type: "ping" }).then(() => clearTimeout(pongTimer), () => {});
            clearTimeout(pongTimer);
            pongTimer = setTimeout(() => {
              log("home assistant: no pong, reconnecting");
              socket.close();
              onGone("no answer");
            }, PONG_WITHIN_MS);
          }, PING_EVERY_MS);
          const sub = subscribe({ type: "subscribe_entities", entity_ids: entities }, (event) => {
            if (event.type === "closed") return;
            emitter.emit("entities", event);
            for (const change of entityChanges(event)) emitter.emit("entity", change);
          });
          sub.done.catch((err) => log(`home assistant: subscribe failed (${err.message})`));
          return;
        }
        case "auth_invalid":
          // Do not retry a rejected token: repeated failed logins can get this box banned.
          rejected = true;
          log("home assistant: token rejected; not retrying until the service restarts");
          socket.close();
          onGone("token rejected");
          return;
        case "result": {
          const p = pending.get(msg.id);
          if (!p) return;
          pending.delete(msg.id);
          if (msg.success) p.resolve(msg.result);
          else {
            subscriptions.delete(msg.id);
            p.reject(new Error(msg.error?.message ?? "Home Assistant command failed"));
          }
          return;
        }
        case "pong": {
          const p = pending.get(msg.id);
          if (p) { pending.delete(msg.id); p.resolve(); }
          return;
        }
        case "event": {
          const handler = subscriptions.get(msg.id);
          if (handler) handler(msg.event);
          return;
        }
        default:
      }
    });
    socket.addEventListener("close", () => onGone("disconnected"));
    socket.addEventListener("error", () => onGone("unreachable"));
  }

  return {
    on: (...args) => emitter.on(...args),
    start() { connect(); },
    stop() { stopped = true; ws?.close(); },
    get connected() { return connected; },
    get rejected() { return rejected; },
    command,
    subscribe,
    unsubscribe,
  };
}
