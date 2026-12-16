import test from 'node:test';
import assert from 'node:assert/strict';
import { createDisplay, validateDisplay, demoDisplay } from '../lib/display.js';

function clock() {
  let time = 1000;
  let next = 0;
  const jobs = new Map();
  return {
    now: () => time,
    setTimer: (fn, ms) => { const id = ++next; jobs.set(id, { fn, at: time + ms }); return id; },
    clearTimer: id => jobs.delete(id),
    advance(ms) { time += ms; for (const [id, job] of jobs) if (job.at <= time) { jobs.delete(id); job.fn(); } },
    count: () => jobs.size,
  };
}

test('text lasts one minute and broadcasts its expiration', () => {
  const time = clock(); const changes = [];
  const display = createDisplay({ ...time, onChange: value => changes.push(value) });
  const shown = display.show({ text: 'The train leaves at 14:35' });
  assert.equal(shown.orientation, 'landscape');
  assert.equal(shown.expiresAt, 61000);
  time.advance(59999); assert.equal(display.view().id, shown.id);
  time.advance(1); assert.equal(display.view(), null);
  assert.equal(changes.length, 2); assert.equal(changes[1], null);
});

test('replacement cancels the old deadline and stale clear cannot remove it', () => {
  const time = clock(); const display = createDisplay(time);
  const first = display.show({ kind: 'alert', title: 'Parcel at the door', duration_seconds: 1 });
  assert.equal(first.orientation, 'portrait');
  time.advance(500); const second = display.show({ kind: 'image', image_url: 'https://example.com/chart.png' });
  assert.equal(second.orientation, 'auto'); assert.notEqual(first.id, second.id);
  assert.equal(time.count(), 1); assert.equal(display.clear(first.id), false);
  time.advance(500); assert.equal(display.view().id, second.id);
  assert.equal(display.clear(second.id), true); assert.equal(display.view(), null); assert.equal(time.count(), 0);
});

test('rejects unusable content, executable URLs and invalid duration', () => {
  for (const input of [null, [], { kind: 'other' }, { text: '' }, { kind: 'image', image_url: 'javascript:alert(1)' },
    { kind: 'image', image_url: 'file:///etc/passwd' }, { text: 'hello', duration_seconds: 0 },
    { text: 'hello', duration_seconds: Infinity }, { text: 'hello', duration_seconds: null }, { text: 'hello', orientation: 'diagonal' }]) {
    assert.throws(() => validateDisplay(input), { name: 'DisplayInputError' });
  }
  assert.equal(validateDisplay({ kind: 'image', image_url: 'data:image/svg+xml,%3Csvg%3E%3C/svg%3E' }).kind, 'image');
});

test('close cancels expiration and view cannot mutate the stored content', () => {
  const time = clock(); const display = createDisplay(time);
  display.show({ text: 'Hello' }); display.view().text = 'changed';
  assert.equal(display.view().text, 'Hello'); display.close(); assert.equal(time.count(), 0);
});

test('demo mode shows a made-up text item for ten seconds of each minute, the same item throughout', () => {
  const at = s => new Date(Date.UTC(2026, 0, 5, 9, 41, s));
  assert.equal(demoDisplay(at(29)), null);
  assert.equal(demoDisplay(at(40)), null);
  const first = demoDisplay(at(30)); const last = demoDisplay(at(39));
  assert.equal(first.id, last.id);
  assert.equal(first.kind, 'text');
  assert.ok(first.title && first.text);
  assert.ok(first.expiresAt > at(39).getTime());
  assert.notEqual(demoDisplay(new Date(at(30).getTime() + 60_000)).id, first.id);
});
