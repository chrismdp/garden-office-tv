// The Factory Floor feed service. Listens on 127.0.0.1, and for the phone's read-only view
// on PHONE_PORT to Tailscale addresses only (lib/phone.js).
//
// It serves the screen's page, pushes state to it over server-sent events, links the door
// decoder (go2rtc on chris-mini) to Home Assistant's camera and the page to the decoder, only
// while the takeover shows (logging what each answered, and the page's notes on the camera),
// proxies HA's MJPEG camera stream, and polls See It Done and the build factory's queues on
// GitHub (lib/factory.js), and BBC News's homepage for a major story (lib/news.js). It works out the
// exceptions (lib/exceptions.js), reads the Mac's facts file (lib/facts.js) and the package
// camera's parcels, works out the screen's modes (lib/screen-mode.js: the end of the day and
// call mode), lists Chris's photos for the screen, and keeps the screen's
// watchdog (lib/watchdog.js): factory-floor-watchdog restarts the kiosk when it says so. Credentials come
// from the environment (systemd reads them from /etc/factory-floor/*.env as root) and are
// only ever sent to HA, See It Done or GitHub.

import http from "node:http";
import https from "node:https";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { initialTakeover, stepTakeover, viewTakeover, nextTakeoverChange } from "./lib/takeover.js";
import { summarise, createWorldSource, fetchWorld, fetchGoals, goalsFrom } from "./lib/sid.js";
import { assignSlots, pickShown } from "./lib/slots.js";
import { fixture, goalsFixture, factoryFixture, flowFixture, yearFixture, awmlFixture } from "./lib/fixture.js";
import { fetchAwml } from "./lib/awml.js";
import {
  fetchFactory, fetchFlow, fetchYear, workflowLookups, YEAR_PAUSE_MS, leadTimeText, leadTimeTrend, mergedBehind, mergedPerDay, GITHUB_API, STAGES, recordFactorySample, migrateFactoryHistory, factoryRow,
  factoryLimits, factoryOver, factoryWarning, FIGURES,
} from "./lib/factory.js";
import { ENTITIES, WATCHED, createDoorEvents } from "./lib/ha-events.js";
import { createHaClient } from "./lib/ha.js";
import { HOME, HOME_WATCHED, applyEntities, homeView, homeFacts } from "./lib/home.js";
import {
  RULES, exceptionsFrom, rankExceptions, forecastFrom, aboveRain, PARCEL_FOR_MS, trackStory,
} from "./lib/exceptions.js";
import { SCENARIOS, PARCEL_SAMPLE_SVG } from "./lib/exception-scenarios.js";
import { factsFrom } from "./lib/facts.js";
import { usageView } from "./lib/usage.js";
import { eveningPhase, askedPhase, callInProgress, AWAKE_MS } from "./lib/screen-mode.js";
import { marketsFrom, marketsView } from "./lib/markets.js";
import { fetchNews } from "./lib/news.js";
import { cameraStreamUrl } from "./lib/camera-stream.js";
import { signallingNote, pageCameraLine, oneLine } from "./lib/camera-log.js";
import { exchangeWhep } from "./lib/door-whep.js";
import { initialDoorVideo, stepDoorVideo, nextDoorVideoChange, STOP_AFTER_MS } from "./lib/door-video.js";
import { mirroring, publisher, videoBytes } from "./lib/airplay.js";
import { boundaryOf, createFrameCounter, framesFresh, FRAME_FRESH_MS } from "./lib/mjpeg-frames.js";
import { initialWatchdog, heartbeat, watchdogCheck } from "./lib/watchdog.js";
import { homeFixture, SKY_SCENES, WEATHER_SCENES, CAR_SCENES, CHRIS_SCENES } from "./lib/home-fixture.js";
import { initialSpotify, stepSpotify, spotifyView } from "./lib/spotify.js";
import { voiceView } from "./lib/voice.js";
import { demoSnapshot, demoMinutes, DEMO_PHOTO, DEMO_MAX_MINUTES } from "./lib/demo.js";
import { createDisplay, DisplayInputError, demoDisplay } from "./lib/display.js";
import { tailnetAddress, phoneHost, phoneSnapshot, nextHeaterSetting, sameOrigin, sidWebUrl } from "./lib/phone.js";

const HOST = "127.0.0.1";
const SLOT_COUNT = 9; // the most projects the state carries
const POLL_MS = 60_000;
// The cards count minutes and the modes follow the clock: look again every few seconds.
const TICK_MS = 5000;
const STILL_MAX = 4 * 1024 * 1024;
const FORECAST_MS = 15 * 60_000;
// The factory's queues on GitHub: read every 5 minutes, stale after 15 without a good read, so
// the feed stays well inside the search limit Chris's account shares with the build factory.
// Every 2 minutes, so a machine.dev job queued past 10 minutes shows before machine.dev drops it at 15.
const FACTORY_MS = 2 * 60_000;
const FACTORY_STALE_MS = 15 * 60_000;
// The factory's flow line: read every 15 minutes, stale after 30 without a good read.
const FLOW_MS = 15 * 60_000;
const FLOW_STALE_MS = 30 * 60_000;
// The factory's year: read once a day, and an hour after a failed read, the last good one kept.
const YEAR_MS = 24 * 60 * 60_000;
const YEAR_RETRY_MS = 60 * 60_000;
// BBC News's homepage, for a major story in its billboard (lib/news.js): read every 5 minutes,
// stale after 15 without a good read.
const NEWS_MS = 5 * 60_000;
const NEWS_STALE_MS = 15 * 60_000;
// Photo names the sync writes (Apple Photos ids): no dots but the extension, no slashes.
const PHOTO_NAME = /^[A-Za-z0-9][A-Za-z0-9_-]*\.jpe?g$/i;
const MAX_BODY = 64 * 1024;
// The page's offer waits while go2rtc starts ffmpeg, which waits for the camera's next
// keyframe (every 5 seconds): allow that, and a little more.
const DECODER_WITHIN_MS = 12_000;
// How often the feed asks go2rtc whether a phone is mirroring: the picture shows within this.
const AIRPLAY_POLL_MS = 500;
const CAST_IDLE_MS = 3000; // a cast whose picture has not moved for this long has stopped
const TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".json": "application/json",
  ".woff2": "font/woff2",
};

export async function startFeed({
  env = process.env,
  port = Number(env.FEED_PORT ?? 4180),
  // The phone's read-only view (lib/phone.js): off unless PHONE_PORT is set.
  phonePort = env.PHONE_PORT ? Number(env.PHONE_PORT) : null,
  phoneHostName = "::",
  phoneCaller = tailnetAddress,
  webRoot = env.FEED_WEB_ROOT ?? "/opt/factory-floor/web",
  stateDir = env.STATE_DIRECTORY ?? null,
  log = (line) => console.log(line),
  now = () => Date.now(),
  doorStopAfterMs = STOP_AFTER_MS,
  airplayPollMs = AIRPLAY_POLL_MS,
  castIdleMs = CAST_IDLE_MS,
} = {}) {
  const haConfigured = Boolean(env.HA_URL && env.HA_TOKEN);
  const decoderUrl = (env.DOOR_DECODER_URL ?? "http://127.0.0.1:1984").replace(/\/+$/, "");
  const sidConfigured = Boolean(env.SID_URL && env.SID_TOKEN);
  const githubConfigured = Boolean(env.GITHUB_TOKEN);
  // See It Done's web pages, for the phone's links: SID_WEB_URL, or the API's address without "api.".
  const sidWeb = sidWebUrl(env.SID_WEB_URL || env.SID_URL || "");
  const githubUrl = env.GITHUB_API_URL ?? GITHUB_API;
  log(`feed: starting; home assistant ${haConfigured ? "configured" : "not configured (no token file)"}; ` +
    `see it done ${sidConfigured ? "configured" : "not configured, showing sample data"}; ` +
    `github ${githubConfigured ? "configured" : "not configured, showing sample factory figures"}; ` +
    `bbc news ${env.NEWS_URL ? "read for major stories" : "not read (no NEWS_URL)"}`);

  // --- State ------------------------------------------------------------------------------
  let takeover = initialTakeover();
  let spotify = initialSpotify(); // what librespot says is playing (lib/spotify.js)
  let voiceState = null; // the TV's Assist satellite, as Home Assistant has it (lib/voice.js)
  const display = createDisplay({ now, onChange: () => broadcast() });
  let takeoverTimer = null;
  let ha = { connected: false, reason: haConfigured ? "connecting" : "no token" };
  const worldSource = createWorldSource({ startedAt: now() });
  const slotsFile = stateDir ? path.join(stateDir, "slots.json") : null;
  let slots = {};
  if (slotsFile) {
    try { slots = JSON.parse(fs.readFileSync(slotsFile, "utf8")); } catch { slots = {}; }
  }
  // Chris's goals from See It Done: the last good list stays up, stale after five minutes.
  const goalsSource = createWorldSource({ startedAt: now() });
  // The build factory's queues on GitHub, read every 5 minutes: the last good figures stay up,
  // stale after 15 minutes.
  const factorySource = createWorldSource({ startedAt: now(), staleAfterMs: FACTORY_STALE_MS });
  let factoryAskedAt = null;
  // Its flow, read every 15 minutes: the last good figures stay up, stale after 30 minutes.
  const flowSource = createWorldSource({ startedAt: now(), staleAfterMs: FLOW_STALE_MS });
  let flowAskedAt = null;
  // The AWML factories, read with the factory's figures every 2 minutes: stale after 15 minutes.
  const awmlSource = createWorldSource({ startedAt: now(), staleAfterMs: FACTORY_STALE_MS });
  let year = null; // the last good year: {leadTimeMs, merged, days}
  let yearReadAt = null; // when the last good year was read
  let yearAskedAt = null;
  let yearError = null;
  let yearInFlight = Promise.resolve();
  let flowInFlight = Promise.resolve();
  const yearPauseMs = Number(env.GITHUB_PAUSE_MS ?? YEAR_PAUSE_MS);
  // Which merged pull requests changed the factory's own workflows, and which closed each issue:
  // one record the flow and the year share, kept in factory-prs.json.
  const lookups = githubConfigured
    ? workflowLookups({ baseUrl: githubUrl, token: env.GITHUB_TOKEN, file: stateDir ? path.join(stateDir, "factory-prs.json") : null })
    : null;
  // BBC News, read every 5 minutes when NEWS_URL is set: the last good read stays up, stale
  // after 15 minutes. news.json keeps which story leads and since when, so a restart does not
  // start a story's three hours again.
  const newsUrl = env.NEWS_URL || null;
  const newsSource = createWorldSource({ startedAt: now(), staleAfterMs: NEWS_STALE_MS });
  let newsAskedAt = null;
  const newsFile = stateDir ? path.join(stateDir, "news.json") : null;
  let newsLead = null;
  if (newsFile) {
    try {
      const raw = JSON.parse(fs.readFileSync(newsFile, "utf8"));
      if (typeof raw?.key === "string" && Number.isFinite(raw.since)) newsLead = { key: raw.key, since: raw.since };
    } catch { newsLead = null; }
  }
  // An hourly sample of the live figures, for each one's control limit. An older file keeps
  // only the figures whose search is unchanged (lib/factory.js).
  const factoryHistoryFile = stateDir ? path.join(stateDir, "factory-history.json") : null;
  let factoryHistory = [];
  if (factoryHistoryFile) {
    try { factoryHistory = migrateFactoryHistory(JSON.parse(fs.readFileSync(factoryHistoryFile, "utf8"))); } catch { factoryHistory = []; }
  }
  // The portfolio, from the file the investments feed writes into the state directory.
  const marketsFile = env.INVESTMENTS_FILE ?? (stateDir ? path.join(stateDir, "investments.json") : null);
  function readMarkets(t) {
    let text = null;
    if (marketsFile) {
      try { text = fs.readFileSync(marketsFile, "utf8"); } catch { text = null; }
    }
    return marketsFrom(text, new Date(t));
  }
  let markets = readMarkets(now());
  let forecast = null; // the hourly forecast, for the rain exception
  let watchdog = initialWatchdog(now()); // the page's heartbeats
  // When each kind of camera stream the feed relays last sent a frame: the standby still and
  // the full-rate stream. The page shows "Waiting for camera" over a picture that stopped.
  const lastFrameAt = { still: null, live: null };
  const frameTimers = {};
  const forced = new Map(); // exceptions raised by the test hook: id -> when
  // The test hook's overrides for the screen's modes (null: real).
  let screenTest = { call: null, evening: null };
  // What the voice assistant last asked of the screen (POST /api/screen): null, or
  // {mode: "full" | "night", at}. Kept until changed, the time runs out or the feed restarts.
  let screenAsked = null;

  // The Mac's facts file (calendar, agents waiting, builds, posts), rewritten every 2 minutes.
  const factsFile = env.FACTS_FILE ?? (stateDir ? path.join(stateDir, "facts.json") : null);
  function readFacts(t) {
    let text = null;
    if (factsFile) {
      try { text = fs.readFileSync(factsFile, "utf8"); } catch { text = null; }
    }
    return factsFrom(text, new Date(t));
  }
  let facts = readFacts(now());
  log(`facts: ${{ live: "reading", stale: "stale or unreadable:", none: "no file yet at" }[facts.source]} ${factsFile ?? "the facts file"}`);

  // The parcel at the door: when the package camera last saw one, and its still.
  let parcel = null; // {at}
  let parcelStill = null; // {type, data, at}

  // Chris's photos for the screen, put there twice a day by photos/sync-favourites.sh.
  const photosDir = env.PHOTOS_DIR ?? (stateDir ? path.join(stateDir, "photos") : null);
  let photos = [];
  function scanPhotos() {
    let list = [];
    if (photosDir) {
      try { list = fs.readdirSync(photosDir).filter((n) => PHOTO_NAME.test(n)).sort(); } catch { list = []; }
    }
    if (JSON.stringify(list) !== JSON.stringify(photos)) {
      photos = list;
      log(`photos: ${photos.length} in the screen's set`);
    }
  }
  scanPhotos();

  // Demo mode, for photographing the screen (lib/demo.js): until when it lasts, or null. It
  // ends by itself, and with a restart. The stock landscapes it shows are read when it starts.
  const demoPhotosDir = env.DEMO_PHOTOS_DIR ?? "/opt/factory-floor/demo-photos";
  let demoUntil = null;
  let demoPhotos = [];
  function demoOn() {
    if (demoUntil != null && now() >= demoUntil) {
      demoUntil = null;
      log("demo: over; the screen shows live data again");
    }
    return demoUntil != null;
  }
  function startDemo(minutes) {
    try { demoPhotos = fs.readdirSync(demoPhotosDir).filter((n) => DEMO_PHOTO.test(n)).sort(); } catch { demoPhotos = []; }
    demoUntil = now() + minutes * 60_000;
    log(`demo: on for ${minutes} min, ${demoPhotos.length} stock photos`);
  }

  function worldView() {
    const t = now();
    const v = worldSource.view(t);
    if (!v.world) return { source: sidConfigured ? "live" : "sample", stale: v.stale, ready: false };
    const placed = assignSlots(slots, pickShown(v.world.projects, v.world.lastDoneAt, SLOT_COUNT), SLOT_COUNT);
    if (JSON.stringify(placed.slots) !== JSON.stringify(slots)) {
      slots = placed.slots;
      if (slotsFile) {
        try { fs.writeFileSync(slotsFile, JSON.stringify(slots)); } catch (err) { log(`feed: cannot save spots (${err.code})`); }
      }
    }
    return {
      source: sidConfigured ? "live" : "sample",
      stale: v.stale,
      ready: true,
      slotCount: SLOT_COUNT,
      projects: v.world.projects
        .filter((p) => p.id in placed.slots)
        .map((p) => ({ id: p.id, name: p.name, busy: p.busy, slot: placed.slots[p.id] })),
      tasksDoneToday: v.world.tasksDoneToday,
    };
  }

  // The goals the page draws: today, the week, the quarter and the year.
  function goalsView() {
    const v = goalsSource.view(now());
    const head = { source: sidConfigured ? "live" : "sample", stale: v.stale, ready: Boolean(v.world) };
    return v.world ? { ...head, ...v.world } : head;
  }

  // The factory: what waits on Chris and what is stuck, the five stages (never drawn as
  // numbers), which live figures are over their control limit and the warning line (never for
  // stale or sample figures), and the flow line.
  function liveFlow(t) {
    const v = flowSource.view(t);
    return githubConfigured && !v.stale ? v.world : null;
  }
  function flowView(t) {
    const v = flowSource.view(t);
    const head = { stale: v.stale, ready: Boolean(v.world) };
    if (!v.world) return head;
    const shown = (w) => ({ leadTime: leadTimeText(w.leadTimeMs), merged: w.merged });
    const { today, week } = v.world;
    return {
      ...head,
      today: shown(today),
      week: { ...shown(week), mergedPerDay: mergedPerDay(week.merged) },
      year: year && { leadTime: leadTimeText(year.leadTimeMs), mergedPerDay: mergedPerDay(year.merged, year.days) },
      trend: leadTimeTrend(today.leadTimeMs, week.leadTimeMs),
      mergedBehind: mergedBehind(today.merged, week.merged),
    };
  }
  // The table: one row per factory, See It Done's first, each with its own freshness.
  function factoriesView(t) {
    const f = factorySource.view(t);
    const fl = flowSource.view(t);
    const a = awmlSource.view(t);
    return [
      factoryRow("See It Done", { flow: fl.world, workers: f.world?.queues?.machine ?? null, limit: f.world?.limits?.machine, stale: fl.stale || f.stale }),
      factoryRow("AWML", { flow: a.world, workers: a.world, stale: a.stale }),
    ];
  }
  function factoryView() {
    const t = now();
    const v = factorySource.view(t);
    const head = { source: githubConfigured ? "live" : "sample", stale: v.stale, ready: Boolean(v.world) };
    if (!v.world) return { ...head, flow: flowView(t), factories: factoriesView(t) };
    const f = v.world;
    const figures = { ...f, leadTime: liveFlow(t)?.week.leadTimeMs ?? null };
    const limits = factoryLimits(factoryHistory, new Date(t));
    const live = githubConfigured && !v.stale;
    const over = factoryOver(figures, limits);
    return {
      ...head,
      needsMe: f.needsMe, stuck: f.stuck, stuckReason: f.stuckReason,
      held: f.held, openIssues: f.openIssues, oldestPullMs: f.oldestPullMs, sweepAt: f.sweepAt,
      sweepLate: live && f.sweepLate === true, buildsFixes: f.buildsFixes, limits: f.limits ?? null,
      queues: Object.fromEntries(STAGES.map((k) => [k, f[k]])),
      runners: f.queues ?? null,
      // The lead time's red follows the flow's own freshness; the rest, the queues'.
      over: Object.fromEntries(FIGURES.map((k) => [k, over[k] && (k === "leadTime" ? githubConfigured : live)])),
      warning: live ? factoryWarning(figures, limits) : "",
      flow: flowView(t),
      factories: factoriesView(t),
    };
  }

  // The house: Home Assistant's states once there is a token (the last known values stay
  // while it is offline, with the sun from the local calculation), sample data before that.
  let homeStore = {};
  let scene = {};
  function houseView() {
    const t = new Date(now());
    if (!haConfigured) {
      return homeView(applyEntities({}, homeFixture(t, scene)), { now: t, source: "sample", useHaSun: true });
    }
    return homeView(homeStore, { now: t, source: "live", useHaSun: ha.connected });
  }

  // The stuck card reads live GitHub figures that are not stale, never the sample.
  function factoryFacts(t) {
    const v = factorySource.view(t);
    return v.world && { fresh: githubConfigured && !v.stale, stuck: v.world.stuck, stuckReason: v.world.stuckReason, needs: v.world.needsMeItems ?? [], late: v.world.late ?? null };
  }

  // The major news card reads a BBC News read that is not stale.
  function newsFacts(t) {
    const v = newsSource.view(t);
    return v.world && { fresh: !v.stale, story: v.world.story, since: newsLead?.since ?? t };
  }

  // The exceptions board: the rules on fresh data only (live See It Done that is not stale,
  // Home Assistant connected with a token), plus any the test hook raised.
  function exceptionsView() {
    const t = new Date(now());
    const v = worldSource.view(t.getTime());
    const world = v.world && {
      fresh: sidConfigured && !v.stale,
      decisions: v.world.decisions,
      projectNames: Object.fromEntries(v.world.projects.map((p) => [p.id, p.name])),
      projects: v.world.queue,
      lastDoneAt: v.world.lastDoneAt,
    };
    const live = exceptionsFrom({
      now: t,
      home: homeFacts(haConfigured ? homeStore : {}, haConfigured && ha.connected),
      forecast,
      world,
      facts,
      parcel: parcel && { at: parcel.at, image: parcelStill?.at === parcel.at ? `/parcel?at=${parcel.at}` : null },
      factory: factoryFacts(t.getTime()),
      news: newsFacts(t.getTime()),
    });
    const tests = [...forced].map(([id, since]) => RULES[id](SCENARIOS[id](t, new Date(since)))).filter(Boolean);
    // urgent: ranked above rain, so it stays bright in the evening dim and shows in call mode.
    return rankExceptions([...live, ...tests]).map(({ id, rank, text, why, image, leaveAt }) => ({
      id, rank, text, why, urgent: aboveRain({ rank }),
      ...(image !== undefined ? { image } : {}),
      ...(leaveAt !== undefined ? { leaveAt } : {}),
    }));
  }

  // The end of the day and call mode, unless the test hook set them.
  function screenView() {
    const t = new Date(now());
    const v = worldSource.view(t.getTime());
    const evening = screenTest.evening ?? askedPhase(eveningPhase(t), screenAsked, t);
    return {
      call: screenTest.call ?? callInProgress(facts, t),
      evening: evening === "off" ? null : evening,
      doneToday: v.world ? v.world.tasksDoneToday : null,
    };
  }

  function snapshot() {
    const airplay = { on: airplaySrc !== null, src: airplaySrc, publisher: airplayPublisher };
    if (demoOn()) return { ...demoSnapshot(new Date(now()), { photos: demoPhotos, until: demoUntil, airplay, evening: screenTest.evening === "off" ? null : screenTest.evening }), display: demoDisplay(new Date(now())) };
    return {
      demo: null,
      ha: { connected: ha.connected, reason: ha.reason },
      home: houseView(),
      takeover: viewTakeover(takeover, now()),
      airplay,
      spotify: spotifyView(spotify, now()),
      voice: voiceView(voiceState, ha.connected),
      display: display.view(),
      camera: {
        ready: ha.connected,
        stillFresh: framesFresh(lastFrameAt.still, now()),
        liveFresh: framesFresh(lastFrameAt.live, now()),
      },
      world: worldView(),
      exceptions: exceptionsView(),
      facts: { source: facts.source },
      screen: screenView(),
      markets: marketsView(markets, new Date(now())),
      goals: goalsView(),
      factory: factoryView(),
      usage: usageView(facts, new Date(now())),
      photos: photos.map((name) => `/photos/${name}`),
    };
  }

  // --- Server-sent events to the page --------------------------------------------------------
  const clients = new Set(); // {res}
  let lastSent = "";

  function sse(res, event, data) {
    res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  }

  function broadcast(force = false) {
    const snap = snapshot();
    const body = JSON.stringify(snap);
    if (!force && body === lastSent) return;
    lastSent = body;
    for (const c of clients) sse(c.res, "state", c.phone ? phoneSnapshot(snap, sidWeb) : snap);
  }

  setInterval(() => { for (const c of clients) c.res.write(": keepalive\n\n"); }, 25_000).unref();

  // --- Takeover ----------------------------------------------------------------------------
  let shownTakeover = viewTakeover(takeover, now());
  let closing = false; // set by close(): Home Assistant going away then must not start timers
  function door(event) {
    if (closing) return;
    takeover = stepTakeover(takeover, event);
    const after = viewTakeover(takeover, event.t);
    if (shownTakeover.active !== after.active || shownTakeover.reason !== after.reason) {
      log(`takeover: ${after.active ? `on (${after.reason})` : "off"}`);
    }
    shownTakeover = after;
    clearTimeout(takeoverTimer);
    const next = nextTakeoverChange(takeover, event.t);
    if (next != null) {
      takeoverTimer = setTimeout(() => door({ type: "tick", t: now() }), Math.max(0, next - now()) + 5);
    }
    updateDoorVideo();
    broadcast();
  }

  // --- The door video: decoded on chris-mini, only while the takeover shows -----------------
  // go2rtc (factory-floor-door.service) receives the camera's H.265 from Home Assistant over
  // WebRTC, asking through POST /api/door/whep; ffmpeg decodes it and encodes H.264 on the
  // GPU; the page receives that over WebRTC from go2rtc, asking through POST /api/door/offer.
  // go2rtc starts all of it when the page asks and stops it when the page leaves; the feed
  // allows both requests only while the door video window is open, and ends the camera session
  // when the window closes, a few seconds after the takeover.
  let doorVideo = initialDoorVideo();
  let doorTimer = null;
  let doorSession = null; // {close} of Home Assistant's camera session with the decoder
  let doorRequests = 0;

  function endDoorSession(why) {
    if (!doorSession) return;
    doorSession.close();
    doorSession = null;
    if (why) log(`door: ${why}; camera session ended`);
  }

  function updateDoorVideo() {
    const t = now();
    const wasOpen = doorVideo.open;
    doorVideo = stepDoorVideo(doorVideo, { active: viewTakeover(takeover, t).active, t }, doorStopAfterMs);
    if (wasOpen && !doorVideo.open) endDoorSession("takeover over");
    clearTimeout(doorTimer);
    const at = nextDoorVideoChange(doorVideo);
    if (at != null) doorTimer = setTimeout(updateDoorVideo, Math.max(0, at - t) + 5);
  }

  function subscribeCamera(offer, onEvent) {
    const sub = haClient.subscribe({ type: "camera/webrtc/offer", entity_id: ENTITIES.camera, offer }, onEvent);
    sub.done.catch((err) => onEvent({ type: "error", message: err.message }));
    return { close: () => { if (sub.id != null) haClient.unsubscribe(sub.id); } };
  }

  // go2rtc's WHEP request for the camera: {answer} (Home Assistant's, with its candidates),
  // or {refused} when the takeover ended or a newer request came while Home Assistant answered.
  async function doorWhep(offer) {
    const mine = ++doorRequests;
    endDoorSession(null); // a new request replaces the decoder's last session
    const holder = {};
    const result = await exchangeWhep({
      subscribe: subscribeCamera,
      offer,
      onLater: (event) => {
        if (event?.type !== "closed" || doorSession !== holder.session) return;
        doorSession = null;
        log("door: Home Assistant closed the camera session");
      },
    });
    if (mine !== doorRequests || !doorVideo.open) {
      result.close();
      return { refused: doorVideo.open ? "a newer request replaced this one" : "the takeover ended" };
    }
    holder.session = result;
    doorSession = result;
    log(signallingNote({ type: "answer", answer: result.sdp }));
    return { answer: result.sdp };
  }

  // The page's offer for the decoded video, to go2rtc's own WebRTC API.
  async function doorOffer(offer) {
    let res;
    try {
      res = await fetch(`${decoderUrl}/api/webrtc?src=door`, {
        method: "POST",
        headers: { "Content-Type": "application/sdp" },
        body: offer,
        signal: AbortSignal.timeout(DECODER_WITHIN_MS),
      });
    } catch (err) {
      if (err.name === "TimeoutError") throw new Error(`the decoder did not answer within ${DECODER_WITHIN_MS / 1000} s`);
      throw new Error(`the decoder is not reachable (${err.cause?.code ?? err.message})`);
    }
    const text = await res.text();
    if (!res.ok) throw new Error(`the decoder failed (HTTP ${res.status}: ${oneLine(text).slice(0, 240) || "no reason given"})`);
    return text;
  }

  // --- AirPlay through the page --------------------------------------------------------------
  // UxPlay publishes a mirrored picture to go2rtc's "airplay" stream while a phone mirrors
  // (factory-floor-airplay, -vrtp), and a cast's picture (a YouTube video) to its "cast" stream
  // through a relay, each re-encoded with a keyframe every second so the page can join at any
  // moment. The feed asks go2rtc which is playing and tells the page (state.airplay: on, and
  // src, the stream), which plays the picture and moves it aside during a doorbell takeover.
  // The relay stays connected after a cast ends, so a cast counts as playing only while its
  // picture keeps arriving. The sound stays on UxPlay's own output throughout.
  let airplaySrc = null; // "airplay", "cast" or null
  let airplayPublisher = null; // go2rtc's id for the publisher of that picture
  let airplayAsking = false;
  let castBytes = null;
  let castMovedAt = -Infinity;
  async function streamsOf(src) {
    try {
      const res = await fetch(`${decoderUrl}/api/streams?src=${src}`, { signal: AbortSignal.timeout(2000) });
      if (res.ok) return await res.json().catch(() => null);
    } catch { /* go2rtc not there: nothing is playing */ }
    return null;
  }
  async function askAirplay() {
    if (airplayAsking || closing) return;
    airplayAsking = true;
    const [mirror, cast] = await Promise.all([streamsOf("airplay"), streamsOf("cast")]);
    airplayAsking = false;
    if (closing) return;
    const bytes = videoBytes(cast);
    if (bytes !== null && castBytes !== null && bytes > castBytes) castMovedAt = Date.now();
    castBytes = bytes;
    const src = mirroring(mirror) ? "airplay" : Date.now() - castMovedAt < castIdleMs ? "cast" : null;
    const by = src === "airplay" ? publisher(mirror) : src === "cast" ? publisher(cast) : null;
    if (src === airplaySrc && by === airplayPublisher) return;
    const was = airplaySrc;
    airplaySrc = src;
    airplayPublisher = by;
    if (src === was) { broadcast(); return; } // a new publisher of the same picture: the page asks again
    if (was === "airplay") log("airplay: mirroring ended");
    if (was === "cast") log("airplay: cast ended");
    if (src === "airplay") log("airplay: a phone is mirroring");
    if (src === "cast") log("airplay: a cast is playing");
    broadcast();
  }
  const airplayTimer = setInterval(askAirplay, airplayPollMs);

  // The page's offer for the picture playing now, to go2rtc's WebRTC API.
  async function airplayOffer(offer, src) {
    let res;
    try {
      res = await fetch(`${decoderUrl}/api/webrtc?src=${src}`, {
        method: "POST",
        headers: { "Content-Type": "application/sdp" },
        body: offer,
        signal: AbortSignal.timeout(DECODER_WITHIN_MS),
      });
    } catch (err) {
      throw new Error(`go2rtc is not reachable (${err.cause?.code ?? err.message})`);
    }
    const text = await res.text();
    if (!res.ok) throw new Error(`go2rtc failed (HTTP ${res.status}: ${oneLine(text).slice(0, 240) || "no reason given"})`);
    return text;
  }

  // --- Home Assistant ----------------------------------------------------------------------
  let haClient = null;
  if (haConfigured) {
    haClient = createHaClient({ url: env.HA_URL, token: env.HA_TOKEN, entities: [...WATCHED, ...HOME_WATCHED], log });
    haClient.on("entities", (event) => {
      homeStore = applyEntities(homeStore, event);
      broadcast();
    });
    haClient.on("connection", ({ connected, reason }) => {
      ha = { connected, reason: connected ? null : reason };
      if (!connected) {
        log(`home assistant: offline (${reason})`);
        // Whatever the sensor was doing, we no longer know; let any hold run out.
        if (takeover.personOn) door({ type: "person", on: false, t: now() });
      } else {
        refreshForecast();
      }
      broadcast();
    });
    const doorEvents = createDoorEvents();
    haClient.on("entity", (change) => {
      if (change.entity === ENTITIES.voice) {
        voiceState = change.state;
        broadcast();
        return;
      }
      for (const ev of doorEvents(change, now())) {
        if (ev.type === "package") parcelSeen(ev.at);
        else door(ev);
      }
    });
    haClient.start();
  }

  // A still from the package camera, through Home Assistant's camera proxy: {type, data}.
  async function packageStill() {
    const res = await fetch(`${env.HA_URL.replace(/\/+$/, "")}/api/camera_proxy/${ENTITIES.packageCamera}`, {
      headers: { Authorization: `Bearer ${env.HA_TOKEN}` },
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = Buffer.from(await res.arrayBuffer());
    if (data.length > STILL_MAX) throw new Error("the still is too large");
    return { type: res.headers.get("content-type") ?? "image/jpeg", data };
  }

  // The parcel test scene's still: the package camera's own when Home Assistant is there, or a
  // drawing.
  async function testParcelStill() {
    const at = SCENARIOS.parcel(new Date(now()), new Date(forced.get("parcel"))).parcel.at;
    if (parcelStill?.test) return;
    let still = { type: "image/svg+xml", data: Buffer.from(PARCEL_SAMPLE_SVG) };
    if (haClient?.connected) {
      try { still = await packageStill(); } catch (err) { log(`parcel: no still from the package camera (${err.message}); using the drawing`); }
    }
    parcelStill = { ...still, at, test: true };
  }

  // The package camera saw a parcel: the card at once, its still as soon as it comes.
  async function parcelSeen(at) {
    if (closing) return;
    parcel = { at };
    log(`parcel: the package camera saw a parcel at ${new Date(at).toISOString()}`);
    broadcast();
    try {
      parcelStill = { ...(await packageStill()), at };
    } catch (err) {
      log(`parcel: no still from the package camera (${err.message})`);
    }
    broadcast();
  }
  let lastForecastError = null;
  async function refreshForecast() {
    if (!haClient?.connected) return;
    try {
      const result = await haClient.command({
        type: "call_service",
        domain: "weather",
        service: "get_forecasts",
        target: { entity_id: HOME.weather },
        service_data: { type: "hourly" },
        return_response: true,
      });
      const next = forecastFrom(result, HOME.weather, now());
      if (next && !forecast) log(`home assistant: hourly forecast, ${next.hourly.length} hours`);
      forecast = next ?? forecast;
      lastForecastError = null;
    } catch (err) {
      if (err.message !== lastForecastError) log(`home assistant: no hourly forecast (${err.message})`);
      lastForecastError = err.message;
    }
    broadcast();
  }
  const forecastTimer = setInterval(refreshForecast, FORECAST_MS);

  // --- See It Done -------------------------------------------------------------------------
  let lastSidError = null;
  async function poll() {
    const t = now();
    // GitHub is asked alongside See It Done, and its answer awaited after the goals: the queues
    // every 2 minutes, failures included, so a failing read is not retried every minute.
    const factoryDue = factoryAskedAt == null || t - factoryAskedAt >= FACTORY_MS;
    if (factoryDue) factoryAskedAt = t;
    const factoryAsked = !factoryDue ? null : githubConfigured ? fetchFactory(githubUrl, env.GITHUB_TOKEN, fetch, new Date(t)) : Promise.resolve(factoryFixture());
    factoryAsked?.catch(() => {}); // awaited below
    const awmlAsked = !factoryDue ? null : githubConfigured ? fetchAwml(githubUrl, env.GITHUB_TOKEN, fetch, new Date(t)) : Promise.resolve(awmlFixture());
    awmlAsked?.catch(() => {}); // awaited below
    // The flow every 15 minutes, failures included, so a failing read is not retried every minute.
    const flowDue = flowAskedAt == null || t - flowAskedAt >= FLOW_MS;
    if (flowDue) flowAskedAt = t;
    const flowAsked = !flowDue ? null : githubConfigured ? fetchFlow(githubUrl, env.GITHUB_TOKEN, new Date(t), fetch, lookups) : Promise.resolve(flowFixture());
    // Read apart from the poll, as the year is: the first read after a start asks about every
    // pull request and issue of the week it has not met, which takes a few minutes.
    if (flowAsked) {
      flowInFlight = flowAsked.then((flow) => {
        const failing = flowSource.view(t).error != null;
        flowSource.succeed(flow, t);
        if (failing) log("github flow: reachable again");
      }, (err) => {
        if (flowSource.fail(err, t)) log(`github flow: ${err.message}; keeping the last flow figures`);
      }).then(() => broadcast());
    }
    // The year once a day, an hour after a failure, read apart from the poll: its requests are
    // paced, so it takes a minute or two.
    const yearWait = yearError || yearReadAt == null ? YEAR_RETRY_MS : YEAR_MS;
    const yearDue = yearAskedAt == null || t - yearAskedAt >= yearWait;
    if (yearDue) {
      yearAskedAt = t;
      const asked = githubConfigured ? fetchYear(githubUrl, env.GITHUB_TOKEN, new Date(t), { pauseMs: yearPauseMs, lookups }) : Promise.resolve(yearFixture());
      yearInFlight = asked.then((read) => {
        if (yearError) log("github year: reachable again");
        year = read;
        yearReadAt = t;
        yearError = null;
      }, (err) => {
        if (err.message !== yearError) log(`github year: ${err.message}; keeping the last year's figures`);
        yearError = err.message;
      }).then(() => broadcast());
    }
    // BBC News every 5 minutes, failures included.
    const newsDue = newsUrl != null && (newsAskedAt == null || t - newsAskedAt >= NEWS_MS);
    if (newsDue) newsAskedAt = t;
    const newsAsked = newsDue ? fetchNews(newsUrl) : null;
    newsAsked?.catch(() => {}); // awaited below
    try {
      const raw = sidConfigured ? await fetchWorld(env.SID_URL, env.SID_TOKEN) : fixture(new Date(t));
      const world = summarise(raw, new Date(t));
      worldSource.succeed(world, t);
      if (lastSidError) log("see it done: reachable again");
      lastSidError = null;
    } catch (err) {
      worldSource.fail(err, t);
      if (err.message !== lastSidError) log(`see it done: ${err.message}; keeping the last good data`);
      lastSidError = err.message;
    }
    try {
      goalsSource.succeed(goalsFrom(sidConfigured ? await fetchGoals(env.SID_URL, env.SID_TOKEN) : goalsFixture()), t);
    } catch (err) {
      if (goalsSource.fail(err, t)) log(`see it done: ${err.message}; keeping the last goals`);
    }
    if (factoryAsked) try {
      const figures = await factoryAsked;
      const failing = factorySource.view(t).error != null;
      factorySource.succeed(figures, t);
      if (failing) log("github: reachable again");
      if (githubConfigured) {
        const next = recordFactorySample(factoryHistory, t, { ...figures, leadTime: liveFlow(t)?.week.leadTimeMs ?? null });
        if (next !== factoryHistory) {
          factoryHistory = next;
          if (factoryHistoryFile) {
            try { fs.writeFileSync(factoryHistoryFile, JSON.stringify(factoryHistory)); } catch (err) { log(`feed: cannot save factory samples (${err.code})`); }
          }
        }
      }
    } catch (err) {
      if (factorySource.fail(err, t)) log(`github: ${err.message}; keeping the last factory figures`);
    }
    if (awmlAsked) try {
      const figures = await awmlAsked;
      const failing = awmlSource.view(t).error != null;
      awmlSource.succeed(figures, t);
      if (failing) log("github awml: reachable again");
    } catch (err) {
      if (awmlSource.fail(err, t)) log(`github awml: ${err.message}; keeping the last AWML figures`);
    }
    if (newsAsked) try {
      const read = await newsAsked;
      const failing = newsSource.view(t).error != null;
      newsSource.succeed(read, t);
      if (failing) log("bbc news: reachable again");
      const next = trackStory(newsLead, read, t);
      if (next !== newsLead) {
        newsLead = next;
        log(next ? `bbc news: billboard story "${read.story.headline}"` : "bbc news: billboard empty");
        if (newsFile) {
          try { fs.writeFileSync(newsFile, JSON.stringify(newsLead)); } catch (err) { log(`feed: cannot save the news lead (${err.code})`); }
        }
      }
    } catch (err) {
      if (newsSource.fail(err, t)) log(`bbc news: ${err.message}; keeping the last read`);
    }
    const nextMarkets = readMarkets(t);
    if (nextMarkets.source !== markets.source) {
      const what = { live: "reading", stale: "stale or unreadable:", sample: "no file yet, showing sample data instead of" }[nextMarkets.source];
      log(`markets: ${what} ${marketsFile ?? "the investments file"}`);
    }
    markets = nextMarkets;
    scanPhotos();
    broadcast();
  }
  await poll();
  const pollTimer = setInterval(poll, POLL_MS);
  // Between polls, time passing changes staleness, the sun, the cards' minutes and the
  // screen's modes; the facts file changes when the Mac writes it.
  const tickTimer = setInterval(() => {
    const next = readFacts(now());
    if (next.source !== facts.source) log(`facts: ${{ live: "reading", stale: "stale or unreadable:", none: "no file at" }[next.source]} ${factsFile ?? "the facts file"}`);
    facts = next;
    if (parcel && now() - parcel.at >= PARCEL_FOR_MS) { parcel = null; parcelStill = null; }
    broadcast();
  }, TICK_MS);

  // --- HTTP --------------------------------------------------------------------------------
  const readBody = (req) => new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY) { reject(new Error("too large")); req.destroy(); return; }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
  const readJson = async (req) => {
    const body = await readBody(req);
    try { return JSON.parse(body || "{}"); } catch { throw new Error("bad json"); }
  };

  const json = (res, status, body) => {
    res.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store" });
    res.end(JSON.stringify(body));
  };
  const text = (res, status, body) => {
    res.writeHead(status, { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" });
    res.end(body);
  };

  let boundPort = port;
  const allowedHosts = () => new Set([`127.0.0.1:${boundPort}`, `localhost:${boundPort}`]);

  function serveStatic(req, res, pathname) {
    const rel = pathname === "/" ? "index.html" : pathname.slice(1);
    if (!/^[a-z0-9][a-z0-9._-]*$/i.test(rel)) return json(res, 404, { error: "not found" });
    const type = TYPES[path.extname(rel)];
    if (!type) return json(res, 404, { error: "not found" });
    fs.readFile(path.join(webRoot, rel), (err, data) => {
      if (err) return json(res, 404, { error: "not found" });
      res.writeHead(200, { "Content-Type": type, "Cache-Control": "no-cache" });
      res.end(data);
    });
  }

  // Only a photo in the current set, by its exact name.
  function servePhoto(res, name) {
    if (demoOn() || !PHOTO_NAME.test(name) || !photos.includes(name)) return json(res, 404, { error: "not found" });
    fs.readFile(path.join(photosDir, name), (err, data) => {
      if (err) return json(res, 404, { error: "not found" });
      res.writeHead(200, { "Content-Type": "image/jpeg", "Cache-Control": "max-age=3600" });
      res.end(data);
    });
  }

  // A stock landscape from the demo set.
  function serveDemoPhoto(res, name) {
    if (!DEMO_PHOTO.test(name) || !demoPhotos.includes(name)) return json(res, 404, { error: "not found" });
    fs.readFile(path.join(demoPhotosDir, name), (err, data) => {
      if (err) return json(res, 404, { error: "not found" });
      res.writeHead(200, { "Content-Type": "image/jpeg", "Cache-Control": "max-age=3600" });
      res.end(data);
    });
  }

  // A frame of a relayed stream: the page hears when a stream starts or stops sending.
  function frameArrived(kind) {
    const wasFresh = framesFresh(lastFrameAt[kind], now());
    lastFrameAt[kind] = now();
    clearTimeout(frameTimers[kind]);
    frameTimers[kind] = setTimeout(() => {
      if (kind === "still") log("camera: the standby still stopped coming");
      broadcast();
    }, FRAME_FRESH_MS + 50);
    if (!wasFresh) broadcast();
  }

  function proxyMjpeg(req, res, interval) {
    if (!haClient?.connected) return json(res, 503, { error: "home assistant offline" });
    const target = cameraStreamUrl(env.HA_URL, ENTITIES.camera, interval);
    const kind = target.searchParams.has("interval") ? "still" : "live";
    const lib = target.protocol === "https:" ? https : http;
    const upstream = lib.get(target, { headers: { Authorization: `Bearer ${env.HA_TOKEN}` } }, (up) => {
      if (up.statusCode !== 200) {
        up.resume();
        return json(res, 502, { error: `camera answered HTTP ${up.statusCode}` });
      }
      res.writeHead(200, { "Content-Type": up.headers["content-type"] ?? "multipart/x-mixed-replace", "Cache-Control": "no-store" });
      const count = createFrameCounter(boundaryOf(up.headers["content-type"]));
      up.on("data", (chunk) => { if (count(chunk) > 0) frameArrived(kind); });
      up.pipe(res);
    });
    upstream.on("error", () => { if (!res.headersSent) json(res, 502, { error: "camera unreachable" }); else res.end(); });
    req.on("close", () => upstream.destroy());
  }

  const server = http.createServer(async (req, res) => {
    // Refuse other Host names so a web page elsewhere cannot reach this through DNS rebinding.
    if (!allowedHosts().has(req.headers.host ?? "")) return json(res, 421, { error: "wrong host" });
    const url = new URL(req.url, `http://${req.headers.host}`);
    const route = `${req.method} ${url.pathname}`;
    try {
      // In demo mode nothing live is handed out: the cameras, the parcel's still, the door's
      // picture (Chris's photos are refused in servePhoto). A phone's AirPlay picture still shows.
      if (demoOn() && ["GET /camera.mjpeg", "GET /parcel", "POST /api/door/offer"].includes(route)) {
        return json(res, 404, { error: "not found" });
      }
      switch (route) {
        case "GET /healthz":
          return json(res, 200, { ok: true });
        case "GET /api/state":
          return json(res, 200, snapshot());
        case "POST /api/screen": {
          // Night mode or the full screen, as asked of the voice assistant (display-mcp's
          // tv_screen): {mode: "full" | "night" | "auto"}.
          const origin = req.headers.origin;
          if (origin && ![`http://127.0.0.1:${boundPort}`, `http://localhost:${boundPort}`].includes(origin)) {
            return json(res, 403, { error: "wrong origin" });
          }
          let body;
          try { body = await readJson(req); } catch { return json(res, 400, { error: "bad json" }); }
          if (!["full", "night", "auto"].includes(body?.mode)) return json(res, 400, { error: "mode must be full, night or auto" });
          screenAsked = body.mode === "auto" ? null : { mode: body.mode, at: now() };
          log(`screen: ${body.mode} asked`);
          broadcast();
          const evening = screenView().evening;
          return json(res, 200, {
            screen: evening === "night" ? "night" : "full",
            fullUntil: screenAsked?.mode === "full" ? new Date(screenAsked.at + AWAKE_MS).toISOString() : null,
          });
        }
        case "POST /api/display":
        case "DELETE /api/display": {
          const origin = req.headers.origin;
          if (origin && ![`http://127.0.0.1:${boundPort}`, `http://localhost:${boundPort}`].includes(origin)) {
            return json(res, 403, { error: "wrong origin" });
          }
          try {
            const body = await readJson(req);
            if (req.method === "DELETE") {
              if (!body || typeof body !== "object" || Array.isArray(body)) throw new DisplayInputError("Content must be an object");
              if (body.id !== undefined && typeof body.id !== "string") throw new DisplayInputError("id must be text");
              return json(res, 200, { cleared: display.clear(body.id) });
            }
            return json(res, 200, display.show(body));
          } catch (err) {
            if (err instanceof DisplayInputError || err.message === "bad json") return json(res, 400, { error: err.message });
            throw err;
          }
        }
        case "GET /events": {
          res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-store", Connection: "keep-alive" });
          const c = { res };
          clients.add(c);
          sse(res, "state", snapshot());
          req.on("close", () => clients.delete(c));
          return;
        }
        case "POST /api/spotify": {
          // One player event from librespot (factory-floor-spotify-event).
          const body = await readJson(req);
          const was = spotifyView(spotify, now());
          spotify = stepSpotify(spotify, body, now());
          const is = spotifyView(spotify, now());
          if (!was && is) log("spotify: playing");
          if (was && !is) log("spotify: stopped");
          broadcast();
          return json(res, 200, { shown: is });
        }
        case "POST /api/door/whep": {
          // go2rtc asks for the camera (WHEP): an SDP offer in, the whole SDP answer out.
          const offer = await readBody(req);
          if (!doorVideo.open) return text(res, 409, "no takeover");
          if (!haClient?.connected) return text(res, 503, "home assistant offline");
          try {
            const { answer, refused } = await doorWhep(offer);
            if (refused) return text(res, 409, refused);
            res.writeHead(201, { "Content-Type": "application/sdp", "Cache-Control": "no-store" });
            return res.end(answer);
          } catch (err) {
            log(err.fromHa ? signallingNote({ type: "error", message: err.message }) : `door: no camera from Home Assistant (${err.message})`);
            return text(res, 502, err.message);
          }
        }
        case "POST /api/door/offer": {
          // The page asks the decoder for the door video: its offer in, go2rtc's answer out.
          const body = await readJson(req);
          if (!doorVideo.open) return json(res, 409, { error: "no takeover" });
          if (!haClient?.connected) return json(res, 503, { error: "home assistant offline" });
          if (typeof body.offer !== "string") return json(res, 400, { error: "offer needed" });
          try {
            return json(res, 200, { answer: await doorOffer(body.offer) });
          } catch (err) {
            log(`door: ${err.message}`);
            return json(res, 502, { error: err.message });
          }
        }
        case "POST /api/airplay/offer": {
          // The page asks go2rtc for the picture playing now: its offer in, go2rtc's answer out.
          const body = await readJson(req);
          if (!airplaySrc) return json(res, 409, { error: "nothing is playing" });
          if (typeof body.offer !== "string") return json(res, 400, { error: "offer needed" });
          try {
            return json(res, 200, { answer: await airplayOffer(body.offer, airplaySrc) });
          } catch (err) {
            log(`airplay: ${err.message}`);
            return json(res, 502, { error: err.message });
          }
        }
        case "POST /api/heartbeat":
          // The screen's page is alive; it posts this every 15 seconds.
          watchdog = heartbeat(watchdog, now());
          return json(res, 200, { ok: true });
        case "POST /api/watchdog": {
          // factory-floor-watchdog (root) asks every few seconds, saying whether kiosk.service
          // is running; it restarts the kiosk on yes.
          const body = await readJson(req).catch(() => ({}));
          const t = now();
          const neverBeat = watchdog.lastBeat == null;
          const r = watchdogCheck(watchdog, t, { takeover: viewTakeover(takeover, t).active, kiosk: body.kiosk === true });
          watchdog = r.state;
          const silence = neverBeat ? `since the feed started ${Math.round(r.silentMs / 1000)} s ago` : `for ${Math.round(r.silentMs / 1000)} s`;
          if (r.restart) log(`watchdog: no heartbeat from the screen ${silence}; restarting the kiosk (restart ${watchdog.failures} in a row)`);
          return json(res, 200, { restart: r.restart });
        }
        case "POST /api/camera/log": {
          // A line from the page about the camera, so the journal shows what Chromium saw.
          const line = pageCameraLine((await readJson(req)).line);
          if (!line) return json(res, 400, { error: "line needed" });
          log(line);
          return json(res, 200, { ok: true });
        }
        case "GET /parcel": {
          // The package camera's still for the parcel card (or the test scene's).
          if (!parcelStill) return json(res, 404, { error: "no still" });
          res.writeHead(200, { "Content-Type": parcelStill.type, "Cache-Control": "no-store" });
          return res.end(parcelStill.data);
        }
        case "GET /camera.mjpeg":
          return proxyMjpeg(req, res, url.searchParams.get("interval"));
        case "POST /test/door": {
          // Test hook for Chris: fake the door without Home Assistant. See docs/getting-started.md.
          const body = await readJson(req);
          const t = now();
          const events = {
            "person-on": [{ type: "person", on: true, t }],
            "person-off": [{ type: "person", on: false, t }],
            ring: [{ type: "ring", t }],
          }[body.event];
          if (body.event === "clear") {
            takeover = initialTakeover();
            shownTakeover = viewTakeover(takeover, t);
            clearTimeout(takeoverTimer);
            log("takeover: cleared by test hook");
            updateDoorVideo();
            broadcast();
          } else if (events) {
            log(`test hook: ${body.event}`);
            for (const ev of events) door(ev);
          } else {
            return json(res, 400, { error: "event must be person-on, person-off, ring or clear" });
          }
          return json(res, 200, snapshot().takeover);
        }
        case "POST /test/exceptions": {
          // Test hook for Chris: raise or clear each exception with a made-up scene that
          // the real rule reads. Cleared by "clear" or a restart.
          const body = await readJson(req);
          if (body.clear) forced.clear();
          else if (body.rule in RULES && typeof body.on === "boolean") {
            if (body.on) {
              if (!forced.has(body.rule)) forced.set(body.rule, now());
              if (body.rule === "parcel") await testParcelStill();
            } else forced.delete(body.rule);
          } else {
            return json(res, 400, { error: `rule must be one of ${Object.keys(RULES).join(", ")}, with on true or false; or clear` });
          }
          log(`test hook: exceptions [${[...forced.keys()].join(", ")}]`);
          broadcast();
          return json(res, 200, exceptionsView());
        }
        case "POST /test/screen": {
          // Test hook for Chris: call mode and the end of the day, each until set back to
          // "auto" or the feed restarts.
          const body = await readJson(req);
          const next = { ...screenTest };
          const choices = { call: { on: true, off: false, auto: null }, evening: { done: "done", dim: "dim", night: "night", off: "off", auto: null } };
          const unknown = Object.keys(body ?? {}).find((key) => !(key in choices));
          if (unknown) return json(res, 400, { error: `${unknown} is not a screen setting: call or evening` });
          for (const [key, map] of Object.entries(choices)) {
            if (!(key in body)) continue;
            if (!(body[key] in map)) return json(res, 400, { error: `${key} must be one of ${Object.keys(map).join(", ")}` });
            next[key] = map[body[key]];
          }
          screenTest = next;
          log(`test hook: screen ${JSON.stringify(screenTest)}`);
          broadcast();
          return json(res, 200, screenView());
        }
        case "POST /test/demo": {
          // Demo mode for Chris, to photograph the screen: {minutes} (default 15) or {off: true}.
          const body = await readJson(req);
          if (body.off === true) {
            if (demoUntil != null) log("demo: off; the screen shows live data again");
            demoUntil = null;
          } else {
            const minutes = demoMinutes(body.minutes);
            if (minutes == null) return json(res, 400, { error: `minutes must be a whole number from 1 to ${DEMO_MAX_MINUTES}` });
            startDemo(minutes);
          }
          broadcast();
          return json(res, 200, { on: demoOn(), until: demoUntil == null ? null : new Date(demoUntil).toISOString() });
        }
        case "POST /test/home": {
          // Test hook for Chris: step the sample house through times of day, weather, the
          // car and presence. Only the sample answers; live data is never faked.
          const body = await readJson(req);
          if (haConfigured) return json(res, 409, { error: "Home Assistant has a token: the house shows live data, not the sample" });
          const allowed = { sky: SKY_SCENES, weather: WEATHER_SCENES, car: CAR_SCENES, chris: CHRIS_SCENES };
          const next = body.reset ? {} : { ...scene };
          for (const [key, values] of Object.entries(allowed)) {
            if (!(key in body)) continue;
            if (!values.includes(body[key])) return json(res, 400, { error: `${key} must be one of ${values.join(", ")}` });
            next[key] = body[key];
          }
          if (next.sky === "now") delete next.sky;
          scene = next;
          log(`test hook: house ${JSON.stringify(scene)}`);
          broadcast();
          return json(res, 200, houseView());
        }
        default:
          if (req.method === "GET" && url.pathname.startsWith("/photos/")) return servePhoto(res, url.pathname.slice(8));
          if (req.method === "GET" && url.pathname.startsWith("/demo-photos/")) return serveDemoPhoto(res, url.pathname.slice(13));
          if (req.method === "GET") return serveStatic(req, res, url.pathname);
          return json(res, 404, { error: "not found" });
      }
    } catch (err) {
      log(`feed: ${route} failed (${err.message})`);
      if (!res.headersSent) json(res, 500, { error: "failed" });
    }
  });

  await new Promise((resolve) => server.listen(port, HOST, resolve));
  boundPort = server.address().port;
  log(`feed: listening on http://${HOST}:${boundPort}`);

  // --- The phone's view: reads, and the heater, Tailscale only (lib/phone.js) ------------------
  // The one write: a tap on the heater toggles its target between 19° and 12°. The feed's only
  // change to Home Assistant, and only from the phone's own page.
  async function phoneHeater(req, res) {
    if (!sameOrigin(req.headers.origin, req.headers.host)) return json(res, 403, { error: "wrong origin" });
    if (demoOn()) return json(res, 409, { error: "demo mode" });
    if (!haClient?.connected) return json(res, 503, { error: "home assistant offline" });
    const from = houseView().office?.heater?.setting ?? null;
    const temperature = nextHeaterSetting(from);
    try {
      await haClient.command({
        type: "call_service",
        domain: "climate",
        service: "set_temperature",
        target: { entity_id: HOME.heater },
        service_data: { temperature },
      });
    } catch (err) {
      log(`heater: not set from the phone (${err.message})`);
      return json(res, 502, { error: err.message });
    }
    log(`heater: set to ${temperature}° from the phone (was ${from ?? "unknown"})`);
    return json(res, 200, { temperature });
  }

  let phoneServer = null;
  let phoneBound = null;
  const phoneRefused = (res) => json(res, 404, { error: "not found" });
  if (phonePort != null) {
    phoneServer = http.createServer((req, res) => {
      if (!phoneCaller(req.socket.remoteAddress)) { req.socket.destroy(); return; }
      if (!phoneHost(req.headers.host, phoneBound)) return json(res, 421, { error: "wrong host" });
      const url = new URL(req.url, `http://${req.headers.host}`);
      if (req.method === "POST" && url.pathname === "/api/heater") return phoneHeater(req, res);
      if (req.method !== "GET") return phoneRefused(res);
      try {
        switch (url.pathname) {
          case "/healthz":
            return json(res, 200, { ok: true });
          case "/api/state":
            return json(res, 200, phoneSnapshot(snapshot(), sidWeb));
          case "/events": {
            res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-store", Connection: "keep-alive" });
            const c = { res, phone: true };
            clients.add(c);
            sse(res, "state", phoneSnapshot(snapshot(), sidWeb));
            req.on("close", () => clients.delete(c));
            return;
          }
          case "/camera.mjpeg":
          case "/parcel":
            return phoneRefused(res);
          default:
            if (url.pathname.startsWith("/photos/") || url.pathname.startsWith("/demo-photos/")) return phoneRefused(res);
            return serveStatic(req, res, url.pathname);
        }
      } catch (err) {
        log(`feed: phone ${url.pathname} failed (${err.message})`);
        if (!res.headersSent) json(res, 500, { error: "failed" });
      }
    });
    await new Promise((resolve) => phoneServer.listen(phonePort, phoneHostName, resolve));
    phoneBound = phoneServer.address().port;
    log(`feed: the phone's view on port ${phoneBound}, Tailscale addresses only`);
  }

  return {
    port: boundPort,
    phonePort: phoneBound,
    poll, // See It Done, GitHub and the files now, rather than at the next minute
    flowRead: () => flowInFlight, // the flow read in flight, settled when there is none
    yearRead: () => yearInFlight, // the factory's year read in flight, settled when there is none
    async close() {
      closing = true;
      clearInterval(pollTimer);
      clearInterval(tickTimer);
      clearInterval(forecastTimer);
      clearInterval(airplayTimer);
      clearTimeout(takeoverTimer);
      clearTimeout(doorTimer);
      display.close();
      endDoorSession(null);
      for (const timer of Object.values(frameTimers)) clearTimeout(timer);
      haClient?.stop();
      for (const c of clients) c.res.end();
      // Close the listener, then every connection still open (event streams, a camera
      // stream, a request in flight), so nothing holds the process up.
      const closed = [server, phoneServer].filter(Boolean).map((s) => new Promise((resolve) => s.close(resolve)));
      server.closeAllConnections();
      phoneServer?.closeAllConnections();
      await Promise.all(closed);
    },
  };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const feed = await startFeed();
  // systemd stops the feed with SIGTERM: close everything and exit at once (and in any case
  // within two seconds).
  const shutdown = () => {
    setTimeout(() => process.exit(0), 2000).unref();
    feed.close().then(() => process.exit(0), () => process.exit(0));
  };
  process.on("SIGTERM", shutdown);
  process.on("SIGINT", shutdown);
}
