// A phone's AirPlay picture, played by the page: its mirrored screen, or a cast (a YouTube
// video).
//
// UxPlay does not show either in a window of its own: it publishes the picture to go2rtc
// (factory-floor-airplay), and the feed says which is playing (state.airplay.src). While one
// is, the page plays it over WebRTC, asking go2rtc through the feed: full screen above
// everything else, or only the right-hand column when the picture is upright. During a
// doorbell takeover it glides small into the bottom-right corner, and back afterwards
// (index.html, #airplay.aside).
// The sound never comes through the page: it stays on UxPlay's own output.
//
// A mirrored screen that does not change sends no frames, so a still picture is not a stopped
// one: only the feed saying mirroring has ended, or the connection failing, closes it.

const RETRY_MS = 2000;
const PICTURE_WITHIN_MS = 10_000;
const GATHER_MS = 1000;

export function createAirplay({ box, video, log = () => {} }) {
  let wanted = null;
  let wantedKey = null;
  let rtc = null;
  let retryTimer = null;

  const note = (line) => { log(`airplay: ${line}`); fetch("/api/camera/log", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ line: `airplay: ${line}` }) }).catch(() => {}); };

  function stop() {
    const session = rtc;
    if (!session) return;
    rtc = null;
    clearTimeout(session.watchdog);
    clearInterval(session.shapeTimer);
    if (session.pc) {
      session.pc.ontrack = session.pc.onconnectionstatechange = null;
      session.pc.close();
    }
    video.srcObject = null;
    video.style.objectViewBox = "none";
    box.classList.remove("shown", "portrait");
  }

  // A phone held portrait fills the right-hand column only; turned landscape, the whole screen.
  // The phone sends either a frame of its own shape or, from some apps (and YouTube Shorts), a
  // wide frame with the upright picture between black bars. So the page looks for bars: once a
  // second it draws the frame small and keeps each column's and row's brightest value over the
  // last five seconds (bars are always black; a dark scene is not dark everywhere for long).
  // Only bars of equal width on both sides count, as a phone centres its picture, and a new
  // crop is taken only after it has read the same three times running, so a dark or off-centre
  // picture never makes it jump. It crops the bars off (object-view-box) and goes by the shape
  // of what is left.
  const SAMPLE_MS = 1000;
  const SAMPLES = 5;
  const STEADY = 3;
  const BLACK = 24; // the brightest a bar's pixel gets (0-255)
  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d", { willReadFrequently: true });

  // The width of the black bar on each side, as a fraction, or 0 when there are no matching bars.
  function bars(values) {
    const n = values.length;
    const first = values.findIndex((v) => v > BLACK);
    if (first < 0) return null; // all black
    let last = n - 1;
    while (values[last] <= BLACK) last--;
    const start = first / n;
    const end = (n - 1 - last) / n;
    if (Math.abs(start - end) > 0.04) return 0; // off-centre: the picture's own dark, not bars
    const side = Math.round(((start + end) / 2) * 100) / 100;
    return side < 0.04 || side > 0.45 ? 0 : side;
  }

  function followShape(session) {
    const history = [];
    let size = "";
    let shown = "";
    let candidate = "";
    let seen = 0;
    const look = () => {
      if (rtc !== session) return;
      const w = video.videoWidth;
      const h = video.videoHeight;
      if (!w || !h) return;
      if (`${w}x${h}` !== size) { size = `${w}x${h}`; history.length = 0; }
      canvas.width = 64;
      canvas.height = Math.max(8, Math.min(160, Math.round((64 * h) / w)));
      ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
      const px = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
      const cols = new Array(canvas.width).fill(0);
      const rows = new Array(canvas.height).fill(0);
      for (let y = 0; y < canvas.height; y++) {
        for (let x = 0; x < canvas.width; x++) {
          const i = (y * canvas.width + x) * 4;
          const v = Math.max(px[i], px[i + 1], px[i + 2]);
          if (v > cols[x]) cols[x] = v;
          if (v > rows[y]) rows[y] = v;
        }
      }
      history.push({ cols, rows });
      if (history.length > SAMPLES) history.shift();
      const most = (key) => history[0][key].map((_, i) => Math.max(...history.map((s) => s[key][i])));
      const across = bars(most("cols"));
      const down = bars(most("rows"));
      if (across === null || down === null) return; // all black: keep what is shown
      const now = `${w}x${h} ${across} ${down}`;
      if (now !== candidate) { candidate = now; seen = 0; }
      if (++seen < STEADY && shown) return;
      if (now === shown) return;
      shown = now;
      const aspect = (w * (1 - 2 * across)) / (h * (1 - 2 * down));
      const portrait = aspect < 1;
      const pct = (f) => `${(f * 100).toFixed(0)}%`;
      const crop = across || down ? `inset(${pct(down)} ${pct(across)})` : "none";
      box.style.setProperty("--aspect", aspect.toFixed(3));
      box.classList.toggle("portrait", portrait);
      video.style.objectViewBox = crop;
      note(`${portrait ? "portrait" : "landscape"}, ${w}x${h}, bars cropped: ${crop}`);
    };
    look();
    session.shapeTimer = setInterval(look, SAMPLE_MS);
  }

  function failed(session, why) {
    if (rtc !== session) return;
    stop();
    if (!wanted) return;
    note(`picture failed (${why}); asking again`);
    clearTimeout(retryTimer);
    retryTimer = setTimeout(() => { if (wanted && !rtc) start(); }, RETRY_MS);
  }

  // Frames shown over 5 s, from 5 s after the first, for the journal.
  function noteRate(session) {
    const frames = async () => {
      let out = null;
      try { (await session.pc.getStats()).forEach((x) => { if (x.type === "inbound-rtp" && x.kind === "video") out = x; }); } catch { /* closed */ }
      return out;
    };
    setTimeout(async () => {
      const a = await frames();
      setTimeout(async () => {
        const b = await frames();
        if (rtc !== session || !a || !b) return;
        const secs = (b.timestamp - a.timestamp) / 1000;
        note(`${((b.framesDecoded - a.framesDecoded) / secs).toFixed(1)} fps over ${secs.toFixed(1)} s, ${(b.framesDropped ?? 0) - (a.framesDropped ?? 0)} dropped, ${b.frameWidth}x${b.frameHeight}`);
      }, 5000);
    }, 5000);
  }

  function gathered(pc) {
    if (pc.iceGatheringState === "complete") return Promise.resolve();
    return new Promise((resolve) => {
      const done = () => { clearTimeout(timer); pc.removeEventListener("icegatheringstatechange", check); resolve(); };
      const check = () => { if (pc.iceGatheringState === "complete") done(); };
      const timer = setTimeout(done, GATHER_MS);
      pc.addEventListener("icegatheringstatechange", check);
    });
  }

  async function start() {
    stop();
    const session = { pc: null, watchdog: null, framed: false };
    const started = performance.now();
    rtc = session;
    // Asking again would not help: a new viewer still waits for the next full frame. Say so.
    session.watchdog = setTimeout(() => { if (rtc === session && !session.framed) note(`no picture yet after ${PICTURE_WITHIN_MS / 1000} s; still waiting`); }, PICTURE_WITHIN_MS);
    try {
      const pc = new RTCPeerConnection();
      session.pc = pc;
      pc.addTransceiver("video", { direction: "recvonly" });
      pc.ontrack = (ev) => {
        video.srcObject = ev.streams[0] ?? new MediaStream([ev.track]);
        video.play().catch(() => {});
        video.requestVideoFrameCallback((_now, frame) => {
          if (rtc !== session) return;
          session.framed = true;
          box.classList.toggle("portrait", frame.height > frame.width);
          box.classList.add("shown");
          followShape(session);
          note(`first frame after ${Math.round(performance.now() - started)} ms`);
          noteRate(session);
        });
      };
      pc.onconnectionstatechange = () => {
        if (pc.connectionState === "failed" || pc.connectionState === "closed") failed(session, `connection ${pc.connectionState}`);
      };
      await pc.setLocalDescription(await pc.createOffer());
      await gathered(pc);
      if (rtc !== session) return;
      const res = await fetch("/api/airplay/offer", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ offer: pc.localDescription.sdp }) });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error ?? `offer ${res.status}`);
      if (rtc !== session) return;
      await pc.setRemoteDescription({ type: "answer", sdp: body.answer });
    } catch (err) {
      failed(session, err.message);
    }
  }

  return {
    // From the feed: which picture is playing, the phone's mirrored screen ("airplay") or a
    // cast ("cast"), or none (null). A change of picture starts again with the new one.
    // A new publisher of the same picture (UxPlay taking over from another sender) starts
    // again too: the old connection went to the publisher that left, and would stay frozen.
    setOn(src, publisher = null) {
      const key = src ? `${src} ${publisher}` : null;
      if (key === wantedKey) return;
      wantedKey = key;
      wanted = src;
      clearTimeout(retryTimer);
      if (src) start();
      else stop();
    },
    // A doorbell takeover: the picture glides aside, or back.
    aside(on) {
      box.classList.toggle("aside", on);
    },
  };
}
