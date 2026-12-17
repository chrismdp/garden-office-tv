// The major-news card: BBC News has a story in its homepage billboard, shown for the first
// hours the feed sees it, and only from a fresh read of the page.
import { test } from "node:test";
import assert from "node:assert/strict";
import { newsRule, RANK, NEWS_FOR_MS, trackStory } from "../lib/exceptions.js";

const M = 60_000;
const now = new Date("2026-12-02T14:30:00Z");
const story = { headline: "Sample storm closes every airport", url: "https://www.bbc.co.uk/news/live/abc", live: true };
const news = (extra) => ({ fresh: true, story, since: now.getTime() - 25 * M, ...extra });

test("news: a story in the BBC billboard raises a card with its headline and since when", () => {
  assert.deepEqual(newsRule({ news: news(), now }), {
    id: "news", rank: RANK.news, text: "Sample storm closes every airport", why: "Leading BBC News since 14:05",
    url: "https://www.bbc.co.uk/news/live/abc",
  });
});

test("news: the card goes once the story has led for its hours, or leaves the billboard", () => {
  assert.equal(newsRule({ news: news({ since: now.getTime() - NEWS_FOR_MS }), now }), null);
  assert.ok(newsRule({ news: news({ since: now.getTime() - NEWS_FOR_MS + M }), now }));
  assert.equal(newsRule({ news: news({ story: null }), now }), null);
});

test("news: a stale read, or none, raises nothing", () => {
  assert.equal(newsRule({ news: news({ fresh: false }), now }), null);
  assert.equal(newsRule({ news: null, now }), null);
});

test("trackStory keeps when a story first led, by its link, through headline rewrites", () => {
  const t = now.getTime();
  const first = trackStory(null, { story }, t);
  assert.deepEqual(first, { key: story.url, since: t });
  assert.equal(trackStory(first, { story: { ...story, headline: "Storm: airports reopen" } }, t + 60 * M), first);
  const other = { ...story, url: "https://www.bbc.co.uk/news/articles/xyz" };
  assert.deepEqual(trackStory(first, { story: other }, t + 90 * M), { key: other.url, since: t + 90 * M });
  assert.equal(trackStory(first, { story: null }, t + 90 * M), null);
});
