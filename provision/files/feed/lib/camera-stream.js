// Home Assistant's MJPEG camera stream, as the feed proxies it to the page. With an
// interval (whole seconds, 1 to 60) Home Assistant sends one still that often instead of
// the full-rate stream: the page keeps that running while the camera is hidden, so a
// recent picture is always ready, and opens the full-rate stream for the takeover.
export function cameraStreamUrl(haUrl, entity, interval) {
  const url = new URL(`/api/camera_proxy_stream/${entity}`, haUrl);
  if (typeof interval === "string" && /^[1-9][0-9]?$/.test(interval) && Number(interval) <= 60) {
    url.searchParams.set("interval", interval);
  }
  return url;
}
