// The voice satellite (factory-floor-voice), as Home Assistant's Assist satellite entity tells
// it: listening for a question, thinking about it, or speaking the answer. Pure.
//
// The page shows a panel in the bottom-right tile's place while the satellite is doing any of
// these, and nothing while it is idle, unavailable, or Home Assistant is out of reach.

const WORDS = { listening: "listening", processing: "thinking", responding: "speaking" };

// What the page shows: null, or "listening", "thinking" or "speaking".
export function voiceView(haState, connected = true) {
  if (!connected) return null;
  return WORDS[haState] ?? null;
}

// Demo mode shows the panel, listening, for the last 10 seconds of each minute (the feed looks
// again every 5 seconds), so a photograph can catch it.
export function demoVoice(now) {
  return now.getUTCSeconds() >= 50 ? "listening" : null;
}
