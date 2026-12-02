// Fixed-timestep physics: car on a track (1D along the path + free flight) and orbit gravity.
import * as THREE from 'three';
import { sampleAt, wrapS, TRACK_W, LANE } from './track.js';

export const DT = 1 / 120;
export const G_TRACK = 16;          // toy-scale gravity on tracks
const MOTOR = 10, VMAX_MOTOR = 12.5, BRAKE = 22, ROLL = 0.2, DRAG = 0.003;
const BOOST = 45, VMAX_BOOST = 26, GRIP = 6; // GRIP: little bit of toy "magnet" downforce on normal pieces

export function makeCar() {
  return { mode: 'track', s: 0, v: 0, pos: new THREE.Vector3(), vel: new THREE.Vector3(),
    T: new THREE.Vector3(0, 0, -1), U: new THREE.Vector3(0, 1, 0), air: 0, fromIdx: 0, crashT: 0,
    lastPiece: 0, events: [], lap: 0, laneSide: 1, wantLane: 1, laneLocked: false, laneOff: 0 };
}

// Sideways offset of the car's lane at sample q (0 on single track).
function laneOffset(car, q) { return car.laneLocked ? car.laneSide * LANE * q.lane : 0; }

export function resetCar(car, S, s = 0, v = 0) {
  car.mode = 'track'; car.s = s; car.v = v; car.air = 0; car.crashT = 0; car.events.length = 0; car.offEnd = false; car.finished = false;
  const q = sampleAt(S, s); car.s = wrapS(S, s);
  car.laneLocked = q.lane > 1e-3; if (car.laneLocked) car.laneSide = car.wantLane;
  car.laneOff = laneOffset(car, q);
  car.pos.copy(q.p).addScaledVector(q.sd, car.laneOff); car.T.copy(q.t); car.U.copy(q.u);
  car.vel.copy(q.t).multiplyScalar(v); car.lastPiece = S.piece[q.i];
}

const gvec = new THREE.Vector3(0, -G_TRACK, 0);

// input: {gas:0..1, brake:0..1}
export function stepCar(car, S, input) {
  if (car.mode === 'track') {
    const q = sampleAt(S, car.s), i = q.i;
    if (S.gap[i]) { // ran onto an open gap: fly!
      car.mode = 'air'; car.vel.copy(q.t).multiplyScalar(car.v); car.air = 0; car.fromIdx = i;
      car.events.push('launch'); return;
    }
    let a = -G_TRACK * q.t.y - ROLL * car.v - DRAG * car.v * Math.abs(car.v);
    if (car.finished) { input = { gas: 0, brake: car.v > 0.5 ? 1 : 0 }; }
    if (input.gas && car.v < VMAX_MOTOR) a += MOTOR * input.gas * Math.max(0, 1 - 1.3 * Math.abs(q.t.y)) * (q.u.y > 0.3 ? 1 : 0); // toy motor slips on steep / upside-down track
    if (input.brake) a -= Math.sign(car.v || 1) * BRAKE * input.brake;
    if (S.boost[i] && car.v < VMAX_BOOST) { a += BOOST; if (!car._boosting) car.events.push('boost'); car._boosting = true; }
    else car._boosting = false;
    car.v += a * DT;
    // On a twin lane the car's own lane is shorter (inside of a curve) or longer (outside):
    // progress along the centreline = v / (1 - kSide * offset).
    const lf = car.laneOff ? Math.min(2, Math.max(0.45, 1 - S.kSide[i] * car.laneOff)) : 1;
    car.s += car.v * DT / lf;
    let wrapped = false;
    if (S.closed) {
      if (car.s >= S.total) { car.s -= S.total; car.lap++; wrapped = true; car.events.push('lap'); }
      else if (car.s < 0) { car.s += S.total; car.lap--; }
    } else if (car.s < 0) { car.s = 0; car.v = Math.max(0, car.v); }
    const q2 = sampleAt(S, car.s);
    const pi = S.piece[q2.i];
    if (pi !== car.lastPiece) { if (S.types[car.lastPiece] === 'loop' && (pi > car.lastPiece || wrapped)) car.events.push('loopDone'); car.lastPiece = pi; }
    // twin lanes: lock the chosen lane when the Split starts, release it after the Merge
    if (!car.laneLocked && q2.lane > 1e-3) { car.laneLocked = true; car.laneSide = car.wantLane; car.events.push('split'); }
    else if (car.laneLocked && q2.lane <= 1e-3) { car.laneLocked = false; car.events.push('merge'); }
    car.laneOff = laneOffset(car, q2);
    // normal force per unit mass: N = k*v^2 + g*(y . up)
    const N = S.kUp[q2.i] * car.v * car.v + G_TRACK * q2.u.y + (S.loop[q2.i] ? 0 : GRIP);
    car.pos.copy(q2.p).addScaledVector(q2.sd, car.laneOff); car.T.copy(q2.t); car.U.copy(q2.u);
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
      if (best >= 0 && bd < 4) {
        const rel = car.pos.clone().sub(S.pos[best]);
        const h = rel.dot(S.up[best]), lat = Math.abs(rel.dot(S.side[best]));
        if (h <= 0.02 && h > -1.2 && lat < TRACK_W * 0.75 && car.vel.dot(S.tan[best]) > -2) {
          if (S.closed && best < car.fromIdx - 10) { car.lap++; car.events.push('lap'); }
          car.mode = 'track'; car.s = best * S.ds; car.v = Math.max(0, car.vel.dot(S.tan[best]));
          car.lastPiece = S.piece[best];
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
