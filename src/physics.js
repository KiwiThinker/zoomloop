// Fixed-timestep physics: cars on a track (single road or v6 diverging fork segments + free lateral steering + free flight),
// car-to-car bumping, slipstream, and orbit gravity.
import * as THREE from 'three';
import { sampleAt, wrapS, segPath, TRACK_W, LANE } from './track.js';

export const DT = 1 / 120;
// v7 afterburner (player only): 1.5 s burst, +30% motor top speed, strong kick, recharges after 5 pieces.
export const AB_TIME = 1.5;
export const AB_TOP = 1.3;
export const AB_KICK = 26;
export const AB_PIECES = 5;
export const G_TRACK = 16;          // toy-scale gravity on tracks
const MOTOR = 10, VMAX_MOTOR = 12.5, BRAKE = 22, ROLL = 0.2, DRAG = 0.003;
const BOOST = 45, VMAX_BOOST = 26, GRIP = 6; // GRIP: little bit of toy "magnet" downforce on normal pieces

// v4 free passing: cars steer sideways across the road.
export const CAR_HALF_W = 0.5;      // half the car width incl. wheels
export const CAR_LEN = 1.9;         // car length (bump box)
export const EDGE = 0.06;           // gap kept between a car and the rail
export const LAT_MAX = 3.4;         // top sideways speed while steering
const LAT_ACC = 16, LAT_DAMP = 7;

export function makeCar() {
  return { mode: 'track', seg: 'trunk', s: 0, v: 0, pos: new THREE.Vector3(), vel: new THREE.Vector3(),
    T: new THREE.Vector3(0, 0, -1), U: new THREE.Vector3(0, 1, 0), air: 0, fromIdx: 0, crashT: 0,
    lastPiece: 0, events: [], lap: 0, laneSide: 1, wantLane: 1, laneLocked: false, laneOff: 0,
    kUp: 0, inLoop: false,
    // v4/v5
    lat: 0, latV: 0, rel: 0, pace: 1, idx: 0, ai: false, finished: false, finishTime: null, finishPlace: 0,
    airLat: 0, bumpCd: 0, gridS: 0, gridLat: 0, slip: 0,
    // v7 afterburner
    abT: 0, abPieces: AB_PIECES, abKey: null, abUses: 0 };
}

// Sideways centre of the road the car is on (0 on v6 fork segments and single roads; legacy lane blend only when lane > 0).
export function laneCenter(car, lane) { return (lane > 1e-3 && car.laneLocked) ? car.laneSide * LANE * lane : 0; }
// Allowed sideways range [lo, hi] for the car centre at a sample.
export function latBounds(car, lane = 0) {
  const c = laneCenter(car, lane), half = Math.max(0.1, TRACK_W / 2 - CAR_HALF_W - EDGE);
  return [c - half, c + half];
}
const clamp = (x, a, b) => Math.min(b, Math.max(a, x));

// Place the car on the road from its (seg, s, lat).
export function placeOnRoad(car, S) {
  const seg = segPath(S, car.seg);
  const q = sampleAt(seg, car.s);
  car.laneOff = car.lat;
  car.pos.copy(q.p).addScaledVector(q.sd, car.lat); car.T.copy(q.t); car.U.copy(q.u);
  car.kUp = seg.kUp[q.i] || 0;
  car.inLoop = !!seg.loop[q.i];
  return q;
}

export function resetCar(car, S, s = 0, v = 0, lat = 0, segName = 'trunk') {
  car.mode = 'track'; car.seg = S.isFork ? segName : 'trunk';
  car.s = s; car.v = v; car.air = 0; car.crashT = 0; car.events.length = 0; car.offEnd = false; car.finished = false;
  car.finishTime = null; car.finishPlace = 0; car.bumpCd = 0;
  car.abT = 0; car.abKey = null; // v7: respawn keeps the recharge progress, ends any burn
  const seg = segPath(S, car.seg);
  car.s = wrapS(seg, s);
  const q = sampleAt(seg, car.s);
  if (S.isFork) {
    car.laneLocked = (car.seg === 'left' || car.seg === 'right');
    if (car.laneLocked) car.laneSide = car.seg === 'left' ? -1 : 1;
  } else {
    car.laneLocked = q.lane > 1e-3;
    if (car.laneLocked) car.laneSide = car.wantLane;
  }
  const [lo, hi] = latBounds(car, q.lane);
  car.lat = clamp(laneCenter(car, q.lane) + lat, lo, hi); car.latV = 0; car.rel = car.lat - laneCenter(car, q.lane);
  placeOnRoad(car, S);
  car.vel.copy(q.t).multiplyScalar(v); car.lastPiece = seg.piece[q.i];
}

const gvec = new THREE.Vector3(0, -G_TRACK, 0);

// Sideways steering: steer in [-1, 1] (negative = left). Smooth acceleration + damping.
function stepLateral(car, seg, steer) {
  const q = sampleAt(seg, car.s);
  const c1 = laneCenter(car, q.lane);
  car.lat = c1 + car.rel;
  const target = clamp(steer || 0, -1, 1) * LAT_MAX;
  if (steer) car.latV += (target - car.latV) * Math.min(1, LAT_ACC * DT / LAT_MAX * 1.6);
  else car.latV -= car.latV * Math.min(1, LAT_DAMP * DT);
  car.lat += car.latV * DT;
  const [lo, hi] = latBounds(car, q.lane);
  if (car.lat < lo) { car.lat = lo; if (car.latV < 0) car.latV = 0; }
  if (car.lat > hi) { car.lat = hi; if (car.latV > 0) car.latV = 0; }
  car.rel = car.lat - c1;
}

// input: {gas:0..1, brake:0..1, steer:-1..1}
export function stepCar(car, S, input) {
  if (car.mode === 'track') {
    let seg = segPath(S, car.seg);
    const q = sampleAt(seg, car.s), i = q.i;
    if (seg.gap[i]) { // ran onto an open gap: fly!
      car.mode = 'air'; car.vel.copy(q.t).multiplyScalar(car.v); car.air = 0; car.fromIdx = i; car.airLat = car.lat;
      car.events.push('launch'); return;
    }
    const pace = car.pace || 1;
    // v5 slipstream: a car tucked in behind another gets a small accel + top-speed bonus
    const slip = 1 + SLIP_BONUS * (car.slip || 0);
    // v5 fair speed: an AI car's motor top speed never exceeds the player's
    const topPace = car.ai ? Math.min(1, pace) : pace;
    let a = -G_TRACK * q.t.y - ROLL * car.v - DRAG * car.v * Math.abs(car.v);
    if (car.finished) { input = { gas: 0, brake: car.v > 0.5 ? 1 : 0, steer: 0 }; }
    // v7 afterburner: while burning, the motor's top speed rises by 30% (slipstream still adds its own bonus on top)
    const ab = !car.ai && car.abT > 0 && !car.finished;
    if (car.abT > 0) car.abT = Math.max(0, car.abT - DT);
    const abTop = ab ? AB_TOP : 1;
    if (input.gas && car.v < VMAX_MOTOR * topPace * slip * abTop) a += MOTOR * pace * slip * input.gas * Math.max(0, 1 - 1.3 * Math.abs(q.t.y)) * (q.u.y > 0.3 ? 1 : 0);
    // strong kick while below the afterburner top speed (never slows a car that is already faster, e.g. off a booster pad)
    if (ab && car.v < VMAX_MOTOR * slip * AB_TOP) a += AB_KICK * (0.55 + 0.45 * Math.max(0, 1 - Math.max(0, car.v) / (VMAX_MOTOR * slip * AB_TOP)));
    if (input.brake) a -= Math.sign(car.v || 1) * BRAKE * input.brake;
    if (seg.boost[i] && car.v < VMAX_BOOST) { a += BOOST; if (!car._boosting) car.events.push('boost'); car._boosting = true; }
    else car._boosting = false;
    const vBefore = car.v;
    car.v += a * DT;
    // v7: the afterburner kick never pushes past its own top speed (a faster car keeps its speed and coasts down)
    if (ab) { const cap = VMAX_MOTOR * slip * AB_TOP; if (vBefore <= cap && car.v > cap) car.v = cap; }
    const lf = car.lat ? Math.min(2, Math.max(0.45, 1 - seg.kSide[i] * car.lat)) : 1;
    car.s += car.v * DT / lf;

    let wrapped = false;
    if (!S.isFork) {
      if (S.closed) {
        if (car.s >= S.total) { car.s -= S.total; car.lap++; wrapped = true; car.events.push('lap'); }
        else if (car.s < 0) { car.s += S.total; car.lap--; }
      } else if (car.s < 0) { car.s = 0; car.v = Math.max(0, car.v); }
      const q2 = sampleAt(S, car.s);
      const pi = S.piece[q2.i];
      if (pi !== car.lastPiece) { if (S.types[car.lastPiece] === 'loop' && (pi > car.lastPiece || wrapped)) car.events.push('loopDone'); car.lastPiece = pi; }
      stepLateral(car, S, input.steer);
      const N = S.kUp[q2.i] * car.v * car.v + G_TRACK * q2.u.y + (S.loop[q2.i] ? 0 : GRIP);
      placeOnRoad(car, S);
      if (S.closed) {
        if (S.laps && !car.finished && car.lap >= S.laps) { car.finished = true; car.events.push('finish'); }
        if (N < 0 && S.loop[q2.i]) { crash(car, 'Too slow for the loop!'); car.vel.copy(q2.t).multiplyScalar(car.v); return; }
        car.grip = N; return;
      }
      const hasFinish = S.types[S.types.length - 1] === 'finish';
      if (hasFinish && !car.finished && car.s >= S.total - 2) { car.finished = true; car.events.push('finish'); }
      if (car.s >= S.total - 1e-3) {
        if (hasFinish) { car.s = S.total; car.v = 0; car.mode = 'done'; return; }
        car.mode = 'air'; car.offEnd = true; car.vel.copy(q2.t).multiplyScalar(car.v); car.air = 0; car.fromIdx = q2.i; return;
      }
      if (N < 0 && S.loop[q2.i]) { crash(car, 'Too slow for the loop!'); car.vel.copy(q2.t).multiplyScalar(car.v); return; }
      car.grip = N;
      return;
    }

    // ---------- v6 Forked track segment transitions ----------
    if (car.s < 0) { car.s = 0; car.v = Math.max(0, car.v); }
    let switchedSeg = false;

    if (car.seg === 'trunk' && car.s >= seg.total) {
      const over = car.s - seg.total;
      // Player active steering overrides wantLane right at the split entrance
      let pick = car.wantLane < 0 ? 'left' : 'right';
      if (!car.ai && input.steer < -0.1) pick = 'left';
      else if (!car.ai && input.steer > 0.1) pick = 'right';
      car.seg = pick; car.s = over; car.laneLocked = true; car.laneSide = pick === 'left' ? -1 : 1;
      car.lastPiece = 0; car.events.push('split');
      seg = segPath(S, car.seg); switchedSeg = true;
    } else if ((car.seg === 'left' || car.seg === 'right')) {
      if (seg.hasFinish && !car.finished && car.s >= seg.total - 2) { car.finished = true; car.events.push('finish'); }
      if (car.s >= seg.total - 1e-3) {
        if (S.merged) {
          const over = Math.max(0, car.s - seg.total);
          car.laneLocked = false; car.events.push('merge');
          if (S.after) {
            car.seg = 'after'; car.s = over; car.lastPiece = 0;
            seg = S.after; switchedSeg = true;
          } else if (S.closed) {
            car.seg = 'trunk'; car.s = over; car.lap++; car.lastPiece = 0; wrapped = true; car.events.push('lap');
            seg = S.trunk; switchedSeg = true;
            if (S.laps && !car.finished && car.lap >= S.laps) { car.finished = true; car.events.push('finish'); }
          } else {
            const qe = sampleAt(seg, seg.total);
            car.mode = 'air'; car.offEnd = true; car.vel.copy(qe.t).multiplyScalar(car.v); car.air = 0; car.fromIdx = qe.i; return;
          }
        } else if (seg.hasFinish) {
          car.s = seg.total; car.v = 0; car.mode = 'done'; placeOnRoad(car, S); return;
        } else {
          const qe = sampleAt(seg, seg.total);
          car.mode = 'air'; car.offEnd = true; car.vel.copy(qe.t).multiplyScalar(car.v); car.air = 0; car.fromIdx = qe.i; return;
        }
      }
    } else if (car.seg === 'after') {
      if (seg.hasFinish && !car.finished && car.s >= seg.total - 2) { car.finished = true; car.events.push('finish'); }
      if (car.s >= seg.total - 1e-3) {
        if (S.closed) {
          car.seg = 'trunk'; car.s = Math.max(0, car.s - seg.total); car.lap++; car.lastPiece = 0; wrapped = true; car.events.push('lap');
          seg = S.trunk; switchedSeg = true;
          if (S.laps && !car.finished && car.lap >= S.laps) { car.finished = true; car.events.push('finish'); }
        } else if (seg.hasFinish) {
          car.s = seg.total; car.v = 0; car.mode = 'done'; placeOnRoad(car, S); return;
        } else {
          const qe = sampleAt(seg, seg.total);
          car.mode = 'air'; car.offEnd = true; car.vel.copy(qe.t).multiplyScalar(car.v); car.air = 0; car.fromIdx = qe.i; return;
        }
      }
    }

    const q2 = sampleAt(seg, car.s);
    const pi = seg.piece[q2.i];
    if (!switchedSeg && pi !== car.lastPiece) {
      if (seg.types[car.lastPiece] === 'loop' && pi > car.lastPiece) car.events.push('loopDone');
      car.lastPiece = pi;
    }
    stepLateral(car, seg, input.steer);
    const N = seg.kUp[q2.i] * car.v * car.v + G_TRACK * q2.u.y + (seg.loop[q2.i] ? 0 : GRIP);
    placeOnRoad(car, S);
    if (N < 0 && seg.loop[q2.i]) { crash(car, 'Too slow for the loop!'); car.vel.copy(q2.t).multiplyScalar(car.v); return; }
    car.grip = N;
  } else if (car.mode === 'air') {
    car.air += DT;
    car.vel.addScaledVector(gvec, DT);          // semi-implicit Euler
    car.pos.addScaledVector(car.vel, DT);
    // look for track to land on, ahead of where we left (on same segment, or S.after if jumping into a merge)
    if (car.air > 0.04 && !car.offEnd) {
      const seg = segPath(S, car.seg);
      const candidates = [{ seg, name: car.seg, i0: seg.closed ? car.fromIdx - 10 : Math.max(0, car.fromIdx - 10), i1: seg.closed ? car.fromIdx + 900 : Math.min(seg.n - 1, car.fromIdx + 900) }];
      if (S.isFork && (car.seg === 'left' || car.seg === 'right') && S.merged && S.after && car.fromIdx > seg.n - 250) {
        candidates.push({ seg: S.after, name: 'after', i0: 0, i1: Math.min(S.after.n - 1, 400) });
      }
      let best = -1, bd = 1e9, bestCand = null;
      for (const cand of candidates) {
        const cs = cand.seg;
        for (let ii = cand.i0; ii <= cand.i1; ii += 2) {
          const i = cs.closed ? cs.wrap(ii) : ii;
          if (cs.gap[i]) continue;
          const d = cs.pos[i].distanceToSquared(car.pos);
          if (d < bd) { bd = d; best = i; bestCand = cand; }
        }
      }
      if (best >= 0 && bd < 9 && bestCand) {
        const cs = bestCand.seg;
        const rel = car.pos.clone().sub(cs.pos[best]);
        const h = rel.dot(cs.up[best]), lat = Math.abs(rel.dot(cs.side[best]));
        const wide = TRACK_W * 0.75 + LANE * (cs.lane ? cs.lane[best] : 0);
        if (h <= 0.02 && h > -1.2 && lat < wide && car.vel.dot(cs.tan[best]) > -2) {
          if (cs.closed && best < car.fromIdx - 10) { car.lap++; car.events.push('lap'); }
          if (bestCand.name !== car.seg) {
            car.seg = bestCand.name;
            if (car.seg === 'after') { car.laneLocked = false; car.events.push('merge'); }
          }
          car.mode = 'track'; car.s = best * cs.ds; car.v = Math.max(0, car.vel.dot(cs.tan[best]));
          car.lastPiece = cs.piece[best];
          const [lo, hi] = latBounds(car, cs.lane ? cs.lane[best] : 0);
          car.lat = clamp(car.airLat ?? 0, lo, hi); car.rel = car.lat - laneCenter(car, cs.lane ? cs.lane[best] : 0); car.latV = 0;
          placeOnRoad(car, S);
          car.events.push(car.air > 0.35 ? 'landed' : 'reattach');
          return;
        }
      }
    }
    if (car.pos.y < 0.05) crash(car, 'Wipe out!');
    else if (car.air > 4) crash(car, 'Lost in the air!');
  } else if (car.mode === 'crash') {
    car.crashT += DT;
    car.vel.addScaledVector(gvec, DT);
    car.pos.addScaledVector(car.vel, DT);
    if (car.pos.y < 0.1) { car.pos.y = 0.1; car.vel.multiplyScalar(0.5); car.vel.y = Math.abs(car.vel.y) * 0.3; }
  }
}

function crash(car, msg) { car.mode = 'crash'; car.crashT = 0; car.crashMsg = msg; car.events.push('crash'); }

// v5 slipstream: strength 0..1 for each car that sits close behind another car on the same route.
export const SLIP_BONUS = 0.05;   // +5% accel and motor top speed at full slipstream
export const SLIP_NEAR = 1.6;     // centre-to-centre gap where the draft starts (cars are 1.9 long)
export const SLIP_FAR = 5.2;      // gap where the draft fades out
export const SLIP_LAT = 1.0;      // max sideways offset (about one car width)
export function updateSlipstream(cars, S) {
  for (const car of cars) {
    let best = 0;
    if (car.mode === 'track' && !car.finished) {
      const seg = segPath(S, car.seg);
      for (const o of cars) {
        if (o === car || o.mode !== 'track') continue;
        if (S.isFork && o.seg !== car.seg) continue; // v6: slipstream only on the same route
        if (Math.abs(o.pos.y - car.pos.y) > 1.0) continue;
        const d = trackGap(seg, car.s, o.s);          // >0: o is ahead of car
        if (d < SLIP_NEAR || d > SLIP_FAR) continue;
        const dl = Math.abs(o.lat - car.lat);
        if (dl > SLIP_LAT) continue;
        const along = Math.min(1, (d - SLIP_NEAR) / 0.5, (SLIP_FAR - d) / 1.2);
        const side = 1 - Math.max(0, dl - 0.6) / (SLIP_LAT - 0.6);
        best = Math.max(best, Math.max(0, along) * Math.max(0, side));
      }
    }
    car.slip = best;
  }
}

// Signed distance from a to b along a path segment (wrapped on closed circuits).
export function trackGap(S, a, b) {
  let d = b - a;
  if (S.closed) { d = ((d % S.total) + S.total) % S.total; if (d > S.total / 2) d -= S.total; }
  return d;
}

// Car-to-car bumps: gentle separation sideways / along the track plus a mild speed nudge.
const BUMP_W = CAR_HALF_W * 2 + 0.04, BUMP_L = CAR_LEN;
export function resolveBumps(cars, S) {
  const hits = [];
  for (let i = 0; i < cars.length; i++) {
    const a = cars[i]; if (a.bumpCd > 0) a.bumpCd -= DT;
    if (a.mode !== 'track' && a.mode !== 'done') continue;
    for (let j = i + 1; j < cars.length; j++) {
      const b = cars[j];
      if (b.mode !== 'track' && b.mode !== 'done') continue;
      if (a.finished || b.finished) continue;
      if (S.isFork && a.seg !== b.seg) continue; // v6: cars on different fork routes never collide
      if (Math.abs(a.pos.y - b.pos.y) > 1.0) continue;
      const seg = segPath(S, a.seg);
      const ds = trackGap(seg, a.s, b.s);          // >0: b ahead of a
      const dl = b.lat - a.lat;
      const ol = BUMP_L - Math.abs(ds), ow = BUMP_W - Math.abs(dl);
      if (ol <= 0 || ow <= 0) continue;
      hits.push([i, j]);
      if (ow < ol || Math.abs(ds) < 0.6) {
        const sg = dl >= 0 ? 1 : -1;
        const sep = Math.min(ow, 0.12);
        const ma = shiftLat(a, seg, -sg * sep / 2), mb = shiftLat(b, seg, sg * sep / 2);
        if (ma < sep / 2 - 1e-6) shiftLat(b, seg, sg * (sep / 2 - ma));
        if (mb < sep / 2 - 1e-6) shiftLat(a, seg, -sg * (sep / 2 - mb));
        if (a.latV * sg > 0) a.latV = 0;
        if (b.latV * sg < 0) b.latV = 0;
      } else {
        const rear = ds >= 0 ? a : b, front = ds >= 0 ? b : a;
        const push = Math.min(ol, 0.12) * 0.5;
        rear.s -= push; front.s += push;
        if (rear.v > front.v) {
          const dv = (rear.v - front.v) * 0.35;
          rear.v -= dv; front.v += dv * 0.6;
        }
        if (Math.abs(rear.lat - front.lat) < 0.3) shiftLat(rear, seg, (rear.idx % 2 ? 1 : -1) * 0.01);
      }
      for (const c of [a, b]) { if (seg.closed) c.s = wrapS(seg, c.s); else c.s = Math.max(0, Math.min(seg.total, c.s)); c.rel = c.lat - laneCenter(c, sampleAt(seg, c.s).lane); placeOnRoad(c, S); }
    }
  }
  return hits;
}
function shiftLat(car, seg, d) {
  const q = sampleAt(seg, car.s), [lo, hi] = latBounds(car, q.lane);
  const before = car.lat;
  car.lat = clamp(car.lat + d, lo, hi);
  return Math.abs(car.lat - before);
}

// ---------- Orbit gravity (space level) ----------
export function gravAcc(bodies, x, y) {
  let ax = 0, ay = 0;
  for (const b of bodies) {
    const dx = b.x - x, dy = b.y - y, r2 = dx * dx + dy * dy, r = Math.sqrt(r2);
    const a = b.GM / r2;
    ax += a * dx / r; ay += a * dy / r;
  }
  return [ax, ay];
}
export function stepOrbit(bodies, st, dt = DT) {
  const [ax, ay] = gravAcc(bodies, st.x, st.y);
  st.vx += ax * dt; st.vy += ay * dt;
  st.x += st.vx * dt; st.y += st.vy * dt;
}
export function hitBody(bodies, st, pad = 0.25) {
  for (let k = 0; k < bodies.length; k++) {
    const b = bodies[k];
    if (Math.hypot(st.x - b.x, st.y - b.y) <= b.r + pad) return k;
  }
  return -1;
}
export function predict(bodies, st0, steps) {
  const st = { ...st0 }, pts = [];
  for (let k = 0; k < steps; k++) {
    stepOrbit(bodies, st);
    if (k % 6 === 0) pts.push([st.x, st.y]);
    if (hitBody(bodies, st) >= 0) { pts.push([st.x, st.y]); break; }
    if (Math.hypot(st.x, st.y) > 120) break;
  }
  return pts;
}

// v7 afterburner recharge: count track pieces the player has actually driven through along its own route.
// Only forward moves count; respawns backwards just resync the reference.
export function trackAfterburnerPieces(car, S) {
  if (car.ai) return 0;
  const seg = segPath(S, car.seg);
  const key = { seg: car.seg, piece: car.lastPiece, lap: car.lap };
  const prev = car.abKey;
  car.abKey = key;
  if (!prev || car.finished) return 0;
  let gained = 0;
  if (prev.seg !== key.seg) {
    if (key.seg === 'left' || key.seg === 'right') {
      // trunk -> branch: branch piece 0 is the second half of the Split piece already counted, route pieces start at 1
      gained = Math.max(0, key.piece);
    } else {
      // branch -> merge/after, or branch -> trunk on a closed fork circuit: a new piece is entered
      gained = 1 + Math.max(0, key.piece);
    }
  } else if (key.lap > prev.lap) {
    gained = Math.max(1, (seg.types.length - prev.piece) + key.piece);
  } else if (key.piece > prev.piece) {
    gained = key.piece - prev.piece;
  }
  if (gained > 0 && car.abPieces < AB_PIECES) car.abPieces = Math.min(AB_PIECES, car.abPieces + gained);
  return gained;
}

// Try to fire the afterburner. Returns true if it fired.
export function fireAfterburner(car) {
  if (car.ai || car.finished || car.abT > 0 || car.abPieces < AB_PIECES) return false;
  if (car.mode !== 'track' && car.mode !== 'air') return false;
  car.abT = AB_TIME; car.abPieces = 0; car.abUses++;
  return true;
}
