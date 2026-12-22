// A stand-in for GitHub's REST API, enough for the factory: issue search by the query string
// (answering total_count and made-up items, or the ones it is given), the closed and merged
// searches the flow table pages through (filtered by UTC date, as GitHub's date qualifiers are),
// the open pull requests, and the Actions runs (by status or creation time), land.yml's runs and
// each run's jobs. It records every request's path, query and headers, and can be told to fail.
import http from "node:http";

const REPO = " repo:chrismdp/seeitdone";
const CLOSED = /^is:issue is:closed reason:completed closed:>=(\d{4}-\d{2}-\d{2})$/;
const CLOSED_RANGE = /^is:issue is:closed reason:completed closed:(\d{4}-\d{2}-\d{2})\.\.(\d{4}-\d{2}-\d{2})$/;
const MOST = 1000; // as GitHub: no page past the first 1000 results
const MERGED = /^is:pr is:merged merged:>=(\d{4}-\d{2}-\d{2})$/;
const MERGED_RANGE = /^is:pr is:merged merged:(\d{4}-\d{2}-\d{2})\.\.(\d{4}-\d{2}-\d{2})$/;

export async function startFakeGithub({ counts = {}, stuckTitle = "Stuck one", pulls = [], closed = [], merged = [], found = {}, files = {}, timelines = {}, runs = [], lands = [], jobs = {}, asked = [], comments = {}, commits = {}, sweeps = [], factoryFiles = {}, createdAt = "2026-05-01T09:00:00Z" } = {}) {
  const fake = {
    counts, stuckTitle, pulls,
    runs, // workflow runs: [{id, status, created_at, head_branch, display_title}]
    lands, // land.yml's runs, newest first
    jobs, // a run's jobs, by its id
    asked, // open issues and pull requests labelled needs-chris
    comments, // an issue's or pull request's comments, by its number
    commits, // a commit's committer date, by its sha
    sweeps, // sweep.yml's runs, newest first
    factoryFiles, // the text of a file on main, by its path

    files, // a pull request's changed files' names, by its number; none when not given
    timelines, // an issue's timeline events, by its number; none when not given
    found, // a count search's items, by query, in place of the one made up from its count
    closed, // issues closed as completed: [{created_at, closed_at}]
    merged, // merged pull requests: [{closed_at, pull_request: {merged_at}}]
    requests: [],
    failWith: null, // an HTTP status to answer every request with, or null
    failListsWith: null, // an HTTP status to answer the closed and merged searches with, or null
    failLookupsWith: null, // an HTTP status to answer the files and timeline requests with, or null
    failCommitsWith: null, // an HTTP status to answer a pull request's commits with, or null
    failFilesWith: null, // an HTTP status to answer the file contents requests with, or null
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
      // Made up: issues 1 to total, opened a day apart from the start of 2026, the first named
      // stuckTitle when it is the build search.
      const madeUp = Array.from({ length: Math.min(total, 100) }, (_, i) => ({
        number: i + 1, title: i === 0 && q === Q.build ? fake.stuckTitle : "An issue",
        created_at: new Date(Date.UTC(2026, 0, 1 + i)).toISOString(), labels: [],
      }));
      const items = (fake.found[q] ?? madeUp).slice(0, Number(url.searchParams.get("per_page") ?? 30));
      return send(200, { total_count: total, incomplete_results: false, items });
    }
    if (url.pathname === "/repos/chrismdp/seeitdone") return send(200, { full_name: "chrismdp/seeitdone", created_at: createdAt });
    if (url.pathname === "/repos/chrismdp/seeitdone/pulls") return send(200, fake.pulls);
    if (url.pathname === "/repos/chrismdp/seeitdone/actions/runs") {
      const status = url.searchParams.get("status");
      const created = /^>=(.+)$/.exec(url.searchParams.get("created") ?? "")?.[1];
      const list = fake.runs.filter((r) => (!status || r.status === status) && (!created || r.created_at >= created));
      return send(200, { total_count: list.length, workflow_runs: list.slice(0, 100) });
    }
    if (url.pathname === "/repos/chrismdp/seeitdone/issues" && url.searchParams.get("labels") === "needs-chris") return send(200, fake.asked);
    const commentsOf = /^\/repos\/chrismdp\/seeitdone\/issues\/(\d+)\/comments$/.exec(url.pathname);
    if (commentsOf) {
      const all = fake.comments[commentsOf[1]] ?? [];
      const page = Number(url.searchParams.get("page") ?? 1);
      return send(200, all.slice((page - 1) * 100, page * 100));
    }
    const pullCommits = /^\/repos\/chrismdp\/seeitdone\/pulls\/(\d+)\/commits$/.exec(url.pathname);
    if (pullCommits && fake.failCommitsWith) return send(fake.failCommitsWith, { message: "Resource not accessible by personal access token" });
    if (pullCommits) {
      const sha = fake.pulls.find((p) => String(p.number) === pullCommits[1])?.head?.sha;
      return send(200, fake.commits[sha] ? [{ sha, commit: { committer: { date: fake.commits[sha] } } }] : []);
    }
    if (url.pathname === "/repos/chrismdp/seeitdone/actions/workflows/sweep.yml/runs") return send(200, { total_count: fake.sweeps.length, workflow_runs: fake.sweeps.slice(0, 1) });
    const content = /^\/repos\/chrismdp\/seeitdone\/contents\/(.+)$/.exec(url.pathname);
    if (content && fake.failFilesWith) return send(fake.failFilesWith, { message: "Resource not accessible by personal access token" });
    if (content) return send(200, { path: content[1], encoding: "base64", content: Buffer.from(fake.factoryFiles[content[1]] ?? "").toString("base64") });
    if (url.pathname === "/repos/chrismdp/seeitdone/actions/workflows/land.yml/runs") return send(200, { total_count: fake.lands.length, workflow_runs: fake.lands });
    const jobsOf = /^\/repos\/chrismdp\/seeitdone\/actions\/runs\/(\d+)\/jobs$/.exec(url.pathname);
    if (jobsOf) return send(200, { total_count: (fake.jobs[jobsOf[1]] ?? []).length, jobs: fake.jobs[jobsOf[1]] ?? [] });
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

// The searches the factory sends every 2 minutes, with today's live numbers.
export const Q = {
  open: "is:issue is:open repo:chrismdp/seeitdone",
  held: "is:issue is:open is:blocked repo:chrismdp/seeitdone",
  new: "is:issue is:open -label:build -label:later -label:needs-chris -is:blocked repo:chrismdp/seeitdone",
  build: "is:issue is:open label:build -label:needs-chris -is:blocked repo:chrismdp/seeitdone",
};
export const LIVE_COUNTS = {
  [Q.open]: 11,
  [Q.held]: 0,
  [Q.new]: 4,
  [Q.build]: 8,
};

export const pull = (ref, extra = {}) => ({ number: 1, title: `Pull request on ${ref}`, created_at: "2026-06-01T00:00:00Z", labels: [], head: { ref }, ...extra });
// A workflow run, `minutes` before `now`: {status, conclusion, head_branch, display_title}.
let runIds = 100;
export const run = (now, minutes, extra = {}) => ({
  id: runIds++, status: "completed", conclusion: "success", head_branch: "main", display_title: "A run",
  created_at: new Date(now.getTime() - minutes * 60_000).toISOString(), ...extra,
});
// A job on a run, waiting since `minutes` before `now`, on a runner with these labels.
export const job = (now, minutes, labels, extra = {}) => ({
  name: "server", status: "queued", labels, created_at: new Date(now.getTime() - minutes * 60_000).toISOString(), ...extra,
});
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

// A comment on an issue or pull request, by `login`, at `at`.
export const comment = (login, body, at) => ({ user: { login }, body, created_at: at });
