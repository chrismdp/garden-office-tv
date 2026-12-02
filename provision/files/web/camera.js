// The front-door camera.
//
// While the takeover is hidden, the page keeps Home Assistant's MJPEG stream open at one
// still every four seconds (standby, about an eighth of the full stream's 700 KB a second),
// with its element display: none, so a picture under four seconds old shows the instant the
// takeover starts and the hidden camera costs little.
//
// An <img> on a stream keeps its last picture when the stream stops, so the feed counts the
// frames it relays and says whether each stream is still sending (setFrames). A picture from
// a stream that has gone quiet is not live: the takeover says "Waiting for camera" over it,
// and the page reopens a quiet standby stream.
//
// Showing the camera opens two live streams at once, in front of that still: the full-rate
// MJPEG stream (Home Assistant's stills, about two a second), and the smooth door video over
// WebRTC from the decoder on chris-mini (go2rtc, factory-floor-door.service), which turns the
// camera's H.265 (Chromium here cannot decode it) into H.264. Asking for the video starts the
// decoder; it has a picture a second or two later (it must wait for the camera's next
// keyframe). The video fades in over the still or the MJPEG picture from its first frame, so
// the screen never goes through black, and the MJPEG stream then closes. Hiding closes both,
// and closing the video stops the decoder. If the video fails, never shows a picture or
// stops, the MJPEG stream opens again over it and the page asks for the video afresh a
// moment later (go2rtc starts a new ffmpeg, which waits for the camera's next keyframe); only
// after two such reconnects fail does the MJPEG stream stay for the rest of the visit
// (moments.js). The page tells the feed each time, and why. The feed relays the page's offer
// to the decoder; the page never sees a token or a stream address.

import { initialDoorRetry, doorVideoFailed, doorVideoSteady, RECONNECT_TRIES, STEADY_AFTER_MS } from "./moments.js";

const STANDBY_SECONDS = 4;
const QUIET_GRACE_MS = 8000; // how long a new standby stream has to send its first still
const RETRY_MS = [2000, 5000, 10_000, 30_000, 60_000];
// The decoder answers once it has a picture: the camera's next keyframe (they come every 5
// seconds) plus starting up.
const PICTURE_WITHIN_MS = 12_000;
const STALLED_AFTER_MS = 3000;
// Before asking again: go2rtc stops the old ffmpeg about 1.2 seconds after the video closes,
// so the new offer starts a fresh one rather than joining the stalled one.
const RECONNECT_AFTER_MS = 2500;
const GATHER_MS = 1000; // the offer goes whole (the decoder does not trickle); candidates are local
const FADE_MS = 300; // the video's fade-in (index.html), before the MJPEG stream closes
// The frame rate for the feed's log: over five seconds, once the burst of frames the decoder
// sends at the start (from the camera's last keyframe up to now) has passed.
const STATS_FROM_MS = 5000;
const STATS_OVER_MS = 5000;

export function createCamera({ video, img, liveImg, log = () => {} }) {
  let wanted = false;
  let shown = false;
  let standbyFailures = 0;
  let standbyTimer = null;
  let rtc = null; // the door video's WebRTC session while the takeover shows
  let retry = initialDoorRetry(); // this visit's reconnects
  let reconnectTimer = null;
  const fresh = { still: false, live: false }; // from the feed: is each stream still sending?
  let quietTimer = null;
  let quietTries = 0;

  const post = (url, body) => fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const note = (line) => { log(`camera: ${line}`); post("/api/camera/log", { line }).catch(() => {}); };

  // --- Standby: one still every two seconds, while Home Assistant is there ----------------
  function openStandby() {
    clearTimeout(standbyTimer);
    if (!wanted) return;
    img.onerror = () => {
      img.removeAttribute("src");
      standbyTimer = setTimeout(openStandby, RETRY_MS[Math.min(standbyFailures++, RETRY_MS.length - 1)]);
    };
    img.onload = () => { standbyFailures = 0; };
    img.src = `/camera.mjpeg?interval=${STANDBY_SECONDS}&t=${Date.now()}`;
  }
  // While the feed says the still has stopped, reopen the standby stream now and then, each
  // time waiting a little longer.
  function watchStill() {
    clearTimeout(quietTimer);
    quietTimer = null;
    if (!wanted || fresh.still) { quietTries = 0; return; }
    const wait = QUIET_GRACE_MS + RETRY_MS[Math.min(quietTries, RETRY_MS.length - 1)];
    quietTimer = setTimeout(() => {
      if (quietTries === 0) note("the standby still stopped; reopening it");
      quietTries++;
      openStandby();
      watchStill();
    }, wait);
  }
  function closeStandby() {
    clearTimeout(standbyTimer);
    clearTimeout(quietTimer);
    img.onload = img.onerror = null;
    img.removeAttribute("src");
  }

  // --- The full-rate MJPEG stream, in front of the still, while no WebRTC picture shows ----
  function openLive() {
    if (liveImg.getAttribute("src")) return;
    liveImg.onload = () => { if (shown) liveImg.style.display = "block"; };
    liveImg.onerror = () => { liveImg.removeAttribute("src"); liveImg.style.display = "none"; };
    liveImg.src = `/camera.mjpeg?t=${Date.now()}`;
  }
  function closeLive() {
    liveImg.onload = liveImg.onerror = null;
    liveImg.removeAttribute("src");
    liveImg.style.display = "none";
  }

  // --- The door video over WebRTC from the decoder, only while the takeover shows ----------
  function stopWebrtc() {
    const session = rtc;
    if (!session) return;
    rtc = null;
    clearTimeout(session.watchdog);
    clearTimeout(session.fade);
    clearTimeout(session.stats);
    if (session.pc) {
      const { pc } = session;
      pc.ontrack = pc.onconnectionstatechange = null;
      pc.close(); // the decoder sees the video close and stops
    }
    video.srcObject = null;
    video.classList.remove("shown");
    video.style.display = "none";
  }

  function webrtcFailed(session, why) {
    if (rtc !== session) return;
    stopWebrtc();
    if (!shown) return;
    openLive();
    const next = doorVideoFailed(retry);
    retry = next.state;
    if (next.action === "reconnect" && wanted) {
      note(`door video failed (${why}); showing the MJPEG stream and reconnecting (${retry.failed} of ${RECONNECT_TRIES})`);
      clearTimeout(reconnectTimer);
      reconnectTimer = setTimeout(() => { if (shown && wanted && !rtc) startWebrtc(); }, RECONNECT_AFTER_MS);
    } else {
      note(`door video failed (${why}); showing the MJPEG stream for the rest of the visit`);
    }
  }

  // Which way the picture came: the transport of the selected candidate pair.
  async function route(pc) {
    try {
      const stats = await pc.getStats();
      let pair = null;
      stats.forEach((s) => { if (s.type === "transport" && s.selectedCandidatePairId) pair = stats.get(s.selectedCandidatePairId); });
      const remote = pair && stats.get(pair.remoteCandidateId);
      return remote ? `${remote.protocol} ${remote.address}:${remote.port}` : "an unknown route";
    } catch {
      return "an unknown route";
    }
  }

  // The video's received-frame counters, from WebRTC's statistics.
  async function frames(pc) {
    let out = null;
    try {
      (await pc.getStats()).forEach((s) => { if (s.type === "inbound-rtp" && s.kind === "video") out = s; });
    } catch { /* closed */ }
    return out;
  }

  // How many frames came over STATS_OVER_MS, from STATS_FROM_MS after the first frame, and
  // how long they waited.
  function noteRate(session) {
    session.stats = setTimeout(async () => {
      const a = await frames(session.pc);
      session.stats = setTimeout(async () => {
        const b = await frames(session.pc);
        if (rtc !== session || !a || !b) return;
        const secs = (b.timestamp - a.timestamp) / 1000;
        const decoded = b.framesDecoded - a.framesDecoded;
        const buffered = b.jitterBufferEmittedCount - a.jitterBufferEmittedCount;
        const wait = buffered > 0 ? Math.round(((b.jitterBufferDelay - a.jitterBufferDelay) / buffered) * 1000) : null;
        note(`door video: ${(decoded / secs).toFixed(1)} fps over ${secs.toFixed(1)} s, ${(b.framesDropped ?? 0) - (a.framesDropped ?? 0)} dropped, ${wait ?? "?"} ms in the jitter buffer, ${b.frameWidth}x${b.frameHeight}`);
      }, STATS_OVER_MS);
    }, STATS_FROM_MS);
  }

  // Wait until the offer holds its candidates, or GATHER_MS.
  function gathered(pc) {
    if (pc.iceGatheringState === "complete") return Promise.resolve();
    return new Promise((resolve) => {
      const done = () => { clearTimeout(timer); pc.removeEventListener("icegatheringstatechange", check); resolve(); };
      const check = () => { if (pc.iceGatheringState === "complete") done(); };
      const timer = setTimeout(done, GATHER_MS);
      pc.addEventListener("icegatheringstatechange", check);
    });
  }

  // The first frame is on screen (invisible): fade the video in over what shows now.
  function firstFrame(session, started) {
    session.framed = true;
    session.firstFrameAt = performance.now();
    if (shown) video.classList.add("shown");
    session.fade = setTimeout(() => { if (rtc === session) closeLive(); }, FADE_MS + 50);
    route(session.pc).then((how) => note(`door video: first frame after ${Math.round(performance.now() - started)} ms over ${how}`));
    noteRate(session);
  }

  async function startWebrtc() {
    stopWebrtc();
    const session = { pc: null, watchdog: null, fade: null, stats: null, framed: false, steady: false, firstFrameAt: 0, lastFrameAt: 0 };
    const started = performance.now();
    rtc = session;
    session.watchdog = setTimeout(() => { if (!session.framed) webrtcFailed(session, `no picture within ${PICTURE_WITHIN_MS / 1000} s`); }, PICTURE_WITHIN_MS);
    try {
      const pc = new RTCPeerConnection();
      session.pc = pc;
      pc.addTransceiver("video", { direction: "recvonly" });
      pc.ontrack = (ev) => {
        // Composited from now on (at opacity 0) so the first frame can be caught on screen.
        video.style.display = "block";
        video.srcObject = ev.streams[0] ?? new MediaStream([ev.track]);
        video.play().catch(() => {});
        // Each frame put on screen. (A WebRTC video's currentTime runs on with the clock when
        // frames stop coming, so it cannot tell a stopped picture.)
        const onFrame = () => {
          if (rtc !== session) return;
          session.lastFrameAt = performance.now();
          if (!session.framed) firstFrame(session, started);
          else if (!session.steady && session.lastFrameAt - session.firstFrameAt >= STEADY_AFTER_MS) {
            session.steady = true;
            retry = doorVideoSteady(retry);
          }
          video.requestVideoFrameCallback(onFrame);
        };
        video.requestVideoFrameCallback(onFrame);
      };
      pc.onconnectionstatechange = () => {
        if (pc.connectionState === "failed" || pc.connectionState === "closed") webrtcFailed(session, `connection ${pc.connectionState}`);
      };
      await pc.setLocalDescription(await pc.createOffer());
      await gathered(pc);
      if (rtc !== session) return;
      const res = await post("/api/door/offer", { offer: pc.localDescription.sdp });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error ?? `offer ${res.status}`);
      if (rtc !== session) return;
      await pc.setRemoteDescription({ type: "answer", sdp: body.answer });
    } catch (err) {
      webrtcFailed(session, err.message);
    }
  }

  return {
    // Home Assistant came online or went away.
    setWanted(next) {
      if (next === wanted) return;
      wanted = next;
      if (wanted) {
        standbyFailures = 0;
        openStandby();
        watchStill();
        if (shown) { openLive(); startWebrtc(); }
      } else {
        clearTimeout(reconnectTimer);
        closeStandby();
        closeLive();
        stopWebrtc();
      }
    },
    // From the feed: whether the standby still and the full-rate stream are still sending.
    setFrames({ still, live }) {
      const changed = still !== fresh.still;
      fresh.still = still;
      fresh.live = live;
      if (changed) watchStill();
    },
    // Show or hide the camera: the still at once, the live streams opening in front of it.
    show(on) {
      if (on === shown) return;
      shown = on;
      img.style.display = on ? "block" : "none";
      clearTimeout(reconnectTimer);
      retry = initialDoorRetry(); // each visit starts with its reconnects to hand
      if (on) {
        openLive();
        if (wanted) startWebrtc();
      } else {
        closeLive();
        stopWebrtc();
      }
    },
    // Is a live picture showing right now? The door video once its frames advance; otherwise
    // either MJPEG image while the feed says its stream is still sending. A door video that
    // stops for three seconds hands back to the MJPEG stream.
    live() {
      if (rtc?.framed) {
        if (performance.now() - rtc.lastFrameAt < STALLED_AFTER_MS) return true;
        webrtcFailed(rtc, `the picture stopped for ${STALLED_AFTER_MS / 1000} s`);
      }
      const liveFrame = fresh.live && Boolean(liveImg.getAttribute("src")) && liveImg.naturalWidth > 0;
      return liveFrame || (fresh.still && Boolean(img.getAttribute("src")) && img.naturalWidth > 0);
    },
  };
}
