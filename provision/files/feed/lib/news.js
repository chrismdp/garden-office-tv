// A major story on BBC News: the billboard, the full-width story BBC's editors put above
// everything else on the News homepage when a story is big enough to take it over. On an
// ordinary day the billboard is empty or not on the page at all. The page carries its data as
// a JSON string in window.__INITIAL_DATA__, one block per part of the page; the billboard's
// block is named "billboard?...". No key, no feed: one GET of the homepage.

export const BBC_ORIGIN = "https://www.bbc.co.uk";
const INITIAL_DATA = /window\.__INITIAL_DATA__\s*=\s*("(?:[^"\\]|\\.)*")/;

// {story: {headline, url, live} or null}. Throws when the page has no data it can read, so a
// changed or broken page counts as a failed read, never as a quiet day.
export function newsFrom(html) {
  let data;
  try {
    data = JSON.parse(JSON.parse(String(html).match(INITIAL_DATA)[1])).data;
  } catch {
    data = null;
  }
  if (!data || typeof data !== "object") throw new Error("BBC News page has no page data");
  const key = Object.keys(data).find((k) => k.split("?")[0] === "billboard");
  const b = key ? data[key]?.data : null;
  if (typeof b?.headline !== "string" || !b.headline.trim()) return { story: null };
  const url = typeof b.url === "string" && b.url ? new URL(b.url, BBC_ORIGIN).href : null;
  return { story: { headline: b.headline.trim(), url, live: b.live === true } };
}

// The homepage, read and parsed. The error names what failed, never the page.
export async function fetchNews(url, fetchImpl = fetch) {
  let res;
  try {
    res = await fetchImpl(url, { headers: { "User-Agent": "garden-office-tv" }, signal: AbortSignal.timeout(20_000) });
  } catch (err) {
    throw new Error(`BBC News unreachable (${err.cause?.code ?? err.message})`);
  }
  if (!res.ok) throw new Error(`BBC News answered HTTP ${res.status}`);
  return newsFrom(await res.text());
}
