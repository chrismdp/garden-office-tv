// Scenes for factory-floor-test: for each exception rule, fresh made-up data that raises
// it. The feed runs the real rule on the scene, so the board shows the rule's own line.
// Only the test hook uses these; they never mix with the data the rules read.

const MIN = 60_000;
const DAY = 24 * 60 * MIN;
const home = (extra) => ({ fresh: true, plug: "EV Connected", chrisHome: true, soc: 60, weather: "cloudy", ...extra });
const world = (extra) => ({ fresh: true, decisions: [], projects: [], lastDoneAt: {}, ...extra });
const facts = (extra) => ({ fresh: true, meetings: [], talksAway: [], agentsWaiting: [], buildsFailed: [], postsHot: [], load: [], ...extra });

// The still for the parcel scene: the package camera's own when Home Assistant is there (the
// feed fetches it when the scene is raised), or this drawing of a box on a doorstep.
export const PARCEL_SAMPLE_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 300">
<defs><linearGradient id="g" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#4a4d52"/><stop offset="1" stop-color="#2c2e32"/></linearGradient></defs>
<rect width="400" height="300" fill="url(#g)"/>
<g stroke="#3a3c40" stroke-width="3"><path d="M0 100 H400 M0 200 H400 M130 0 V100 M270 0 V100 M60 100 V200 M200 100 V200 M340 100 V200 M130 200 V300 M270 200 V300"/></g>
<rect x="70" y="150" width="260" height="120" rx="8" fill="#26292d"/>
<path d="M150 118 L250 96 L318 138 L218 162 Z" fill="#c9a26d"/>
<path d="M150 118 L218 162 L218 238 L150 196 Z" fill="#a9824f"/>
<path d="M218 162 L318 138 L318 212 L218 238 Z" fill="#b88f5a"/>
<path d="M182 111 L282 89 L292 95 L192 117 Z M194 140 L192 117 L200 112 L202 145 Z" fill="#e6dcc8" opacity="0.85"/>
</svg>`;

// since: when the scene was raised, so a countdown in it runs down as the real one would.
export const SCENARIOS = {
  leave: (now, since = now) => ({
    now,
    facts: facts({ meetings: [{
      start: since.getTime() + 95 * MIN, end: since.getTime() + 155 * MIN, title: "Workshop at Acme", with: "Acme", kind: "in_person",
      leaveBy: since.getTime() + 18 * MIN,
      train: { departs: since.getTime() + 34 * MIN, expected: since.getTime() + 46 * MIN, status: "delayed", delayMin: 12, platform: "2" },
    }] }),
  }),
  meeting: (now, since = now) => ({
    now,
    facts: facts({ meetings: [{ start: since.getTime() + 7.5 * MIN, end: since.getTime() + 37.5 * MIN, title: "Design review", with: "Sarah", kind: "video", leaveBy: null, train: null }] }),
  }),
  agent: (now) => ({
    now,
    facts: facts({ agentsWaiting: [
      { name: "Ada", since: now.getTime() - 35 * MIN, what: "Which venue for Thursday?" },
      { name: "Max", since: now.getTime() - 22 * MIN, what: null },
    ] }),
  }),
  build: (now) => ({ now, facts: facts({ buildsFailed: [{ repo: "seeitdone", what: "Deploy", at: now.getTime() - 18 * MIN }] }) }),
  // The talk card shows from 08:00 to 21:00 London: this scene is set at midday.
  talk: () => ({
    now: new Date("2026-01-15T12:00:00Z"),
    facts: facts({ talksAway: [{ start: Date.parse("2026-01-16T10:00:00Z"), title: "AI for engineering leaders", where: "London" }] }),
  }),
  // Both machines busy: the VPS the more so for its size.
  load: (now) => ({ now, facts: facts({ load: [
    { name: "VPS", one: 9.6, five: 7.2, fifteen: 4.1, cores: 4 },
    { name: "Mac", one: 13.2, five: 12.4, fifteen: 8.3, cores: 10 },
  ] }) }),
  post: (now) => ({ now, facts: facts({ postsHot: [{ title: "Most AI pilots fail for one boring reason", platform: "linkedin", metric: "impressions", reach: 2415, today: 1288, usual: 157 }] }) }),
  news: (now, since = now) => ({
    now,
    news: { fresh: true, since: since.getTime() - 12 * MIN, story: { headline: "Sample storm closes every airport in the country", url: null, live: true } },
  }),
  parcel: (now, since = now) => ({ now, parcel: { at: since.getTime() - 4 * MIN, image: "/parcel?test" } }),
  rain: (now) => ({
    now,
    home: home(),
    forecast: { fetchedAt: now.getTime(), hourly: [{ datetime: new Date(now.getTime() + 20 * MIN).toISOString(), condition: "rainy" }] },
  }),
  // The car rule looks at the time of day: this scene is set on a winter evening.
  car: () => ({ now: new Date("2026-01-15T22:30:00Z"), home: home({ plug: "EV Disconnected" }) }),
  // A machine.dev job queued 12 minutes, three before machine.dev drops it.
  queue: (now) => ({ now, factory: { fresh: true, late: { name: "server", run: "Add a dark mode to the settings page", waitMs: 12 * MIN } } }),
  // Two pieces of work stuck in the build factory: the oldest's title, and one more.
  factory: (now) => ({ now, factory: { fresh: true, stuck: 2, stuckReason: "Goals migration fails on the live database" } }),
  stuck: (now) => ({
    now,
    // A long name, as real ones are: the card cuts the name short, never the day count.
    world: world({ projects: [{ id: "x", name: "Friday pub walk: Box Hill and back by the North Downs Way", queued: true, queuedAt: new Date(now.getTime() - 4.2 * DAY).toISOString() }] }),
  }),
};
