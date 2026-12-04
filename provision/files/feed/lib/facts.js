// The facts file: what Chris's Mac knows that chris-mini cannot see (his calendar, agents
// waiting for him, failed builds, posts taking off, Claude's and Codex's usage limits). A
// collector on the Mac writes /var/lib/factory-floor/facts.json whole every 2 minutes. The file is fresh for 10 minutes
// after its generated_at; older, or unreadable, it is stale and the rules it feeds raise
// nothing. No file at all (the collector not installed yet) is simply no facts.
//
// The rules get times as milliseconds, and only entries with the fields they need.

export const FACTS_FRESH_MS = 10 * 60_000;

const KINDS = new Set(["video", "in_person", "other"]);
const STATUSES = new Set(["on_time", "delayed", "cancelled"]);
const PLATFORMS = new Set(["linkedin", "twitter", "youtube", "bluesky"]);
const MACHINES = [["vps", "VPS"], ["mac", "Mac"]];

const time = (v) => (typeof v === "string" ? Date.parse(v) : NaN);
const timeOrNull = (v) => { const t = time(v); return Number.isFinite(t) ? t : null; };
const words = (v) => (typeof v === "string" && v.trim() ? v.trim() : null);
const num = (v) => (typeof v === "number" && Number.isFinite(v) ? v : null);
const list = (v) => (Array.isArray(v) ? v.filter((x) => x && typeof x === "object") : []);

function trainFrom(t) {
  if (!t || typeof t !== "object") return null;
  const departs = time(t.departs);
  if (!Number.isFinite(departs)) return null;
  return {
    departs,
    expected: timeOrNull(t.expected),
    status: STATUSES.has(t.status) ? t.status : "on_time",
    delayMin: num(t.delay_min),
    platform: t.platform == null ? null : words(String(t.platform)),
  };
}

// load: {vps: {avg: [1 min, 5 min, 15 min], cores}, mac: {...}}, each machine left out when unread.
function loadFrom(raw) {
  if (!raw || typeof raw !== "object") return [];
  return MACHINES.flatMap(([key, name]) => {
    const m = raw[key];
    const avg = Array.isArray(m?.avg) ? m.avg.map(num) : [];
    const cores = num(m?.cores);
    return avg.length === 3 && avg.every((v) => v != null) && cores > 0
      ? [{ name, one: avg[0], five: avg[1], fifteen: avg[2], cores }] : [];
  });
}

function meetingsFrom(raw) {
  return list(raw).flatMap((m) => {
    const start = time(m.start);
    const end = time(m.end);
    const title = words(m.title);
    if (!Number.isFinite(start) || !Number.isFinite(end) || !title) return [];
    const kind = KINDS.has(m.kind) ? m.kind : "other";
    return [{
      start, end, title, with: words(m.with), kind,
      leaveBy: kind === "in_person" ? timeOrNull(m.leave_by) : null,
      train: kind === "in_person" ? trainFrom(m.train) : null,
    }];
  }).sort((a, b) => a.start - b.start);
}

// text: the file's contents, or null when there is none.
export function factsFrom(text, now) {
  if (text == null) return { source: "none", fresh: false };
  let raw;
  try { raw = JSON.parse(text); } catch { return { source: "stale", fresh: false }; }
  const generated = time(raw?.generated_at);
  if (!raw || typeof raw !== "object" || Array.isArray(raw) || !Number.isFinite(generated)
    || now.getTime() - generated > FACTS_FRESH_MS) {
    return { source: "stale", fresh: false };
  }
  return {
    source: "live",
    fresh: true,
    meetings: meetingsFrom(raw.meetings),
    talksAway: list(raw.talks_away).flatMap((t) => {
      const start = time(t.start);
      const title = words(t.title);
      return Number.isFinite(start) && title ? [{ start, title, where: words(t.where) }] : [];
    }),
    agentsWaiting: list(raw.agents_waiting).flatMap((a) => {
      const since = time(a.since);
      const name = words(a.name);
      return Number.isFinite(since) && name ? [{ name, since, what: words(a.what) }] : [];
    }),
    buildsFailed: list(raw.builds_failed).flatMap((b) => {
      const at = time(b.at);
      const repo = words(b.repo);
      return Number.isFinite(at) && repo ? [{ repo, what: words(b.what), at }] : [];
    }),
    postsHot: list(raw.posts_hot).flatMap((p) => {
      const title = words(p.title);
      const reach = num(p.reach);
      const today = num(p.today);
      const usual = num(p.usual);
      return title && PLATFORMS.has(p.platform) && words(p.metric) && reach != null && today != null && usual > 0
        ? [{ title, platform: p.platform, metric: p.metric, reach, today, usual }] : [];
    }),
    // Claude's and Codex's usage limits, read whole by lib/usage.js.
    load: loadFrom(raw.load),
    usage: raw.usage && typeof raw.usage === "object" && !Array.isArray(raw.usage) ? raw.usage : null,
  };
}
