// The frames of an MJPEG stream the feed relays from Home Assistant. The page cannot tell
// when an <img> on a multipart stream last changed, so the feed counts the parts as they
// pass and tells the page whether each stream is still sending: a still that has stopped
// looks just like a live one.

export const FRAME_FRESH_MS = 6000;

// The boundary named in a multipart Content-Type, or null.
export function boundaryOf(contentType) {
  const m = /boundary="?([^";]+)"?/i.exec(String(contentType ?? ""));
  return m ? m[1] : null;
}

// A counter for one stream: give it each chunk, it answers how many parts began in it. It
// looks for the boundary itself, not "--" and the boundary, because Home Assistant (aiohttp)
// names a boundary that already starts with "--" and sends it as it is. A boundary split
// across two chunks is counted once. With no boundary, any data counts once.
export function createFrameCounter(boundary) {
  if (!boundary) return (chunk) => (chunk.length ? 1 : 0);
  const delimiter = Buffer.from(boundary);
  let tail = Buffer.alloc(0);
  return (chunk) => {
    const data = Buffer.concat([tail, chunk]);
    let count = 0;
    for (let i = data.indexOf(delimiter); i !== -1; i = data.indexOf(delimiter, i + delimiter.length)) count++;
    // Keep just enough to find a delimiter that straddles this chunk and the next.
    tail = data.subarray(Math.max(0, data.length - (delimiter.length - 1)));
    return count;
  };
}

// Is a stream whose last frame came at lastFrameAt still sending at t?
export function framesFresh(lastFrameAt, t) {
  return lastFrameAt != null && t - lastFrameAt <= FRAME_FRESH_MS;
}
