// Spotify Connect, as librespot tells it. Pure.
//
// librespot (factory-floor-spotify) runs factory-floor-spotify-event for every player event,
// which posts librespot's own fields to the feed: { event, name, artists, album, showName,
// covers, positionMs, durationMs }. The page shows what is playing while it plays, and for a few
// seconds after a pause or the end of a track, so skipping a track never makes it blink.

export const PAUSE_HOLD_MS = 8000;
// A track still "playing" this long after it should have ended means librespot went away
// without saying so: the page stops showing it.
export const OVERRUN_MS = 60_000;
const MAX_TEXT = 200;

export function initialSpotify() {
  return { track: null, playing: false, since: null, endsAt: null };
}

const text = (v) => (typeof v === "string" ? v.trim().slice(0, MAX_TEXT) : "");
const ms = (v) => {
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? n : null;
};

// Only Spotify's own image host, so the page never loads anything else. Spotify gives each
// cover at 640, 300 and 64 pixels square, named by a size code: the largest one there is.
const COVER = /^https:\/\/i\.scdn\.co\/image\/([0-9a-f]{40})$/;
const SIZES = ["b273", "1e02", "4851"]; // 640, 300, 64
export function pickCover(covers) {
  const list = (Array.isArray(covers) ? covers : typeof covers === "string" ? covers.split("\n") : [])
    .map((c) => (typeof c === "string" ? c.trim() : ""))
    .filter((c) => COVER.test(c));
  const rank = (url) => {
    const i = SIZES.indexOf(url.match(COVER)[1].slice(12, 16));
    return i === -1 ? SIZES.length : i;
  };
  return list.sort((a, b) => rank(a) - rank(b))[0] ?? null;
}

// The next state after one event from librespot at time t.
export function stepSpotify(state, body, t) {
  const event = text(body?.event);
  const position = ms(body?.positionMs);
  switch (event) {
    case "track_changed": {
      const artists = text(body.artists).split("\n").map((a) => a.trim()).filter(Boolean);
      const by = artists.length ? artists.join(", ") : text(body.showName);
      const name = text(body.name);
      if (!name) return state;
      const track = { title: name, by, art: pickCover(body.covers), durationMs: ms(body.durationMs) };
      return { ...state, track, endsAt: endOf(track, state.playing ? 0 : null, t) ?? state.endsAt };
    }
    case "playing":
    case "seeked":
    case "position_correction":
      if (event !== "playing" && !state.playing) return { ...state, endsAt: null };
      return { ...state, playing: true, since: t, endsAt: endOf(state.track, position ?? 0, t) };
    case "paused":
    case "end_of_track":
      return { ...state, playing: false, since: t, endsAt: null };
    case "stopped":
    case "session_disconnected":
      return initialSpotify();
    default:
      return state;
  }
}

function endOf(track, position, t) {
  if (!track?.durationMs || position == null) return null;
  return t - position + track.durationMs;
}

// What the page shows: null, or { title, by, art, playing }.
export function spotifyView(state, t) {
  if (!state.track) return null;
  if (state.playing && state.endsAt != null && t > state.endsAt + OVERRUN_MS) return null;
  if (!state.playing && (state.since == null || t - state.since > PAUSE_HOLD_MS)) return null;
  const { title, by, art } = state.track;
  return { title, by, art, playing: state.playing };
}
