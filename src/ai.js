// v4 AI racers: pace, cornering, inside lines, overtaking and split-lane choices.
// v5: fair top speed (never above the player's), easing off when just ahead, and no blocking.
import { sampleAt, segPath, trackProgress } from './track.js';
import { trackGap, latBounds, laneCenter, makeCar, resetCar, stepCar, DT } from './physics.js';

// Seven distinct rivals (numbers 2..8). pace scales motor power + top speed.
export const AI_ROSTER = [
  { num: 2, name: 'Bolt',   color: 0x2a6df4, pace: 1.03, aggr: 0.9, line: 0.9,  skill: 1.0 },
  { num: 3, name: 'Sunny',  color: 0xffc21a, pace: 0.99, aggr: 0.6, line: 0.7,  skill: 0.9 },
  { num: 4, name: 'Kiwi',   color: 0x33c15a, pace: 1.01, aggr: 0.8, line: 0.8,  skill: 0.95 },
  { num: 5, name: 'Grape',  color: 0x9b4dff, pace: 0.97, aggr: 0.5, line: 0.6,  skill: 0.85 },
  { num: 6, name: 'Coral',  color: 0xff7a1a, pace: 1.00, aggr: 0.7, line: 0.75, skill: 0.9 },
  { num: 7, name: 'Mint',   color: 0x19c8c8, pace: 0.98, aggr: 0.65, line: 0.65, skill: 0.88 },
  { num: 8, name: 'Berry',  color: 0xff4fa3, pace: 1.02, aggr: 0.85, line: 0.85, skill: 0.97 },
];

const idxAt = (S, s) => sampleAt(S, s).i;

// Look ahead along the track: returns {kSide, kUp, loop, gap, boost, lane, splitSoon}
function look(S, s, dist) {
  let kSide = 0, loop = false, gap = false, laneMax = 0, kUpMin = 0;
  const n = Math.ceil(dist / 0.5);
  for (let k = 0; k <= n; k++) {
    const ss = s + k * 0.5;
    if (!S.closed && ss > S.total) break;
    const i = idxAt(S, ss);
    if (Math.abs(S.kSide[i]) > Math.abs(kSide)) kSide = S.kSide[i];
    if (S.loop[i]) loop = true;
    if (S.gap[i]) gap = true;
    if (S.kUp[i] < kUpMin) kUpMin = S.kUp[i];
    laneMax = Math.max(laneMax, S.lane[i]);
  }
  return { kSide, loop, gap, laneMax, kUpMin };
}

// v6: personality-based choice between independent fork routes.
// Time each route once with a solo car, then cache the result on the track.
function routeProfiles(S) {
  if (S.aiProfiles) return S.aiProfiles;
  const profile = (side) => {
    const seg = S.branches[side < 0 ? 'left' : 'right'];
    let risk = 0, lastBoost = -99;
    seg.types.forEach((t, i) => {
      if (t === 'booster') lastBoost = i;
      if (t === 'loop') risk += i - lastBoost <= 1 ? 0.35 : 1;
      if (t === 'jump') risk += i - lastBoost <= 1 ? 0.6 : 1.2;
      if (t === 'rampUp') risk += 0.15;
    });
    const c = makeCar();
    c.wantLane = side;
    resetCar(c, S, Math.max(0, S.trunk.total - 4), 10, 0, 'trunk');
    let time = 0, entered = false;
    for (let k = 0; k < 120 * 30; k++) {
      stepCar(c, S, { gas: 1, brake: 0, steer: 0 });
      c.events.length = 0;
      time += DT;
      if (c.seg === 'left' || c.seg === 'right') entered = true;
      if (c.finished) break;
      if (entered && c.seg !== 'left' && c.seg !== 'right') break;
      if (c.mode === 'crash') { time += 3; risk += 2; break; }
    }
    return { time, risk };
  };
  S.aiProfiles = { left: profile(-1), right: profile(1) };
  return S.aiProfiles;
}
export function chooseRoute(car, S, rivals = []) {
  const P = car.prof;
  const { left: L, right: R } = routeProfiles(S);
  const speed = (R.time - L.time) / Math.max(0.1, L.time, R.time); // >0: left is faster
  const riskDiff = L.risk - R.risk;                               // >0: left is riskier
  // Aggressive drivers chase the faster route even when it is riskier; cautious drivers avoid risk.
  let score = 3 * speed * (0.35 + P.aggr);
  score += riskDiff * (P.aggr - 0.85) * 1.8;
  // Drivers also prefer a route with fewer rivals, to avoid getting stuck in traffic.
  let crowd = 0;
  for (const o of rivals) {
    if (o === car || o.finished) continue;
    if (o.seg === 'left' || (o.seg === 'trunk' && o !== rivals[0] && o.aiSplitFor === o.splitCount && o.wantLane < 0)) crowd--;
    else if (o.seg === 'right' || (o.seg === 'trunk' && o !== rivals[0] && o.aiSplitFor === o.splitCount && o.wantLane > 0)) crowd++;
  }
  score += crowd * 0.10;
  const race = car.aiRace ?? 0;
  const x = Math.sin(P.num * 12.9898 + (car.splitCount || 0) * 78.233 + race * 37.719) * 43758.5453;
  const rnd = x - Math.floor(x);
  score += (rnd - 0.5) * 0.55;
  return score >= 0 ? -1 : 1;
}

// Decide the AI car's inputs for this step. Mutates nothing except car.ai* memory.
export function aiDrive(car, allCars, root, raceTime) {
  const P = car.prof;
  const out = { gas: 1, brake: 0, steer: 0 };
  if (car.mode !== 'track') return out;
  const S = segPath(root, car.seg);
  const cars = root.isFork ? allCars.filter((o) => o === car || o.seg === car.seg) : allCars;
  const q = sampleAt(S, car.s);
  const ahead = look(S, car.s, 7);
  const near = look(S, car.s, 2.5);

  // --- speed: ease off for tight flat curves, never before loops / jumps (they need speed) ---
  const k = Math.abs(ahead.kSide);
  const danger = ahead.loop || ahead.gap || near.loop || near.gap;
  if (!danger && k > 0.3) {
    const vmax = (13 + 3 * P.skill) / Math.sqrt(k / 0.3); // tighter curve -> slower, but stay competitive
    if (car.v > vmax + 1.5) { out.gas = 0; out.brake = Math.min(1, (car.v - vmax) / 4); }
    else if (car.v > vmax) out.gas = 0.3;
  }
  // crests: don't fly off a ramp top too fast unless a jump follows
  if (!danger && ahead.kUpMin < -0.25 && car.v > 15) out.gas = 0.5;

  // --- mild, fair rubber-banding against the player ---
  const player = allCars[0];
  const gapP = root.isFork ? trackProgress(root, player) - trackProgress(root, car) : (player.lap * S.total + player.s) - (car.lap * S.total + car.s); // >0: player ahead
  let band = 1;
  if (gapP > 6) band = 1 + Math.min(0.07, (gapP - 6) * 0.004);
  else if (gapP < -6) band = 1 - Math.min(0.06, (-gapP - 6) * 0.004);
  // v5: an AI car just ahead of the player (within ~8 units) eases off a little, so a well-driven
  // player can close in and use the slipstream to pass. Fades in over the first 1.5 units.
  const lead = -gapP; // >0: this AI car is ahead of the player
  if (lead > -2.5 && lead <= 8) {
    // full ease while the player is within ~5 units behind or alongside; fades out toward 8 ahead / 2.5 behind
    const f = lead > 5 ? (8 - lead) / 3 : lead < -1 ? (lead + 2.5) / 1.5 : 1;
    band *= 1 - 0.07 * Math.max(0, Math.min(1, f));
  }
  car.pace = P.pace * band * (car.aiPaceJitter || 1);
  // v5: personality lives in acceleration (pace still scales the motor), cornering and lines,
  // never in a higher top speed (physics caps an AI car's motor top speed at the player's).

  // --- steering target (offset within the current road / lane) ---
  const [lo, hi] = latBounds(car, q.lane);
  const c = laneCenter(car, q.lane);
  let target = c + (car.prefRel || 0);

  // inside line on curves: curvature vector points to the inside; kSide = curv . side
  if (Math.abs(near.kSide) > 0.08 || Math.abs(ahead.kSide) > 0.12) {
    const kk = Math.abs(near.kSide) > 0.08 ? near.kSide : ahead.kSide;
    const inside = Math.sign(kk);
    const room = inside > 0 ? hi - c : c - lo;
    target = c + inside * room * 0.8 * P.line;
  }

  // --- overtaking: slower car ahead in our path -> move to the freer side ---
  let blocker = null, bd = 1e9;
  for (const o of cars) {
    if (o === car || (o.mode !== 'track' && o.mode !== 'done')) continue;
    if (Math.abs(o.pos.y - car.pos.y) > 1.0) continue;
    const d = trackGap(S, car.s, o.s);
    if (d > 0.3 && d < 7 + 3 * P.aggr && d < bd && Math.abs(o.lat - car.lat) < 1.05) {
      // only if we're catching it
      if (o.v < car.v + 1.2 || o.finished || o.mode === 'done') { blocker = o; bd = d; }
    }
  }
  if (blocker) {
    const sideRoom = (side) => {
      const edge = side < 0 ? car.lat - lo : hi - car.lat;
      let free = edge;
      for (const o of cars) {
        if (o === car || (o.mode !== 'track' && o.mode !== 'done')) continue;
        const d = trackGap(S, car.s, o.s);
        if (d > -2.2 && d < 7 && Math.sign(o.lat - car.lat) === side && Math.abs(o.lat - car.lat) < 2.4) free -= 0.6;
      }
      return free;
    };
    const L = sideRoom(-1), R = sideRoom(1);
    let side;
    if (car.passSide && car.passT > 0 && Math.max(L, R) > 1.0) side = car.passSide;
    else side = L > R + 0.15 ? -1 : R > L + 0.15 ? 1 : (P.num % 2 ? -1 : 1);
    if (Math.max(L, R) > 1.0) {
      car.passSide = side; car.passT = 0.8;
      target = blocker.lat + side * 1.2;
    } else if (bd < 2.6 && blocker.v < car.v) {
      out.gas = Math.min(out.gas, 0.4); // boxed in: follow instead of ramming
    }
  }
  if (car.passT > 0) car.passT -= 1 / 120;

  // --- v6 fork: choose a route when approaching the Split ---
  if (root.isFork && car.seg === 'trunk') {
    const distToSplit = S.total - car.s;
    if (distToSplit < 9 && car.aiSplitFor !== car.splitCount) {
      car.wantLane = chooseRoute(car, root, allCars);
      car.aiSplitFor = car.splitCount;
    }
    if (distToSplit < 7 && !blocker) target = car.wantLane * 0.55;
  }

  // --- v5: no blocking. If a car alongside or just behind is on one side (trying to pass),
  // don't steer across into its path: hold the current line, or ease away if already overlapping.
  for (const o of cars) {
    if (o === car || (o.mode !== 'track' && o.mode !== 'done') || o.finished) continue;
    if (Math.abs(o.pos.y - car.pos.y) > 1.0) continue;
    const d = trackGap(S, car.s, o.s);            // <0: o is behind this car
    if (d > 1.0 || d < -3.8) continue;
    const dl = o.lat - car.lat;
    if (Math.abs(dl) < 0.3 || Math.abs(dl) > 2.3) continue; // directly behind, or well clear
    const side = Math.sign(dl);                   // the passing car is on this side
    // never steer toward the passer; if it is close alongside / tucked in behind on that side, ease away
    // a little so there is room to get by (a centred car would otherwise leave too little room at the edge)
    const giveRoom = Math.abs(dl) < 1.3 && d < 0.4;
    if ((target - car.lat) * side > 0 || giveRoom) {
      target = giveRoom ? car.lat - side * 0.35 : car.lat;
    }
  }

  target = Math.min(hi, Math.max(lo, target));
  const err = target - car.lat;
  out.steer = Math.max(-1, Math.min(1, err * 1.6));
  if (Math.abs(err) < 0.04) out.steer = 0;
  return out;
}
