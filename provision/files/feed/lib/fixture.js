// Sample data in See It Done's API shapes, used until a See It Done token exists.
// Names are invented. Times are relative to "now" so the day's count always looks real.

const MIN = 60_000;

export function fixture(now = new Date()) {
  const t = now.getTime();
  const iso = (ms) => new Date(ms).toISOString();
  const p = (id, name, extra = {}) => ({
    id, name, archivedAt: null, queued: false, workAsked: null, nextTask: null, ...extra,
  });
  const projects = [
    p("fx-1", "Garden Shed", { queued: true, nextTask: { id: "fx-t-a", title: "Order timber" } }),
    p("fx-2", "Recipe Index"),
    p("fx-3", "Photo Book", { workAsked: { at: iso(t - 20 * MIN) } }),
    p("fx-4", "Bike Service"),
    p("fx-5", "Tax Return", { queued: true }),
    p("fx-6", "Podcast Notes"),
    p("fx-7", "Workshop Page"),
    p("fx-8", "Reading List"),
    p("fx-9", "Old Website", { archivedAt: iso(t - 30 * 24 * 60 * MIN) }),
  ];
  const decisions = [
    { id: "fx-d1", question: "Which shed size?", projectId: "fx-1", snoozedUntil: null },
    { id: "fx-d2", question: "Print or online album?", projectId: "fx-3", snoozedUntil: null },
    { id: "fx-d3", question: "Book the workshop room?", projectId: "fx-7", snoozedUntil: null },
    { id: "fx-d4", question: "Renew the domain?", projectId: "fx-8", snoozedUntil: iso(t + 2 * 24 * 60 * MIN) },
  ];
  const tasks = [];
  for (let i = 0; i < 12; i++) {
    tasks.push({ id: `fx-t${i}`, projectId: projects[i % 8].id, doneAt: iso(t - (5 + i * 9) * MIN) });
  }
  tasks.push({ id: "fx-t-y1", projectId: "fx-2", doneAt: iso(t - 30 * 60 * MIN) });
  tasks.push({ id: "fx-t-y2", projectId: "fx-4", doneAt: iso(t - 40 * 60 * MIN) });
  return { projects, decisions, tasks };
}

// Sample goals in the shape of See It Done's /api/goals: open goals, grouped by when they fall
// due, only the groups that have any.
export function goalsFixture() {
  const g = (id, title, projectName = null) => ({ id, title, state: "open", dueDate: null, projectName, updatedAt: null });
  return [
    { id: "missed", label: "Missed", goals: [g("fx-g1", "Send the shed order", "Garden Shed")] },
    { id: "today", label: "Today", goals: [g("fx-g2", "Choose the photo book cover", "Photo Book"), g("fx-g3", "Book the bike service", "Bike Service")] },
    { id: "week", label: "This week", goals: [
      g("fx-g4", "File the tax return", "Tax Return"), g("fx-g5", "Index the soup recipes", "Recipe Index"),
      g("fx-g6", "Record the first podcast episode", "Podcast Notes"), g("fx-g7", "Publish the workshop page", "Workshop Page"),
      g("fx-g8", "Lay the shed base", "Garden Shed"),
    ] },
    { id: "month", label: "This month", goals: [g("fx-g9", "Print the photo book", "Photo Book")] },
    { id: "quarter", label: "This quarter", goals: [g("fx-g10", "Run the first workshop", "Workshop Page"), g("fx-g11", "Ten podcast episodes out", "Podcast Notes")] },
    { id: "year", label: "This year", goals: [g("fx-g12", "Finish the garden", "Garden Shed")] },
    { id: "later", label: "Later", goals: [g("fx-g13", "Learn to bake bread")] },
  ];
}

// Sample factory figures and flow, in the shapes lib/factory.js reads from GitHub, used until a
// GitHub token exists.
export function factoryFixture() {
  const MIN = 60_000;
  return {
    needsMe: 1, needsMeItems: [{ number: 12, title: "Pick the photo book cover" }],
    held: 1, openIssues: 9, oldestPullMs: 5 * 60 * MIN, sweepAt: null, sweepLate: false,
    buildsFixes: 2, limits: { starts: 6, machine: 10 },
    stuck: 1, stuckReason: "Fix the photo book export", new: 4, building: 3, inReview: 2,
    queues: { machine: { running: 3, queued: 2, oldestMs: 4 * MIN }, mac: { running: 1, queued: 1, oldestMs: 2 * MIN }, vps: { running: 0, queued: 0, oldestMs: null } },
    late: null,
  };
}
export function flowFixture() {
  const H = 60 * 60_000;
  return {
    week: { leadTimeMs: 5 * H, merged: 17, days: 7 },
    month: { leadTimeMs: 31 * H, merged: 64, days: 30 },
    allTime: { leadTimeMs: 23 * H, merged: 412, days: 200 },
  };
}
export function awmlFixture() {
  const H = 60 * 60_000;
  return {
    flow: {
      week: { leadTimeMs: 2 * H, merged: 9, days: 7 },
      month: { leadTimeMs: 7 * H, merged: 31, days: 30 },
      allTime: { leadTimeMs: 6 * H, merged: 58, days: 90 },
    },
    running: 2, queued: 0, oldestMs: null,
  };
}
