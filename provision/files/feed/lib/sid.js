// See It Done: fetch the three read-only routes and boil them down to what the TV shows.

export const STALE_AFTER_MS = 5 * 60_000;

const londonFormat = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Europe/London", year: "numeric", month: "2-digit", day: "2-digit",
});

// The calendar day in London, as YYYY-MM-DD.
export function londonDay(date) {
  return londonFormat.format(date);
}

export function summarise({ projects, decisions, tasks }, now) {
  const today = londonDay(now);
  const active = projects.filter((p) => p.archivedAt == null);
  // The last task done in each project, for the stuck-project exception.
  const lastDoneAt = {};
  for (const t of tasks) {
    if (t.doneAt == null || t.projectId == null) continue;
    const id = String(t.projectId);
    if (!(id in lastDoneAt) || Date.parse(t.doneAt) > Date.parse(lastDoneAt[id])) lastDoneAt[id] = t.doneAt;
  }
  return {
    projects: active.map((p) => ({ id: String(p.id), name: String(p.name ?? ""), busy: Boolean(p.queued) || p.workAsked != null })),
    decisions: decisions
      .filter((d) => d.snoozedUntil == null || new Date(d.snoozedUntil) <= now)
      .map((d) => ({ id: String(d.id), question: String(d.question ?? ""), projectId: d.projectId ?? null, createdAt: d.createdAt ?? null })),
    tasksDoneToday: tasks.filter((t) => t.doneAt != null && londonDay(new Date(t.doneAt)) === today).length,
    queue: active
      .filter((p) => p.queued)
      .map((p) => ({ id: String(p.id), name: String(p.name ?? ""), queued: true, queuedAt: p.queuedAt ?? null })),
    lastDoneAt,
  };
}

// Holds the last good world. It turns stale when the last success (or the start, if there
// has been none) is more than STALE_AFTER_MS old. A failure answers true when it is news (the
// first of an outage, or a different one), so the feed logs it once rather than every poll.
export function createWorldSource({ startedAt, staleAfterMs = STALE_AFTER_MS }) {
  let world = null;
  let lastGoodAt = null;
  let error = null;
  return {
    succeed(next, t) { world = next; lastGoodAt = t; error = null; },
    fail(err, t) {
      void t;
      const message = String(err?.message ?? err);
      const news = message !== error;
      error = message;
      return news;
    },
    view(t) {
      return { world, stale: t - (lastGoodAt ?? startedAt) > staleAfterMs, lastGoodAt, error };
    },
  };
}

const ROUTES = {
  projects: "/api/projects",
  decisions: "/api/decisions?state=open",
  tasks: "/api/tasks?state=done",
};

export async function fetchWorld(baseUrl, token, fetchImpl = fetch) {
  const base = baseUrl.replace(/\/+$/, "");
  const get = async (key) => {
    const res = await fetchImpl(base + ROUTES[key], {
      headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
      signal: AbortSignal.timeout(15_000),
    });
    // The error names the route and status only: never the URL's query or the headers.
    if (!res.ok) throw new Error(`See It Done ${ROUTES[key]} answered HTTP ${res.status}`);
    const body = await res.json();
    if (!Array.isArray(body?.[key])) throw new Error(`See It Done ${ROUTES[key]} has no ${key} list`);
    return body[key];
  };
  const [projects, decisions, tasks] = await Promise.all([get("projects"), get("decisions"), get("tasks")]);
  return { projects, decisions, tasks };
}

// Chris's open goals, grouped by when they fall due: {"groups": [{id, label, goals: [...]}]},
// the groups in order (missed, today, week, month, quarter, year, later), only those with goals.
const GOALS = "/api/goals?show=mine";
export async function fetchGoals(baseUrl, token, fetchImpl = fetch) {
  const res = await fetchImpl(baseUrl.replace(/\/+$/, "") + GOALS, {
    headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) throw new Error(`See It Done ${GOALS} answered HTTP ${res.status}`);
  const body = await res.json();
  if (!Array.isArray(body?.groups)) throw new Error(`See It Done ${GOALS} has no groups list`);
  return body.groups;
}

// The goals as the page draws them: today (missed ones first, flagged overdue), then the
// titles for the week, the month, the quarter and the year, each in See It Done's order. Later goals are left out.
// ids: each goal's task id, in the same places, or null (the phone links each goal to it).
export function goalsFrom(groups) {
  const goalsIn = (id) => groups.filter((g) => g?.id === id).flatMap((g) => g.goals ?? []);
  const titles = (id) => goalsIn(id).map((x) => String(x.title ?? ""));
  const ids = (id) => goalsIn(id).map((x) => (x.id == null ? null : String(x.id)));
  return {
    today: [
      ...titles("missed").map((title) => ({ title, overdue: true })),
      ...titles("today").map((title) => ({ title, overdue: false })),
    ],
    week: titles("week"),
    month: titles("month"),
    quarter: titles("quarter"),
    year: titles("year"),
    ids: { today: [...ids("missed"), ...ids("today")], week: ids("week"), month: ids("month"), quarter: ids("quarter"), year: ids("year") },
  };
}
