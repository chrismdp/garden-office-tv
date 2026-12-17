// The phone's view of the screen: the same page and the same state, on its own port, for
// Chris's own devices over Tailscale only.
//
// The phone listener answers only callers whose address is on the tailnet (Tailscale's
// 100.64.0.0/10 and fd7a:115c:a1e0::/48), only to Host names a tailnet device would use (the
// machine's MagicDNS name, short or under .ts.net, or a tailnet address), and only to reads: the
// page, its files and the state. It never hands out a camera, a photo, the parcel's still or
// what is playing, and it takes no writes, so the screen's heartbeat, the test hooks and the
// voice assistant's controls stay on 127.0.0.1.

export const PHONE_PORT = 4182;

function ipv4Tailnet(addr) {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(addr);
  if (!m) return false;
  const octets = m.slice(1).map(Number);
  if (octets.some((n) => n > 255)) return false;
  return octets[0] === 100 && octets[1] >= 64 && octets[1] <= 127;
}

function ipv6Tailnet(addr) {
  return /^fd7a:115c:a1e0(:|$)/i.test(addr);
}

// A peer's address as Node gives it (IPv4 on a dual-stack socket comes as ::ffff:a.b.c.d).
export function tailnetAddress(addr) {
  if (typeof addr !== "string") return false;
  const v4 = addr.replace(/^::ffff:/i, "");
  return ipv4Tailnet(v4) || ipv6Tailnet(addr);
}

// The Host header a tailnet device sends for this port. A name another site could point at
// this machine (DNS rebinding) has a dot and does not end in .ts.net, so it is refused.
export function phoneHost(host, port) {
  if (typeof host !== "string") return false;
  const suffix = `:${port}`;
  if (!host.endsWith(suffix)) return false;
  const name = host.slice(0, -suffix.length).toLowerCase();
  const bracketed = /^\[(.+)\]$/.exec(name);
  if (bracketed) return ipv6Tailnet(bracketed[1]);
  if (/^\d+\.\d+\.\d+\.\d+$/.test(name)) return ipv4Tailnet(name);
  if (/^[a-z0-9]([a-z0-9-]*[a-z0-9])?$/.test(name)) return true; // MagicDNS's short name
  return /^([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+ts\.net$/.test(name);
}

// The screen's state as the phone gets it: no photos, no camera, no door, no picture from a
// phone and nothing about what is playing. `phone: true` tells the page not to ask for them.
export function phoneSnapshot(snap) {
  return {
    ...snap,
    phone: true,
    photos: [],
    spotify: null,
    voice: null,
    airplay: { on: false, src: null, publisher: null },
    takeover: { ...snap.takeover, active: false },
    camera: { ready: false, stillFresh: false, liveFresh: false },
    exceptions: (snap.exceptions ?? []).map(({ image, ...e }) => e),
    display: snap.display?.kind === "image" ? null : snap.display,
  };
}
