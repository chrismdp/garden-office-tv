// The door decoder's link to Home Assistant: the local go2rtc posts a WebRTC offer (WHEP),
// the feed asks Home Assistant for the camera with it and answers with Home Assistant's SDP.
// One video codec per offer, so the answer names the codec the camera really sends; no
// audio; and only the candidates that reach Home Assistant across the home network.
import { test } from "node:test";
import assert from "node:assert/strict";
import { offerFor, usableCandidate, withCandidates, exchangeWhep } from "../lib/door-whep.js";

const sdp = (lines) => [...lines, ""].join("\r\n");

// What go2rtc's WHEP client offers: three H.264 profiles and H.265, then audio.
const GO2RTC_OFFER = sdp([
  "v=0",
  "o=- 1 2 IN IP4 0.0.0.0",
  "s=-",
  "t=0 0",
  "a=group:BUNDLE 0 1",
  "m=video 9 UDP/TLS/RTP/SAVPF 96 97 98 100",
  "c=IN IP4 0.0.0.0",
  "a=mid:0",
  "a=rtpmap:96 H264/90000",
  "a=rtcp-fb:96 nack",
  "a=fmtp:96 level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=42001f",
  "a=rtpmap:97 H264/90000",
  "a=fmtp:97 level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=42e01f",
  "a=rtpmap:98 H264/90000",
  "a=fmtp:98 level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=640032",
  "a=rtpmap:100 H265/90000",
  "a=rtcp-fb:100 nack",
  "a=recvonly",
  "a=candidate:1 1 udp 2130706431 192.168.1.94 41000 typ host",
  "a=candidate:2 1 udp 2130706431 100.64.0.30 41000 typ host",
  "a=candidate:3 1 tcp 1671430143 192.168.1.94 9 typ host tcptype active",
  "a=candidate:4 1 udp 1694498815 81.2.3.4 41000 typ srflx raddr 0.0.0.0 rport 41000",
  "m=audio 9 UDP/TLS/RTP/SAVPF 101 0 8",
  "c=IN IP4 0.0.0.0",
  "a=mid:1",
  "a=rtpmap:101 opus/48000/2",
  "a=rtpmap:0 PCMU/8000",
  "a=rtpmap:8 PCMA/8000",
  "a=recvonly",
]);

const lines = (text) => text.split("\r\n");
const videoSection = (text) => {
  const l = lines(text);
  const start = l.findIndex((x) => x.startsWith("m=video"));
  const end = l.findIndex((x, i) => i > start && x.startsWith("m="));
  return l.slice(start, end < 0 ? undefined : end);
};
const audioSection = (text) => lines(text).slice(lines(text).findIndex((x) => x.startsWith("m=audio")));

test("an offer for H.265 lists only H.265 on its video line", () => {
  const offer = offerFor(GO2RTC_OFFER, "H265");
  const video = videoSection(offer);
  assert.equal(video[0], "m=video 9 UDP/TLS/RTP/SAVPF 100");
  assert.deepEqual(video.filter((l) => /^a=(rtpmap|fmtp|rtcp-fb):/.test(l)), ["a=rtpmap:100 H265/90000", "a=rtcp-fb:100 nack"]);
  assert.ok(video.includes("a=recvonly") && video.includes("a=mid:0"), "the rest of the section stays");
  assert.ok(offer.endsWith("\r\n"), "an SDP ends with a line break");
});

test("the offer keeps go2rtc's TCP candidates and drops its UDP ones, so the link can only be TCP", () => {
  // With UDP candidates in the offer, Home Assistant's go2rtc checks them, often over
  // Tailscale, and the UDP pair it finds outranks the TCP one (2 December 2026).
  const candidates = lines(offerFor(GO2RTC_OFFER, "H265")).filter((l) => l.startsWith("a=candidate:"));
  assert.deepEqual(candidates, ["a=candidate:3 1 tcp 1671430143 192.168.1.94 9 typ host tcptype active"]);
});

test("an offer for H.264 keeps every H.264 profile and drops H.265", () => {
  const video = videoSection(offerFor(GO2RTC_OFFER, "H264"));
  assert.equal(video[0], "m=video 9 UDP/TLS/RTP/SAVPF 96 97 98");
  assert.ok(!video.some((l) => l.includes("H265")));
  assert.equal(video.filter((l) => l.startsWith("a=fmtp:")).length, 3);
});

test("the offer turns audio off, so Home Assistant sends none and makes none", () => {
  for (const codec of ["H265", "H264"]) {
    const audio = audioSection(offerFor(GO2RTC_OFFER, codec));
    assert.ok(audio.includes("a=inactive") && !audio.includes("a=recvonly"), codec);
  }
});

test("there is no offer for a codec the client did not list", () => {
  assert.equal(offerFor(GO2RTC_OFFER, "AV1"), null);
  assert.equal(offerFor("not an sdp", "H265"), null);
});

test("only TCP host candidates on a private IPv4 address, that Home Assistant listens on, are used", () => {
  const c = (candidate) => ({ candidate, sdpMLineIndex: 0 });
  assert.ok(usableCandidate(c("candidate:1 1 tcp 1671430143 192.168.1.8 8555 typ host tcptype passive")));
  assert.ok(usableCandidate(c("candidate:1 1 TCP 1671430143 10.0.0.5 8555 typ host tcptype passive")));
  assert.ok(usableCandidate(c("candidate:1 1 tcp 1671430143 172.20.1.2 8555 typ host tcptype passive")));
  // UDP is left out: the camera's keyframes come as one burst of about 200 packets, the end
  // of it is lost on the way (1 December 2026), and Home Assistant's go2rtc does not resend
  // what a NACK asks for, so every frame until the next keyframe is broken. TCP resends.
  assert.ok(!usableCandidate(c("candidate:1 1 udp 2130706431 192.168.1.8 45979 typ host")));
  // Only a candidate Home Assistant listens on can be connected to.
  assert.ok(!usableCandidate(c("candidate:1 1 tcp 1671430143 192.168.1.8 9 typ host tcptype active")));
  assert.ok(!usableCandidate(c("candidate:1 1 tcp 1671430143 192.168.1.8 8555 typ host tcptype so")));
  assert.ok(!usableCandidate(c("candidate:1 1 tcp 1671430143 192.168.1.8 8555 typ host")));
  // Tailscale's address, IPv6, and anything found through STUN or TURN are left out:
  // pion tries them all, and they slowed the connection from 0.2 s to over a second.
  assert.ok(!usableCandidate(c("candidate:1 1 tcp 1671430143 100.64.0.25 8555 typ host tcptype passive")));
  assert.ok(!usableCandidate(c("candidate:1 1 tcp 1671430143 fd7a:115c:a1e0::762a:a31a 8555 typ host tcptype passive")));
  assert.ok(!usableCandidate(c("candidate:2 1 tcp 1694498815 81.2.3.4 8555 typ srflx raddr 0.0.0.0 rport 8555 tcptype passive")));
  assert.ok(!usableCandidate(c("candidate:1 1 tcp 1671430143 172.32.0.1 8555 typ host tcptype passive")), "172.32 is not private");
  assert.ok(!usableCandidate(null) && !usableCandidate({}) && !usableCandidate({ candidate: 42 }));
});

test("the answer carries the candidates in its first media section, then says there are no more", () => {
  const answer = sdp(["v=0", "s=-", "m=video 9 UDP/TLS/RTP/SAVPF 100", "a=mid:0", "a=sendonly", "m=audio 9 UDP/TLS/RTP/SAVPF 101", "a=mid:1", "a=inactive"]);
  const out = lines(withCandidates(answer, [
    { candidate: "candidate:1 1 udp 2130706431 192.168.1.8 45979 typ host", sdpMLineIndex: 0 },
    { candidate: "a=candidate:2 1 udp 2130706430 192.168.1.9 45980 typ host" },
  ]));
  assert.deepEqual(out.slice(2, 8), [
    "m=video 9 UDP/TLS/RTP/SAVPF 100",
    "a=mid:0",
    "a=sendonly",
    "a=candidate:1 1 udp 2130706431 192.168.1.8 45979 typ host",
    "a=candidate:2 1 udp 2130706430 192.168.1.9 45980 typ host",
    "a=end-of-candidates",
  ]);
  assert.equal(out[8], "m=audio 9 UDP/TLS/RTP/SAVPF 101");
  assert.equal(out.at(-1), "", "ends with a line break");
});

// A stand-in for Home Assistant's camera/webrtc/offer subscription. script(offer, emit) plays
// what Home Assistant would send for that offer.
function fakeHa(script) {
  const offers = [];
  const closed = [];
  const subscribe = (offer, onEvent) => {
    const n = offers.push(offer) - 1;
    script(offer, (event) => onEvent(event), n);
    return { close: () => closed.push(n) };
  };
  return { subscribe, offers, closed };
}
const HA_ANSWER = sdp(["v=0", "s=-", "m=video 9 UDP/TLS/RTP/SAVPF 100", "a=rtpmap:100 H265/90000", "a=sendonly"]);
const host = { candidate: "candidate:1 1 tcp 1671430143 192.168.1.8 8555 typ host tcptype passive", sdpMLineIndex: 0 };
const later = (ms, fn) => setTimeout(fn, ms);

test("the exchange answers with H.265 and the camera's home-network candidate", async () => {
  const ha = fakeHa((offer, emit) => {
    later(5, () => emit({ type: "session", session_id: "s1" }));
    later(10, () => emit({ type: "answer", answer: HA_ANSWER }));
    later(12, () => emit({ type: "candidate", candidate: { candidate: "candidate:9 1 udp 2130706431 100.64.0.25 45979 typ host" } }));
    later(14, () => emit({ type: "candidate", candidate: host }));
    later(200, () => emit({ type: "candidate", candidate: { candidate: "candidate:8 1 tcp 1671430143 192.168.1.7 8555 typ host tcptype passive" } }));
  });
  const result = await exchangeWhep({ subscribe: ha.subscribe, offer: GO2RTC_OFFER, settleMs: 20 });
  assert.equal(result.codec, "H265");
  assert.equal(ha.offers.length, 1);
  assert.ok(ha.offers[0].includes("m=video 9 UDP/TLS/RTP/SAVPF 100\r\n"), "asked for H.265 alone");
  assert.ok(result.sdp.includes("a=candidate:1 1 tcp 1671430143 192.168.1.8 8555 typ host tcptype passive"));
  assert.ok(!result.sdp.includes("100.64.0.25"), "not the Tailscale address");
  assert.ok(!result.sdp.includes("192.168.1.7"), "a candidate after the answer went is not in it");
  assert.deepEqual(ha.closed, [], "the session stays open for the video");
  result.close();
  assert.deepEqual(ha.closed, [0], "closing the result ends Home Assistant's session");
});

test("when the camera sends H.264, the exchange asks again for H.264", async () => {
  const notMatched = "webrtc: streams: codecs not matched: video:H264 => video:H265";
  const ha = fakeHa((offer, emit) => {
    if (/H265/.test(offer)) later(5, () => emit({ type: "error", code: "webrtc_offer_failed", message: notMatched }));
    else {
      later(5, () => emit({ type: "answer", answer: HA_ANSWER.replace("H265", "H264") }));
      later(6, () => emit({ type: "candidate", candidate: host }));
    }
  });
  const result = await exchangeWhep({ subscribe: ha.subscribe, offer: GO2RTC_OFFER, settleMs: 5 });
  assert.equal(result.codec, "H264");
  assert.equal(ha.offers.length, 2);
  assert.ok(/m=video 9 UDP\/TLS\/RTP\/SAVPF 96 97 98\r\n/.test(ha.offers[1]));
  assert.deepEqual(ha.closed, [0], "the refused session is closed");
});

test("any other refusal fails with Home Assistant's reason, and is not retried", async () => {
  const ha = fakeHa((offer, emit) => later(5, () => emit({ type: "error", message: "camera unavailable" })));
  await assert.rejects(exchangeWhep({ subscribe: ha.subscribe, offer: GO2RTC_OFFER }), /camera unavailable/);
  assert.equal(ha.offers.length, 1);
  assert.deepEqual(ha.closed, [0]);
});

test("a codec mismatch on the last codec fails with the mismatch", async () => {
  const ha = fakeHa((offer, emit) => later(2, () => emit({ type: "error", message: "codecs not matched: video:VP8" })));
  await assert.rejects(exchangeWhep({ subscribe: ha.subscribe, offer: GO2RTC_OFFER }), /codecs not matched: video:VP8/);
  assert.equal(ha.offers.length, 2);
  assert.deepEqual(ha.closed, [0, 1]);
});

test("the exchange gives up when Home Assistant does not answer in time", async () => {
  const ha = fakeHa(() => {});
  await assert.rejects(exchangeWhep({ subscribe: ha.subscribe, offer: GO2RTC_OFFER, timeoutMs: 40 }), /no answer from Home Assistant within 0\.04 s/);
  assert.deepEqual(ha.closed, [0]);
});

test("an answer with no home-network candidate in time fails, naming why", async () => {
  const ha = fakeHa((offer, emit) => {
    later(2, () => emit({ type: "answer", answer: HA_ANSWER }));
    later(3, () => emit({ type: "candidate", candidate: { candidate: "candidate:9 1 udp 1 100.64.0.25 1 typ host" } }));
  });
  await assert.rejects(exchangeWhep({ subscribe: ha.subscribe, offer: GO2RTC_OFFER, timeoutMs: 40 }), /no home-network address from Home Assistant within 0\.04 s/);
  assert.deepEqual(ha.closed, [0]);
});

test("a session Home Assistant closes before it answers fails", async () => {
  const ha = fakeHa((offer, emit) => later(2, () => emit({ type: "closed" })));
  await assert.rejects(exchangeWhep({ subscribe: ha.subscribe, offer: GO2RTC_OFFER }), /closed by Home Assistant/);
});

test("an offer with neither codec fails at once without asking Home Assistant", async () => {
  const ha = fakeHa(() => {});
  const vp8 = GO2RTC_OFFER.replace("96 97 98 100", "120").replace(/a=(rtpmap|fmtp|rtcp-fb):(96|97|98|100)[^\r]*\r\n/g, "");
  await assert.rejects(exchangeWhep({ subscribe: ha.subscribe, offer: vp8 }), /offer has no H\.265 or H\.264 video/);
  assert.equal(ha.offers.length, 0);
});

test("a candidate that arrives before the answer still counts", async () => {
  const ha = fakeHa((offer, emit) => {
    later(2, () => emit({ type: "candidate", candidate: host }));
    later(6, () => emit({ type: "answer", answer: HA_ANSWER }));
  });
  const result = await exchangeWhep({ subscribe: ha.subscribe, offer: GO2RTC_OFFER, settleMs: 5 });
  assert.ok(result.sdp.includes("192.168.1.8 8555 typ host tcptype passive"));
});

test("events after the exchange has finished are passed on to onLater, not lost", async () => {
  const after = [];
  let emitLater;
  const ha = fakeHa((offer, emit) => {
    emitLater = emit;
    later(2, () => emit({ type: "answer", answer: HA_ANSWER }));
    later(3, () => emit({ type: "candidate", candidate: host }));
  });
  const result = await exchangeWhep({ subscribe: ha.subscribe, offer: GO2RTC_OFFER, settleMs: 5, onLater: (e) => after.push(e.type) });
  emitLater({ type: "closed" });
  assert.deepEqual(after, ["closed"]);
  result.close();
});
