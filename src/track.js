// Track pieces, grid snapping and the sampled centreline the car rides on.
import * as THREE from 'three';

export const CELL = 4;        // grid cell size (world units)
export const STEP_H = 1.5;    // height of one ramp level
export const BASE_Y = 0.35;   // track height at level 0
export const TRACK_W = 1.3;   // road width
export const LOOP_R = 2.6;    // loop radius
const LOOP_SHIFT = 1.6;       // sideways offset so loop entry/exit don't overlap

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
  finish:   { label: 'Finish',   icon: '🏁', cells: 1 },
};
export const PALETTE = ['straight', 'curveL', 'curveR', 'rampUp', 'rampDown', 'booster', 'loop', 'jump', 'finish'];

// Local piece shape: returns {f, s, h} (forward, side(right), height) for t in [0,1],
// plus optional loop centre for the "up" vector.
function local(type, t) {
  const C = CELL;
  switch (type) {
    case 'start': case 'straight': case 'booster': case 'finish':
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
  for (let idx = 0; idx < types.length; idx++) {
    const type = types[idx];
    const cells = cellsOf(type, st);
    placed.push({ type, state: { ...st }, cells });
    cells.forEach((c) => occ.set(c, idx));
    st = advance(type, st);
  }
  return { placed, end: st, occ };
}

// Validate a complete piece list (start first, finish only last, no overlaps, heights 0..4).
export function validate(types) {
  if (types[0] !== 'start') return { ok: false, reason: 'Track must begin with Start', at: 0 };
  let st = startState();
  const occ = new Set();
  for (let i = 0; i < types.length; i++) {
    const type = types[i];
    if (type === 'start' && i > 0) return { ok: false, reason: 'Only one Start', at: i };
    if (type === 'finish' && i !== types.length - 1) return { ok: false, reason: 'Finish must be last', at: i };
    if (type === 'rampDown' && st.level <= 0) return { ok: false, reason: 'Too low: ground level', at: i };
    if (type === 'rampUp' && st.level >= 4) return { ok: false, reason: 'Too high!', at: i };
    for (const c of cellsOf(type, st)) {
      if (occ.has(c)) return { ok: false, reason: 'Track would overlap itself', at: i };
      occ.add(c);
    }
    st = advance(type, st);
  }
  return { ok: true };
}

// Can `type` be appended to the track `types`? returns {ok, reason}
export function canAppend(types, type) {
  if (types[types.length - 1] === 'finish') return { ok: false, reason: 'Finish is already placed' };
  const { end, occ } = layout(types);
  if (type === 'rampDown' && end.level <= 0) return { ok: false, reason: 'Already at ground level' };
  if (type === 'rampUp' && end.level >= 4) return { ok: false, reason: 'Too high!' };
  const cells = cellsOf(type, end);
  for (const c of cells) if (occ.has(c)) return { ok: false, reason: 'That spot is taken' };
  // the cell after a jump gap needs to stay free of crossing track as well: fine
  return { ok: true, cells };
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
export function buildPath(types, ds = 0.08) {
  const { placed, end } = layout(types);
  const raw = []; // {p, piece, gap, center}
  placed.forEach((pc, pi) => {
    const N = pc.type === 'loop' ? 400 : pc.type === 'jump' ? 120 : 60;
    for (let k = 0; k <= N; k++) {
      if (k === 0 && pi > 0) continue; // shared joint
      const t = k / N, l = local(pc.type, t);
      raw.push({ p: toWorld(pc.state, l), piece: pi, gap: !!l.gap,
        center: l.center ? toWorld(pc.state, l.center) : null });
    }
  });
  // cumulative length of raw polyline
  const cum = [0];
  for (let i = 1; i < raw.length; i++) cum.push(cum[i - 1] + raw[i].p.distanceTo(raw[i - 1].p));
  const total = cum[cum.length - 1];
  // resample at uniform spacing
  const n = Math.max(2, Math.ceil(total / ds) + 1);
  const S = { n, ds: total / (n - 1), total, pos: [], tan: [], up: [], side: [], kUp: new Float32Array(n),
    piece: new Int16Array(n), gap: new Uint8Array(n), boost: new Uint8Array(n), loop: new Uint8Array(n),
    types: types.slice(), placed, end, pieceStart: [] };
  let j = 0;
  for (let i = 0; i < n; i++) {
    const s = i * S.ds;
    while (j < raw.length - 2 && cum[j + 1] < s) j++;
    const seg = Math.max(1e-6, cum[j + 1] - cum[j]), a = Math.min(1, Math.max(0, (s - cum[j]) / seg));
    const r0 = raw[j], r1 = raw[j + 1];
    S.pos.push(r0.p.clone().lerp(r1.p, a));
    const pr = a < 0.5 ? r0 : r1;
    S.piece[i] = pr.piece; S.gap[i] = (r0.gap && r1.gap) ? 1 : 0;
    const t = types[pr.piece];
    S.boost[i] = t === 'booster' ? 1 : 0;
    S.loop[i] = (t === 'loop' && (r0.center || r1.center)) ? 1 : 0;
    S._center = S._center || [];
    S._center.push(r0.center && r1.center ? r0.center.clone().lerp(r1.center, a) : null);
  }
  for (let i = 0; i < n; i++) {
    const a = S.pos[Math.max(0, i - 1)], b = S.pos[Math.min(n - 1, i + 1)];
    const T = b.clone().sub(a).normalize();
    let U;
    const c = S._center[i];
    if (c) U = c.clone().sub(S.pos[i]);
    else U = UP.clone();
    U.addScaledVector(T, -U.dot(T)).normalize();
    S.tan.push(T); S.up.push(U); S.side.push(new THREE.Vector3().crossVectors(T, U).normalize());
  }
  // smooth up vectors a bit at loop joins
  for (let pass = 0; pass < 3; pass++) {
    for (let i = 1; i < n - 1; i++) {
      const U = S.up[i - 1].clone().add(S.up[i]).add(S.up[i]).add(S.up[i + 1]);
      U.addScaledVector(S.tan[i], -U.dot(S.tan[i])).normalize();
      S.up[i] = U; S.side[i] = new THREE.Vector3().crossVectors(S.tan[i], U).normalize();
    }
  }
  // curvature toward up: d2p/ds2 . up
  const k = 6;
  for (let i = 0; i < n; i++) {
    const a = S.pos[Math.max(0, i - k)], b = S.pos[i], c = S.pos[Math.min(n - 1, i + k)];
    const h = S.ds * k;
    const acc = a.clone().add(c).addScaledVector(b, -2).multiplyScalar(1 / (h * h));
    S.kUp[i] = (i - k < 0 || i + k >= n) ? 0 : acc.dot(S.up[i]);
  }
  for (let i = 0; i < n; i++) if (S.pieceStart[S.piece[i]] === undefined) S.pieceStart[S.piece[i]] = i;
  delete S._center;
  return S;
}

export function sampleAt(S, s) {
  const x = Math.min(S.n - 1.0001, Math.max(0, s / S.ds));
  const i = Math.floor(x), a = x - i;
  return {
    i, p: S.pos[i].clone().lerp(S.pos[i + 1], a),
    t: S.tan[i].clone().lerp(S.tan[i + 1], a).normalize(),
    u: S.up[i].clone().lerp(S.up[i + 1], a).normalize(),
  };
}
