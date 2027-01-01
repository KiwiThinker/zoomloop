// Track pieces, grid snapping, v6 diverging forks with spline auto-join, and sampled paths.
import * as THREE from 'three';

export const CELL = 4;        // grid cell size (world units)
export const STEP_H = 1.5;    // height of one ramp level
export const BASE_Y = 0.35;   // track height at level 0
export const TRACK_W = 3.05;  // road width (v5: ~17% wider than v4's 2.6 for easier side-by-side passing)
export const LOOP_R = 2.6;    // loop radius
const LOOP_SHIFT = 1.6;       // sideways offset so loop entry/exit don't overlap
export const LANE = 2.05;     // sideways offset of each diverging branch at a Split (v5/v6)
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
// v6: all normal pieces are allowed on fork routes (only nested split / raw merge are excluded from branch arrays)
export const FORK_OK = new Set(['straight', 'curveL', 'curveR', 'rampUp', 'rampDown', 'booster', 'loop', 'jump', 'finish']);
export const TWIN_OK = FORK_OK; // backwards-compat export

// ---------- v6 versioned track format + migration from v2-v5 flat arrays ----------
export function normalizeTrack(raw) {
  if (raw && typeof raw === 'object' && !Array.isArray(raw) && Array.isArray(raw.main)) {
    return {
      v: 6,
      main: raw.main.slice(),
      fork: raw.fork ? {
        left: Array.isArray(raw.fork.left) ? raw.fork.left.slice() : [],
        right: Array.isArray(raw.fork.right) ? raw.fork.right.slice() : [],
        merged: !!raw.fork.merged,
        after: Array.isArray(raw.fork.after) ? raw.fork.after.slice() : [],
        ...(raw.fork.parallel ? { parallel: true } : {}),
      } : null,
    };
  }
  if (raw && typeof raw === 'object' && !Array.isArray(raw) && Array.isArray(raw.pieces)) return normalizeTrack(raw.pieces);
  if (!Array.isArray(raw) || raw.length === 0) return { v: 6, main: ['start'], fork: null };
  const si = raw.indexOf('split');
  if (si < 0) return { v: 6, main: raw.slice(), fork: null };
  // Migrate legacy v3-v5 flat split/merge track into a v6 fork where both routes carry the in-between pieces
  const mi = raw.indexOf('merge', si + 1);
  const main = raw.slice(0, si + 1);
  if (mi >= 0) {
    const between = raw.slice(si + 1, mi);
    const after = raw.slice(mi); // starts with 'merge'
    // Keep the old sideways relationship through curves so migrated circuits still meet the Start.
    return { v: 6, main, fork: { left: between.slice(), right: between.slice(), merged: true, after, parallel: true } };
  }
  const between = raw.slice(si + 1);
  return { v: 6, main, fork: { left: between.slice(), right: between.slice(), merged: false, after: [], parallel: true } };
}

export function isForkTrack(raw) { return !!(normalizeTrack(raw).fork); }

export function serializeTrack(track) {
  const t = normalizeTrack(track);
  return { v: 6, main: t.main.slice(), fork: t.fork ? {
    left: t.fork.left.slice(), right: t.fork.right.slice(),
    merged: !!t.fork.merged, after: t.fork.after.slice(),
    ...(t.fork.parallel ? { parallel: true } : {}),
  } : null };
}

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
      if (t <= 0.5) { const u = t / 0.5; return { f: C * u, s: 0, h: 0.9 * u * u }; }
      const u = (t - 0.5) / 0.5; return { f: C + C * u, s: 0, h: 0, gap: true };
    }
  }
  throw new Error('unknown piece ' + type);
}

function exitOf(type) {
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

function offsetState(st, o) {
  const [sx, sz] = DIRS[(st.dir + 1) % 4];
  return { ...st, x: st.x + sx * o, z: st.z + sz * o };
}
function statePos(st) { return new THREE.Vector3(st.x, BASE_Y + st.level * STEP_H, st.z); }
function stateTan(st) { const [dx, dz] = DIRS[st.dir]; return new THREE.Vector3(dx, 0, dz); }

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

// Compute the two branch start states exiting a 'split' piece at state stSplit.
function splitExits(stSplit) {
  const end = advance('split', stSplit);
  const [sx, sz] = DIRS[(end.dir + 1) % 4];
  return {
    mid: end,
    left:  { x: end.x - sx * LANE, z: end.z - sz * LANE, dir: end.dir, level: end.level },
    right: { x: end.x + sx * LANE, z: end.z + sz * LANE, dir: end.dir, level: end.level },
  };
}

// Evaluate cubic Hermite spline from (p0, m0) to (p1, m1) at u in [0, 1].
function hermite(p0, m0, p1, m1, u) {
  const u2 = u * u, u3 = u2 * u;
  const h00 = 2 * u3 - 3 * u2 + 1;
  const h10 = u3 - 2 * u2 + u;
  const h01 = -2 * u3 + 3 * u2;
  const h11 = u3 - u2;
  return new THREE.Vector3(
    h00 * p0.x + h10 * m0.x + h01 * p1.x + h11 * m1.x,
    h00 * p0.y + h10 * m0.y + h01 * p1.y + h11 * m1.y,
    h00 * p0.z + h10 * m0.z + h01 * p1.z + h11 * m1.z,
  );
}

// ---------- Auto-join Merge computation ----------
const MAX_MERGE_DIST = 42;

export function computeMerge(eL, eR) {
  const pL = statePos(eL), pR = statePos(eR);
  const tL = stateTan(eL), tR = stateTan(eR);
  const distXZ = Math.hypot(pR.x - pL.x, pR.z - pL.z);
  const heightDiff = Math.abs(pR.y - pL.y);
  const levelDiff = Math.abs(eL.level - eR.level);
  const dot = tL.x * tR.x + tL.z * tR.z;

  if (dot < -0.5) {
    return { ok: false, dist: distXZ, heightDiff, sameDir: false,
      reason: 'Route ends are facing opposite ways — turn one route to match' };
  }
  if (distXZ > MAX_MERGE_DIST) {
    return { ok: false, dist: distXZ, heightDiff, sameDir: eL.dir === eR.dir,
      reason: `Route ends are too far apart (${distXZ.toFixed(1)}m, max ${MAX_MERGE_DIST}m)` };
  }
  if (levelDiff > 3) {
    return { ok: false, dist: distXZ, heightDiff, sameDir: eL.dir === eR.dir,
      reason: 'Height gap between routes is too steep to merge' };
  }

  // Pick shared merge heading: same dir if aligned; if 90 deg apart, pick whichever keeps both ends behind the join
  let mergeDir = eL.dir;
  if (eL.dir !== eR.dir) {
    const fL_alongL = (pR.x - pL.x) * tL.x + (pR.z - pL.z) * tL.z;
    const fR_alongR = (pL.x - pR.x) * tR.x + (pL.z - pR.z) * tR.z;
    mergeDir = fL_alongL >= fR_alongR ? eL.dir : eR.dir;
  }
  const [dx, dz] = DIRS[mergeDir];
  const [sx, sz] = DIRS[(mergeDir + 1) % 4];
  const tM = new THREE.Vector3(dx, 0, dz);

  const fL = pL.x * dx + pL.z * dz;
  const fR = pR.x * dx + pR.z * dz;
  const fMax = Math.max(fL, fR);
  const sL = pL.x * sx + pL.z * sz;
  const sR = pR.x * sx + pR.z * sz;
  const sMid = (sL + sR) / 2;
  const sideDiff = Math.abs(sR - sL);
  const fwdDiff = Math.abs(fR - fL);
  const mergeLevel = Math.max(0, Math.min(4, Math.round((eL.level + eR.level) / 2)));

  // Clean symmetric case (e.g. migrated v3-v5 twin lanes or parallel equal-length branches):
  // exact 1-cell merge so closed circuits close cleanly back onto Start!
  const symmetric = eL.dir === eR.dir && fwdDiff < 0.15 && levelDiff === 0 && sideDiff <= 2 * LANE + 0.6;
  const connLen = symmetric
    ? CELL
    : Math.max(CELL, Math.min(20, Math.ceil((sideDiff * 0.55 + heightDiff * 1.8 + (eL.dir !== eR.dir ? 4 : 2)) / CELL) * CELL));

  const endF = fMax + connLen;
  const endX = dx * endF + sx * sMid;
  const endZ = dz * endF + sz * sMid;
  const endY = BASE_Y + mergeLevel * STEP_H;
  const endPos = new THREE.Vector3(endX, endY, endZ);
  const endState = { x: endX, z: endZ, dir: mergeDir, level: mergeLevel };

  // Build smooth cubic Hermite splines from each branch end to the shared merge point.
  const makeSpline = (p0, t0) => {
    const d = p0.distanceTo(endPos);
    const h = Math.max(1.8, d * 0.45);
    const m0 = t0.clone().multiplyScalar(h);
    const m1 = tM.clone().multiplyScalar(h);
    return { p0: p0.clone(), m0, p1: endPos.clone(), m1, eval: (u) => hermite(p0, m0, endPos, m1, u) };
  };
  const leftSpline = makeSpline(pL, tL);
  const rightSpline = makeSpline(pR, tR);

  // Sanity-check spline smoothness (no reversal or extreme slope)
  for (const sp of [leftSpline, rightSpline]) {
    let prev = sp.eval(0);
    for (let k = 1; k <= 20; k++) {
      const cur = sp.eval(k / 20);
      const seg = cur.clone().sub(prev);
      const len = seg.length();
      if (len > 1e-4) {
        const slope = Math.abs(seg.y) / Math.max(1e-4, Math.hypot(seg.x, seg.z));
        if (slope > 0.95) {
          return { ok: false, dist: distXZ, heightDiff, sameDir: eL.dir === eR.dir,
            reason: 'Height gap between routes is too steep to merge' };
        }
      }
      prev = cur;
    }
  }

  return {
    ok: true, dist: distXZ, heightDiff, sameDir: eL.dir === eR.dir,
    symmetric, connLen, end: endState, endPos, mergeDir,
    leftSpline, rightSpline,
    reason: '',
  };
}

export function gapInfo(track) {
  const lay = layout(track);
  if (!lay.fork) return null;
  const m = computeMerge(lay.fork.leftEnd, lay.fork.rightEnd);
  return {
    dist: m.dist, heightDiff: m.heightDiff, sameDir: m.sameDir,
    canMerge: m.ok, reason: m.reason,
    leftHasFinish: lay.fork.leftHasFinish, rightHasFinish: lay.fork.rightHasFinish,
    merged: lay.fork.merged,
  };
}

// ---------- Layout ----------
function layoutSeq(types, st0, branch) {
  let st = { ...st0 };
  const placed = [];
  for (let i = 0; i < types.length; i++) {
    const type = types[i];
    const cells = cellsOf(type, st);
    placed.push({ type, state: { ...st }, cells, branch, index: i });
    st = advance(type, st);
  }
  return { placed, end: st };
}

export function layout(raw) {
  const t = normalizeTrack(raw);
  const s0 = startState();
  const occ = new Map();

  if (!t.fork) {
    const { placed, end } = layoutSeq(t.main, s0, 'main');
    placed.forEach((p, i) => p.cells.forEach((c) => occ.set(c, i)));
    const closed = t.main.length > 4 && t.main[0] === 'start' &&
      Math.abs(end.x - s0.x) < 1e-4 && Math.abs(end.z - s0.z) < 1e-4 && end.dir === s0.dir && end.level === s0.level;
    return { placed, end, occ, closed, twinOpen: false, fork: null };
  }

  // Forked track: main ends with 'split'
  const mainNoSplit = t.main.slice(0, -1);
  const { placed: mainPlaced, end: splitState } = layoutSeq(mainNoSplit, s0, 'main');
  const splitCells = cellsOf('split', splitState);
  mainPlaced.push({ type: 'split', state: { ...splitState }, cells: splitCells, branch: 'main', index: t.main.length - 1 });
  mainPlaced.forEach((p, i) => p.cells.forEach((c) => occ.set(c, 'm:' + i)));

  const exits = splitExits(splitState);
  const branchLayout = (name) => {
    if (!t.fork.parallel) return layoutSeq(t.fork[name], exits[name], name);
    const offset = name === 'left' ? -LANE : LANE;
    const lay = layoutSeq(t.fork[name], exits.mid, name);
    return {
      placed: lay.placed.map((p) => ({ ...p, state: offsetState(p.state, offset), par: { center: p.state, offset } })),
      end: offsetState(lay.end, offset),
    };
  };
  const leftLay = branchLayout('left');
  const rightLay = branchLayout('right');
  const leftHasFinish = t.fork.left.length > 0 && t.fork.left[t.fork.left.length - 1] === 'finish';
  const rightHasFinish = t.fork.right.length > 0 && t.fork.right[t.fork.right.length - 1] === 'finish';

  let mergeInfo = null;
  let afterPlaced = [];
  let end = exits.mid;
  let closed = false;

  if (t.fork.merged) {
    mergeInfo = computeMerge(leftLay.end, rightLay.end);
    const afterPieces = t.fork.after.length > 0 && t.fork.after[0] === 'merge' ? t.fork.after.slice(1) : t.fork.after.slice();
    const afterStart = mergeInfo.ok ? mergeInfo.end : exits.mid;
    const afterLay = layoutSeq(afterPieces, afterStart, 'after');
    // Offset indices in afterPlaced by +1 if after[0] === 'merge'
    const hasMergeHead = t.fork.after[0] === 'merge';
    afterPlaced = afterLay.placed.map((p, k) => ({ ...p, index: hasMergeHead ? k + 1 : k }));
    end = afterLay.end;
    closed = mergeInfo.ok && t.main[0] === 'start' &&
      Math.abs(end.x - s0.x) < 0.25 && Math.abs(end.z - s0.z) < 0.25 && end.dir === s0.dir && end.level === s0.level &&
      (t.main.length + t.fork.left.length + afterPieces.length) > 4;
  } else {
    end = leftLay.end;
  }

  return {
    placed: mainPlaced,
    end, occ, closed,
    twinOpen: !t.fork.merged && !(leftHasFinish && rightHasFinish),
    bothFinish: !t.fork.merged && leftHasFinish && rightHasFinish,
    fork: {
      splitState, exits,
      leftPlaced: leftLay.placed, leftEnd: leftLay.end, leftHasFinish,
      rightPlaced: rightLay.placed, rightEnd: rightLay.end, rightHasFinish,
      merged: t.fork.merged, mergeInfo, afterPlaced, afterEnd: end,
    },
  };
}

export function isClosed(raw) { return layout(raw).closed; }

// Backwards-compat helper for legacy flat arrays
export function partnerOf(raw, i) {
  if (!Array.isArray(raw)) return -1;
  if (raw[i] === 'split') { for (let k = i + 1; k < raw.length; k++) { if (raw[k] === 'merge') return k; if (raw[k] === 'split') return -1; } }
  if (raw[i] === 'merge') { for (let k = i - 1; k >= 0; k--) { if (raw[k] === 'split') return k; if (raw[k] === 'merge') return -1; } }
  return -1;
}

// ---------- Validation ----------
// Spatial overlap check for piece centers in forked tracks (since branch coordinates are shifted by ±LANE)
function pieceFootprints(placed) {
  const out = [];
  for (const pc of placed) {
    const [dx, dz] = DIRS[pc.state.dir];
    const n = (PIECES[pc.type] || { cells: 1 }).cells;
    const levels = [pc.state.level];
    if (pc.type === 'rampUp') levels.push(pc.state.level + 1);
    if (pc.type === 'rampDown') levels.push(pc.state.level - 1);
    if (pc.type === 'loop') levels.push(pc.state.level + 1, pc.state.level + 2, pc.state.level + 3);
    for (let k = 0; k < n; k++) {
      const cx = pc.state.x + dx * (CELL / 2 + k * CELL);
      const cz = pc.state.z + dz * (CELL / 2 + k * CELL);
      for (const lv of levels) out.push({ cx, cz, lv, branch: pc.branch, index: pc.index, type: pc.type });
    }
  }
  return out;
}

function validateSeq(types, st0, allowFinish, allowSplit, branch) {
  let st = { ...st0 };
  const occ = new Set();
  for (let i = 0; i < types.length; i++) {
    const type = types[i];
    if (!PIECES[type] && type !== 'start') return { ok: false, reason: 'Unknown piece', at: i, branch };
    if (type === 'start' && !(branch === 'main' && i === 0)) return { ok: false, reason: 'Only one Start', at: i, branch };
    if (type === 'finish' && (!allowFinish || i !== types.length - 1)) return { ok: false, reason: allowFinish ? 'Finish must be last' : 'Finish not allowed before Merge', at: i, branch };
    if (type === 'split' && !allowSplit) return { ok: false, reason: 'Already split: only one fork per track', at: i, branch };
    if (type === 'merge') return { ok: false, reason: 'Merge needs a Split before it', at: i, branch };
    if (type === 'rampDown' && st.level <= 0) return { ok: false, reason: 'Too low: ground level', at: i, branch };
    if (type === 'rampUp' && st.level >= 4) return { ok: false, reason: 'Too high!', at: i, branch };
    for (const c of cellsOf(type, st)) {
      if (occ.has(c)) return { ok: false, reason: 'Track would overlap itself', at: i, branch };
      occ.add(c);
    }
    st = advance(type, st);
  }
  return { ok: true, end: st };
}

export function validate(raw) {
  // Catch raw flat-array invalid combos directly before normalization
  if (Array.isArray(raw)) {
    let splits = 0, merges = 0;
    for (let i = 0; i < raw.length; i++) {
      if (raw[i] === 'split') { splits++; if (splits > 1) return { ok: false, reason: 'Already split: only one fork per track', at: i }; }
      if (raw[i] === 'merge') { merges++; if (splits === 0) return { ok: false, reason: 'Merge needs a Split before it', at: i }; if (merges > 1) return { ok: false, reason: 'Already merged', at: i }; }
    }
  }
  const t = normalizeTrack(raw);
  if (t.main[0] !== 'start') return { ok: false, reason: 'Track must begin with Start', at: 0 };

  if (!t.fork) {
    return validateSeq(t.main, startState(), true, true, 'main');
  }

  // Main must end with 'split' and have no other splits/finishes
  if (t.main[t.main.length - 1] !== 'split') return { ok: false, reason: 'Forked track main must end with Split', at: t.main.length - 1 };
  const vMain = validateSeq(t.main.slice(0, -1), startState(), false, false, 'main');
  if (!vMain.ok) return vMain;

  const splitSt = vMain.end;
  // Check split doesn't overlap main
  const mainCells = new Set();
  layoutSeq(t.main.slice(0, -1), startState(), 'main').placed.forEach((p) => p.cells.forEach((c) => mainCells.add(c)));
  for (const c of cellsOf('split', splitSt)) {
    if (mainCells.has(c)) return { ok: false, reason: 'Track would overlap itself', at: t.main.length - 1, branch: 'main' };
  }

  const exits = splitExits(splitSt);
  const vL = validateSeq(t.fork.left, exits.left, !t.fork.merged, false, 'left');
  if (!vL.ok) return vL;
  const vR = validateSeq(t.fork.right, exits.right, !t.fork.merged, false, 'right');
  if (!vR.ok) return vR;

  // Check cross-branch overlap (two pieces from left & right occupying the same 3D space)
  const lay = layout(t);
  const fpL = pieceFootprints(lay.fork.leftPlaced);
  const fpR = pieceFootprints(lay.fork.rightPlaced);
  const MIN_SEP = TRACK_W * 0.92; // ~2.8 units center-to-center; parallel branches at ±2.05 are 4.10 apart
  const legacyIdentical = t.fork.parallel && JSON.stringify(t.fork.left) === JSON.stringify(t.fork.right);
  for (const a of legacyIdentical ? [] : fpL) for (const b of fpR) {
    if (a.lv !== b.lv) continue;
    const d = Math.hypot(a.cx - b.cx, a.cz - b.cz);
    if (d < MIN_SEP) return { ok: false, reason: 'Left and Right routes would overlap', branch: 'right', at: b.index };
  }

  if (t.fork.merged) {
    if (lay.fork.leftHasFinish || lay.fork.rightHasFinish) {
      return { ok: false, reason: 'Remove branch Finish before merging' };
    }
    const m = lay.fork.mergeInfo;
    if (!m || !m.ok) return { ok: false, reason: m ? m.reason : 'Cannot merge route ends' };
    const afterPieces = t.fork.after[0] === 'merge' ? t.fork.after.slice(1) : t.fork.after.slice();
    const vA = validateSeq(afterPieces, m.end, true, false, 'after');
    if (!vA.ok) return vA;
  }

  return { ok: true };
}

export function canAppend(raw, type) {
  const t = normalizeTrack(raw);
  if (!t.fork) {
    if (t.main[t.main.length - 1] === 'finish') return { ok: false, reason: 'Finish is already placed' };
    const v = validate(t.main.concat(type));
    if (!v.ok) return { ok: false, reason: v.reason === 'Track would overlap itself' ? 'That spot is taken' : v.reason };
    return { ok: true, cells: cellsOf(type, layout(t).end) };
  }
  return { ok: false, reason: 'Use branch edit on forked tracks' };
}

// ---------- Path Sampling ----------
function toWorld(st, l) {
  const [dx, dz] = DIRS[st.dir], [sx, sz] = DIRS[(st.dir + 1) % 4];
  return new THREE.Vector3(
    st.x + dx * l.f + sx * l.s,
    BASE_Y + st.level * STEP_H + l.h,
    st.z + dz * l.f + sz * l.s,
  );
}

// Resample a raw polyline array [{p, piece, gap, center, lane, pieceType}] into a uniform arc-length segment.
function resampleRaw(raw, types, placed, end, ds, closed, branch) {
  const cum = [0];
  for (let i = 1; i < raw.length; i++) cum.push(cum[i - 1] + raw[i].p.distanceTo(raw[i - 1].p));
  const total = cum[cum.length - 1];
  const n = Math.max(2, Math.ceil(total / ds) + 1);
  const S = {
    n, ds: total / (n - 1), total,
    pos: [], tan: [], up: [], side: [],
    kUp: new Float32Array(n), kSide: new Float32Array(n),
    piece: new Int16Array(n), gap: new Uint8Array(n),
    boost: new Uint8Array(n), loop: new Uint8Array(n), lane: new Float32Array(n),
    types: types.slice(), placed, end, pieceStart: [], closed, laps: closed ? LAPS : 0,
    hasSplit: types.includes('split'), branch: branch || 'main',
    loopCenters: new Map(), // piece index -> { center, fwd, side, level }
  };
  const W = closed ? (i) => ((i % (n - 1)) + (n - 1)) % (n - 1) : (i) => Math.min(n - 1, Math.max(0, i));
  S.wrap = W;

  let j = 0;
  const centers = [];
  for (let i = 0; i < n; i++) {
    const s = i * S.ds;
    while (j < raw.length - 2 && cum[j + 1] < s) j++;
    const seg = Math.max(1e-6, cum[j + 1] - cum[j]);
    const a = Math.min(1, Math.max(0, (s - cum[j]) / seg));
    const r0 = raw[j], r1 = raw[j + 1];
    S.pos.push(r0.p.clone().lerp(r1.p, a));
    const pr = a < 0.5 ? r0 : r1;
    S.piece[i] = pr.piece;
    S.gap[i] = (r0.gap && r1.gap) ? 1 : 0;
    S.lane[i] = (r0.lane || 0) + ((r1.lane || 0) - (r0.lane || 0)) * a;
    const tp = pr.pieceType || types[pr.piece];
    S.boost[i] = tp === 'booster' ? 1 : 0;
    S.loop[i] = (tp === 'loop' && (r0.center || r1.center)) ? 1 : 0;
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
  const i0 = closed ? 0 : 1, i1 = n - 1;
  for (let pass = 0; pass < 3; pass++) {
    for (let i = i0; i < i1; i++) {
      const U = S.up[W(i - 1)].clone().add(S.up[i]).add(S.up[i]).add(S.up[W(i + 1)]);
      U.addScaledVector(S.tan[i], -U.dot(S.tan[i])).normalize();
      S.up[i] = U; S.side[i] = new THREE.Vector3().crossVectors(S.tan[i], U).normalize();
    }
    if (closed) { S.up[n - 1] = S.up[0].clone(); S.side[n - 1] = S.side[0].clone(); }
  }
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

  // Record loop metadata for camera & clipping tests
  placed.forEach((pc, pi) => {
    if (pc.type === 'loop') {
      const st = pc.state;
      const [dx, dz] = DIRS[st.dir], [sx, sz] = DIRS[(st.dir + 1) % 4];
      const cx = st.x + dx * CELL + sx * (LOOP_SHIFT * 0.5);
      const cz = st.z + dz * CELL + sz * (LOOP_SHIFT * 0.5);
      const cy = BASE_Y + st.level * STEP_H + LOOP_R;
      S.loopCenters.set(pi, {
        center: new THREE.Vector3(cx, cy, cz),
        fwd: new THREE.Vector3(dx, 0, dz),
        side: new THREE.Vector3(sx, 0, sz),
        level: st.level,
      });
    }
  });
  return S;
}

function appendPlacedToRaw(raw, placed, pieceIdxOffset = 0) {
  placed.forEach((pc, idx) => {
    const pi = idx + pieceIdxOffset;
    const N = pc.type === 'loop' ? 400 : pc.type === 'jump' ? 120 : 60;
    for (let k = 0; k <= N; k++) {
      if (k === 0 && raw.length > 0) continue;
      const t = k / N, l = local(pc.type, t);
      let state = pc.state;
      if (pc.par) {
        state = pc.par.center;
        let nf = 0, ns = 1;
        if (pc.type === 'curveR' || pc.type === 'curveL') {
          const a = t * Math.PI / 2, sg = pc.type === 'curveR' ? 1 : -1;
          nf = -sg * Math.sin(a); ns = Math.cos(a);
        }
        l.f += nf * pc.par.offset; l.s += ns * pc.par.offset;
        if (l.center) { l.center.f += nf * pc.par.offset; l.center.s += ns * pc.par.offset; }
      }
      raw.push({
        p: toWorld(state, l),
        piece: pi,
        pieceType: pc.type,
        gap: !!l.gap,
        lane: 0,
        center: l.center ? toWorld(state, l.center) : null,
      });
    }
  });
}

// Build a dense arc-length sampled path for physics + rendering.
export function buildPath(rawTrack, ds = 0.08) {
  const t = normalizeTrack(rawTrack);
  const lay = layout(t);

  if (!t.fork) {
    const raw = [];
    appendPlacedToRaw(raw, lay.placed, 0);
    const S = resampleRaw(raw, t.main, lay.placed, lay.end, ds, lay.closed, 'main');
    S.isFork = false;
    S.track = t;
    S.allSegments = [S];
    return S;
  }

  const sm = (u) => u * u * (3 - 2 * u);
  const F = lay.fork;

  // 1. Trunk: main pieces BEFORE 'split'
  const trunkPlaced = lay.placed.slice(0, -1);
  const trunkTypes = t.main.slice(0, -1);
  const rawTrunk = [];
  appendPlacedToRaw(rawTrunk, trunkPlaced, 0);
  const trunk = resampleRaw(rawTrunk, trunkTypes, trunkPlaced, F.splitState, ds, false, 'main');

  // 2. Left & Right branches: each starts with its half of the 'split' piece (diverging 0 -> ±LANE),
  //    then all pieces on that route, then (if merged) its half of the 'merge' spline bridge!
  const buildBranch = (sideSign, branchName, branchTypes, branchPlaced, spline) => {
    const raw = [];
    // Diverging split ramp (piece index -1 -> corresponds to 'split' at end of main)
    const splitPieceIdx = 0; // local piece 0 in branch is split-ramp; actual branch pieces start at 1
    const Nsplit = 60;
    for (let k = 0; k <= Nsplit; k++) {
      const u = k / Nsplit;
      const p = toWorld(F.splitState, { f: CELL * u, s: sideSign * LANE * sm(u), h: 0 });
      raw.push({ p, piece: splitPieceIdx, pieceType: 'split', gap: false, lane: 0, center: null });
    }
    // Route's own pieces (indices 1 .. branchPlaced.length)
    appendPlacedToRaw(raw, branchPlaced, 1);

    const segTypes = ['split', ...branchTypes];
    const segPlaced = [{ type: 'split', state: { ...F.splitState }, cells: [], branch: 'main', index: t.main.length - 1 }, ...branchPlaced];

    // Optional merge spline connector
    if (F.merged && spline) {
      const mergePi = segTypes.length;
      const Nmerge = Math.max(60, Math.round((F.mergeInfo.connLen || CELL) * 16));
      for (let k = 1; k <= Nmerge; k++) {
        const u = k / Nmerge;
        raw.push({ p: spline.eval(u), piece: mergePi, pieceType: 'merge', gap: false, lane: 0, center: null });
      }
      segTypes.push('merge');
      segPlaced.push({ type: 'merge', state: { ...F.mergeInfo.end }, cells: [], branch: 'after', index: 0 });
    }

    const seg = resampleRaw(raw, segTypes, segPlaced, F.merged && F.mergeInfo.ok ? F.mergeInfo.end : (sideSign < 0 ? F.leftEnd : F.rightEnd), ds, false, branchName);
    seg.hasFinish = !F.merged && branchTypes.length > 0 && branchTypes[branchTypes.length - 1] === 'finish';
    seg.branchOffset = 1; // index 1 in seg.types is index 0 in fork.left / fork.right
    return seg;
  };

  const leftSeg = buildBranch(-1, 'left', t.fork.left, F.leftPlaced, F.mergeInfo && F.mergeInfo.ok ? F.mergeInfo.leftSpline : null);
  const rightSeg = buildBranch(1, 'right', t.fork.right, F.rightPlaced, F.mergeInfo && F.mergeInfo.ok ? F.mergeInfo.rightSpline : null);

  // 3. After segment (pieces after 'merge', if any)
  let afterSeg = null;
  if (F.merged && F.afterPlaced.length > 0) {
    const afterTypes = t.fork.after[0] === 'merge' ? t.fork.after.slice(1) : t.fork.after.slice();
    const rawAfter = [];
    appendPlacedToRaw(rawAfter, F.afterPlaced, 0);
    afterSeg = resampleRaw(rawAfter, afterTypes, F.afterPlaced, F.afterEnd, ds, false, 'after');
    afterSeg.hasFinish = afterTypes.length > 0 && afterTypes[afterTypes.length - 1] === 'finish';
  }

  const allSegments = [trunk, leftSeg, rightSeg, ...(afterSeg ? [afterSeg] : [])];
  const avgBranch = (leftSeg.total + rightSeg.total) / 2;
  const total = trunk.total + avgBranch + (afterSeg ? afterSeg.total : 0);

  // Combined pos array for generic bounding-box / minimap / camera helpers
  const allPos = [];
  for (const seg of allSegments) for (const p of seg.pos) allPos.push(p);

  const S = {
    isFork: true,
    track: t,
    trunk,
    branches: { left: leftSeg, right: rightSeg },
    after: afterSeg,
    allSegments,
    mergeInfo: F.mergeInfo,
    splitState: F.splitState,
    bothFinish: lay.bothFinish,
    merged: F.merged,
    closed: lay.closed,
    laps: lay.closed ? LAPS : 0,
    hasSplit: true,
    total,
    avgBranch,
    // Compat fields pointing to trunk + combined pos so legacy callers don't crash
    pos: allPos,
    n: allPos.length,
    ds,
    types: [...t.main, ...t.fork.left, ...t.fork.after],
    placed: lay.placed,
    end: lay.end,
    pieceStart: trunk.pieceStart,
    wrap: (i) => Math.min(allPos.length - 1, Math.max(0, i)),
  };
  return S;
}

// Get the active PathSeg for a car's segment name ('trunk' | 'left' | 'right' | 'after').
export function segPath(S, seg) {
  if (!S.isFork) return S;
  if (seg === 'left') return S.branches.left;
  if (seg === 'right') return S.branches.right;
  if (seg === 'after' && S.after) return S.after;
  return S.trunk;
}

// Normalized race progress for a car across forks of different lengths (in units of virtual lap distance).
export function trackProgress(S, car) {
  if (!S.isFork) return car.lap * S.total + car.s;
  const L_trunk = S.trunk.total;
  const L_fork = S.avgBranch;
  let lapS = 0;
  if (car.seg === 'left') {
    const frac = Math.min(1, Math.max(0, car.s / Math.max(0.01, S.branches.left.total)));
    lapS = L_trunk + frac * L_fork;
  } else if (car.seg === 'right') {
    const frac = Math.min(1, Math.max(0, car.s / Math.max(0.01, S.branches.right.total)));
    lapS = L_trunk + frac * L_fork;
  } else if (car.seg === 'after') {
    lapS = L_trunk + L_fork + car.s;
  } else {
    lapS = car.s;
  }
  return car.lap * S.total + lapS;
}

// Wrap (closed circuit) or clamp (open track) a distance along a single sampled segment.
export function wrapS(S, s) { return S.closed ? ((s % S.total) + S.total) % S.total : Math.min(S.total, Math.max(0, s)); }

export function sampleAt(S, s) {
  s = wrapS(S, s);
  const x = Math.min(S.n - 1.0001, Math.max(0, s / S.ds));
  const i = Math.floor(x), a = x - i;
  return {
    i, a, p: S.pos[i].clone().lerp(S.pos[i + 1], a),
    t: S.tan[i].clone().lerp(S.tan[i + 1], a).normalize(),
    u: S.up[i].clone().lerp(S.up[i + 1], a).normalize(),
    sd: S.side[i].clone().lerp(S.side[i + 1], a).normalize(),
    lane: S.lane ? S.lane[i] + (S.lane[i + 1] - S.lane[i]) * a : 0,
  };
}
