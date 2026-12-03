// Chris's house as a flat vector picture: the back of the three-storey semi, with the
// neighbour's half on the right, the single-storey extension, the solar panels on the side
// slope of the roof and the blue car on the charger. Built as one SVG string, redrawn only
// when what it shows changes. No numbers on it.
//
// The scene is 1184 x 936, the whole right side's size. Beside the photos it is scaled down as
// one into its tile (app.js), so the house is drawn a little larger there; the house sits in
// the middle, so a side a little narrower than the scene cuts nothing of it.

export const SCENE_W = 1184;
export const SCENE_H = 936;

// --- Colour -------------------------------------------------------------------------------

const hex = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
const toHex = (rgb) => `#${rgb.map((v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, "0")).join("")}`;

// How the light falls: each colour is multiplied by the time of day's light, then by the
// weather's.
const LIGHT = {
  day: [1, 1, 1],
  dawn: [0.84, 0.76, 0.8],
  dusk: [0.74, 0.62, 0.7],
  night: [0.24, 0.28, 0.4],
};
const OVERCAST = [0.86, 0.88, 0.93];

function lightFor(home) {
  const phase = home?.sky?.phase ?? "day";
  const base = LIGHT[phase] ?? LIGHT.day;
  const w = home?.weather;
  const dull = w && (w.clouds >= 3 || w.precip || w.fog);
  return dull ? base.map((v, i) => v * OVERCAST[i]) : base;
}

const BASE = {
  brick: "#c9a16b",
  brickSide: "#a9814f",
  brickShade: "#b18b58",
  stone: "#e8dfcb",
  stoneSide: "#cbbfa5",
  fascia: "#f3efe6",
  fasciaSide: "#d6d0c3",
  slate: "#4c535d",
  slateLit: "#646c78",
  frame: "#f6f4ef",
  glass: "#a7bccb",
  glassLow: "#90a8ba",
  rail: "#1c1e21",
  pipe: "#3a3e44",
  lawn: "#8ca472",
  lawnFar: "#7f976a",
  soil: "#6b6a4c",
  shrub: "#5e7d4f",
  shrubDark: "#4f6c43",
  bloom: "#e7d9c4",
  bloomWarm: "#d9a98f",
  hedge: "#56704b",
  hedgeDark: "#4a6342",
  tree: "#46603f",
  conifer: "#36503b",
  trunk: "#6b5845",
  paving: "#d5cebf",
  pavingSide: "#bfb7a6",
  car: "#3e6eae",
  carShade: "#30598f",
  carGlass: "#273444",
  carTrim: "#1d2229",
  carLamp: "#e4ebf2",
  carTail: "#c8453c",
  tyre: "#212428",
  hub: "#b7bcc4",
  box: "#2e3136",
  pot: "#a0705a",
  render: "#ebe5d9",
  renderSide: "#cdc5b6",
  tile: "#5d4b45",
  tileLit: "#715c54",
  door: "#3d5a70",
};
const PANEL = ["#232f45", "#2a3a58", "#33486d", "#3d5884", "#4a699b"];
const GLOW = "#f6c66f";
const GLOW_SOFT = "#fbe0a6";

function palette(home) {
  const k = lightFor(home);
  const out = {};
  for (const [name, c] of Object.entries(BASE)) out[name] = toHex(hex(c).map((v, i) => v * k[i]));
  const level = Math.max(0, Math.min(4, home?.solar?.level ?? 0));
  out.panel = toHex(hex(PANEL[level]).map((v, i) => v * (0.55 + 0.45 * k[i])));
  out.panelGap = out.slateLit;
  return out;
}

// --- Geometry -----------------------------------------------------------------------------

// A gentle axonometric view from the garden, a little to the left: X along the back of the
// house, Y up, Z away from the viewer (the side wall runs back into the picture).
const G = 628; // where the back wall meets the ground
const X0 = 396; // the back wall's left edge
const KX = 0.333;
const KY = 0.12;
const p = (X, Y, Z = 0) => [X0 + X - KX * Z, G - Y - KY * Z];
const pts = (list) => list.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(" ");
const poly = (list, fill, extra = "") => `<polygon points="${pts(list)}" fill="${fill}"${extra}/>`;
const face = (corners, fill, extra) => poly(corners.map((c) => p(...c)), fill, extra);
// A rectangle on the back wall (Z fixed), given in wall coordinates.
const wallRect = (x, y, w, h, fill, z = 0) => face([[x, y, z], [x + w, y, z], [x + w, y + h, z], [x, y + h, z]], fill);
// A rectangle on the left side wall (X fixed), from depth z0 to z1.
const sideRect = (x, z0, z1, y0, y1, fill) => face([[x, y0, z0], [x, y0, z1], [x, y1, z1], [x, y1, z0]], fill);

const W = 560; // the pair of houses, side to side
const D = 360; // front to back
const WALL = 384; // three storeys
const EAVE = 26; // the eaves' overhang
const RIDGE = 112; // the ridge, above the eaves
const PARTY = 292; // the party wall: Chris's half on the left

// A two-pane white window with a stone sill. glow: lit from inside.
function windowAt(c, x, y, w, h, { glow = false, z = 0, panes = 2, sill = true } = {}) {
  const out = [];
  if (sill) out.push(wallRect(x - 5, y - 7, w + 10, 7, c.stone, z));
  out.push(wallRect(x, y, w, h, c.frame, z));
  const inset = 5;
  const paneW = (w - inset * (panes + 1)) / panes;
  for (let i = 0; i < panes; i++) {
    const px = x + inset + i * (paneW + inset);
    if (glow) {
      out.push(wallRect(px, y + inset, paneW, h - 2 * inset, GLOW, z));
      out.push(wallRect(px, y + h * 0.45, paneW, h * 0.55 - inset, GLOW_SOFT, z));
    } else {
      out.push(wallRect(px, y + inset, paneW, h - 2 * inset, c.glass, z));
      out.push(wallRect(px, y + inset, paneW, (h - 2 * inset) * 0.42, c.glassLow, z));
    }
  }
  return out.join("");
}

// A Juliet balcony: a black rail across the lower part of a French window.
function juliet(c, x, y, w, h) {
  const out = [];
  const x0 = x - 6;
  const x1 = x + w + 6;
  const top = y + h * 0.42;
  out.push(wallRect(x0, top - 3, x1 - x0, 3, c.rail));
  out.push(wallRect(x0, y - 1, x1 - x0, 3, c.rail));
  out.push(wallRect(x0, top - 3 - 8, x1 - x0, 2, c.rail));
  for (let bx = x0; bx <= x1 - 2; bx += (x1 - x0 - 2) / 9) out.push(wallRect(bx, y, 2, top - y - 1, c.rail));
  return out.join("");
}

// The panels on the roof's left (side) slope, in a grid, converging towards the hip.
function panels(c) {
  const F = [-EAVE, WALL, -EAVE];
  const B = [-EAVE, WALL, D + EAVE];
  const A = [D / 2, WALL + RIDGE, D / 2]; // the left end of the ridge
  const at = (u, v) => {
    const base = F.map((f, i) => f + (B[i] - f) * u);
    return p(...base.map((b, i) => b + (A[i] - b) * v));
  };
  const cols = 3;
  const rows = 2;
  const [u0, u1, v0, v1, gap] = [0.2, 0.86, 0.12, 0.56, 0.018];
  const out = [];
  for (let i = 0; i < cols; i++) {
    for (let j = 0; j < rows; j++) {
      const ua = u0 + ((u1 - u0) / cols) * i + gap / 2;
      const ub = u0 + ((u1 - u0) / cols) * (i + 1) - gap / 2;
      const va = v0 + ((v1 - v0) / rows) * j + gap / 2;
      const vb = v0 + ((v1 - v0) / rows) * (j + 1) - gap / 2;
      out.push(poly([at(ua, va), at(ub, va), at(ub, vb), at(ua, vb)], c.panel));
    }
  }
  return out.join("");
}

function roof(c) {
  const out = [];
  const e = EAVE;
  // The ridge runs between the two hips, set in from each end by half the depth.
  const r0 = [D / 2, WALL + RIDGE, D / 2];
  const r1 = [W - D / 2, WALL + RIDGE, D / 2];
  const fl = [-e, WALL, -e];
  const fr = [W + e, WALL, -e];
  const bl = [-e, WALL, D + e];
  // Side (hip) slope, lit, with the panels; then the slope facing the garden.
  out.push(face([fl, bl, r0], c.slateLit));
  out.push(panels(c));
  out.push(face([fl, fr, r1, r0], c.slate));
  // The wide pale eaves: the fascia along the back and the side.
  out.push(face([[-e, WALL, -e], [W + e, WALL, -e], [W + e, WALL - 16, -e], [-e, WALL - 16, -e]], c.fascia));
  out.push(face([[-e, WALL, -e], [-e, WALL, D + e], [-e, WALL - 16, D + e], [-e, WALL - 16, -e]], c.fasciaSide));
  // The chimney on the ridge, with a stone cap and two pots.
  const cx0 = 236;
  const cx1 = 276;
  const cz0 = 168;
  const cz1 = 204;
  const base = WALL + RIDGE * 0.84;
  const top = WALL + RIDGE + 62;
  out.push(face([[cx0, base, cz0], [cx0, base, cz1], [cx0, top, cz1], [cx0, top, cz0]], c.brickSide));
  out.push(face([[cx0, base, cz0], [cx1, base, cz0], [cx1, top, cz0], [cx0, top, cz0]], c.brick));
  out.push(face([[cx0 - 4, top, cz0 - 4], [cx1 + 4, top, cz0 - 4], [cx1 + 4, top + 7, cz0 - 4], [cx0 - 4, top + 7, cz0 - 4]], c.stone));
  out.push(face([[cx0 - 4, top, cz0 - 4], [cx0 - 4, top, cz1 + 4], [cx0 - 4, top + 7, cz1 + 4], [cx0 - 4, top + 7, cz0 - 4]], c.stoneSide));
  for (const px of [cx0 + 6, cx1 - 16]) {
    out.push(face([[px, top + 7, cz0 + 8], [px + 10, top + 7, cz0 + 8], [px + 10, top + 24, cz0 + 8], [px, top + 24, cz0 + 8]], c.pot));
  }
  return out.join("");
}

function mainHouse(c, glow) {
  const out = [];
  // The left side wall, running back into the picture, a shade darker.
  out.push(face([[0, 0, 0], [0, 0, D], [0, WALL, D], [0, WALL, 0]], c.brickSide));
  out.push(sideRect(0, 0, D, 0, 16, c.stoneSide));
  out.push(sideRect(0, 0, D, 122, 132, c.stoneSide));
  out.push(sideRect(0, 0, D, 252, 262, c.stoneSide));
  out.push(sideRect(0, 0, D, WALL - 30, WALL - 16, c.brickShade));
  // A small window on each upper floor of the side.
  for (const [y0, y1] of [[160, 214], [292, 344]]) {
    out.push(sideRect(0, 176, 226, y0, y1, c.frame));
    out.push(sideRect(0, 182, 220, y0 + 5, y1 - 5, glow && y0 === 160 ? GLOW : c.glassLow));
  }
  // The car charger, by the corner.
  out.push(sideRect(0, 34, 58, 44, 80, c.box));

  // The back wall: brick, the stone bands between the floors, the plinth and the party wall.
  out.push(wallRect(0, 0, W, WALL, c.brick));
  out.push(wallRect(0, WALL - 30, W, 14, c.brickShade));
  out.push(wallRect(0, 0, W, 16, c.stone));
  out.push(wallRect(0, 122, W, 10, c.stone));
  out.push(wallRect(0, 252, W, 10, c.stone));
  out.push(wallRect(PARTY - 6, 16, 12, WALL - 32, c.stone));
  out.push(wallRect(8, 16, 5, WALL - 32, c.pipe));

  // Chris's half on the left; the neighbour's mirrors it on the right.
  const mirror = (x, w) => 2 * PARTY - x - w;
  const top = { y: 286, h: 58 };
  for (const [x, w, lit] of [[78, 70, glow], [196, 66, false]]) {
    out.push(windowAt(c, x, top.y, w, top.h, { glow: lit }));
    out.push(windowAt(c, mirror(x, w), top.y, w, top.h));
  }
  // First floor: a French window with a Juliet balcony, and a window.
  out.push(windowAt(c, 78, 140, 72, 96, { glow, sill: false }));
  out.push(juliet(c, 78, 140, 72, 96));
  out.push(windowAt(c, mirror(78, 72), 140, 72, 96, { sill: false }));
  out.push(juliet(c, mirror(78, 72), 140, 72, 96));
  out.push(windowAt(c, 196, 172, 66, 60, { glow }));
  out.push(windowAt(c, mirror(196, 66), 172, 66, 60));
  // Ground floor: the window beside the extension, and the neighbour's.
  out.push(windowAt(c, 64, 40, 70, 60, { glow }));
  out.push(windowAt(c, mirror(64, 70), 40, 70, 60));
  return out.join("");
}

// The single-storey extension: hipped slate roof, a window and white French doors.
function extension(c, glow) {
  const out = [];
  const x0 = 152;
  const x1 = 374;
  const z0 = -150;
  const h = 100;
  const e = 12;
  out.push(face([[x0, 0, z0], [x0, 0, 0], [x0, h, 0], [x0, h, z0]], c.brickSide));
  out.push(face([[x0, 0, z0], [x0, 0, 0], [x0, 10, 0], [x0, 10, z0]], c.stoneSide));
  out.push(face([[x0, 0, z0], [x1, 0, z0], [x1, h, z0], [x0, h, z0]], c.brick));
  out.push(face([[x0, 0, z0], [x1, 0, z0], [x1, 10, z0], [x0, 10, z0]], c.stone));
  out.push(face([[x0, h - 16, z0], [x1, h - 16, z0], [x1, h, z0], [x0, h, z0]], c.brickShade));
  // A three-light window, and the French doors.
  out.push(windowAt(c, 164, 22, 92, 66, { glow, z: z0, panes: 3 }));
  out.push(windowAt(c, 266, 10, 96, 80, { glow, z: z0, sill: false }));
  out.push(face([[313, 10, z0], [315, 10, z0], [315, 90, z0], [313, 90, z0]], c.frame));
  // The hipped roof: the side slope (lit), the hip facing the garden, and the fascia.
  const mid = (x0 + x1) / 2;
  const run = (x1 - x0) / 2 + e;
  const apex = [mid, h + 66, z0 - e + run];
  const ridgeBack = [mid, h + 66, 0];
  const fl = [x0 - e, h, z0 - e];
  const fr = [x1 + e, h, z0 - e];
  const bl = [x0 - e, h, 0];
  out.push(face([fl, bl, ridgeBack, apex], c.slateLit));
  out.push(face([fl, fr, apex], c.slate));
  out.push(face([[x0 - e, h, z0 - e], [x1 + e, h, z0 - e], [x1 + e, h - 10, z0 - e], [x0 - e, h - 10, z0 - e]], c.fascia));
  out.push(face([[x0 - e, h, z0 - e], [x0 - e, h, 0], [x0 - e, h - 10, 0], [x0 - e, h - 10, z0 - e]], c.fasciaSide));
  return out.join("");
}

// The little blue car, side on, beside the house on the charger: a small crossover facing
// left, sitting high on big wheels, with dark arches and sills, roof rails, and the cable
// running to the flap on its rear wing. Drawn only while it is on the charger.
function car(c) {
  const x = X0 - 190;
  const y = G + 30; // the bottom of the tyres
  const body = [
    `M${x + 4},${y - 26}`,
    `L${x + 2},${y - 48}`,
    `Q${x + 3},${y - 58} ${x + 16},${y - 61}`,
    `L${x + 46},${y - 67}`,
    `L${x + 80},${y - 93}`,
    `Q${x + 85},${y - 96} ${x + 94},${y - 96}`,
    `L${x + 136},${y - 94}`,
    `Q${x + 146},${y - 93} ${x + 154},${y - 86}`,
    `L${x + 174},${y - 66}`,
    `Q${x + 178},${y - 61} ${x + 178},${y - 52}`,
    `L${x + 178},${y - 26}`,
    "Z",
  ].join(" ");
  const glass = [
    `M${x + 58},${y - 68}`,
    `L${x + 82},${y - 88}`,
    `L${x + 110},${y - 88}`,
    `L${x + 110},${y - 68}`,
    "Z",
    `M${x + 115},${y - 68}`,
    `L${x + 115},${y - 88}`,
    `L${x + 138},${y - 88}`,
    `Q${x + 144},${y - 87} ${x + 149},${y - 82}`,
    `L${x + 162},${y - 68}`,
    "Z",
  ].join(" ");
  const arch = (cx) => `<circle cx="${cx}" cy="${y - 18}" r="22" fill="${c.carTrim}"/>`;
  const wheel = (cx) => `<circle cx="${cx}" cy="${y - 18}" r="18" fill="${c.tyre}"/><circle cx="${cx}" cy="${y - 18}" r="9" fill="${c.hub}"/>`;
  const [bx, by] = p(0, 60, 46);
  return [
    `<ellipse cx="${x + 92}" cy="${y + 1}" rx="98" ry="6" fill="#000" opacity="0.18"/>`,
    // The cable from the charger to the flap on the rear wing.
    `<path d="M${bx.toFixed(1)},${by.toFixed(1)} C${bx + 6},${y - 10} ${x + 186},${y - 8} ${x + 166},${y - 60}" fill="none" stroke="${c.box}" stroke-width="3" stroke-linecap="round"/>`,
    `<path d="M${x + 94},${y - 99} L${x + 140},${y - 97}" stroke="${c.carTrim}" stroke-width="3" stroke-linecap="round"/>`,
    `<path d="${body}" fill="${c.car}"/>`,
    `<path d="M${x + 4},${y - 32} L${x + 178},${y - 32} L${x + 178},${y - 42} L${x + 3},${y - 42} Z" fill="${c.carShade}"/>`,
    `<path d="M${x + 4},${y - 26} L${x + 178},${y - 26} L${x + 178},${y - 32} L${x + 4},${y - 32} Z" fill="${c.carTrim}"/>`,
    arch(x + 38),
    arch(x + 144),
    `<path d="${glass}" fill="${c.carGlass}"/>`,
    `<path d="M${x + 3},${y - 53} L${x + 18},${y - 57}" stroke="${c.carLamp}" stroke-width="3" stroke-linecap="round"/>`,
    `<path d="M${x + 172},${y - 68} L${x + 177},${y - 56}" stroke="${c.carTail}" stroke-width="3" stroke-linecap="round"/>`,
    wheel(x + 38),
    wheel(x + 144),
  ].join("");
}

// --- The generic house, for demo mode -------------------------------------------------------
// A detached two-storey house in cream render with a tiled gable roof, the panels on the slope
// facing the garden, a front door under a small canopy and a chimney at the right end. Nobody's
// house in particular.
const GW = 500; // side to side
const GD = 300; // front to back
const GWALL = 262; // two storeys
const GRIDGE = 128; // the ridge, above the eaves
const GE = 22; // the eaves' and verges' overhang

function genericHouse(c, glow) {
  const out = [];
  // The left gable end, running back into the picture: the wall and its triangle.
  out.push(face([[0, 0, 0], [0, 0, GD], [0, GWALL, GD], [0, GWALL, 0]], c.renderSide));
  out.push(face([[0, GWALL, 0], [0, GWALL, GD], [0, GWALL + GRIDGE, GD / 2]], c.renderSide));
  out.push(sideRect(0, 0, GD, 0, 14, c.stoneSide));
  out.push(sideRect(0, 110, 160, 164, 216, c.frame));
  out.push(sideRect(0, 116, 154, 169, 211, glow ? GLOW : c.glassLow));
  out.push(sideRect(0, 30, 54, 44, 80, c.box)); // the car charger
  // The wall facing the garden, with its plinth.
  out.push(wallRect(0, 0, GW, GWALL, c.render));
  out.push(wallRect(0, 0, GW, 14, c.stone));
  // Upstairs: three windows. Downstairs: two windows either side of the door.
  for (const x of [52, 214, 376]) out.push(windowAt(c, x, 160, 72, 66, { glow: glow && x !== 214 }));
  out.push(windowAt(c, 40, 34, 110, 76, { glow, panes: 3 }));
  out.push(windowAt(c, 350, 34, 110, 76, { glow, panes: 3 }));
  out.push(wallRect(208, 14, 84, 116, c.frame));
  out.push(wallRect(216, 14, 68, 108, c.door));
  out.push(wallRect(268, 60, 6, 6, c.hub));
  out.push(face([[196, 138, 0], [304, 138, 0], [304, 146, -34], [196, 146, -34]], c.tileLit)); // the canopy
  out.push(face([[196, 146, -34], [304, 146, -34], [304, 140, -34], [196, 140, -34]], c.fascia));
  // The roof: the slope facing the garden, its panels, the eaves and the verge.
  const fl = [-GE, GWALL, -GE];
  const fr = [GW + GE, GWALL, -GE];
  const rl = [-GE, GWALL + GRIDGE, GD / 2];
  const rr = [GW + GE, GWALL + GRIDGE, GD / 2];
  out.push(face([fl, fr, rr, rl], c.tile));
  const at = (u, v) => p(...fl.map((f, i) => f + (fr[i] - f) * u + (rl[i] - f) * v));
  const [u0, u1, v0, v1, cols, rows, gap] = [0.1, 0.62, 0.16, 0.8, 4, 2, 0.012];
  for (let i = 0; i < cols; i++) {
    for (let j = 0; j < rows; j++) {
      const ua = u0 + ((u1 - u0) / cols) * i + gap / 2;
      const ub = u0 + ((u1 - u0) / cols) * (i + 1) - gap / 2;
      const va = v0 + ((v1 - v0) / rows) * j + gap * 2;
      const vb = v0 + ((v1 - v0) / rows) * (j + 1) - gap * 2;
      out.push(poly([at(ua, va), at(ub, va), at(ub, vb), at(ua, vb)], c.panel));
    }
  }
  out.push(face([[-GE, GWALL, -GE], [GW + GE, GWALL, -GE], [GW + GE, GWALL - 14, -GE], [-GE, GWALL - 14, -GE]], c.fascia));
  out.push(face([fl, rl, [-GE, GWALL + GRIDGE - 12, GD / 2], [-GE, GWALL - 12, -GE]], c.fasciaSide));
  // The chimney, through the ridge at the right end.
  const [cx0, cx1, cz0, cz1] = [400, 444, GD / 2 - 20, GD / 2 + 16];
  const base = GWALL + GRIDGE * 0.7;
  const top = GWALL + GRIDGE + 48;
  out.push(face([[cx0, base, cz0], [cx0, base, cz1], [cx0, top, cz1], [cx0, top, cz0]], c.renderSide));
  out.push(face([[cx0, base, cz0], [cx1, base, cz0], [cx1, top, cz0], [cx0, top, cz0]], c.render));
  out.push(face([[cx0 - 4, top, cz0 - 4], [cx1 + 4, top, cz0 - 4], [cx1 + 4, top + 7, cz0 - 4], [cx0 - 4, top + 7, cz0 - 4]], c.stone));
  out.push(face([[cx0 + 14, top + 7, cz0 + 8], [cx0 + 26, top + 7, cz0 + 8], [cx0 + 26, top + 22, cz0 + 8], [cx0 + 14, top + 22, cz0 + 8]], c.pot));
  return out.join("");
}

// The generic house's garden: a round tree on each side and the hedge.
function genericBehind(c) {
  const out = [];
  out.push(`<rect x="132" y="${G - 120}" width="12" height="120" fill="${c.trunk}"/>`);
  out.push(`<circle cx="138" cy="${G - 230}" r="110" fill="${c.tree}"/>`);
  out.push(`<rect x="1040" y="${G - 100}" width="12" height="100" fill="${c.trunk}"/>`);
  out.push(`<circle cx="1046" cy="${G - 184}" r="88" fill="${c.conifer}"/>`);
  const hedge = [];
  for (let x = -460; x < SCENE_W + 520; x += 70) hedge.push(`<circle cx="${x}" cy="${G - 70}" r="44"/>`);
  out.push(`<g fill="${c.hedge}">${hedge.join("")}<rect x="-500" y="${G - 72}" width="${SCENE_W + 1000}" height="72"/></g>`);
  return out.join("");
}

function genericPatio(c) {
  return face([[-40, 0, -110], [GW + 20, 0, -110], [GW + 20, 0, 30], [-40, 0, 30]], c.paving) +
    face([[-40, -6, -110], [GW + 20, -6, -110], [GW + 20, 0, -110], [-40, 0, -110]], c.pavingSide);
}

// Behind the house: a tall conifer on the left, a round tree on the right, and the hedge
// along the back of the garden. In house coordinates (scaled with the house).
function behind(c) {
  const out = [];
  out.push(`<rect x="150" y="${G - 80}" width="12" height="80" fill="${c.trunk}"/>`);
  out.push(`<path d="M156,${G - 470} L214,${G - 300} L192,${G - 300} L238,${G - 160} L208,${G - 160} L262,${G - 40} L50,${G - 40} L104,${G - 160} L74,${G - 160} L120,${G - 300} L98,${G - 300} Z" fill="${c.conifer}"/>`);
  out.push(`<rect x="1024" y="${G - 110}" width="12" height="110" fill="${c.trunk}"/>`);
  out.push(`<circle cx="1030" cy="${G - 200}" r="96" fill="${c.tree}"/>`);
  const hedge = [];
  for (let x = -460; x < SCENE_W + 520; x += 70) hedge.push(`<circle cx="${x}" cy="${G - 70}" r="44"/>`);
  out.push(`<g fill="${c.hedge}">${hedge.join("")}<rect x="-500" y="${G - 72}" width="${SCENE_W + 1000}" height="72"/></g>`);
  return out.join("");
}

// The lawn, from the hedge to the bottom of the panel (not scaled). ground: where the
// house's base sits on the panel.
function lawn(c, ground, scale) {
  const top = ground - 36 * scale;
  return `<defs><linearGradient id="lawn" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${c.lawnFar}"/><stop offset="1" stop-color="${c.lawn}"/></linearGradient></defs>` +
    `<rect x="0" y="${top.toFixed(1)}" width="${SCENE_W}" height="${(SCENE_H - top).toFixed(1)}" fill="url(#lawn)"/>`;
}

// A little life on the lawn: stepping stones from the French doors (door: where they start), and a planted bed on
// each side. Flat shapes in panel coordinates, getting larger towards the viewer.
function gardenLife(c, ground, scale, door = [310, 0, -150]) {
  const out = [];
  const [doorX] = p(...door);
  const x0 = CX + (doorX - CX) * scale; // the French doors, on the panel
  for (let i = 0; i < 6; i++) {
    const t = i / 5;
    const y = ground + (40 + i * 46 + i * i * 2.5) * scale;
    const w = (34 + 30 * t) * scale;
    const h = (11 + 8 * t) * scale;
    const x = x0 + (i % 2 ? 10 : -8) * scale + i * 7 * scale;
    if (y + h > SCENE_H - 14) break; // only whole stones
    out.push(`<rect x="${(x - w / 2).toFixed(1)}" y="${y.toFixed(1)}" width="${w.toFixed(1)}" height="${h.toFixed(1)}" rx="${(h / 2).toFixed(1)}" fill="${c.paving}"/>`);
  }
  const bed = (cx, cy, w, plants) => {
    const h = 34 * scale;
    out.push(`<rect x="${(cx - w / 2).toFixed(1)}" y="${(cy - h / 2).toFixed(1)}" width="${w.toFixed(1)}" height="${h.toFixed(1)}" rx="${(h / 2).toFixed(1)}" fill="${c.soil}"/>`);
    for (const [dx, r, fill] of plants) {
      out.push(`<circle cx="${(cx + dx * scale).toFixed(1)}" cy="${(cy - r * scale * 0.55).toFixed(1)}" r="${(r * scale).toFixed(1)}" fill="${c[fill]}"/>`);
    }
  };
  const y = ground + 120 * scale;
  bed(CX - 300 * scale, y, 250 * scale, [[-90, 22, "shrub"], [-48, 30, "shrubDark"], [-6, 18, "shrub"], [30, 26, "shrubDark"], [72, 20, "shrub"], [-28, 6, "bloom"], [50, 6, "bloomWarm"], [96, 5, "bloom"]]);
  bed(CX + 330 * scale, y + 26 * scale, 230 * scale, [[-80, 20, "shrubDark"], [-40, 28, "shrub"], [4, 22, "shrubDark"], [44, 30, "shrub"], [-60, 6, "bloomWarm"], [20, 6, "bloom"]]);
  return out.join("");
}

// The patio along the back of the house and in front of the extension.
function patio(c) {
  const out = [];
  out.push(face([[-40, 0, -60], [W + 10, 0, -60], [W + 10, 0, 40], [-40, 0, 40]], c.paving));
  out.push(face([[-40, 0, -200], [400, 0, -200], [400, 0, -60], [-40, 0, -60]], c.paving));
  out.push(face([[-40, -6, -200], [400, -6, -200], [400, 0, -200], [-40, 0, -200]], c.pavingSide));
  out.push(face([[400, -6, -200], [400, -6, -60], [W + 10, -6, -60], [W + 10, 0, -60], [400, 0, -60], [400, 0, -200]], c.pavingSide));
  return out.join("");
}

// The house fills more of its tile beside the photos (the cards sit along the bottom of the
// tiles, not on it); with the side to itself it leaves room on the lawn for the cards.
const FIT = { tile: { ground: 700, scale: 0.92 }, wide: { ground: 676, scale: 0.94 } };
const CX = SCENE_W / 2;
const ROOF_TOP = 25; // the tops of the chimney pots, before the fit
const ROOF_ROOM = 24; // the sky kept above them

// The scene fills its tile and is cut from the top of the sky when the tile is wider than the
// scene (app.js). When that would cut the roof, as when the cards' strip makes the tiles
// shorter, the house and garden shrink towards the foot of the lawn just enough to keep the
// chimney whole. Returns that shrink, in steps of 0.01: 1 when nothing need change.
export function houseShrink(w, h, wide = false) {
  if (!(w > 0 && h > 0)) return 1;
  const { ground, scale } = wide ? FIT.wide : FIT.tile;
  const cut = SCENE_H - h / Math.max(w / SCENE_W, h / SCENE_H);
  const roof = ground + scale * (ROOF_TOP - G);
  const k = (SCENE_H - cut - ROOF_ROOM) / (SCENE_H - roof);
  return Math.min(1, Math.floor(k * 100) / 100);
}

// The whole scene as SVG markup, for the house panel. home: the feed's `home` (or null).
// wide: the house has the whole right side (no photos); otherwise it is one tile among them.
// shrink: from houseShrink(), to keep the roof whole in a short tile. generic: demo mode's
// house in place of Chris's.
export function houseSvg(home, { wide = false, shrink = 1, generic = false } = {}) {
  const fit = wide ? FIT.wide : FIT.tile;
  const ground = SCENE_H - (SCENE_H - fit.ground) * shrink;
  const scale = fit.scale * shrink;
  const scaled = (body) => `<g transform="translate(${CX} ${ground}) scale(${scale}) translate(${-CX} ${-G})">${body}</g>`;
  const c = palette(home);
  const glow = Boolean(home?.sky?.dark) && home?.chrisHome === true;
  const carHome = home?.car?.state === "plugged" || home?.car?.state === "charging";
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${SCENE_W} ${SCENE_H}" preserveAspectRatio="xMidYMax slice">`,
    scaled(generic ? genericBehind(c) : behind(c)),
    lawn(c, ground, scale),
    gardenLife(c, ground, scale, generic ? [250, 0, -40] : undefined),
    scaled(generic
      ? [genericPatio(c), genericHouse(c, glow), carHome ? car(c) : ""].join("")
      : [patio(c), mainHouse(c, glow), roof(c), extension(c, glow), carHome ? car(c) : ""].join("")),
    "</svg>",
  ].join("");
}

// The sky's colours, top to bottom, for the time of day and weather.
const SKIES = {
  day: ["#6a9fd2", "#9cc2e1", "#d6e5ee"],
  dayCloud: ["#7fa6cb", "#aac5dc", "#d9e3ea"],
  dayDull: ["#8e9aa6", "#abb4bd", "#cdd2d7"],
  dawn: ["#33456c", "#907e98", "#f1bb90"],
  dusk: ["#26325b", "#7b5f82", "#e79b73"],
  twilightDull: ["#383f51", "#6b6571", "#b29486"],
  night: ["#060a15", "#0d1527", "#1c2943"],
  nightDull: ["#0b0e14", "#131820", "#212833"],
};

export function skyColours(home) {
  const phase = home?.sky?.phase ?? "day";
  const w = home?.weather;
  const dull = Boolean(w && (w.clouds >= 3 || w.precip || w.fog));
  if (phase === "night") return dull ? SKIES.nightDull : SKIES.night;
  if (phase === "dawn" || phase === "dusk") return dull ? SKIES.twilightDull : SKIES[phase];
  if (dull) return SKIES.dayDull;
  return w && w.clouds >= 1 ? SKIES.dayCloud : SKIES.day;
}

// What sits in the sky: the sun by day, the moon and a few stars on a clear night.
export function skySvg(home) {
  const phase = home?.sky?.phase ?? "day";
  const w = home?.weather;
  const clouds = w?.clouds ?? 0;
  const wet = Boolean(w?.precip || w?.fog);
  const out = [`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${SCENE_W} ${SCENE_H}" preserveAspectRatio="xMidYMax slice">`];
  const sx = 902;
  if (phase === "day" && clouds <= 2 && !wet) {
    const elevation = home?.sky?.elevation ?? 30;
    const y = Math.max(70, Math.min(250, 262 - elevation * 5.5));
    out.push(`<defs><radialGradient id="halo"><stop offset="0.3" stop-color="#fff7de" stop-opacity="0.5"/><stop offset="1" stop-color="#fff7de" stop-opacity="0"/></radialGradient></defs>`);
    out.push(`<circle cx="${sx}" cy="${y}" r="110" fill="url(#halo)"/>`);
    out.push(`<circle cx="${sx}" cy="${y}" r="34" fill="#fff4d4"/>`);
  } else if (phase === "night" && clouds <= 1 && !wet) {
    let seed = 7;
    const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    for (let i = 0; i < 46; i++) {
      const x = rnd() * SCENE_W;
      const y = 20 + rnd() * 300;
      const r = rnd() < 0.15 ? 1.8 : 1.1;
      out.push(`<circle cx="${x.toFixed(0)}" cy="${y.toFixed(0)}" r="${r}" fill="#e9ecf4" opacity="${(0.35 + rnd() * 0.45).toFixed(2)}"/>`);
    }
    out.push(`<mask id="crescent"><rect width="${SCENE_W}" height="${SCENE_H}" fill="#fff"/><circle cx="${sx + 13}" cy="${86 - 8}" r="25" fill="#000"/></mask>`);
    out.push(`<circle cx="${sx}" cy="86" r="26" fill="#ece6d3" mask="url(#crescent)"/>`);
  }
  out.push("</svg>");
  return out.join("");
}

// Clouds for the weather: how many, how big and what colour. Each is drawn on its own so
// it can drift.
export function cloudSpecs(home) {
  const phase = home?.sky?.phase ?? "day";
  const w = home?.weather;
  const level = w?.clouds ?? (phase === "day" ? 1 : 0);
  const count = [0, 3, 5, 7][Math.max(0, Math.min(3, level))];
  const dull = Boolean(w && (w.clouds >= 3 || w.precip || w.fog));
  const colour = {
    day: dull ? "#c3cad1" : "#ffffff",
    dawn: dull ? "#77737c" : "#f0c9bb",
    dusk: dull ? "#6e6873" : "#ecb8a6",
    night: dull ? "#262c37" : "#232c40",
  }[phase] ?? "#ffffff";
  const opacity = phase === "night" ? 0.9 : dull ? 0.92 : 0.82;
  const specs = [];
  let seed = 11;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  for (let i = 0; i < count; i++) {
    const scale = (dull ? 1.25 : 0.85) + rnd() * 0.6;
    specs.push({
      x: rnd(), // where across the sky it starts, 0..1
      y: 34 + rnd() * (dull ? 190 : 170),
      scale,
      speed: 2.2 + rnd() * 1.6, // pixels a second
      colour,
      opacity,
    });
  }
  return specs;
}

// A cloud's drawn width in pixels.
export const cloudWidth = (spec) => 220 * spec.scale;

// A flat cloud: a long rounded base with two or three domes on top.
export function cloudSvg(spec) {
  const s = spec.scale;
  const w = cloudWidth(spec);
  const h = 90 * s;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w.toFixed(0)}" height="${h.toFixed(0)}" viewBox="0 0 220 90">` +
    `<g fill="${spec.colour}" opacity="${spec.opacity}">` +
    `<rect x="0" y="52" width="220" height="38" rx="19"/>` +
    `<circle cx="72" cy="52" r="34"/><circle cx="128" cy="44" r="42"/><circle cx="174" cy="60" r="24"/>` +
    `</g></svg>`;
}
