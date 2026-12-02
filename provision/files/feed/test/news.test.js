// The BBC News homepage's billboard: the big full-width story the editors put above
// everything else for a major story, read from the data the page carries.
import { test } from "node:test";
import assert from "node:assert/strict";
import { newsFrom } from "../lib/news.js";
import { bbcPage, billboard } from "./fake-bbc.js";

test("a filled billboard is the story: its headline, link and whether it is a live page", () => {
  const html = bbcPage(billboard({ headline: "Sample storm closes every airport", url: "/news/live/abc123", live: true }));
  assert.deepEqual(newsFrom(html), {
    story: { headline: "Sample storm closes every airport", url: "https://www.bbc.co.uk/news/live/abc123", live: true },
  });
});

test("an article in the billboard is not live", () => {
  const html = bbcPage(billboard({ headline: "Sample treaty signed", url: "/news/articles/xyz", live: false }));
  assert.equal(newsFrom(html).story.live, false);
});

test("an empty billboard, or none on the page, is no story", () => {
  assert.deepEqual(newsFrom(bbcPage(billboard(null))), { story: null });
  assert.deepEqual(newsFrom(bbcPage(null)), { story: null });
});

test("a page without the data is an error, not a quiet day", () => {
  assert.throws(() => newsFrom("<html><body>Sorry, we are down</body></html>"), /no page data/);
  assert.throws(() => newsFrom('<script>window.__INITIAL_DATA__="{not json"</script>'), /no page data/);
});
