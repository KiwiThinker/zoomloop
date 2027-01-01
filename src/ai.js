// v4/v5/v6 AI racers: pace, cornering, inside lines, overtaking, fair top speed, and v6 fork route choice.
import { sampleAt, segPath, trackProgress } from './track.js';
import { trackGap, latBounds, laneCenter } from './physics.js';

export const AI_ROSTER = [
  { num: 2, name: 'Bolt',   color: 0x2a6df4, pace: 1.03, aggr: 0.9,  line: 0.9,  skill: 1.0 },
  { num: 3, name: 'Sunny',  color: 0xffc21a, pace: 0.99, aggr: 0.6,  line: 0.7,  skill: 0.9 },
  { num: 4, name: 'Kiwi',   color: 0x33c15a, pace: 1.01, aggr: 0.8,  line: 0.8,  skill: 0.95 },
  { num: 5, name: 'Grape',  color: 0x9b4dff, pace: 0.97, aggr: 0.5,  line: 0.6,  skill: 0.85 },
  { num: 6, name: 'Coral',  color: 0xff7a1a, pace: 1.00, aggr: 0.7,  line: 0.75, skill: 0.9 },
  { num: 7, name: 'Mint',   color: 0x19c8c8, pace: 0.98, aggr: 0.65, line: 0.65, skill: 0.88 },
  { num: 8, name: 'Berry',  color: 0xff4fa3, pace: 1.02, aggr: 0.85, line: 0.85, skill: 0.97 },
];

const idxAt = (seg, s) => sampleAt(seg, s).i;

function look(seg, s, dist) {
  let kSide = 0, loop = false, gap = false, laneMax = 0, kUpMin = 0;
  const n = Math.ceil(dist / 0.5);
  for (let k = 0; k <= n; k++) {
    const ss = s + k * 0.5;
    if (!seg.closed && ss > seg.total) break;
    const i = idxAt(seg, ss);
    if (Math.abs(seg.kSide[i]) > Math.abs(kSide)) kSide = seg.kSide[i];
    if (seg.loop[i]) loop = true;
    if (seg.gap[i]) gap = true;
    if (seg.kUp[i] < kUpMin) kUpMin = seg.kUp[i];
    if (seg.lane) laneMax = Math.max(laneMax, seg.lane[i]);
  }
  return { kSide, loop, gap, laneMax, kUpMin };
}

// Score a fork branch for an AI driver based on relative length, boosters, and risk (loops/jumps).
function branchScore(branchSeg, otherSeg, prof) {
  const len = branchSeg.total || 1, otherLen = otherSeg.total || 1;
  let loops = 0, jumps = 0, boosts = 0;
  for (const t of branchSeg.types) {
    if (t === 'loop') loops++;
    if (t === 'jump') jumps++;
    if (t === 'booster') boosts++;
  }
  const risk = loops * 1.1 + jumps * 0.8;
  // Normalized length edge (capped so a loop's extra circumference doesn't make every driver ignore it)
  const lenEdge = Math.max(-0.35, Math.min(0.35, (otherLen - len) / Math.max(10, otherLen) * 1.2));
  const speedAppeal = lenEdge + boosts * 0.2;
  const riskAppeal = (prof.aggr - 0.72) * 1.8 * risk;
  return speedAppeal + riskAppeal;
}

export function aiDrive(car, cars, S, raceTime) {
  const P = car.prof;
  const out = { gas: 1, brake: 0, steer: 0 };
  if (car.mode !== 'track') return out;
  const seg = segPath(S, car.seg);
  const q = sampleAt(seg, car.s);
  const ahead = look(seg, car.s, 7);
  const near = look(seg, car.s, 2.5);

  // --- speed: ease off for tight flat curves, never before loops / jumps (they need speed) ---
  const k = Math.abs(ahead.kSide);
  const danger = ahead.loop || ahead.gap || near.loop || near.gap;
  if (!danger && k > 0.3) {
    const vmax = (13 + 3 * P.skill) / Math.sqrt(k / 0.3);
    if (car.v > vmax + 1.5) { out.gas = 0; out.brake = Math.min(1, (car.v - vmax) / 4); }
    else if (car.v > vmax) out.gas = 0.3;
  }
  if (!danger && ahead.kUpMin < -0.25 && car.v > 15) out.gas = 0.5;

  // --- mild, fair rubber-banding against the player (uses fork-fair progress!) ---
  const player = cars[0];
  const gapP = trackProgress(S, player) - trackProgress(S, car); // >0: player ahead
  let band = 1;
  if (gapP > 6) band = 1 + Math.min(0.07, (gapP - 6) * 0.004);
  else if (gapP < -6) band = 1 - Math.min(0.06, (-gapP - 6) * 0.004);
  const lead = -gapP; // >0: this AI car is ahead of the player
  if (lead > -2.5 && lead <= 8) {
    const f = lead > 5 ? (8 - lead) / 3 : lead < -1 ? (lead + 2.5) / 1.5 : 1;
    band *= 1 - 0.07 * Math.max(0, Math.min(1, f));
  }
  car.pace = P.pace * band * (car.aiPaceJitter || 1);

  // --- steering target ---
  const [lo, hi] = latBounds(car, q.lane);
  const c = laneCenter(car, q.lane);
  let target = c + (car.prefRel || 0);

  // 1. inside line on upcoming curves
  if (Math.abs(ahead.kSide) > 0.12) {
    const inside = Math.sign(ahead.kSide) * (hi - c) * 0.85 * P.line;
    target = c + inside;
  }

  // 2. overtaking: only consider blockers on the SAME route segment
  let blocker = null, blockDist = 99;
  for (const o of cars) {
    if (o === car || (o.mode !== 'track' && o.mode !== 'done') || o.finished) continue;
    if (S.isFork && o.seg !== car.seg) continue;
    if (Math.abs(o.pos.y - car.pos.y) > 1.0) continue;
    const d = trackGap(seg, car.s, o.s);
    if (d <= 0.3 || d > 5.8) continue;
    if (Math.abs(o.lat - car.lat) > 1.35) continue;
    if (d < blockDist) { blockDist = d; blocker = o; }
  }
  if (blocker) {
    const spaceL = blocker.lat - lo, spaceR = hi - blocker.lat;
    const side = spaceL > spaceR + 0.15 ? -1 : spaceR > spaceL + 0.15 ? 1 : (P.num % 2 ? -1 : 1);
    const passT = blocker.lat + side * 1.18;
    target = Math.min(hi, Math.max(lo, passT));
    if (blockDist < 2.2 && Math.abs(blocker.lat - car.lat) < 0.85 && car.v > blocker.v + 0.5) {
      out.gas = 0.2;
    }
  }

  // 3. v6 Fork route choice when approaching a Split on the trunk
  if (S.isFork && car.seg === 'trunk') {
    const distToSplit = seg.total - car.s;
    if (distToSplit < 9 && car.aiSplitFor !== car.splitCount) {
      const sL = branchScore(S.branches.left, S.branches.right, P);
      const sR = branchScore(S.branches.right, S.branches.left, P);
      // Mix personality score with deterministic variety across drivers & laps so both routes see traffic
      const bias = ((P.num + car.splitCount) % 2 === 0 ? 0.65 : -0.65);
      const pick = (sL + bias) >= sR ? -1 : 1;
      car.wantLane = pick;
      car.aiSplitFor = car.splitCount;
    }
    if (distToSplit < 7 && !blocker) {
      target = car.wantLane * 0.55;
    }
  }

  // 4. v5: no blocking — hold line or give room to a passing car on the same segment
  for (const o of cars) {
    if (o === car || (o.mode !== 'track' && o.mode !== 'done') || o.finished) continue;
    if (S.isFork && o.seg !== car.seg) continue;
    if (Math.abs(o.pos.y - car.pos.y) > 1.0) continue;
    const d = trackGap(seg, car.s, o.s);
    if (d > 1.0 || d < -3.8) continue;
    const dl = o.lat - car.lat;
    if (Math.abs(dl) < 0.3 || Math.abs(dl) > 2.3) continue;
    const side = Math.sign(dl);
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
