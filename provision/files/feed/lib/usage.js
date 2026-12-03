// Claude's and Codex's usage limits, one line under the factory line: for each, how much of its
// 5-hour session and of its week is used. The Mac's collector reads them (facts/facts.py) and
// sends them in the facts file:
//
//   usage: { claude: { session: { used_pct, resets_at }, week: { used_pct, resets_at } }, codex: {...} }
//
// A window whose reset has passed is empty, whatever it said when it was read (Codex's figures
// are as of its last use). From 80% a figure is high; at 100% it is full, and says when it
// opens again: a London clock time within the next day, otherwise the day.

export const USAGE_HIGH_PCT = 80;

const DAY = 24 * 60 * 60_000;
const TOOLS = [["claude", "Claude"], ["codex", "Codex"]];

const clockFormat = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Europe/London", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
});
const dayFormat = new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/London", weekday: "short" });

function windowView(raw, now) {
  if (!raw || typeof raw !== "object") return null;
  const used = raw.used_pct;
  if (typeof used !== "number" || !Number.isFinite(used)) return null;
  const resets = typeof raw.resets_at === "string" ? Date.parse(raw.resets_at) : NaN;
  if (Number.isFinite(resets) && resets <= now.getTime()) return { pct: 0, level: "", until: null };
  const pct = Math.max(0, Math.min(100, Math.round(used)));
  const level = pct >= 100 ? "full" : pct >= USAGE_HIGH_PCT ? "high" : "";
  let until = null;
  if (level === "full" && Number.isFinite(resets)) {
    until = resets - now.getTime() < DAY ? clockFormat.format(resets) : dayFormat.format(resets);
  }
  return { pct, level, until };
}

// facts: lib/facts.js's view of the file. Null when there is nothing to show.
export function usageView(facts, now) {
  if (!facts?.fresh || !facts.usage) return null;
  const tools = TOOLS.flatMap(([key, name]) => {
    const raw = facts.usage[key];
    const session = windowView(raw?.session, now);
    const week = windowView(raw?.week, now);
    return session || week ? [{ name, session, week }] : [];
  });
  return tools.length ? { source: "live", tools } : null;
}
