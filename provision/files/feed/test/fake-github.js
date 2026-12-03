// A stand-in for GitHub's REST API, enough for the factory: issue search by the query string
// (answering total_count and the first item), the closed and merged searches the flow table
// pages through (filtered by UTC date, as GitHub's date qualifiers are), and the open pull
// requests. It records every request's path, query and headers, and can be told to fail.
import http from "node:http";

const REPO = " repo:chrismdp/seeitdone";
const CLOSED = /^is:issue is:closed reason:completed closed:>=(\d{4}-\d{2}-\d{2})$/;
const CLOSED_RANGE = /^is:issue is:closed reason:completed closed:(\d{4}-\d{2}-\d{2})\.\.(\d{4}-\d{2}-\d{2})$/;
const MOST = 1000; // as GitHub: no page past the first 1000 results
const MERGED = /^is:pr is:merged merged:>=(\d{4}-\d{2}-\d{2})$/;
const MERGED_RANGE = /^is:pr is:merged merged:(\d{4}-\d{2}-\d{2})\.\.(\d{4}-\d{2}-\d{2})$/;

export async function startFakeGithub({ counts = {}, stuckTitle = "Stuck one", pulls = [], closed = [], merged = [], found = {}, files = {}, timelines = {} } = {}) {
  const fake = {
    counts, stuckTitle, pulls,
    files, // a pull request's changed files' names, by its number; none when not given
    timelines, // an issue's timeline events, by its number; none when not given
    found, // a count search's items, by query, in place of the one made up from its count
    closed, // issues closed as completed: [{created_at, closed_at}]
    merged, // merged pull requests: [{closed_at, pull_request: {merged_at}}]
    requests: [],
    failWith: null, // an HTTP status to answer every request with, or null
    failListsWith: null, // an HTTP status to answer the closed and merged searches with, or null
    failLookupsWith: null, // an HTTP status to answer the files and timeline requests with, or null
  };
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, "http://github.test");
    fake.requests.push({ path: url.pathname, params: Object.fromEntries(url.searchParams), headers: req.headers });
    const send = (status, body) => {
      res.writeHead(status, { "Content-Type": "application/json" });
      res.end(JSON.stringify(body));
    };
    if (fake.failWith) return send(fake.failWith, { message: "API rate limit exceeded" });
    if (url.pathname === "/search/issues") {
      const q = url.searchParams.get("q");
      // As GitHub: an issue search must say whether it wants issues or pull requests.
      if (!/(^| )is:(issue|pr|pull-request)( |$)/.test(q)) return send(422, { message: "Query must include 'is:issue' or 'is:pull-request'" });
      const bare = q.endsWith(REPO) ? q.slice(0, -REPO.length) : null;
      const range = bare && CLOSED_RANGE.exec(bare);
      const mergedRange = bare && MERGED_RANGE.exec(bare);
      const listed = bare && (range ? ["closed", range[1], range[2]]
        : mergedRange ? ["merged", mergedRange[1], mergedRange[2]]
        : CLOSED.exec(bare) ? ["closed", CLOSED.exec(bare)[1], "9999-12-31"]
        : MERGED.exec(bare) ? ["merged", MERGED.exec(bare)[1], "9999-12-31"] : null);
      if (listed) {
        if (fake.failListsWith) return send(fake.failListsWith, { message: "Server Error" });
        const [list, since, until] = listed;
        const when = (item) => (list === "closed" ? item.closed_at : item.pull_request?.merged_at ?? item.closed_at);
        const all = fake[list].filter((item) => when(item).slice(0, 10) >= since && when(item).slice(0, 10) <= until);
        if (url.searchParams.get("sort") === "created" && url.searchParams.get("order") === "asc") {
          all.sort((a, b) => (a.created_at ?? when(a)).localeCompare(b.created_at ?? when(b)));
        }
        const perPage = Number(url.searchParams.get("per_page") ?? 30);
        const page = Number(url.searchParams.get("page") ?? 1);
        if ((page - 1) * perPage >= MOST) return send(422, { message: "Only the first 1000 search results are available" });
        return send(200, { total_count: all.length, incomplete_results: false, items: all.slice((page - 1) * perPage, page * perPage) });
      }
      if (!(q in fake.counts)) return send(422, { message: `unexpected query ${q}` });
      const total = fake.counts[q];
      const madeUp = total > 0 ? [{ number: 1, title: q.includes("label:stuck") && !q.includes("-label:stuck") ? fake.stuckTitle : "An issue" }] : [];
      const items = (fake.found[q] ?? madeUp).slice(0, Number(url.searchParams.get("per_page") ?? 30));
      return send(200, { total_count: total, incomplete_results: false, items });
    }
    if (url.pathname === "/repos/chrismdp/seeitdone/pulls") return send(200, fake.pulls);
    const lookup = /^\/repos\/chrismdp\/seeitdone\/(?:pulls\/(\d+)\/files|issues\/(\d+)\/timeline)$/.exec(url.pathname);
    if (lookup) {
      if (fake.failLookupsWith) return send(fake.failLookupsWith, { message: "Server Error" });
      const all = lookup[1] ? (fake.files[lookup[1]] ?? []).map((filename) => ({ filename })) : fake.timelines[lookup[2]] ?? [];
      const perPage = Number(url.searchParams.get("per_page") ?? 30);
      const page = Number(url.searchParams.get("page") ?? 1);
      return send(200, all.slice((page - 1) * perPage, page * perPage));
    }
    return send(404, { message: "Not Found" });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  fake.url = `http://127.0.0.1:${server.address().port}`;
  fake.close = () => new Promise((resolve) => { server.closeAllConnections(); server.close(resolve); });
  return fake;
}

// The searches the factory sends every minute, with today's live numbers.
export const Q = {
  assignedIssues: "is:issue is:open assignee:chrismdp repo:chrismdp/seeitdone",
  assignedPulls: "is:pr is:open assignee:chrismdp repo:chrismdp/seeitdone",
  new: "is:issue is:open -label:build -label:later -label:stuck comments:0 repo:chrismdp/seeitdone",
  refining: "is:issue is:open -label:build -label:later -label:stuck comments:>0 repo:chrismdp/seeitdone",
  ready: "is:issue is:open label:build -label:working repo:chrismdp/seeitdone",
  building: "is:issue is:open label:working repo:chrismdp/seeitdone",
  stuck: "is:issue is:open label:stuck repo:chrismdp/seeitdone",
};
export const LIVE_COUNTS = {
  [Q.assignedIssues]: 1,
  [Q.assignedPulls]: 0,
  [Q.new]: 4,
  [Q.refining]: 5,
  [Q.ready]: 8,
  [Q.building]: 3,
  [Q.stuck]: 1,
};

export const pull = (ref) => ({ number: 1, head: { ref } });
// An issue or pull request found by a search, last updated at `updatedAt`.
export const found = (number, title, updatedAt) => ({ number, title, updated_at: updatedAt });
// An issue closed as completed, opened `hours` before it closed.
export const closedIssue = (closedAt, hours, number = 1) => ({
  number, created_at: new Date(Date.parse(closedAt) - Math.round(hours * 3_600_000)).toISOString(), closed_at: closedAt,
});
export const mergedPull = (mergedAt, number = 1) => ({ number, closed_at: mergedAt, pull_request: { merged_at: mergedAt } });
// A timeline event: a pull request in `repo` that mentions the issue, merged at `mergedAt`.
export const mentionedBy = (number, mergedAt, repo = "chrismdp/seeitdone") => ({
  event: "cross-referenced",
  source: { type: "issue", issue: { number, repository: { full_name: repo }, pull_request: { merged_at: mergedAt } } },
});
