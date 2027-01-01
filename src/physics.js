// Fixed-timestep physics: cars on a track (along the path + free lateral steering + free flight),
// car-to-car bumping, and orbit gravity.
import * as THREE from 'three';
import { sampleAt, wrapS, TRACK_W, LANE } from './track.js';

export const DT = 1 / 120;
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
  return { mode: 'track', s: 0, v: 0, pos: new THREE.Vector3(), vel: new THREE.Vector3(),
    T: new THREE.Vector3(0, 0, -1), U: new THREE.Vector3(0, 1, 0), air: 0, fromIdx: 0, crashT: 0,
    lastPiece: 0, events: [], lap: 0, laneSide: 1, wantLane: 1, laneLocked: false, laneOff: 0,
    // v4
    lat: 0, latV: 0, rel: 0, pace: 1, idx: 0, ai: false, finished: false, finishTime: null, finishPlace: 0,
    airLat: 0, bumpCd: 0, gridS: 0, gridLat: 0, slip: 0 };
}

// Sideways centre of the road the car is on, measured from the centreline (0 on single track).
export function laneCenter(car, lane) { return car.laneLocked ? car.laneSide * LANE * lane : 0; }
// Allowed sideways range [lo, hi] for the car centre at a sample with twin-lane blend `lane`.
export function latBounds(car, lane) {
  const c = laneCenter(car, lane), half = Math.max(0.1, TRACK_W / 2 - CAR_HALF_W - EDGE);
  return [c - half, c + half];
}
const clamp = (x, a, b) => Math.min(b, Math.max(a, x));

// Place the car on the road from its (s, lat).
export function placeOnRoad(car, S) {
  const q = sampleAt(S, car.s);
  car.laneOff = car.lat;
  car.pos.copy(q.p).addScaledVector(q.sd, car.lat); car.T.copy(q.t); car.U.copy(q.u);
  return q;
}

export function resetCar(car, S, s = 0, v = 0, lat = 0) {
  car.mode = 'track'; car.s = s; car.v = v; car.air = 0; car.crashT = 0; car.events.length = 0; car.offEnd = false; car.finished = false;
  car.finishTime = null; car.finishPlace = 0; car.bumpCd = 0;
  const q = sampleAt(S, s); car.s = wrapS(S, s);
  car.laneLocked = q.lane > 1e-3; if (car.laneLocked) car.laneSide = car.wantLane;
  const [lo, hi] = latBounds(car, q.lane);
  car.lat = clamp(laneCenter(car, q.lane) + lat, lo, hi); car.latV = 0; car.rel = car.lat - laneCenter(car, q.lane);
  placeOnRoad(car, S);
  car.vel.copy(q.t).multiplyScalar(v); car.lastPiece = S.piece[q.i];
}

const gvec = new THREE.Vector3(0, -G_TRACK, 0);

// Sideways steering: steer in [-1, 1] (negative = left). Smooth acceleration + damping.
function stepLateral(car, S, steer, laneBefore, centerBefore) {
  const q = sampleAt(S, car.s);
  // follow the lane centre as the twin lanes part / join, keeping the offset within the lane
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
    const q = sampleAt(S, car.s), i = q.i;
    if (S.gap[i]) { // ran onto an open gap: fly!
      car.mode = 'air'; car.vel.copy(q.t).multiplyScalar(car.v); car.air = 0; car.fromIdx = i; car.airLat = car.lat;
      car.events.push('launch'); return;
    }
    const pace = car.pace || 1;
    // v5 slipstream: a car tucked in behind another gets a small accel + top-speed bonus
    const slip = 1 + SLIP_BONUS * (car.slip || 0);
    // v5 fair speed: an AI car's motor top speed never exceeds the player's
    const topPace = car.ai ? Math.min(1, pace) : pace;
    let a = -G_TRACK * q.t.y - ROLL * car.v - DRAG * car.v * Math.abs(car.v);
    if (car.finished) { input = { gas: 0, brake: car.v > 0.5 ? 1 : 0 }; }
    if (input.gas && car.v < VMAX_MOTOR * topPace * slip) a += MOTOR * pace * slip * input.gas * Math.max(0, 1 - 1.3 * Math.abs(q.t.y)) * (q.u.y > 0.3 ? 1 : 0); // toy motor slips on steep / upside-down track
    if (input.brake) a -= Math.sign(car.v || 1) * BRAKE * input.brake;
    if (S.boost[i] && car.v < VMAX_BOOST) { a += BOOST; if (!car._boosting) car.events.push('boost'); car._boosting = true; }
    else car._boosting = false;
    car.v += a * DT;
    // Sideways offset changes the path length on curves (inside shorter, outside longer), also on twin lanes.
    const lf = car.lat ? Math.min(2, Math.max(0.45, 1 - S.kSide[i] * car.lat)) : 1;
    car.s += car.v * DT / lf;
    let wrapped = false;
    if (S.closed) {
      if (car.s >= S.total) { car.s -= S.total; car.lap++; wrapped = true; car.events.push('lap'); }
      else if (car.s < 0) { car.s += S.total; car.lap--; }
    } else if (car.s < 0) { car.s = 0; car.v = Math.max(0, car.v); }
    const q2 = sampleAt(S, car.s);
    const pi = S.piece[q2.i];
    if (pi !== car.lastPiece) { if (S.types[car.lastPiece] === 'loop' && (pi > car.lastPiece || wrapped)) car.events.push('loopDone'); car.lastPiece = pi; }
    // twin lanes: lock the chosen lane when the Split starts, release it after the Merge.
    // The offset within the lane is kept, so a car steering left naturally ends up on the left lane.
    const wasLocked = car.laneLocked, cBefore = laneCenter(car, q2.lane);
    if (!car.laneLocked && q2.lane > 1e-3) { car.laneLocked = true; car.laneSide = car.wantLane; car.events.push('split'); }
    else if (car.laneLocked && q2.lane <= 1e-3) { car.laneLocked = false; car.events.push('merge'); }
    if (wasLocked !== car.laneLocked) car.rel = car.lat - cBefore; // same spot on the road, new lane frame
    stepLateral(car, S, input.steer, wasLocked, cBefore);
    // normal force per unit mass: N = k*v^2 + g*(y . up)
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
    // Toy track holds the car on normal pieces; only loops can drop you (N < 0) and gaps launch you.
    if (N < 0 && S.loop[q2.i]) { crash(car, 'Too slow for the loop!'); car.vel.copy(q2.t).multiplyScalar(car.v); return; }
    car.grip = N;
  } else if (car.mode === 'air') {
    car.air += DT;
    car.vel.addScaledVector(gvec, DT);          // semi-implicit Euler
    car.pos.addScaledVector(car.vel, DT);
    // look for track to land on, ahead of where we left
    if (car.air > 0.04 && !car.offEnd) {
      const i0 = S.closed ? car.fromIdx - 10 : Math.max(0, car.fromIdx - 10);
      const i1 = S.closed ? car.fromIdx + 900 : Math.min(S.n - 1, car.fromIdx + 900);
      let best = -1, bd = 1e9;
      for (let ii = i0; ii <= i1; ii += 2) {
        const i = S.closed ? S.wrap(ii) : ii;
        if (S.gap[i]) continue;
        const d = S.pos[i].distanceToSquared(car.pos);
        if (d < bd) { bd = d; best = i; }
      }
      if (best >= 0 && bd < 9) {
        const rel = car.pos.clone().sub(S.pos[best]);
        const h = rel.dot(S.up[best]), lat = Math.abs(rel.dot(S.side[best]));
        const wide = TRACK_W * 0.75 + LANE * S.lane[best];
        if (h <= 0.02 && h > -1.2 && lat < wide && car.vel.dot(S.tan[best]) > -2) {
          if (S.closed && best < car.fromIdx - 10) { car.lap++; car.events.push('lap'); }
          car.mode = 'track'; car.s = best * S.ds; car.v = Math.max(0, car.vel.dot(S.tan[best]));
          car.lastPiece = S.piece[best];
          // keep the sideways line the car flew with, clamped onto the road it lands on
          if (S.lane[best] > 1e-3 && !car.laneLocked) { car.laneLocked = true; car.laneSide = car.wantLane; }
          const [lo, hi] = latBounds(car, S.lane[best]);
          car.lat = clamp(car.airLat ?? 0, lo, hi); car.rel = car.lat - laneCenter(car, S.lane[best]); car.latV = 0;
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

// v5 slipstream: strength 0..1 for each car that sits close behind another car, roughly in line with it.
export const SLIP_BONUS = 0.05;   // +5% accel and motor top speed at full slipstream
export const SLIP_NEAR = 1.6;     // centre-to-centre gap where the draft starts (cars are 1.9 long)
export const SLIP_FAR = 5.2;      // gap where the draft fades out
export const SLIP_LAT = 1.0;      // max sideways offset (about one car width)
export function updateSlipstream(cars, S) {
  for (const car of cars) {
    let best = 0;
    if (car.mode === 'track' && !car.finished) {
      for (const o of cars) {
        if (o === car || o.mode !== 'track') continue;
        if (Math.abs(o.pos.y - car.pos.y) > 1.0) continue;
        const d = trackGap(S, car.s, o.s);           // >0: o is ahead of car
        if (d < SLIP_NEAR || d > SLIP_FAR) continue;
        const dl = Math.abs(o.lat - car.lat);
        if (dl > SLIP_LAT) continue;
        // full strength in the middle of the window, fading at both ends and toward the side
        const along = Math.min(1, (d - SLIP_NEAR) / 0.5, (SLIP_FAR - d) / 1.2);
        const side = 1 - Math.max(0, dl - 0.6) / (SLIP_LAT - 0.6);
        best = Math.max(best, Math.max(0, along) * Math.max(0, side));
      }
    }
    car.slip = best;
  }
}

// Signed distance from a to b along the track (wrapped on circuits).
export function trackGap(S, a, b) {
  let d = b - a;
  if (S.closed) { d = ((d % S.total) + S.total) % S.total; if (d > S.total / 2) d -= S.total; }
  return d;
}

// Car-to-car bumps: gentle separation sideways / along the track plus a mild speed nudge.
// Returns the list of [i, j] pairs that bumped this step (for sound / effects).
const BUMP_W = CAR_HALF_W * 2 + 0.04, BUMP_L = CAR_LEN;
export function resolveBumps(cars, S) {
  const hits = [];
  for (let i = 0; i < cars.length; i++) {
    const a = cars[i]; if (a.bumpCd > 0) a.bumpCd -= DT;
    if (a.mode !== 'track' && a.mode !== 'done') continue;
    for (let j = i + 1; j < cars.length; j++) {
      const b = cars[j];
      if (b.mode !== 'track' && b.mode !== 'done') continue;
      if (a.finished || b.finished) continue; // cars that already finished don't block the ones still racing
      // cars on different decks (overpass) never touch
      if (Math.abs(a.pos.y - b.pos.y) > 1.0) continue;
      const ds = trackGap(S, a.s, b.s);          // >0: b ahead of a
      const dl = b.lat - a.lat;
      const ol = BUMP_L - Math.abs(ds), ow = BUMP_W - Math.abs(dl);
      if (ol <= 0 || ow <= 0) continue;
      hits.push([i, j]);
      if (ow < ol || Math.abs(ds) < 0.6) {
        // side-by-side rub: push apart sideways
        // separate by the overlap; a car pinned against the rail passes its share to the other car,
        // and sideways speed into the contact is cancelled so steering never fights the bump
        const sg = dl >= 0 ? 1 : -1; // b is on the +sg side of a
        const sep = Math.min(ow, 0.12);
        const ma = shiftLat(a, S, -sg * sep / 2), mb = shiftLat(b, S, sg * sep / 2);
        if (ma < sep / 2 - 1e-6) shiftLat(b, S, sg * (sep / 2 - ma));
        if (mb < sep / 2 - 1e-6) shiftLat(a, S, -sg * (sep / 2 - mb));
        if (a.latV * sg > 0) a.latV = 0;
        if (b.latV * sg < 0) b.latV = 0;
      } else {
        // nose-to-tail: separate along the track, rear car loses a little speed, front gains a little
        const rear = ds >= 0 ? a : b, front = ds >= 0 ? b : a;
        const push = Math.min(ol, 0.12) * 0.5;
        rear.s -= push; front.s += push;
        if (rear.v > front.v) {
          const dv = (rear.v - front.v) * 0.35;
          rear.v -= dv; front.v += dv * 0.6;
        }
        // mild deflection: the rear car slides a little to the side it is already offset to
        if (Math.abs(rear.lat - front.lat) < 0.3) shiftLat(rear, S, (rear.idx % 2 ? 1 : -1) * 0.01);
      }
      for (const c of [a, b]) { if (S.closed) c.s = wrapS(S, c.s); else c.s = Math.max(0, c.s); c.rel = c.lat - laneCenter(c, sampleAt(S, c.s).lane); placeOnRoad(c, S); }
    }
  }
  return hits;
}
// moves the car sideways by up to d, clamped to the road; returns the distance actually moved
function shiftLat(car, S, d) {
  const q = sampleAt(S, car.s), [lo, hi] = latBounds(car, q.lane);
  const before = car.lat;
  car.lat = clamp(car.lat + d, lo, hi);
  return Math.abs(car.lat - before);
}

// ---------- Orbit gravity (space level) ----------
// bodies: [{x,y,GM,r}] ; state {x,y,vx,vy}
export function gravAcc(bodies, x, y) {
  let ax = 0, ay = 0;
  for (const b of bodies) {
    const dx = b.x - x, dy = b.y - y, r2 = dx * dx + dy * dy, r = Math.sqrt(r2);
    const a = b.GM / r2;           // a = G*M / r^2
    ax += a * dx / r; ay += a * dy / r;
  }
  return [ax, ay];
}
export function stepOrbit(bodies, st, dt = DT) {
  const [ax, ay] = gravAcc(bodies, st.x, st.y);
  st.vx += ax * dt; st.vy += ay * dt;   // semi-implicit (symplectic) Euler
  st.x += st.vx * dt; st.y += st.vy * dt;
}
// returns the body index hit, or -1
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
