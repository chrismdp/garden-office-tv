// Wires the feed to the screen: the time, the build factory, Chris's goals,
// the factory's flow and the portfolio on the left, his house and photos on the right, the exceptions in their
// own strip below them, the quiet marks, the end of the day and call mode, and the doorbell takeover.
import { houseSvg, houseShrink, skySvg, skyColours, SCENE_W, SCENE_H } from "./house.js";
import { createWeather } from "./weather.js";
import { createCamera } from "./camera.js";
import { createAirplay } from "./airplay.js";
import { isPortrait, photoFit, wantsPartner } from "./moments.js";
import { createDisplay } from "./display.js";

const PHOTO_STAY_MS = 150_000; // each photo stays about two and a half minutes
const MAX_TILES = 3;
const TAKEOVER_FADE_OUT_MS = 600;
const CARD_STAGGER_MS = 80;
const STRIP_GAP = 24; // between the tiles and the cards' strip, as between the tiles
const STRIP_GROW_AFTER_MS = 280; // the tiles take back the strip once a card has faded
const CARD_AFTER_ROOM_MS = 300; // a new card fades in as the tiles make room for it
const GLIDE_AFTER_LEAVE_MS = 120;
const LEAVE_WINDOW_MS = 30 * 60_000; // the leave-by card shows from 30 minutes before
const COUNTDOWN_EVERY_MS = 6000; // the countdown line steps this often, gliding each time
const $ = (id) => document.getElementById(id);

// --- Fit the 1920 x 1080 layout to the screen ----------------------------------------------
function fit() {
  const s = Math.min(innerWidth / 1920, innerHeight / 1080);
  const el = $("screen");
  el.style.transform = `translate(${(innerWidth - 1920 * s) / 2}px, ${(innerHeight - 1080 * s) / 2}px) scale(${s})`;
}
addEventListener("resize", fit);
fit();

let state = null;
let feedUp = false;
let feedDownSince = Date.now();

// --- The clock: changes once a minute ------------------------------------------------------
const dateFormat = new Intl.DateTimeFormat("en-GB", { weekday: "long", day: "numeric", month: "long" });
const pad = (n) => String(n).padStart(2, "0");
const clockText = (d) => `${pad(d.getHours())}:${pad(d.getMinutes())}`;
// --- Optical alignment: a big figure's ink flush with the label's ---------------------------
// Each glyph has its own left side bearing, and at 190px a "1" sits visibly to the right
// of a "2". Measure the first glyph's ink with a canvas and pull the figure left by the
// difference from the label's first letter. Tabular figures are wider than proportional
// ones and centred in that width, so add half the difference for those.
const measure = document.createElement("canvas").getContext("2d");
function bearing(el, ch, tabular) {
  const cs = getComputedStyle(el);
  measure.font = `${cs.fontWeight} ${cs.fontSize} Inter`;
  const m = measure.measureText(ch);
  let left = -m.actualBoundingBoxLeft;
  if (tabular) {
    // Measured outside the screen's transforms (its scale, a stat turning like a page).
    const probe = document.createElement("span");
    probe.textContent = ch;
    Object.assign(probe.style, { position: "absolute", visibility: "hidden", font: measure.font, letterSpacing: cs.letterSpacing });
    document.body.append(probe);
    left += (probe.getBoundingClientRect().width - m.width) / 2;
    probe.remove();
  }
  return left;
}
function flushLeft(el, text, label, tabular) {
  if (!document.fonts.check(`300 20px Inter`) || !text) return;
  const ch = text[0];
  if (!/[0-9]/.test(ch)) { el.style.marginLeft = ""; return; }
  const shift = bearing(label, label.textContent.trim()[0], false) - bearing(el, ch, tabular);
  el.style.marginLeft = `${shift.toFixed(1)}px`;
}
function alignFigures() {
  flushLeft($("time"), $("time").textContent, $("date"), false);
  const done = $("done");
  flushLeft(done.querySelector(".num"), done.querySelector(".v").textContent, done.querySelector(".label"), true);
}
document.fonts.ready.then(alignFigures);

function tickClock() {
  const now = new Date();
  $("time").textContent = clockText(now);
  alignFigures();
  $("date").textContent = dateFormat.format(now).replace(",", "");
  $("night-time").textContent = $("time").textContent;
  $("night-date").textContent = $("date").textContent;
  setTimeout(tickClock, 60_000 - (now.getSeconds() * 1000 + now.getMilliseconds()) + 50);
}
tickClock();

// --- The numbers: a brief fade-in when one changes -----------------------------------------
let firstNumbers = true;
function setNumber(stat, text, { none = false } = {}) {
  const v = stat.querySelector(".v");
  stat.classList.toggle("none", none);
  if (v.textContent === text) return;
  v.textContent = text;
  if (firstNumbers) return;
  v.classList.remove("changed");
  void v.offsetWidth; // restart the animation
  v.classList.add("changed");
}

const MINUS = "−";
function signedPct(n) {
  if (n > 0) return `+${n.toFixed(1)}%`;
  if (n < 0) return `${MINUS}${Math.abs(n).toFixed(1)}%`;
  return "0.0%";
}

// A number whose own data is stale or made up is dimmed to the quiet grey, never coloured.
function renderNumbers() {
  const world = state?.world;
  const sidDim = world?.source === "sample" || Boolean(world?.stale);

  // The end of the day's count, turned in over the goals while it shows.
  const done = state?.screen?.doneToday;
  if (Number.isFinite(done)) setNumber($("done"), String(done));
  $("done").classList.toggle("dim", sidDim);

  renderFactory(state?.factory);
  renderUsage(state?.usage);
  renderGoals(state?.goals);
  renderPortfolio(state?.markets);
  renderOffice(state?.home);
  firstNumbers = false;
  alignFigures();
}

// --- The garden office: its temperature and humidity, and the heater's setting ------------
// In the feed's figures (lib/home.js), both temperatures always to one decimal so they line
// up, each with the numbers' brief fade when it changes. The heater's setting is red while the
// heater is heating and white otherwise; its label says when it is off.
function renderOffice(home) {
  const box = $("office");
  const o = home?.office;
  box.classList.toggle("dim", home?.source !== "live" || !state?.ha?.connected);
  const figures = {
    temperature: o?.temperature == null ? null : `${o.temperature.toFixed(1)}°`,
    humidity: o?.humidity == null ? null : `${o.humidity}%`,
    heater: o?.heater?.setting == null ? null : `${o.heater.setting.toFixed(1)}°`,
  };
  for (const q of box.querySelectorAll(".q")) {
    const text = figures[q.dataset.key];
    setNumber(q, text ?? "–", { none: text == null });
  }
  const heater = box.querySelector('[data-key="heater"]');
  heater.classList.toggle("on", o?.heater?.heating === true);
  heater.classList.toggle("off", o?.heater?.heating !== true);
  setText(heater.querySelector(".l"), o?.heater?.on === false ? "Heater off" : "Heater");
  // The phone's heater button names where a tap takes it (index.html, the phone's styles).
  const setting = o?.heater?.setting;
  heater.dataset.next = typeof setting === "number" && setting >= 19 ? "12°" : "19°";
  if (setting !== heaterAsked) heater.classList.remove("busy");
}

// --- The heater, from the phone: a tap toggles it between 19° and 12° (the feed decides which)
// Only on the phone's narrow layout, where it looks like a button; the TV never takes taps.
let heaterAsked;
const PHONE_LAYOUT = matchMedia("(max-width: 900px)");
document.querySelector('#office [data-key="heater"]').addEventListener("click", async (ev) => {
  const q = ev.currentTarget;
  if (!state?.phone || !PHONE_LAYOUT.matches || q.classList.contains("busy")) return;
  heaterAsked = state.home?.office?.heater?.setting;
  q.classList.add("busy");
  setTimeout(() => q.classList.remove("busy"), 8000); // Home Assistant did not change it
  const r = await fetch("/api/heater", { method: "POST" }).catch(() => null);
  if (!r?.ok) q.classList.remove("busy");
});

// --- Links, on the phone: a card, a goal, a factory's row or a usage figure opens its page ---
// Only the phone's snapshot carries links (the feed's lib/phone.js), and only https ones open.
document.addEventListener("click", (ev) => {
  const el = ev.target.closest?.("[data-href]");
  if (!el || !state?.phone || !PHONE_LAYOUT.matches || !/^https:\/\//.test(el.dataset.href)) return;
  window.open(el.dataset.href, "_blank", "noopener");
});

// --- The build factories: their table above the portfolio, the warning and See It Done's own line under it
function renderFactory(f) {
  renderFlow(f);
  renderRunners(f);
}

// --- The factories' table: one row per factory, named, its figures in columns ------------
// Two lines a factory: "See It Done   147   705   2380   7/10 +1", the pull requests merged in the
// last 7 days, the last 30 days and all time, and the jobs running on its runners (out of
// machine.dev's limit for See It Done) and any queued, "+1"; under it "Lead time   9 h   11 h
// 14 h", each window's median. The week's merges are red when fewer a day than the month's; its
// lead time green when shorter than the month's, red when longer; the queue red once a job has
// waited 10 minutes. A faint dash for nothing read.
// A row is grey with stale or sample figures. Under it, the feed's warning line, empty when no
// stage is piling up.
function renderFlow(f) {
  const el = $("flow");
  const sample = f?.source === "sample";
  const esc = (t) => String(t).replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
  const fig = (x, cls = "") => (x == null ? '<span class="v none">–</span>' : `<span class="v ${cls}">${esc(x)}</span>`);
  const rows = (f?.factories ?? []).map((r) => {
    const dim = sample || r.stale;
    const behind = !dim && r.behind ? "slower" : "";
    const trend = dim ? "" : r.trend === "faster" ? "faster" : r.trend === "slower" ? "slower" : "";
    const of = r.running != null && r.limit != null ? `<span class="of">/${r.limit}</span>` : "";
    const queued = r.queued > 0 ? ` <span class="${r.late && !dim ? "late" : "queued"}">+${r.queued}</span>` : "";
    const href = r.href ? ` data-href="${esc(r.href)}"` : "";
    const cell = (w, merged = "", lead = "") => `<td>${fig(w?.merged, merged)}<div class="lead">${fig(w?.lead, lead)}</div></td>`;
    return `<tr class="${dim ? "dim" : ""}"${href}><th><span class="name">${esc(r.name)}</span><div class="lead"><span>Lead time</span></div></th>` +
      cell(r.week, behind, trend) + cell(r.month) + cell(r.allTime) +
      `<td>${fig(r.running)}${of}${queued}<div class="lead">&nbsp;</div></td></tr>`;
  }).join("");
  const body = el.querySelector("tbody");
  if (body.dataset.html !== rows) { body.dataset.html = rows; body.innerHTML = rows; }
  const warning = f?.ready && !sample && !f.stale ? f.warning ?? "" : "";
  const v = el.querySelector(".warning .v");
  if (v.textContent !== warning) {
    v.textContent = warning;
    fitWarning();
    if (!firstNumbers) { v.classList.remove("changed"); void v.offsetWidth; v.classList.add("changed"); }
  }
}
// Two stages piling up make a line longer than the column: it steps down in size to fit, to no
// less than 18px, and is cut with an ellipsis only beyond that. Its height never changes.
const WARNING_PX = 22;
const WARNING_MIN_PX = 18;
function fitWarning() {
  const line = $("flow").querySelector(".warning");
  const v = line.querySelector(".v");
  line.style.fontSize = "";
  if (!line.clientWidth || v.offsetWidth <= line.clientWidth) return;
  line.style.fontSize = `${Math.max(WARNING_MIN_PX, Math.floor((WARNING_PX * line.clientWidth) / v.offsetWidth))}px`;
}
document.fonts.ready.then(fitWarning);

// --- See It Done's note under the table, only when there is something to say --------------
// "See It Done: 2 held • No sweep since 11:19": the issues held behind another on purpose, a job
// waiting over 10 minutes for the Mac or the VPS, in red, and, in red, the sweep when it has not run
// for 20 minutes while a pull request is open. Nothing to say, no line.
const RUNNER_LATE_MS = 10 * 60_000;
function renderRunners(f) {
  const v = (x) => `<span class="v">${x}</span>`;
  const parts = [];
  if (f?.held > 0) parts.push(`${v(f.held)} held`);
  for (const [k, name] of [["mac", "Mac"], ["vps", "VPS"]]) {
    const q = f?.runners?.[k];
    if (q?.queued > 0 && q.oldestMs > RUNNER_LATE_MS) parts.push(`<span class="late">${name} ${v(q.queued)} queued</span>`);
  }
  if (f?.sweepAt && f.sweepLate) parts.push(`<span class="late">No sweep since ${v(clockText(new Date(f.sweepAt)))}</span>`);
  setFitted($("runners"), parts.length ? `See It Done: ${parts.join('<span class="sep">•</span>')}` : "", f);
}

// A quiet line under the factory line: drawn only when it changes, dimmed with sample or stale
// figures, and too wide for the column it steps down like the usage line: a narrower gap, then a
// smaller type.
function setFitted(el, html, f) {
  el.classList.toggle("dim", f?.source === "sample" || Boolean(f?.stale));
  if (el.dataset.html === html) return;
  el.dataset.html = html;
  el.innerHTML = html;
  fitLine(el);
}
function fitLine(el) {
  el.classList.remove("tight");
  el.style.removeProperty("--fit");
  const over = () => el.scrollWidth > el.clientWidth;
  if (!el.clientWidth || !over()) return;
  el.classList.add("tight");
  for (let fit = 0.99; over() && fit >= 0.7 - 0.001; fit -= 0.01) el.style.setProperty("--fit", fit.toFixed(2));
}
document.fonts.ready.then(() => fitLine($("runners")));

// --- Claude's and Codex's usage: one line under the factory line --------------------------
// "Claude 46% · week 83% • Codex week 38%": each tool's 5-hour session, then its week, a window
// it does not have left out. A full one reads "till 21:10" (or the day it opens) in red; from 80%
// a figure is amber (the feed's level, lib/usage.js). No figures, no line. Too wide for the
// column, it steps down like the factory line: a narrower gap, then a smaller type.
function renderUsage(u) {
  const el = $("usage");
  const esc = (t) => String(t).replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
  const figure = (w, word) => {
    const text = w.level === "full" ? (w.until ? `till ${w.until}` : "full") : `${w.pct}%`;
    return `<span class="${w.level}">${word ? `${word} ` : ""}<span class="v">${esc(text)}</span></span>`;
  };
  const html = (u?.tools ?? []).map((t) => {
    const parts = [];
    if (t.session) parts.push(figure(t.session, ""));
    if (t.week) parts.push(figure(t.week, "week"));
    return t.href ? `<span data-href="${esc(t.href)}">${esc(t.name)} ${parts.join(" · ")}</span>` : `${esc(t.name)} ${parts.join(" · ")}`;
  }).join('<span class="sep">•</span>');
  if (el.dataset.html === html) return;
  el.dataset.html = html;
  el.innerHTML = html;
  fitUsage();
}
function fitUsage() {
  const el = $("usage");
  el.classList.remove("tight");
  el.style.removeProperty("--fit");
  const over = () => el.scrollWidth > el.clientWidth;
  if (!el.clientWidth || !over()) return;
  el.classList.add("tight");
  for (let fit = 0.99; over() && fit >= 0.8 - 0.001; fit -= 0.01) el.style.setProperty("--fit", fit.toFixed(2));
}
document.fonts.ready.then(fitUsage);

// --- The goals: today, then the week, the month, the quarter and the year ---------------
// Chris means to hold at most three goals in each period, so each group shows up to three
// titles, one ellipsised line each. A group holding more says so in amber on its heading line
// ("+18 more"), which costs no height: too many goals is the thing to notice. Groups fill the
// block's real height in turn; a lower group with no room for even one line is only its count
// ("17 this quarter", amber when over three), the counts sharing the right of the last heading
// drawn, so no group is ever dropped and the counts cost no height; a group with no goals is
// not drawn. Redrawn only when the
// goals or the height change; a line that is new fades in briefly, like a changed number.
const GOAL_GROUPS = [["week", "This week"], ["month", "This month"], ["quarter", "This quarter"], ["year", "This year"]];
const GOALS_EACH = 3;
let goalsKey = "";
let goalsShown = null; // the lines drawn last time, so only new ones fade in
function goalsLines(goals, shown) {
  const out = [];
  const counts = [];
  const group = (key, label, items) => {
    const more = items.length - shown[key];
    const lines = [{ cls: "head", label, text: label, more: more > 0 ? `+${more} more` : "" }];
    items.slice(0, shown[key]).forEach((it, i) => {
      lines.push({ cls: it.overdue ? "item overdue" : "item", text: it.title, href: goals.hrefs?.[key]?.[i] ?? null });
    });
    out.push({ cls: key, lines });
  };
  const today = goals.today ?? [];
  if (today.length) group("today", "Today", today);
  else out.push({ cls: "today", lines: [{ cls: "head", label: "Today", text: "Today", more: "" }, { cls: "empty", text: "Nothing due today" }] });
  for (const [key, label] of GOAL_GROUPS) {
    const list = goals[key] ?? [];
    if (!list.length) continue;
    if (shown[key] > 0) { group(key, label, list.map((title) => ({ title }))); continue; }
    counts.push({ text: `${list.length} ${label.toLowerCase()}`, over: list.length > GOALS_EACH });
  }
  // The later groups' counts sit at the right of the last heading drawn, after its "+N more".
  const head = out.at(-1).lines[0];
  head.counts = [...(head.more ? [{ text: head.more, over: true }] : []), ...counts];
  head.more = "";
  for (const g of out) for (const l of g.lines) if (l.counts?.length) l.text += ` ${l.counts.map((c) => c.text).join(" \u00b7 ")}`;
  return out;
}
function drawGoals(el, groups) {
  el.replaceChildren(...groups.map((g) => {
    const div = document.createElement("div");
    div.className = `group ${g.cls}`;
    for (const line of g.lines) {
      const row = document.createElement("div");
      row.className = line.cls;
      const label = document.createElement("span");
      label.textContent = line.cls === "head" ? line.label : line.text;
      row.append(label);
      if (line.href) row.dataset.href = line.href; // the phone's link (state.phone only)
      if (line.counts?.length) {
        const right = document.createElement("span");
        right.className = "counts";
        line.counts.forEach((c, i) => {
          if (i) right.append(" \u00b7 ");
          const span = document.createElement("span");
          if (c.over) span.className = "over";
          span.textContent = c.text;
          right.append(span);
        });
        row.append(right);
      }
      div.append(row);
    }
    return div;
  }));
}
function renderGoals(goals) {
  const el = $("goals");
  el.classList.toggle("dim", goals?.source === "sample" || Boolean(goals?.stale));
  const height = el.clientHeight;
  const key = JSON.stringify([goals?.ready ? goals : null, height]);
  if (key === goalsKey) return;
  goalsKey = key;
  if (!goals?.ready || !height) { el.replaceChildren(); return; }
  // Fill in order: each group up to three, stopping at the first that cannot show its three
  // (or all it has, when fewer). Each step is drawn and measured; the block is laid out but not
  // painted in between, so nothing flickers.
  const shown = { today: Math.min(1, goals.today?.length ?? 0), week: 0, month: 0, quarter: 0, year: 0 };
  const fits = () => el.scrollHeight <= el.clientHeight;
  for (const group of ["today", ...GOAL_GROUPS.map(([k]) => k)]) {
    const want = Math.min(state?.phone ? Infinity : GOALS_EACH, goals[group]?.length ?? 0); // the phone scrolls: every goal
    while (shown[group] < want) {
      shown[group] += 1;
      drawGoals(el, goalsLines(goals, shown));
      if (!fits()) { shown[group] -= 1; break; }
    }
    if (shown[group] < want) break;
  }
  const groups = goalsLines(goals, shown);
  drawGoals(el, groups);
  const before = goalsShown;
  goalsShown = new Set(groups.flatMap((g) => g.lines.map((l) => `${g.cls}|${l.text}`)));
  if (!before) return;
  for (const [i, g] of groups.entries()) {
    g.lines.forEach((l, j) => { if (!before.has(`${g.cls}|${l.text}`)) el.children[i].children[j].classList.add("changed"); });
  }
}
// Its height changes as the fonts load and the window settles: fill it again.
new ResizeObserver(() => renderGoals(state?.goals)).observe($("goals"));
document.fonts.ready.then(() => renderGoals(state?.goals));

// --- The portfolio: one row for each account ----------------------------------------------
// Today, the week and all time. A row is made once per name and kept; a cell fades in briefly
// when its figure changes, like the numbers above. Under the table, the day's big movers.
const FIGURES = ["day", "week", "allTime"];
// A table cell's figure, fading in briefly when it changes; `none` marks a faint dash.
function setCell(td, text, none) {
  td.classList.toggle("none", none);
  const v = td.querySelector(".v");
  if (v.textContent === text) return;
  v.textContent = text;
  if (firstNumbers) return;
  v.classList.remove("changed");
  void v.offsetWidth;
  v.classList.add("changed");
}
function setFigure(td, value) {
  td.classList.toggle("up", value > 0);
  td.classList.toggle("down", value < 0);
  setCell(td, Number.isFinite(value) ? signedPct(value) : "–", !Number.isFinite(value));
}
function portfolioRow(body, name) {
  let tr = [...body.rows].find((r) => r.dataset.name === name);
  if (!tr) {
    tr = document.createElement("tr");
    tr.dataset.name = name;
    tr.innerHTML = "<th></th>";
    tr.firstChild.textContent = name;
  }
  if (tr.cells.length === 1) for (const k of FIGURES) tr.insertAdjacentHTML("beforeend", `<td data-k="${k}"><span class="v">–</span></td>`);
  return tr;
}
function renderPortfolio(m) {
  const markets = $("markets");
  markets.classList.toggle("dim", m?.source === "sample");
  const title = markets.querySelector("thead .title");
  setText(title, m?.label ?? "Portfolio");
  setText(markets.querySelector("thead .day"), m?.dayLabel ?? "Today");
  const body = markets.querySelector("tbody");
  const rows = (m?.accounts ?? []).map((a) => [a.name, a]);
  rows.forEach(([name, figures], i) => {
    const tr = portfolioRow(body, name);
    for (const td of tr.querySelectorAll("td")) setFigure(td, figures?.[td.dataset.k] ?? null);
    if (body.rows[i] !== tr) body.insertBefore(tr, body.rows[i] ?? null);
  });
  while (body.rows.length > rows.length) body.rows[rows.length].remove();
  const movers = (m?.movers ?? []).map((x) => `${x.name} ${signedPct(x.day)}`).join(" \u00b7 ");
  const v = markets.querySelector(".movers .v");
  if (v.textContent !== movers) {
    v.textContent = movers;
    if (!firstNumbers) { v.classList.remove("changed"); void v.offsetWidth; v.classList.add("changed"); }
  }
}

// --- The house: redrawn only when what it shows changes ------------------------------------
// The picture is drawn at the full side's size and scaled as one to its tile, cut evenly at the
// sides and from the top of the sky if the tile's shape differs, never from the lawn.
const weather = createWeather({ clouds: $("clouds"), precip: $("precip"), width: () => SCENE_W });
let houseKey = "";
let houseShrinkDrawn = 1;
// How far the house shrinks to keep its roof whole (house.js), for the tile as it is and as it
// will be once the cards' strip has finished easing. It shrinks at once when the tile is
// getting shorter, and grows back only once the tile has finished growing, so the roof is
// never cut on the way, and the picture is redrawn once rather than on every frame.
function shrinkWanted(wide) {
  const box = $("house");
  const right = $("right");
  const [w, h] = [box.offsetWidth, box.offsetHeight];
  if (!w || !h) return houseShrinkDrawn;
  const rows = right.classList.contains("with-photos") && !right.classList.contains("photos-1") ? 2 : 1;
  const m = parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--m")) || 0;
  const rightAfter = $("screen").offsetHeight - right.offsetTop - m - strip;
  const gap = parseFloat(getComputedStyle(right).rowGap) || 0;
  const now = houseShrink(w, h, wide);
  const after = houseShrink(w, (rightAfter - gap * (rows - 1)) / rows, wide);
  if (Math.min(now, after) < houseShrinkDrawn) return Math.min(now, after);
  return now === after ? after : houseShrinkDrawn;
}
function fitHouse() {
  const box = $("house");
  const [w, h] = [box.offsetWidth, box.offsetHeight];
  if (!w || !h) return;
  const s = Math.max(w / SCENE_W, h / SCENE_H);
  box.querySelector(".art").style.transform = `translate(${((w - SCENE_W * s) / 2).toFixed(1)}px, ${(h - SCENE_H * s).toFixed(1)}px) scale(${s.toFixed(4)})`;
}
function renderHouse() {
  const home = state?.home ?? null;
  const wide = !$("right").classList.contains("with-photos");
  const shrink = shrinkWanted(wide);
  const generic = Boolean(state?.demo);
  const key = JSON.stringify({ wide, shrink, generic, home: home && {
    sky: home.sky?.phase, dark: home.sky?.dark, sun: home.sky?.phase === "day" ? Math.round((home.sky?.elevation ?? 0) / 5) : 0,
    weather: home.weather, solar: home.solar?.level, car: home.car?.state, chrisHome: home.chrisHome,
  } });
  if (key !== houseKey) {
    houseKey = key;
    const [top, mid, bottom] = skyColours(home);
    const sky = $("sky");
    sky.style.background = `linear-gradient(to bottom, ${top} 0%, ${mid} 38%, ${bottom} 66%)`;
    sky.innerHTML = skySvg(home);
    houseShrinkDrawn = shrink;
    $("scene").innerHTML = houseSvg(home, { wide, shrink, generic });
    $("house").style.background = bottom;
    fitHouse();
  }
  weather.update(home);
  renderHouseLine(home);
}
// The tile changes size as the cards' strip comes and goes: keep the picture fitted to it.
new ResizeObserver(() => { fitHouse(); renderHouse(); }).observe($("house"));

// One quiet line along the foot of the house: the solar panels while they generate, the
// battery, the car and the hot water now, in the feed's words (lib/home.js), changing only
// when they do. A line too long for the tile steps down in size, to no less than 24px; if it
// is still too long, its parts lose their detail one at a time from the end (the feed's short
// forms), and only then does it go down to 20px, cut with an ellipsis as a last resort. The car
// on the charger is green.
const HOUSE_LINE_PX = 26;
const HOUSE_LINE_SMALL_PX = 24;
const HOUSE_LINE_MIN_PX = 20;
let houseLineKey = "";
function renderHouseLine(home) {
  const parts = home?.stats ?? [];
  const line = $("house-line");
  const key = `${JSON.stringify(parts)}|${line.clientWidth}`;
  if (key === houseLineKey) return;
  houseLineKey = key;
  const v = line.querySelector(".v");
  line.classList.toggle("empty", !parts.length);
  const room = line.clientWidth - parseFloat(getComputedStyle(line).paddingLeft) * 2;
  // One span a part, so a good one (the car on the charger) can be green; the dots between.
  v.replaceChildren(...parts.flatMap((p, i) => {
    const span = document.createElement("span");
    if (p.good) span.className = "good";
    return i ? [" \u00b7 ", span] : [span];
  }));
  const spans = v.querySelectorAll("span");
  const fits = (texts, min) => {
    texts.forEach((t, i) => setText(spans[i], t));
    line.style.fontSize = "";
    if (room <= 0 || v.offsetWidth <= room) return true;
    const px = Math.max(min, Math.floor((HOUSE_LINE_PX * room) / v.offsetWidth));
    line.style.fontSize = `${px}px`;
    return v.offsetWidth <= room;
  };
  const texts = parts.map((p) => p.text);
  for (let i = texts.length - 1; i >= 0 && !fits(texts, HOUSE_LINE_SMALL_PX); i--) texts[i] = parts[i].short;
  if (v.offsetWidth > room) fits(texts, HOUSE_LINE_MIN_PX);
}
document.fonts.ready.then(() => { houseLineKey = ""; renderHouse(); });

// --- Photos: up to three at a time, one changing at once -----------------------------------
// Each tile has two layers that cross-fade. A photo about the tile's shape fills its layer. A
// portrait one in a landscape tile pairs with a second portrait not already showing, the two
// side by side in one layer, so they fade in and out as one; with no second portrait to
// hand, it shows whole, over a blurred, darkened copy of itself (moments.js decides which).
// A photo's shape is read once it has loaded (Chrome applies its EXIF rotation first).
const tiles = [...document.querySelectorAll(".tile")].map((el) => ({
  el,
  layers: [...el.querySelectorAll(".layer")].map((layer) => ({
    el: layer, fg: layer.querySelector(".fg"), fg2: layer.querySelector(".fg2"), bg: layer.querySelector(".bg"),
  })),
  front: 0,
  showing: [], // the photos in the front layer
  coming: [], // the photos loading into the back layer
  token: 0, // a newer change of this tile overrides one still loading
}));
const shapes = new Map(); // photo URL -> width / height, once known
let photoKey = "";
let photoList = [];
let photoQueue = [];
let photoTimer = null;
let nextTile = 0;
function shuffle(list) {
  const a = [...list];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}
const onScreen = () => new Set(tiles.flatMap((t) => [...t.showing, ...t.coming]));
function nextPhoto(all) {
  const seen = onScreen();
  for (let tries = 0; tries < all.length * 2; tries++) {
    if (!photoQueue.length) photoQueue = shuffle(all);
    const url = photoQueue.pop();
    if (!seen.has(url)) return url;
  }
  return null;
}
// Load a photo into an image; its shape, or null if it would not load.
function load(img, url) {
  return new Promise((resolve) => {
    img.onload = () => resolve(img.naturalWidth / img.naturalHeight);
    img.onerror = () => resolve(null);
    img.src = url;
  });
}
async function shapeOf(url) {
  if (!shapes.has(url)) shapes.set(url, await load(new Image(), url));
  return shapes.get(url);
}
// A second portrait for a pair: the next one due in the queue that is not on screen, else any.
// Shapes not yet known are read one at a time, only until a portrait turns up.
async function partnerFor(all, url) {
  const order = new Set([...photoQueue].reverse().concat(shuffle(all)));
  for (const candidate of order) {
    if (candidate === url || onScreen().has(candidate)) continue;
    if (isPortrait(await shapeOf(candidate)) && !onScreen().has(candidate)) {
      photoQueue = photoQueue.filter((u) => u !== candidate);
      return candidate;
    }
  }
  return null;
}
async function showPhoto(tile, url) {
  if (!url) return;
  const token = ++tile.token;
  const all = photoList;
  const back = tile.layers[1 - tile.front];
  tile.coming = [url];
  const shape = await load(back.fg, url);
  if (token !== tile.token) return;
  if (shape == null) { tile.coming = []; return; }
  shapes.set(url, shape);
  const tileShape = tile.el.offsetWidth / tile.el.offsetHeight;
  let partner = wantsPartner(shape, tileShape) ? await partnerFor(all, url) : null;
  if (token !== tile.token) return;
  if (partner) {
    tile.coming = [url, partner];
    if ((await load(back.fg2, partner)) == null) partner = null;
    if (token !== tile.token) return;
  }
  const fit = photoFit(shape, tileShape, Boolean(partner));
  if (fit !== "pair") { back.fg2.removeAttribute("src"); tile.coming = [url]; }
  if (fit === "whole") {
    await load(back.bg, url);
    if (token !== tile.token) return;
  } else back.bg.removeAttribute("src");
  back.el.classList.toggle("pair", fit === "pair");
  back.el.classList.toggle("whole", fit === "whole");
  back.el.classList.add("shown");
  tile.layers[tile.front].el.classList.remove("shown");
  tile.front = 1 - tile.front;
  tile.showing = tile.coming;
  tile.coming = [];
}
function setPhotos(list) {
  const key = JSON.stringify(list);
  if (key === photoKey) return;
  photoKey = key;
  photoList = list;
  clearInterval(photoTimer);
  const count = Math.min(MAX_TILES, list.length);
  const right = $("right");
  right.classList.toggle("with-photos", count > 0);
  right.classList.toggle("photos-1", count === 1);
  right.classList.toggle("photos-2", count === 2);
  photoQueue = [];
  tiles.forEach((t, i) => {
    t.el.classList.toggle("used", i < count);
    if (i >= count) {
      t.token++;
      t.showing = [];
      t.coming = [];
      for (const layer of t.layers) {
        layer.el.classList.remove("shown", "whole", "pair");
        for (const img of [layer.fg, layer.fg2, layer.bg]) img.removeAttribute("src");
      }
    }
  });
  for (const t of tiles.slice(0, count)) { t.showing = []; t.coming = []; }
  for (const t of tiles.slice(0, count)) showPhoto(t, nextPhoto(list));
  houseKey = ""; // the house's tile has changed size: draw it afresh
  renderHouse();
  // Staggered: one tile changes at a time, so each photo stays about PHOTO_STAY_MS.
  if (list.length > count) {
    nextTile = 0;
    photoTimer = setInterval(() => {
      showPhoto(tiles[nextTile], nextPhoto(list));
      nextTile = (nextTile + 1) % count;
    }, PHOTO_STAY_MS / count);
  }
}

// --- Exceptions: a new card rises once, then holds still ----------------------------------
// Cards are kept by id. A card is moved only when its place in the ranking changes. A new one
// rises a few pixels as it fades in (several together follow each other by 80 ms); one that
// goes fades where it stands, and the others glide to their new places (measured before and
// after, then eased from the old place to the new: transforms only). In call mode only the
// cards ranked above rain show. The cards have their own strip below the tiles: the tiles ease
// up to make room as a card arrives, and back down once one has faded.
const cards = new Map(); // id -> element
let firstExceptions = true;
const setText = (el, text) => { if (el.textContent !== text) el.textContent = text; };
// A card's top, measured from the bottom of the board (the board grows upwards).
const fromBottom = (box, el) => box.offsetHeight - el.offsetTop;

function cardLeaves(box, el) {
  el.classList.remove("new", "glide");
  el.style.transform = "";
  const bottom = fromBottom(box, el) - el.offsetHeight;
  box.prepend(el); // out of the flow, and under the cards that stay as they glide
  void el.offsetWidth; // a moved element starts with no style: give it its own, so it fades
  el.style.bottom = `${bottom}px`;
  el.classList.add("leaving");
  const gone = () => el.remove();
  el.addEventListener("transitionend", gone, { once: true });
  setTimeout(gone, 4000); // in case the transition never runs
}

function cardElement(e) {
  const el = document.createElement("div");
  el.className = "card";
  el.innerHTML = '<span class="dot"></span><span class="what"></span><span class="why"></span>';
  if ("image" in e) {
    el.classList.add("with-still");
    const still = document.createElement("span");
    still.className = "still";
    still.innerHTML = '<img alt="">';
    const img = still.querySelector("img");
    img.addEventListener("load", () => img.classList.add("loaded"));
    el.append(still);
  }
  if (e.leaveAt != null) {
    const line = document.createElement("span");
    line.className = "left";
    el.append(line);
  }
  return el;
}

function renderExceptions(list) {
  const box = $("exceptions");
  const shown = state?.screen?.call ? list.filter((e) => e.urgent) : list;
  const ids = new Set(shown.map((e) => e.id));
  const height = box.offsetHeight;
  const before = new Map([...cards].map(([id, el]) => [id, fromBottom(box, el)]));
  let leaving = 0;
  for (const [id, el] of cards) if (!ids.has(id)) { cardLeaves(box, el); cards.delete(id); leaving++; }
  let arriving = 0;
  shown.forEach((e, i) => {
    let el = cards.get(e.id);
    if (!el) {
      el = cardElement(e);
      if (!firstExceptions) {
        el.classList.add("new");
        el.style.setProperty("--delay", `${CARD_AFTER_ROOM_MS + arriving++ * CARD_STAGGER_MS}ms`);
        el.addEventListener("animationend", () => el.classList.remove("new"), { once: true });
      }
      cards.set(e.id, el);
    }
    el.classList.toggle("urgent", Boolean(e.urgent));
    if (e.href) el.dataset.href = e.href; else delete el.dataset.href; // the phone's link
    setText(el.querySelector(".what"), e.text);
    setText(el.querySelector(".why"), e.why ?? "");
    const img = el.querySelector(".still img");
    if (img && e.image && img.getAttribute("src") !== e.image) { img.classList.remove("loaded"); img.src = e.image; }
    if (e.leaveAt != null) el.dataset.leaveAt = String(e.leaveAt);
    const at = [...box.children].filter((c) => !c.classList.contains("leaving"))[i];
    if (at !== el) box.insertBefore(el, at ?? null); // rank order
  });
  // The cards that stayed glide from where they were to where they are now.
  if (!firstExceptions && height) {
    const moved = [];
    for (const [id, el] of cards) {
      if (!before.has(id)) continue;
      const dy = fromBottom(box, el) - before.get(id);
      if (Math.abs(dy) < 0.5) continue;
      el.classList.remove("glide");
      el.style.transform = `translateY(${dy}px)`;
      moved.push(el);
    }
    if (moved.length) {
      void box.offsetHeight;
      for (const el of moved) {
        // After a card that is going has begun to fade, so the two barely cross.
        el.style.transitionDelay = leaving ? `${GLIDE_AFTER_LEAVE_MS}ms` : "";
        el.classList.add("glide");
        el.style.transform = "";
        el.addEventListener("transitionend", () => { el.classList.remove("glide"); el.style.transitionDelay = ""; }, { once: true });
      }
    }
  }
  setStrip(box.offsetHeight);
  firstExceptions = false;
  countdowns();
}

// The strip's room below the tiles: the cards' height and a gap, or nothing without cards.
// The tiles ease to it (index.html); when they grow back, only after a leaving card has faded.
let strip = 0;
function setStrip(cardsHeight) {
  const next = cardsHeight ? cardsHeight + STRIP_GAP : 0;
  if (next === strip) return;
  const screen = $("screen");
  screen.style.setProperty("--strip-delay", next < strip ? `${STRIP_GROW_AFTER_MS}ms` : "0ms");
  screen.style.setProperty("--strip", `${next}px`);
  strip = next;
}

// The leave-by line: the share of the last 30 minutes still to go, stepped every few seconds
// with a glide (index.html), so it moves smoothly and costs nothing in between.
let countdownTimer = null;
function countdowns() {
  const lines = [...cards.values()].filter((el) => el.dataset.leaveAt).map((el) => [el, el.querySelector(".left")]);
  for (const [el, line] of lines) {
    const share = Math.min(1, Math.max(0, (Number(el.dataset.leaveAt) - Date.now()) / LEAVE_WINDOW_MS));
    const next = `scaleX(${share.toFixed(4)})`;
    if (line.style.transform !== next) line.style.transform = next;
  }
  if (lines.length && !countdownTimer) countdownTimer = setInterval(countdowns, COUNTDOWN_EVERY_MS);
  if (!lines.length && countdownTimer) { clearInterval(countdownTimer); countdownTimer = null; }
}

// --- Night: the clock drifts round the middle so no part of the panel stays lit ------------
// Two slow sine waves of the time (47 and 29 minutes round), so the path rarely repeats; at
// most about a pixel a second, gliding between steps (index.html, #night).
const DRIFT_EVERY_MS = 30_000;
function drift() {
  const minutes = Date.now() / 60_000;
  const clock = $("night").querySelector(".clock");
  clock.style.setProperty("--dx", `${(520 * Math.sin((2 * Math.PI * minutes) / 47)).toFixed(1)}px`);
  clock.style.setProperty("--dy", `${(300 * Math.sin((2 * Math.PI * minutes) / 29 + 1)).toFixed(1)}px`);
}
drift();
setInterval(drift, DRIFT_EVERY_MS);

// --- The end of the day and call mode -------------------------------------------------------
// The feed says which (lib/screen-mode.js). On a fresh page they apply at once, without their
// transitions; after that the dim comes on over 30 seconds and the rest over about a second.
let firstModes = true;
function renderModes() {
  const screen = state?.screen ?? {};
  const body = document.body;
  if (firstModes) body.classList.add("instant");
  body.classList.toggle("call", Boolean(screen.call));
  body.classList.toggle("dim", screen.evening === "dim");
  body.classList.toggle("night", screen.evening === "night");
  body.classList.toggle("done-today", screen.evening === "done" && Number.isFinite(screen.doneToday));
  weather.setRate(screen.call ? 0.5 : 1);
  if (firstModes) {
    firstModes = false;
    requestAnimationFrame(() => requestAnimationFrame(() => body.classList.remove("instant")));
  }
}

// --- Marks: one quiet line, only when true -------------------------------------------------
function renderMarks() {
  const out = [];
  if (!feedUp && Date.now() - feedDownSince > 3000) out.push("Feed offline");
  else if (state && !state.demo) {
    if ([state.world, state.home, state.markets, state.goals, state.factory].some((s) => s?.source === "sample")) out.push("Sample data");
    if (state.world?.stale || state.goals?.stale || state.factory?.stale || state.factory?.flow?.stale) out.push("Data stale");
    if (state.markets?.source === "stale") out.push("Portfolio stale");
    if (state.facts?.source === "stale") out.push("Calendar stale");
    if (!state.ha?.connected) out.push(state.ha?.reason === "token rejected" ? "Home token rejected" : "Home offline");
  }
  const text = out.join("  ·  ");
  if ($("marks").textContent !== text) $("marks").textContent = text;
}
setInterval(renderMarks, 5000);

// --- Spotify: what is playing, in the bottom-right tile's place ----------------------------
// The words change at once; the cover fades in once it has loaded (index.html, #music).
let musicArt = null;
function renderMusic(m) {
  const box = $("music");
  box.classList.toggle("shown", Boolean(m));
  if (!m) return;
  box.querySelector(".title").textContent = m.title;
  box.querySelector(".by").textContent = m.by;
  box.classList.toggle("no-art", !m.art); // a track with no cover shows its words alone
  if (m.art === musicArt) return;
  musicArt = m.art;
  for (const img of box.querySelectorAll("img")) {
    img.classList.remove("loaded");
    if (!m.art) { img.removeAttribute("src"); continue; }
    img.onload = () => { if (img.src === m.art) img.classList.add("loaded"); };
    img.src = m.art;
  }
}

// --- Voice: the assistant listening, thinking or speaking, over the house panel -------------
const VOICE_WORDS = { listening: "Listening", thinking: "Thinking", speaking: "Speaking" };
function renderVoice(v) {
  const box = $("voice");
  const shown = Boolean(VOICE_WORDS[v]);
  box.classList.toggle("shown", shown);
  if (!shown) return; // keeps its last look while it fades
  box.classList.remove("listening", "thinking", "speaking");
  box.classList.add(v);
  box.querySelector(".word").textContent = VOICE_WORDS[v];
}

// --- Takeover: starts at once, fades in fast and out slower --------------------------------
const camera = createCamera({ video: $("cam-video"), img: $("cam-img"), liveImg: $("cam-live"), log: (m) => console.log(m) });
const airplay = createAirplay({ box: $("airplay"), video: $("airplay-video"), log: (m) => console.log(m) });
const display = createDisplay({ parent: $("screen") });
let takeoverOn = false;
let hideCamera = null;
let liveTimer = null;
function checkLive() {
  camera.show(true);
  $("takeover").classList.toggle("waiting", !camera.live());
}
function applyTakeover() {
  const active = Boolean(state?.takeover?.active);
  if (active === takeoverOn) return;
  takeoverOn = active;
  airplay.aside(active); // a mirrored screen glides out of the door's way, and back
  if (active) {
    clearTimeout(hideCamera);
    camera.show(true);
    checkLive();
    $("takeover").classList.add("on");
    weather.pause(true);
    liveTimer = setInterval(checkLive, 250);
  } else {
    clearInterval(liveTimer);
    $("takeover").classList.remove("on");
    weather.pause(false);
    hideCamera = setTimeout(() => camera.show(false), TAKEOVER_FADE_OUT_MS + 50);
  }
}

// --- Feed ----------------------------------------------------------------------------------
const events = new EventSource("/events");
events.addEventListener("open", () => { feedUp = true; renderMarks(); });
events.addEventListener("error", () => { if (feedUp) feedDownSince = Date.now(); feedUp = false; renderMarks(); });
events.addEventListener("state", (ev) => {
  feedUp = true;
  state = JSON.parse(ev.data);
  applyTakeover(); // first: the door never waits for anything else
  display.set(state.display ?? null, { door: Boolean(state.takeover?.active), video: Boolean(state.airplay?.on) });
  airplay.setOn(state.airplay?.on ? state.airplay.src ?? "airplay" : null, state.airplay?.publisher ?? null);
  camera.setWanted(Boolean(state.ha?.connected) && !state.demo && !state.phone); // demo mode and the phone: no camera at all
  camera.setFrames({ still: Boolean(state.camera?.stillFresh), live: Boolean(state.camera?.liveFresh) });
  renderModes();
  renderNumbers();
  setPhotos(state.photos ?? []);
  renderHouse();
  renderMusic(state.spotify ?? null);
  renderVoice(state.voice ?? null);
  renderExceptions(state.exceptions ?? []);
  renderMarks();
});

// --- Heartbeat: the feed restarts the kiosk when these stop (a crashed or frozen page) -----
// The phone's view (the feed's phone port) is not the screen, and beats for nothing.
const beat = () => { if (!state?.phone) fetch("/api/heartbeat", { method: "POST" }).catch(() => {}); };
beat();
setInterval(beat, 15_000);

renderHouse();
