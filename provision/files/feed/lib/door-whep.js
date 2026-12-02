// The door decoder's link to Home Assistant. go2rtc on chris-mini asks for the front-door
// camera over WHEP: it posts a WebRTC offer and expects the whole answer, candidates and all,
// in the response. The feed passes the offer to Home Assistant's camera/webrtc/offer (whose
// own go2rtc answers with the camera's H.265, which chris-mini's go2rtc can receive and
// Chromium cannot), and builds that answer from the events Home Assistant sends back.
//
// Each offer lists one video codec only: Home Assistant's answer echoes every codec it was
// offered, and go2rtc takes the first as the one it receives, so an offer of H.264 and H.265
// together is read as H.264 while H.265 arrives. H.265 first (the camera sends it now), then
// H.264 if Home Assistant says the codecs do not match. Audio is turned off. Only Home
// Assistant's passive TCP host candidate on a private IPv4 address goes in the answer: the
// camera's Home Assistant is on the home network, and with its STUN, TURN, IPv6 and Tailscale
// candidates too the connection took over a second instead of about 0.2 s. Not UDP: each
// keyframe comes as one burst of about 200 packets, the end of the burst was lost on the way
// (1 December 2026), and Home Assistant's go2rtc ignores the NACKs that ask for it again, so
// every frame up to the next keyframe, 5 seconds on, decoded broken. TCP resends what is lost.
// The offer keeps only go2rtc's own TCP candidates too: with its UDP ones in it, Home
// Assistant's go2rtc checked them (over Tailscale as often as not), found a UDP pair that
// outranked the TCP one, and the green came back (2 December 2026).

export const CODECS = ["H265", "H264"];
const NAMES = { H265: "H.265", H264: "H.264" };
export const ANSWER_WITHIN_MS = 5000;
export const SETTLE_MS = 30; // after the first usable candidate, for the others sent with it

const split = (sdp) => String(sdp).replace(/\r?\n$/, "").split(/\r?\n/);
const join = (lines) => lines.join("\r\n") + "\r\n";

// The offer with only `codec`'s payload types on its video line, its audio inactive and only
// its TCP candidates, or null when the offer has no video in that codec.
export function offerFor(sdp, codec) {
  const rtpmap = new RegExp(`^a=rtpmap:(\\d+) ${codec}/`, "i");
  const out = []; // the session part first, then each media section
  const sections = [];
  for (const line of split(sdp)) {
    if (line.startsWith("m=")) sections.push([]);
    if (sections.length === 0) out.push(line);
    else sections.at(-1).push(line);
  }
  let found = false;
  for (const sec of sections) {
    // Keep only TCP candidates (see the top of this file and the 2 December note there).
    for (let i = sec.length - 1; i >= 0; i--) {
      const f = /^a=candidate:\S+ \S+ (\S+) /.exec(sec[i]);
      if (f && f[1].toLowerCase() !== "tcp") sec.splice(i, 1);
    }
    const kind = sec[0].split(" ")[0].slice(2);
    if (kind === "audio") {
      out.push(...sec.map((l) => (/^a=(sendrecv|recvonly|sendonly)$/.test(l) ? "a=inactive" : l)));
    } else if (kind === "video") {
      const keep = new Set(sec.map((l) => rtpmap.exec(l)?.[1]).filter(Boolean));
      if (keep.size === 0) return null;
      found = true;
      for (const l of sec) {
        const pt = /^a=(?:rtpmap|fmtp|rtcp-fb):(\d+)[ ]/.exec(l)?.[1];
        if (pt && !keep.has(pt)) continue;
        out.push(l.startsWith("m=video ") ? [...l.split(" ").slice(0, 3), ...keep].join(" ") : l);
      }
    } else {
      out.push(...sec);
    }
  }
  return found ? join(out) : null;
}

// Is this candidate (as Home Assistant sends it: {candidate, sdpMLineIndex}) a passive TCP
// host candidate (one Home Assistant listens on) on a private IPv4 address?
export function usableCandidate(c) {
  if (typeof c?.candidate !== "string") return false;
  const f = c.candidate.replace(/^a=/, "").split(" ");
  // candidate:<foundation> <component> <transport> <priority> <address> <port> typ <type> [tcptype <t>]
  if (f[2]?.toLowerCase() !== "tcp" || f[6] !== "typ" || f[7] !== "host") return false;
  const tcptype = f.indexOf("tcptype");
  if (tcptype < 8 || f[tcptype + 1] !== "passive") return false;
  const ip = f[4]?.split(".").map(Number);
  if (ip?.length !== 4 || ip.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return false;
  return ip[0] === 10 || (ip[0] === 192 && ip[1] === 168) || (ip[0] === 172 && ip[1] >= 16 && ip[1] <= 31);
}

// The answer with the candidates (bundled, so all in the first media section) and an
// end-of-candidates line: go2rtc's WHEP client does not trickle.
export function withCandidates(answer, candidates) {
  const lines = split(answer);
  const first = lines.findIndex((l) => l.startsWith("m="));
  let end = lines.findIndex((l, i) => i > first && l.startsWith("m="));
  if (end < 0) end = lines.length;
  const added = candidates.map((c) => `a=${c.candidate.replace(/^a=/, "")}`);
  lines.splice(end, 0, ...added, "a=end-of-candidates");
  return join(lines);
}

// One exchange with Home Assistant. subscribe(offer, onEvent) sends camera/webrtc/offer and
// returns {close}; onEvent gets {type: "session" | "answer" | "candidate" | "error" | "closed"}.
// Resolves {sdp, codec, close} once Home Assistant has answered and sent a usable candidate;
// close() ends Home Assistant's session (the video stops). Events after that go to onLater.
export async function exchangeWhep({ subscribe, offer, timeoutMs = ANSWER_WITHIN_MS, settleMs = SETTLE_MS, onLater = () => {} }) {
  const offers = CODECS.map((codec) => ({ codec, sdp: offerFor(offer, codec) })).filter((o) => o.sdp);
  if (offers.length === 0) throw new Error("the offer has no H.265 or H.264 video");
  let lastError = null;
  for (const [i, o] of offers.entries()) {
    try {
      return await tryOne(o, { subscribe, timeoutMs, settleMs, onLater });
    } catch (err) {
      lastError = err;
      if (!(err.mismatch && i < offers.length - 1)) throw err;
    }
  }
  throw lastError;
}

function tryOne({ codec, sdp }, { subscribe, timeoutMs, settleMs, onLater }) {
  return new Promise((resolve, reject) => {
    let answer = null;
    const candidates = [];
    let settle = null;
    let done = false;
    let session = null;
    const secs = `${timeoutMs / 1000} s`;
    const finish = (err) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      clearTimeout(settle);
      if (err) {
        session?.close();
        reject(err);
      } else {
        resolve({ sdp: withCandidates(answer, candidates), codec, close: () => session.close() });
      }
    };
    const timer = setTimeout(() => finish(new Error(answer
      ? `no home-network address from Home Assistant within ${secs}`
      : `no answer from Home Assistant within ${secs}`)), timeoutMs);
    const ready = () => {
      if (answer && candidates.length && !settle) settle = setTimeout(() => finish(null), settleMs);
    };
    session = subscribe(sdp, (event) => {
      if (done) { onLater(event); return; }
      if (event?.type === "answer") { answer = String(event.answer); ready(); }
      else if (event?.type === "candidate") { if (usableCandidate(event.candidate)) { candidates.push(event.candidate); ready(); } }
      else if (event?.type === "error") {
        const message = String(event.message ?? event.code ?? "no reason given");
        const err = new Error(message);
        err.fromHa = true;
        err.mismatch = /codecs not matched/i.test(message);
        finish(err);
      } else if (event?.type === "closed") finish(new Error(`closed by Home Assistant before it answered (${NAMES[codec]})`));
    });
  });
}
