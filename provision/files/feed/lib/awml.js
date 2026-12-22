// The AWML factories (chrismdp/awml and chrismdp/awml-registry), read straight from GitHub every
// 2 minutes, so the screen can set them beside See It Done's: the pull requests merged and the
// lead time over the last 7 days (what is older comes from fetchHistory, once a day), and the jobs running and queued on their
// runners (GitHub's own). Read-only, with the same token as See It Done's factory, which must also
// see these two repositories. Unlike See It Done's flow, the factory's own workflow changes are
// counted: in these repositories the workflows are the product.
import { getJson, flowWindow, flowRead, mergedAt } from "./factory.js";

export const AWML_REPOS = ["chrismdp/awml", "chrismdp/awml-registry"];
const PER_PAGE = 100;
const MOST = 1000; // GitHub's search gives no more than this
const MOST_RUNS = 20;

// {recent}, the last 7 days as fetchFlow's; and {running, queued, oldestMs}, the
// jobs running and waiting across both repositories and the oldest wait.
export async function fetchAwml(baseUrl, token, fetchImpl = fetch, now = new Date(), repos = AWML_REPOS) {
  const base = baseUrl.replace(/\/+$/, "");
  const t = now.getTime();
  const w = flowWindow(now);
  const where = repos.map((r) => `repo:${r}`).join(" ");
  const searchAll = async (query) => {
    const items = [];
    for (let page = 1; ; page++) {
      const body = await getJson(`${base}/search/issues?q=${encodeURIComponent(`${query} ${where}`)}&per_page=${PER_PAGE}&page=${page}`, "search", token, fetchImpl);
      if (!Number.isInteger(body?.total_count) || !Array.isArray(body.items)) throw new Error("GitHub search has no items");
      items.push(...body.items);
      if (body.items.length < PER_PAGE || items.length >= Math.min(body.total_count, MOST)) return items;
    }
  };
  const runs = async (repo, status) => {
    const body = await getJson(`${base}/repos/${repo}/actions/runs?per_page=100&status=${status}`, "workflow runs", token, fetchImpl);
    if (!Array.isArray(body?.workflow_runs)) throw new Error("GitHub workflow runs has no list");
    return body.workflow_runs.map((r) => ({ ...r, repo }));
  };
  const [closed, merged, ...active] = await Promise.all([
    searchAll(`is:issue is:closed reason:completed closed:>=${w.since}`),
    searchAll(`is:pr is:merged merged:>=${w.since}`),
    ...repos.flatMap((repo) => [runs(repo, "queued"), runs(repo, "in_progress")]),
  ]);
  const inWeek = (at) => at >= w.week && at <= t;
  const recent = flowRead(t, w.week, merged.filter((p) => inWeek(mergedAt(p))), closed.filter((i) => inWeek(Date.parse(i?.closed_at))));

  const unique = [...new Map(active.flat().map((r) => [`${r.repo}#${r.id}`, r])).values()].slice(0, MOST_RUNS);
  const jobs = (await Promise.all(unique.map(async (r) => {
    const body = await getJson(`${base}/repos/${r.repo}/actions/runs/${r.id}/jobs?per_page=100`, "jobs", token, fetchImpl);
    if (!Array.isArray(body?.jobs)) throw new Error("GitHub jobs has no list");
    return body.jobs;
  }))).flat();
  let running = 0;
  let queued = 0;
  let oldestMs = null;
  for (const j of jobs) {
    if (j.status === "in_progress") running++;
    else if (["queued", "pending", "requested", "waiting"].includes(j.status)) {
      queued++;
      const waited = t - Date.parse(j.created_at ?? j.started_at);
      if (Number.isFinite(waited) && (oldestMs == null || waited > oldestMs)) oldestMs = waited;
    }
  }
  return { recent, running, queued, oldestMs };
}
