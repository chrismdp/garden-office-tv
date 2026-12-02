// What the feed writes to its log about the camera, so `journalctl -u factory-floor-feed`
// shows why a takeover stayed on the slow MJPEG stream. Home Assistant's answer to the door
// decoder's request for the camera is summed up in one line (the video codec it chose, or its
// error as it came); the page sends a line of its own for what Chromium saw. Never an SDP, a
// candidate or a token.

const MAX_PAGE_LINE = 240;

export const oneLine = (text) => String(text).replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim();

// The video codec an answer picked: the first payload type on its video line.
function videoCodec(sdp) {
  if (typeof sdp !== "string") return null;
  const lines = sdp.split(/\r?\n/);
  const media = lines.find((l) => l.startsWith("m=video "));
  const pt = media?.split(" ")[3];
  if (!pt) return null;
  const map = lines.find((l) => l.startsWith(`a=rtpmap:${pt} `));
  return map ? map.slice(`a=rtpmap:${pt} `.length).split("/")[0] : null;
}

// A Home Assistant camera/webrtc/offer event, as a log line, or null for one not worth one.
export function signallingNote(event) {
  if (event?.type === "answer") return `door: Home Assistant answered (${videoCodec(event.answer) ? `video ${videoCodec(event.answer)}` : "no video"})`;
  if (event?.type === "error") return `door: Home Assistant refused the camera (${oneLine(event.message ?? event.code ?? "no reason given")})`;
  return null;
}

// A note the page posted about the camera: one line of plain text, cut to a sensible length.
export function pageCameraLine(text) {
  if (typeof text !== "string") return null;
  const line = oneLine(text).slice(0, MAX_PAGE_LINE);
  return line ? `camera: ${line}` : null;
}
