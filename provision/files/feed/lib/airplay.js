// AirPlay, as go2rtc sees it. Pure.
//
// UxPlay sends a mirrored picture to go2rtc's "airplay" stream (factory-floor-airplay, -vrtp):
// it publishes when a phone starts mirroring and stops when it ends. So a publisher sending
// video means a phone is mirroring, and the page shows the picture.
//
// A cast's picture (a YouTube video) reaches go2rtc's "cast" stream through a relay that stays
// connected after the cast ends (factory-floor-cast-relay), so there a cast is playing only
// while the publisher's byte count is still growing: videoBytes, compared over time.

// streams: go2rtc's GET /api/streams?src=airplay, parsed.
export function mirroring(streams) {
  const producers = streams?.producers;
  if (!Array.isArray(producers)) return false;
  return producers.some((p) => Array.isArray(p?.medias) && p.medias.some((m) => typeof m === "string" && m.startsWith("video")));
}

// The bytes go2rtc has received from video publishers, or null when there is none.
export function videoBytes(streams) {
  const producers = streams?.producers;
  if (!Array.isArray(producers)) return null;
  let total = null;
  for (const p of producers) {
    if (!(Array.isArray(p?.medias) && p.medias.some((m) => typeof m === "string" && m.startsWith("video")))) continue;
    for (const r of Array.isArray(p.receivers) ? p.receivers : []) {
      if (r?.codec?.codec_type === "video" && Number.isFinite(r.bytes)) total = (total ?? 0) + r.bytes;
    }
  }
  return total;
}

// Which publisher is sending video (go2rtc's producer id), or null. A new one means a new
// picture: the page must ask again, as its old connection was to the publisher that left.
export function publisher(streams) {
  const producers = streams?.producers;
  if (!Array.isArray(producers)) return null;
  const p = producers.find((x) => Array.isArray(x?.medias) && x.medias.some((m) => typeof m === "string" && m.startsWith("video")));
  return p?.id ?? null;
}
