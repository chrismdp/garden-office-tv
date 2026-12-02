// A tiny Wayland client: just enough of the wire protocol to list toplevels through
// wlr-foreign-toplevel-management and ask the compositor (cage) to activate one.
// cage 0.3.1 raises a toplevel to the top of the stack when it is activated this way.

import net from "node:net";
import { EventEmitter } from "node:events";

// Event signatures per interface: u uint, i int, s string, o object, n new_id, a array.
const EVENTS = {
  wl_display: ["ous", "u"],
  wl_registry: ["usu", "u"],
  wl_callback: ["u"],
  wl_seat: ["u", "s"],
  zwlr_foreign_toplevel_manager_v1: ["n", ""],
  zwlr_foreign_toplevel_handle_v1: ["s", "s", "o", "o", "a", "", "", "o"],
};
const HANDLE_EVENTS = ["title", "app_id", "output_enter", "output_leave", "state", "done", "closed", "parent"];
const ACTIVATED = 2;

function encode(objectId, opcode, args) {
  const parts = [];
  for (const [type, value] of args) {
    if (type === "s") {
      const str = Buffer.from(value + "\0", "utf8");
      const len = Buffer.alloc(4);
      len.writeUInt32LE(str.length);
      parts.push(len, str, Buffer.alloc((4 - (str.length % 4)) % 4));
    } else {
      const b = Buffer.alloc(4);
      b.writeUInt32LE(value >>> 0);
      parts.push(b);
    }
  }
  const body = Buffer.concat(parts);
  const head = Buffer.alloc(8);
  head.writeUInt32LE(objectId);
  head.writeUInt32LE(((8 + body.length) << 16) | opcode, 4);
  return Buffer.concat([head, body]);
}

function decode(sig, buf) {
  const out = [];
  let off = 0;
  for (const type of sig) {
    if (type === "s" || type === "a") {
      const len = buf.readUInt32LE(off);
      off += 4;
      const data = buf.subarray(off, off + len);
      out.push(type === "s" ? data.subarray(0, Math.max(0, len - 1)).toString("utf8") : data);
      off += len + ((4 - (len % 4)) % 4);
    } else {
      out.push(type === "i" ? buf.readInt32LE(off) : buf.readUInt32LE(off));
      off += 4;
    }
  }
  return out;
}

export function connectToplevels(socketPath) {
  const emitter = new EventEmitter();
  const sock = net.createConnection({ path: socketPath });
  const ifaces = new Map([[1, "wl_display"]]);
  const toplevels = new Map(); // id -> {id, appId, title, activated, seq, pending}
  let nextId = 2;
  let seq = 0;
  let seatId = null;
  let managerId = null;
  const syncs = new Map();

  const send = (id, op, args = []) => sock.write(encode(id, op, args));
  const newId = (iface) => { const id = nextId++; ifaces.set(id, iface); return id; };

  const registryId = newId("wl_registry");
  send(1, 1, [["n", registryId]]); // wl_display.get_registry

  function roundtrip() {
    const id = newId("wl_callback");
    send(1, 0, [["n", id]]); // wl_display.sync
    return new Promise((resolve) => syncs.set(id, resolve));
  }

  function onEvent(id, opcode, payload) {
    const iface = ifaces.get(id);
    if (!iface) return;
    const sig = EVENTS[iface]?.[opcode];
    if (sig === undefined) return;
    const args = decode(sig, payload);
    if (iface === "wl_display") {
      if (opcode === 0) emitter.emit("error", new Error(`wayland error on object ${args[0]}: ${args[2]}`));
      else ifaces.delete(args[0]);
    } else if (iface === "wl_registry" && opcode === 0) {
      const [name, interfaceName, version] = args;
      if (interfaceName === "wl_seat" && seatId == null) {
        seatId = newId("wl_seat");
        send(registryId, 0, [["u", name], ["s", "wl_seat"], ["u", 1], ["n", seatId]]);
      } else if (interfaceName === "zwlr_foreign_toplevel_manager_v1" && managerId == null) {
        managerId = newId("zwlr_foreign_toplevel_manager_v1");
        send(registryId, 0, [["u", name], ["s", interfaceName], ["u", Math.min(version, 3)], ["n", managerId]]);
      }
    } else if (iface === "wl_callback") {
      syncs.get(id)?.(args[0]);
      syncs.delete(id);
    } else if (iface === "zwlr_foreign_toplevel_manager_v1" && opcode === 0) {
      ifaces.set(args[0], "zwlr_foreign_toplevel_handle_v1");
      toplevels.set(args[0], { id: args[0], appId: "", title: "", activated: false, seq: seq++, mapped: false });
    } else if (iface === "zwlr_foreign_toplevel_handle_v1") {
      const t = toplevels.get(id);
      if (!t) return;
      const ev = HANDLE_EVENTS[opcode];
      if (ev === "title") t.title = args[0];
      else if (ev === "app_id") t.appId = args[0];
      else if (ev === "state") {
        const states = [];
        for (let i = 0; i + 4 <= args[0].length; i += 4) states.push(args[0].readUInt32LE(i));
        t.activated = states.includes(ACTIVATED);
      } else if (ev === "done") {
        t.mapped = true;
        emitter.emit("change");
      } else if (ev === "closed") {
        toplevels.delete(id);
        send(id, 7); // zwlr_foreign_toplevel_handle_v1.destroy
        emitter.emit("change");
      }
    }
  }

  let buffered = Buffer.alloc(0);
  sock.on("data", (chunk) => {
    buffered = Buffer.concat([buffered, chunk]);
    while (buffered.length >= 8) {
      const id = buffered.readUInt32LE(0);
      const word = buffered.readUInt32LE(4);
      const size = word >>> 16;
      if (size < 8 || buffered.length < size) break;
      onEvent(id, word & 0xffff, buffered.subarray(8, size));
      buffered = buffered.subarray(size);
    }
  });
  sock.on("error", (err) => emitter.emit("error", err));
  sock.on("close", () => emitter.emit("close"));

  return {
    on: (...a) => emitter.on(...a),
    async ready() {
      await new Promise((resolve, reject) => { sock.once("connect", resolve); sock.once("error", reject); });
      await roundtrip(); // globals bound
      await roundtrip(); // initial toplevels announced
      if (managerId == null) throw new Error("compositor has no wlr-foreign-toplevel-management");
      if (seatId == null) throw new Error("compositor has no seat");
    },
    list: () => [...toplevels.values()].filter((t) => t.mapped).sort((a, b) => a.seq - b.seq),
    activate(t) { send(t.id, 4, [["o", seatId]]); }, // zwlr_foreign_toplevel_handle_v1.activate
    close() { sock.end(); },
  };
}
