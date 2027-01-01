// Track pieces, grid snapping and the sampled centreline the car rides on.
import * as THREE from 'three';

export const CELL = 4;        // grid cell size (world units)
export const STEP_H = 1.5;    // height of one ramp level
export const BASE_Y = 0.35;   // track height at level 0
export const TRACK_W = 3.05;  // road width (v5: ~17% wider than v4's 2.6 for easier side-by-side passing)
export const LOOP_R = 2.6;    // loop radius
const LOOP_SHIFT = 1.6;       // sideways offset so loop entry/exit don't overlap
export const LANE = 2.05;     // sideways offset of each twin lane between a Split and a Merge (v5: ~17% more than v4's 1.75)
export const LAPS = 3;        // laps to win on a closed circuit

const DIRS = [ [0, -1], [1, 0], [0, 1], [-1, 0] ]; // N E S W  (x, z)
const UP = new THREE.Vector3(0, 1, 0);

export const PIECES = {
  straight: { label: 'Straight', icon: '▮', cells: 1 },
  curveL:   { label: 'Curve L',  icon: '↰', cells: 1 },
  curveR:   { label: 'Curve R',  icon: '↱', cells: 1 },
  rampUp:   { label: 'Ramp Up',  icon: '↗', cells: 1 },
  rampDown: { label: 'Ramp Down',icon: '↘', cells: 1 },
  loop:     { label: 'Loop',     icon: '➰', cells: 2 },
  booster:  { label: 'Booster',  icon: '⚡', cells: 1 },
  jump:     { label: 'Jump',     icon: '⤴', cells: 2 },
  split:    { label: 'Split',    icon: '⋎', cells: 1 },
  merge:    { label: 'Merge',    icon: '⋏', cells: 1 },
  finish:   { label: 'Finish',   icon: '🏁', cells: 1 },
};
export const PALETTE = ['straight', 'curveL', 'curveR', 'rampUp', 'rampDown', 'booster', 'loop', 'jump', 'split', 'merge', 'finish'];
// pieces allowed on the twin lanes between a Split and its Merge
export const TWIN_OK = new Set(['straight', 'curveL', 'curveR', 'rampUp', 'rampDown', 'booster', 'merge']);

// Local piece shape: returns {f, s, h} (forward, side(right), height) for t in [0,1],
// plus optional loop centre for the "up" vector.
function local(type, t) {
  const C = CELL;
  switch (type) {
    case 'start': case 'straight': case 'booster': case 'finish': case 'split': case 'merge':
      return { f: C * t, s: 0, h: 0 };
    case 'curveR': case 'curveL': {
      const a = t * Math.PI / 2, sg = type === 'curveR' ? 1 : -1;
      return { f: (C / 2) * Math.sin(a), s: sg * (C / 2) * (1 - Math.cos(a)), h: 0 };
    }
    case 'rampUp':   return { f: C * t, s: 0, h:  STEP_H * (1 - Math.cos(Math.PI * t)) / 2 };
    case 'rampDown': return { f: C * t, s: 0, h: -STEP_H * (1 - Math.cos(Math.PI * t)) / 2 };
    case 'loop': {
      const R = LOOP_R, sm = (u) => u * u * (3 - 2 * u);
      if (t < 0.15) return { f: C * (t / 0.15), s: 0, h: 0 };
      if (t > 0.85) { const v = (t - 0.85) / 0.15; return { f: C + C * v, s: LOOP_SHIFT * (1 - sm(v)), h: 0 }; }
      const u = (t - 0.15) / 0.7, th = u * Math.PI * 2, s = LOOP_SHIFT * sm(u);
      return { f: C + R * Math.sin(th), s, h: R * (1 - Math.cos(th)), center: { f: C, s, h: R } };
    }
    case 'jump': {
      // kicker over first cell, then an open gap across the second cell
      if (t <= 0.5) { const u = t / 0.5; return { f: C * u, s: 0, h: 0.9 * u * u }; }
      const u = (t - 0.5) / 0.5; return { f: C + C * u, s: 0, h: 0, gap: true };
    }
  }
  throw new Error('unknown piece ' + type);
}

function exitOf(type) {
  // returns {df, ds, dDir, dLevel} in local frame
  const C = CELL;
  switch (type) {
    case 'curveR': return { df: C / 2, ds: C / 2, dDir: 1, dLevel: 0 };
    case 'curveL': return { df: C / 2, ds: -C / 2, dDir: -1, dLevel: 0 };
    case 'rampUp': return { df: C, ds: 0, dDir: 0, dLevel: 1 };
    case 'rampDown': return { df: C, ds: 0, dDir: 0, dLevel: -1 };
    case 'loop': case 'jump': return { df: 2 * C, ds: 0, dDir: 0, dLevel: 0 };
    default: return { df: C, ds: 0, dDir: 0, dLevel: 0 };
  }
}

export function startState() { return { x: 0, z: CELL / 2, dir: 0, level: 0 }; }

function cellsOf(type, st) {
  const [dx, dz] = DIRS[st.dir];
  const out = [];
  const n = (PIECES[type] || { cells: 1 }).cells;
  for (let k = 0; k < n; k++) {
    const cx = st.x + dx * (CELL / 2 + k * CELL), cz = st.z + dz * (CELL / 2 + k * CELL);
    const i = Math.round(cx / CELL), j = Math.round(cz / CELL);
    out.push(`${i},${j},${st.level}`);
    if (type === 'rampUp') out.push(`${i},${j},${st.level + 1}`);
    if (type === 'rampDown') out.push(`${i},${j},${st.level - 1}`);
    if (type === 'loop') out.push(`${i},${j},${st.level + 1}`, `${i},${j},${st.level + 2}`, `${i},${j},${st.level + 3}`);
  }
  return out;
}

function advance(type, st) {
  const e = exitOf(type);
  const [dx, dz] = DIRS[st.dir], [sx, sz] = DIRS[(st.dir + 1) % 4];
  return {
    x: st.x + dx * e.df + sx * e.ds, z: st.z + dz * e.df + sz * e.ds,
    dir: (st.dir + e.dDir + 4) % 4, level: st.level + e.dLevel,
  };
}

// Lay out a list of piece types. Returns placed pieces + end state + occupancy.
export function layout(types) {
  let st = startState();
  const occ = new Map();
  const placed = [];
  let twin = false;
  for (let idx = 0; idx < types.length; idx++) {
    const type = types[idx];
    const cells = cellsOf(type, st);
    placed.push({ type, state: { ...st }, cells, twin });
    cells.forEach((c) => occ.set(c, idx));
    st = advance(type, st);
    if (type === 'split') twin = true;
    if (type === 'merge') twin = false;
  }
  const s0 = startState();
  const closed = types.length > 4 && !twin && types[0] === 'start' &&
    Math.abs(st.x - s0.x) < 1e-6 && Math.abs(st.z - s0.z) < 1e-6 && st.dir === s0.dir && st.level === s0.level;
  return { placed, end: st, occ, closed, twinOpen: twin };
}

// Does this piece list close back onto the Start (a continuous circuit)?
export function isClosed(types) { return layout(types).closed; }

// Index of the Merge paired with the Split at `i` (or Split paired with Merge at `i`); -1 if none.
export function partnerOf(types, i) {
  if (types[i] === 'split') { for (let k = i + 1; k < types.length; k++) { if (types[k] === 'merge') return k; if (types[k] === 'split') return -1; } }
  if (types[i] === 'merge') { for (let k = i - 1; k >= 0; k--) { if (types[k] === 'split') return k; if (types[k] === 'merge') return -1; } }
  return -1;
}

// Validate a complete piece list (start first, finish only last, no overlaps, heights 0..4).
export function validate(types) {
  if (types[0] !== 'start') return { ok: false, reason: 'Track must begin with Start', at: 0 };
  let st = startState();
  const occ = new Set();
  let twin = false;
  for (let i = 0; i < types.length; i++) {
    const type = types[i];
    if (!PIECES[type] && type !== 'start') return { ok: false, reason: 'Unknown piece', at: i };
    if (type === 'start' && i > 0) return { ok: false, reason: 'Only one Start', at: i };
    if (type === 'finish' && i !== types.length - 1) return { ok: false, reason: 'Finish must be last', at: i };
    if (type === 'merge' && !twin) return { ok: false, reason: 'Merge needs a Split before it', at: i };
    if (type === 'split' && twin) return { ok: false, reason: 'Already split: add a Merge first', at: i };
    if (twin && type === 'finish') return { ok: false, reason: 'Merge the lanes before the Finish', at: i };
    if (twin && !TWIN_OK.has(type)) return { ok: false, reason: `No ${PIECES[type].label}s on split lanes`, at: i };
    if (type === 'rampDown' && st.level <= 0) return { ok: false, reason: 'Too low: ground level', at: i };
    if (type === 'rampUp' && st.level >= 4) return { ok: false, reason: 'Too high!', at: i };
    for (const c of cellsOf(type, st)) {
      if (occ.has(c)) return { ok: false, reason: 'Track would overlap itself', at: i };
      occ.add(c);
    }
    st = advance(type, st);
    if (type === 'split') twin = true;
    if (type === 'merge') twin = false;
  }
  return { ok: true };
}

// Can `type` be appended to the track `types`? returns {ok, reason}
export function canAppend(types, type) {
  if (types[types.length - 1] === 'finish') return { ok: false, reason: 'Finish is already placed' };
  const v = validate(types.concat(type));
  if (!v.ok) return { ok: false, reason: v.reason === 'Track would overlap itself' ? 'That spot is taken' : v.reason };
  return { ok: true, cells: cellsOf(type, layout(types).end) };
}

function toWorld(st, l) {
  const [dx, dz] = DIRS[st.dir], [sx, sz] = DIRS[(st.dir + 1) % 4];
  return new THREE.Vector3(
    st.x + dx * l.f + sx * l.s,
    BASE_Y + st.level * STEP_H + l.h,
    st.z + dz * l.f + sz * l.s,
  );
}

// Build a dense arc-length sampled path for physics + rendering.
// Closed circuits (end state == start state) wrap: the last sample coincides with the first,
// and neighbour lookups / sampling wrap around so the car can lap continuously.
export function buildPath(types, ds = 0.08) {
  const { placed, end, closed } = layout(types);
  const sm = (u) => u * u * (3 - 2 * u);
  const raw = []; // {p, piece, gap, center, lane}
  placed.forEach((pc, pi) => {
    const N = pc.type === 'loop' ? 400 : pc.type === 'jump' ? 120 : 60;
    for (let k = 0; k <= N; k++) {
      if (k === 0 && pi > 0) continue; // shared joint
      const t = k / N, l = local(pc.type, t);
      const lane = pc.type === 'split' ? sm(t) : pc.type === 'merge' ? 1 - sm(t) : pc.twin ? 1 : 0;
      raw.push({ p: toWorld(pc.state, l), piece: pi, gap: !!l.gap, lane,
        center: l.center ? toWorld(pc.state, l.center) : null });
    }
  });
  // cumulative length of raw polyline
  const cum = [0];
  for (let i = 1; i < raw.length; i++) cum.push(cum[i - 1] + raw[i].p.distanceTo(raw[i - 1].p));
  const total = cum[cum.length - 1];
  // resample at uniform spacing
  const n = Math.max(2, Math.ceil(total / ds) + 1);
  const S = { n, ds: total / (n - 1), total, pos: [], tan: [], up: [], side: [], kUp: new Float32Array(n), kSide: new Float32Array(n),
    piece: new Int16Array(n), gap: new Uint8Array(n), boost: new Uint8Array(n), loop: new Uint8Array(n), lane: new Float32Array(n),
    types: types.slice(), placed, end, pieceStart: [], closed, laps: closed ? LAPS : 0,
    hasSplit: types.includes('split') };
  // wrapped (closed) or clamped (open) neighbour index
  const W = closed ? (i) => ((i % (n - 1)) + (n - 1)) % (n - 1) : (i) => Math.min(n - 1, Math.max(0, i));
  S.wrap = W;
  let j = 0;
  const centers = [];
  for (let i = 0; i < n; i++) {
    const s = i * S.ds;
    while (j < raw.length - 2 && cum[j + 1] < s) j++;
    const seg = Math.max(1e-6, cum[j + 1] - cum[j]), a = Math.min(1, Math.max(0, (s - cum[j]) / seg));
    const r0 = raw[j], r1 = raw[j + 1];
    S.pos.push(r0.p.clone().lerp(r1.p, a));
    const pr = a < 0.5 ? r0 : r1;
    S.piece[i] = pr.piece; S.gap[i] = (r0.gap && r1.gap) ? 1 : 0;
    S.lane[i] = r0.lane + (r1.lane - r0.lane) * a;
    const t = types[pr.piece];
    S.boost[i] = t === 'booster' ? 1 : 0;
    S.loop[i] = (t === 'loop' && (r0.center || r1.center)) ? 1 : 0;
    centers.push(r0.center && r1.center ? r0.center.clone().lerp(r1.center, a) : null);
  }
  if (closed) S.pos[n - 1].copy(S.pos[0]);
  for (let i = 0; i < n; i++) {
    const a = S.pos[W(i - 1)], b = S.pos[W(i + 1)];
    const T = b.clone().sub(a).normalize();
    let U;
    const c = centers[i];
    if (c) U = c.clone().sub(S.pos[i]);
    else U = UP.clone();
    U.addScaledVector(T, -U.dot(T)).normalize();
    S.tan.push(T); S.up.push(U); S.side.push(new THREE.Vector3().crossVectors(T, U).normalize());
  }
  // smooth up vectors a bit at loop joins
  const i0 = closed ? 0 : 1, i1 = closed ? n - 1 : n - 1;
  for (let pass = 0; pass < 3; pass++) {
    for (let i = i0; i < i1; i++) {
      const U = S.up[W(i - 1)].clone().add(S.up[i]).add(S.up[i]).add(S.up[W(i + 1)]);
      U.addScaledVector(S.tan[i], -U.dot(S.tan[i])).normalize();
      S.up[i] = U; S.side[i] = new THREE.Vector3().crossVectors(S.tan[i], U).normalize();
    }
    if (closed) { S.up[n - 1] = S.up[0].clone(); S.side[n - 1] = S.side[0].clone(); }
  }
  // curvature toward up: d2p/ds2 . up ; sideways curvature dT/ds . side (for twin-lane path length)
  const k = 6;
  for (let i = 0; i < n; i++) {
    const a = S.pos[W(i - k)], b = S.pos[i], c = S.pos[W(i + k)];
    const h = S.ds * k;
    const acc = a.clone().add(c).addScaledVector(b, -2).multiplyScalar(1 / (h * h));
    const edge = !closed && (i - k < 0 || i + k >= n);
    S.kUp[i] = edge ? 0 : acc.dot(S.up[i]);
    S.kSide[i] = edge ? 0 : acc.dot(S.side[i]);
  }
  for (let i = 0; i < n; i++) if (S.pieceStart[S.piece[i]] === undefined) S.pieceStart[S.piece[i]] = i;
  return S;
}

// Wrap (closed circuit) or clamp (open track) a distance along the path.
export function wrapS(S, s) { return S.closed ? ((s % S.total) + S.total) % S.total : s; }

export function sampleAt(S, s) {
  s = wrapS(S, s);
  const x = Math.min(S.n - 1.0001, Math.max(0, s / S.ds));
  const i = Math.floor(x), a = x - i;
  return {
    i, a, p: S.pos[i].clone().lerp(S.pos[i + 1], a),
    t: S.tan[i].clone().lerp(S.tan[i + 1], a).normalize(),
    u: S.up[i].clone().lerp(S.up[i + 1], a).normalize(),
    sd: S.side[i].clone().lerp(S.side[i + 1], a).normalize(),
    lane: S.lane[i] + (S.lane[i + 1] - S.lane[i]) * a,
  };
}
