// A made-up BBC News homepage in the shape the real one has: the page's data as a JSON
// string in window.__INITIAL_DATA__, one block per part of the page, the billboard among them.
import http from "node:http";

const BILLBOARD_KEY = "billboard?curationType=tipo-curation&home=news&urn=urn%3Abbc%3Atipo%3Alist%3Asample";

// The billboard block: a story ({headline, url, live}), or null for the empty billboard.
export function billboard(story) {
  const data = story
    ? { headline: story.headline, summary: "A made-up summary.", url: story.url, live: story.live, type: story.live ? "live" : "article", firstPromoUrn: "urn:bbc:tipo:topic:sample" }
    : { firstPromoUrn: null };
  return { [BILLBOARD_KEY]: { name: "billboard", props: {}, data } };
}

// The page, with the billboard block (or none) among the others.
export function bbcPage(block) {
  const data = {
    "main-heading?title=BBC%20News": { name: "main-heading", data: {} },
    ...(block ?? {}),
    "hierarchical-promo-collection?home=news": { name: "hierarchical-promo-collection", data: { promos: [{ headline: "Sample everyday story" }] } },
  };
  const json = JSON.stringify(JSON.stringify({ data }));
  return `<!DOCTYPE html><html><head><title>Home - BBC News</title></head><body><div id="root"></div>` +
    `<script nonce="x">window.__INITIAL_DATA__=${json};</script></body></html>`;
}

// A server answering GET / with `page()` (a status and body), counting the requests.
export function startFakeBbc(page) {
  const fake = { requests: 0 };
  const server = http.createServer((req, res) => {
    fake.requests++;
    const { status = 200, body } = page();
    res.writeHead(status, { "Content-Type": "text/html; charset=utf-8" });
    res.end(body);
  });
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => {
    fake.url = `http://127.0.0.1:${server.address().port}/news`;
    fake.close = () => new Promise((r) => server.close(r));
    resolve(fake);
  }));
}
