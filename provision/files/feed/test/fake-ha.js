// A stand-in for Home Assistant's WebSocket API, enough for the feed: it authenticates,
// accepts subscribe_entities, the weather call and pings, and hands every other command to
// onCommand(msg, reply), where reply(obj) sends obj with the command's id. It records every
// message it gets in `seen`. push(event) sends a subscribe_entities event to every
// subscriber; onHttp(req, res) answers its plain HTTP requests (404 by default). A tiny WebSocket server (RFC 6455 text frames) so the tests need
// no dependencies.
import http from "node:http";
import crypto from "node:crypto";

const GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";

function frame(text, opcode = 1) {
  const payload = Buffer.from(text);
  const n = payload.length;
  const first = 0x80 | opcode;
  const head = n < 126 ? Buffer.from([first, n])
    : n < 65536 ? Buffer.from([first, 126, n >> 8, n & 255])
      : Buffer.concat([Buffer.from([first, 127]), (() => { const b = Buffer.alloc(8); b.writeBigUInt64BE(BigInt(n)); return b; })()]);
  return Buffer.concat([head, payload]);
}

// Read whole client frames (always masked) from buf; returns [messages, rest].
function readFrames(buf) {
  const out = [];
  for (;;) {
    if (buf.length < 2) break;
    const opcode = buf[0] & 15;
    let len = buf[1] & 127;
    let at = 2;
    if (len === 126) { if (buf.length < 4) break; len = buf.readUInt16BE(2); at = 4; }
    else if (len === 127) { if (buf.length < 10) break; len = Number(buf.readBigUInt64BE(2)); at = 10; }
    if (buf.length < at + 4 + len) break;
    const mask = buf.subarray(at, at + 4);
    const data = Buffer.from(buf.subarray(at + 4, at + 4 + len));
    for (let i = 0; i < data.length; i++) data[i] ^= mask[i % 4];
    out.push({ opcode, data });
    buf = buf.subarray(at + 4 + len);
  }
  return [out, buf];
}

export async function startFakeHa({ onCommand = () => {}, onHttp = null } = {}) {
  const seen = [];
  const sockets = new Set();
  const subscribers = new Set(); // {send, id} for subscribe_entities
  const server = http.createServer((req, res) => {
    if (onHttp) return onHttp(req, res);
    res.writeHead(404);
    res.end();
  });
  server.on("upgrade", (req, socket) => {
    const accept = crypto.createHash("sha1").update(req.headers["sec-websocket-key"] + GUID).digest("base64");
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
    sockets.add(socket);
    const send = (obj) => { if (!socket.destroyed) socket.write(frame(JSON.stringify(obj))); };
    let rest = Buffer.alloc(0);
    socket.on("data", (chunk) => {
      let frames;
      [frames, rest] = readFrames(Buffer.concat([rest, chunk]));
      for (const f of frames) {
        if (f.opcode === 8) { socket.end(frame("", 8)); return; } // answer the close, then hang up
        if (f.opcode !== 1) continue;
        const msg = JSON.parse(f.data.toString("utf8"));
        seen.push(msg);
        const reply = (obj) => send({ id: msg.id, ...obj });
        if (msg.type === "auth") send({ type: "auth_ok", ha_version: "test" });
        else if (msg.type === "subscribe_entities") {
          subscribers.add({ send, id: msg.id });
          reply({ type: "result", success: true, result: null });
        }
        else if (msg.type === "ping") reply({ type: "pong" });
        else if (msg.type === "call_service") reply({ type: "result", success: true, result: { response: {} } });
        else if (msg.type === "unsubscribe_events") reply({ type: "result", success: true, result: null });
        else onCommand(msg, reply);
      }
    });
    socket.on("close", () => sockets.delete(socket));
    socket.on("error", () => {});
    send({ type: "auth_required", ha_version: "test" });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    seen,
    push(event) {
      for (const s of subscribers) s.send({ id: s.id, type: "event", event });
    },
    close() {
      for (const s of sockets) s.destroy();
      return new Promise((resolve) => server.close(resolve));
    },
  };
}
