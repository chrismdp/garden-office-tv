// Claude's and Codex's usage limits, from the facts file: how much of each window is used, a
// window whose reset has passed counting as empty, and when a full one opens again.
import { test } from "node:test";
import assert from "node:assert/strict";
import { factsFrom } from "../lib/facts.js";
import { usageView, USAGE_HIGH_PCT } from "../lib/usage.js";

// Thursday 3 December 2026, 19:00 London (GMT).
const now = new Date("2026-12-03T19:00:00Z");
const MIN = 60_000;
const H = 60 * MIN;
const iso = (ms) => new Date(now.getTime() + ms).toISOString();
const facts = (usage) => factsFrom(JSON.stringify({ generated_at: iso(-2 * MIN), usage }), now);
const win = (used_pct, resetsIn) => ({ used_pct, resets_at: resetsIn == null ? null : iso(resetsIn) });

test("no usage, or no fresh facts, shows no line", () => {
  assert.equal(usageView(facts(undefined), now), null);
  assert.equal(usageView(facts({}), now), null);
  assert.equal(usageView(factsFrom(null, now), now), null);
  const stale = factsFrom(JSON.stringify({ generated_at: iso(-11 * MIN), usage: { claude: { session: win(40, H) } } }), now);
  assert.equal(usageView(stale, now), null);
});

test("each tool's session and week, rounded to a whole percent, Claude first", () => {
  const v = usageView(facts({
    codex: { session: win(17.6, 2 * H), week: win(30, 3 * 24 * H) },
    claude: { session: win(42.4, H), week: win(61, 2 * 24 * H) },
  }), now);
  assert.deepEqual(v.tools.map((t) => [t.name, t.session.pct, t.week.pct]), [["Claude", 42, 61], ["Codex", 18, 30]]);
  assert.equal(v.tools[0].session.level, "");
});

test("a window whose reset has passed is empty, whatever it said before", () => {
  const v = usageView(facts({ codex: { session: win(100, -5 * MIN), week: win(55, H) } }), now);
  assert.deepEqual(v.tools[0].session, { pct: 0, level: "", until: null });
  assert.equal(v.tools[0].week.pct, 55);
});

test("high from 80%; full at 100% says when it opens: a clock time today, a day further off", () => {
  assert.equal(USAGE_HIGH_PCT, 80);
  const v = usageView(facts({
    claude: { session: win(100, 2 * H + 10 * MIN), week: win(80, 4 * 24 * H) },
    codex: { session: win(79.4, H), week: win(100, 2 * 24 * H) },
  }), now);
  const [claude, codex] = v.tools;
  assert.deepEqual(claude.session, { pct: 100, level: "full", until: "21:10" });
  assert.deepEqual([claude.week.level, claude.week.until], ["high", null]);
  assert.equal(codex.session.level, "");
  assert.deepEqual(codex.week, { pct: 100, level: "full", until: "Sat" });
});

test("a tool with neither window known is left out; a missing window is a dash", () => {
  const v = usageView(facts({ claude: { session: win("lots", H) }, codex: { week: win(12, H) } }), now);
  assert.deepEqual(v.tools.map((t) => t.name), ["Codex"]);
  assert.equal(v.tools[0].session, null);
});
