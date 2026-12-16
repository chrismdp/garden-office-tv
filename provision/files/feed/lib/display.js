import { randomUUID } from 'node:crypto';

export class DisplayInputError extends Error {
  constructor(message) { super(message); this.name = 'DisplayInputError'; }
}

const choice = (value, values, name) => {
  if (!values.includes(value)) throw new DisplayInputError(`Invalid ${name}`);
  return value;
};

function optionalText(value, name) {
  if (value === undefined) return undefined;
  if (typeof value !== 'string') throw new DisplayInputError(`${name} must be text`);
  return value.trim() || undefined;
}

export function validateDisplay(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new DisplayInputError('Content must be an object');
  const kind = choice(input.kind ?? 'text', ['text', 'image', 'alert'], 'kind');
  const title = optionalText(input.title, 'title');
  const text = optionalText(input.text, 'text');
  const image_url = optionalText(input.image_url, 'image_url');
  if (kind === 'image') {
    if (!image_url) throw new DisplayInputError('An image needs image_url');
    let valid = /^data:image\/(?:png|jpeg|webp|svg\+xml)(?:;base64)?,/i.test(image_url);
    try { const url = new URL(image_url); valid ||= ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password; } catch { /* Report the validation error below. */ }
    if (!valid) throw new DisplayInputError('image_url must be an HTTP image URL or an image data URL');
  } else if (!title && !text) throw new DisplayInputError('Text and alerts need a title or text');
  const duration_seconds = input.duration_seconds === undefined ? 60 : input.duration_seconds;
  if (typeof duration_seconds !== 'number' || !Number.isFinite(duration_seconds) || duration_seconds <= 0 || duration_seconds * 1000 > Number.MAX_SAFE_INTEGER) {
    throw new DisplayInputError('duration_seconds must be a positive finite number');
  }
  return {
    kind,
    ...(title ? { title } : {}),
    ...(text ? { text } : {}),
    ...(kind === 'image' ? { image_url } : {}),
    orientation: choice(input.orientation ?? (kind === 'image' ? 'auto' : kind === 'alert' ? 'portrait' : 'landscape'), ['auto', 'portrait', 'landscape'], 'orientation'),
    tone: choice(input.tone ?? 'info', ['info', 'success', 'warning', 'urgent'], 'tone'),
    duration_seconds,
  };
}

export function createDisplay({ now = Date.now, onChange = () => {}, setTimer = setTimeout, clearTimer = clearTimeout } = {}) {
  let current = null;
  let timer = null;
  function clear(id) {
    if (id !== undefined && id !== current?.id) return false;
    const hadContent = current !== null;
    clearTimer(timer); timer = null; current = null;
    if (hadContent) onChange(null);
    return hadContent;
  }
  function schedule(id) {
    const remaining = current.expiresAt - now();
    timer = setTimer(() => {
      if (current?.id !== id) return;
      if (now() >= current.expiresAt) clear(id); else schedule(id);
    }, Math.min(Math.max(0, remaining), 2_147_483_647));
    timer?.unref?.();
  }
  return {
    show(input) {
      const { duration_seconds, ...content } = validateDisplay(input);
      const createdAt = now(); const expiresAt = createdAt + duration_seconds * 1000;
      if (!Number.isSafeInteger(Math.ceil(expiresAt))) throw new DisplayInputError('The display expiration is outside the supported clock range');
      clearTimer(timer);
      current = { id: randomUUID(), ...content, createdAt, expiresAt };
      schedule(current.id);
      onChange({ ...current });
      return { ...current };
    },
    view() { return current && now() < current.expiresAt ? { ...current } : null; },
    clear,
    close() { clearTimer(timer); timer = null; current = null; },
  };
}

// Demo mode shows a made-up answer for seconds 30 to 39 of each minute (the feed looks again
// every 5 seconds), so a photograph can catch it; the voice panel has the last 10 seconds.
export function demoDisplay(now) {
  const seconds = now.getUTCSeconds();
  if (seconds < 30 || seconds >= 40) return null;
  const minute = now.getTime() - seconds * 1000 - now.getUTCMilliseconds();
  return {
    id: `demo-${minute}`, kind: 'text', title: 'Next train', text: 'The 14:35 to Riverside leaves from platform 2',
    orientation: 'landscape', tone: 'info', createdAt: minute + 30_000, expiresAt: minute + 40_000,
  };
}
