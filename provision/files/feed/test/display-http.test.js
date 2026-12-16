import test from 'node:test';
import assert from 'node:assert/strict';
import { startFeed } from '../server.js';

test('feed exposes a display in state, clears it, and rejects invalid or cross-origin content', async t => {
  const feed = await startFeed({ env: {}, port: 0, log: () => {} });
  t.after(() => feed.close());
  const root = `http://127.0.0.1:${feed.port}`;
  const request = (method, body, extra = {}) => fetch(root+'/api/display', {
    method, headers: { 'Content-Type': 'application/json', ...extra }, body: JSON.stringify(body),
  });
  const show = await request('POST', { kind: 'alert', title: 'The kettle is ready', duration_seconds: 30 });
  assert.equal(show.status, 200); const value = await show.json();
  assert.equal(value.kind, 'alert'); assert.equal(value.orientation, 'portrait');
  const state = await (await fetch(root+'/api/state')).json();
  assert.equal(state.display.id, value.id); assert.equal(state.display.title, 'The kettle is ready');
  assert.equal((await request('POST', { kind: 'image', image_url: 'javascript:alert(1)' })).status, 400);
  assert.equal((await request('POST', { text: 'bad origin' }, { Origin: 'https://elsewhere.invalid' })).status, 403);
  assert.equal((await request('DELETE', null)).status, 400);
  assert.equal((await request('DELETE', { id: 'stale' })).status, 200);
  assert.equal((await (await fetch(root+'/api/state')).json()).display.id, value.id);
  const clear = await request('DELETE', { id: value.id }); assert.equal((await clear.json()).cleared, true);
  assert.equal((await (await fetch(root+'/api/state')).json()).display, null);
});
