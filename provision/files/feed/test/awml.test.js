import test from "node:test";
import assert from "node:assert/strict";
import { fetchAwml } from "../lib/awml.js";

const NOW = new Date("2026-12-05T12:00:00Z");
const H = 60 * 60_000;
const at = (hoursAgo) => new Date(NOW.getTime() - hoursAgo * H).toISOString();

// A stand-in for GitHub: the two searches across both repositories, each repository's queued and
// running runs, and each run's jobs.
function fakeGithub({ closed = [], merged = [], runs = {}, jobs = {}, fail = null } = {}) {
  const asked = [];
  const fetchImpl = async (url) => {
    const u = new URL(url);
    asked.push(u.pathname + u.search);
    const ok = (body) => new Response(JSON.stringify(body), { status: 200 });
    if (fail && u.pathname.includes(fail.path)) return new Response("{}", { status: fail.status });
    if (u.pathname === "/search/issues") {
      const q = u.searchParams.get("q");
      assert.match(q, /repo:chrismdp\/awml repo:chrismdp\/awml-registry$/);
      const items = q.startsWith("is:pr") ? merged : closed;
      return ok({ total_count: items.length, items });
    }
    const r = /^\/repos\/(chrismdp\/[\w-]+)\/actions\/runs$/.exec(u.pathname);
    if (r) return ok({ workflow_runs: (runs[r[1]] ?? []).filter((x) => x.status === u.searchParams.get("status")) });
    const j = /^\/repos\/(chrismdp\/[\w-]+)\/actions\/runs\/(\d+)\/jobs$/.exec(u.pathname);
    if (j) return ok({ jobs: jobs[`${j[1]}#${j[2]}`] ?? [] });
    return new Response("{}", { status: 404 });
  };
  return { fetchImpl, asked };
}

test("fetchAwml: both AWML repositories' merges and lead time over 24 hours and 7 days, and their jobs running and queued", async () => {
  const gh = fakeGithub({
    closed: [
      { created_at: at(6), closed_at: at(2) }, // today, 4 h
      { created_at: at(30), closed_at: at(20) }, // today, 10 h
      { created_at: at(100), closed_at: at(50) }, // the week only, 50 h
      { created_at: at(300), closed_at: at(200) }, // too old
    ],
    merged: [{ pull_request: { merged_at: at(1) } }, { pull_request: { merged_at: at(30) } }, { closed_at: at(60), pull_request: {} }, { pull_request: { merged_at: at(200) } }],
    runs: {
      "chrismdp/awml": [{ id: 1, status: "in_progress" }, { id: 2, status: "queued" }],
      "chrismdp/awml-registry": [{ id: 1, status: "in_progress" }],
    },
    jobs: {
      "chrismdp/awml#1": [{ status: "in_progress" }, { status: "completed" }],
      "chrismdp/awml#2": [{ status: "queued", created_at: at(0.2) }],
      "chrismdp/awml-registry#1": [{ status: "in_progress" }, { status: "queued", created_at: at(0.1) }],
    },
  });
  const a = await fetchAwml("http://github.test", "t0ken", gh.fetchImpl, NOW);
  assert.deepEqual(a.today, { leadTimeMs: 7 * H, merged: 1 });
  assert.deepEqual(a.week, { leadTimeMs: 10 * H, merged: 3 });
  assert.deepEqual([a.running, a.queued, a.oldestMs], [2, 2, 0.2 * H], "the same run id in each repository is two runs");
});

test("fetchAwml fails on an HTTP error, naming the status", async () => {
  const gh = fakeGithub({ fail: { path: "/actions/runs", status: 403 } });
  await assert.rejects(fetchAwml("http://github.test", "t0ken", gh.fetchImpl, NOW), /HTTP 403/);
});
