// Stable floor spots for projects: a project keeps its spot while it exists, and a new one
// takes the lowest free spot. Projects beyond the spot count overflow (not drawn); the
// feed passes only the projects pickShown() chose, so none do.
export function assignSlots(previous, ids, count) {
  const slots = {};
  const taken = new Set();
  for (const id of ids) {
    const s = previous[id];
    if (Number.isInteger(s) && s >= 0 && s < count && !taken.has(s)) {
      slots[id] = s;
      taken.add(s);
    }
  }
  const overflow = [];
  let next = 0;
  for (const id of ids) {
    if (id in slots) continue;
    while (taken.has(next)) next++;
    if (next >= count) { overflow.push(id); continue; }
    slots[id] = next;
    taken.add(next);
  }
  return { slots, overflow };
}

// Which projects get a spot on the floor: every project being worked on (queued or asked
// for), then the most recently active (by the last task done in it) to fill the spots.
// The rest are not drawn and not counted. Returns ids, in that order.
export function pickShown(projects, lastDoneAt, count) {
  const last = (p) => { const t = Date.parse(lastDoneAt?.[p.id] ?? ""); return Number.isFinite(t) ? t : -Infinity; };
  const order = projects.map((p, i) => ({ p, i, t: last(p) }));
  order.sort((a, b) => Number(b.p.busy) - Number(a.p.busy) || b.t - a.t || a.i - b.i);
  return order.slice(0, count).map((o) => o.p.id);
}
