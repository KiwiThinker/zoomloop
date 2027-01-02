// ZoomLoop v7 – boot, game modes (build / race / space), diverging forks, chase/loop camera, input, HUD.
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import {
  PIECES, PALETTE, validate, buildPath, layout, partnerOf, LANE, BASE_Y, STEP_H,
  normalizeTrack, serializeTrack, gapInfo, segPath, trackProgress,
} from './track.js';
import { DT, makeCar, resetCar, stepCar, resolveBumps, placeOnRoad, updateSlipstream, trackAfterburnerPieces, fireAfterburner, AB_PIECES } from './physics.js';
import { AI_ROSTER, aiDrive } from './ai.js';
import {
  makeRenderer, makeWorld, buildTrackMesh, buildGhost, buildHighlight, buildBranchHighlight,
  buildCar, decorateCar, buildMarker,
} from './render.js';
import { SpaceLevel } from './space.js';
import { LEVELS } from './levels.js';
import { sfx, unlockAudio, whoosh } from './audio.js';

const $ = (id) => document.getElementById(id);
const store = {
  get(k, d) { try { const v = localStorage.getItem('zoomloop.' + k); return v ? JSON.parse(v) : d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem('zoomloop.' + k, JSON.stringify(v)); } catch {} },
};

// ---------- setup ----------
const canvas = $('game');
const renderer = makeRenderer(canvas);
const world = makeWorld(renderer);
const camera = new THREE.PerspectiveCamera(55, 1, 0.1, 3000);
camera.position.set(14, 18, 22);
const controls = new OrbitControls(camera, canvas);
controls.enableDamping = true; controls.dampingFactor = 0.12; controls.maxPolarAngle = Math.PI * 0.47;
controls.minDistance = 6; controls.maxDistance = 700; controls.zoomSpeed = 0.9; controls.screenSpacePanning = true;
controls.mouseButtons = { LEFT: THREE.MOUSE.ROTATE, MIDDLE: THREE.MOUSE.DOLLY, RIGHT: THREE.MOUSE.PAN };
controls.touches = { ONE: THREE.TOUCH.ROTATE, TWO: THREE.TOUCH.DOLLY_PAN };
canvas.addEventListener('contextmenu', (e) => e.preventDefault());
window.addEventListener('keydown', (e) => { if (e.key === 'Shift' && G.mode === 'build') if (!V.top) controls.mouseButtons.LEFT = THREE.MOUSE.PAN; });
window.addEventListener('keyup', (e) => { if (e.key === 'Shift') controls.mouseButtons.LEFT = V.top ? THREE.MOUSE.PAN : THREE.MOUSE.ROTATE; });
window.addEventListener('blur', () => { controls.mouseButtons.LEFT = V.top ? THREE.MOUSE.PAN : THREE.MOUSE.ROTATE; });
controls.enabled = false;
const space = new SpaceLevel(renderer);

// Load custom track and migrate any legacy v2-v5 flat array into v6 format
const custom = LEVELS.find((l) => l.id === 'custom');
custom.pieces = normalizeTrack(store.get('custom', ['start']));

const G = {
  levelIdx: 0, mode: 'race', score: store.get('score', 0), best: store.get('best', {}),
  S: null, trackMesh: null, ghost: null, ghostType: 'straight',
  sel: null, selBranch: 'main', activeRoute: 'left', hl: null, branchHl: null,
  hist: [], editMode: 'insert',
  car: makeCar(), carMesh: decorateCar(buildCar(0xe8202a), 1),
  race: { state: 'ready', time: 0, loops: 0, jumps: 0, boosts: 0, respawns: 0 },
  input: { gas: 0, brake: 0, steer: 0 }, acc: 0,
  camHead: new THREE.Vector3(0, 0, -1), camLatOff: 0.85, loopCamBlend: 0, activeLoopInfo: null,
  aiCount: Math.min(7, Math.max(1, store.get('ai', 3) | 0)), rivals: [],
};
G.car.idx = 0; G.car.name = 'You'; G.car.num = 1; G.car.color = 0xe8202a;
G.cars = [G.car]; G.carMeshes = [G.carMesh]; G.markers = [buildMarker(0xe8202a, 1, true)];
world.scene.add(G.carMesh); world.scene.add(G.markers[0]);
window.__zlSpace = space; window.__zl = G;

function pieceCenterPos(S, branch, idx) {
  if (!S) return new THREE.Vector3();
  if (!S.isFork) {
    const a = S.pieceStart[idx];
    if (a === undefined) return new THREE.Vector3();
    const b = idx + 1 < S.types.length && S.pieceStart[idx + 1] !== undefined ? S.pieceStart[idx + 1] : S.n - 1;
    return S.pos[Math.floor((a + b) / 2)].clone();
  }
  let seg = S.trunk, pi = idx;
  if (branch === 'main' && idx === S.track.main.length - 1) { seg = S.branches.left; pi = 0; }
  else if (branch === 'left') { seg = S.branches.left; pi = idx + 1; }
  else if (branch === 'right') { seg = S.branches.right; pi = idx + 1; }
  else if (branch === 'after') {
    if (idx === 0 && S.track.fork.after[0] === 'merge') { seg = S.branches.left; pi = seg.types.length - 1; }
    else if (S.after) { seg = S.after; pi = S.track.fork.after[0] === 'merge' ? idx - 1 : idx; }
  }
  const a = seg.pieceStart[pi];
  if (a === undefined) return seg.pos[seg.n - 1].clone();
  const b = pi + 1 < seg.types.length && seg.pieceStart[pi + 1] !== undefined ? seg.pieceStart[pi + 1] : seg.n - 1;
  return seg.pos[Math.floor((a + b) / 2)].clone();
}

G.plan = (t) => planEdit(t);
G.curTrack = () => curTrack();
G.setActiveRoute = (r) => setActiveRoute(r);
G.autoJoin = () => autoJoinMerge();
G.screenOf = (i, branch = 'main') => {
  const q = G.S.isFork ? pieceCenterPos(G.S, branch, i) : G.S.pos[Math.min(G.S.n - 1, (G.S.pieceStart[i] || 0) + 6)].clone();
  const v = q.project(camera); const r = canvas.getBoundingClientRect();
  return { x: r.left + (v.x + 1) / 2 * r.width, y: r.top + (1 - v.y) / 2 * r.height };
};

// ---------- HUD ----------
LEVELS.forEach((l, i) => {
  const o = document.createElement('option'); o.value = i;
  o.textContent = `${i + 1}. ${l.name}${l.type === 'space' ? ' 🪐' : ''}`; $('levelSel').appendChild(o);
});
$('levelSel').addEventListener('change', (e) => { loadLevel(+e.target.value, G.mode === 'build' ? 'build' : undefined); e.target.blur(); });

function level() { return LEVELS[G.levelIdx]; }
function curTrack() { return normalizeTrack(level().pieces); }
function bestKey() {
  const L = level();
  return L.id === 'custom' ? 'custom:' + JSON.stringify(serializeTrack(L.pieces)) : L.id;
}
// v7: the HUD timer stops at the player's finish and keeps showing the final time (the race clock itself keeps
// running so AI finish times and the results delay stay correct).
function raceClock() { const R = G.race; return R.state === 'done' && R.playerFinishT != null ? R.playerFinishT : R.time; }
function fmt(t) { return t == null ? '–' : t.toFixed(2) + 's'; }
let toastTimer = 0;
function toast(txt, err) { const el = $('toast'); el.textContent = txt; el.classList.toggle('err', !!err); el.classList.add('show'); clearTimeout(toastTimer); toastTimer = setTimeout(() => el.classList.remove('show'), err ? 1800 : 900); }
function msg(txt) { $('msg').textContent = txt || ''; }
function hud() {
  $('lvl').textContent = `${G.levelIdx + 1}/${LEVELS.length}`;
  $('score').textContent = G.score;
  $('best').textContent = fmt(G.best[bestKey()]);
  $('levelSel').value = G.levelIdx;
  $('btnBuild').classList.toggle('on', G.mode === 'build');
  $('btnRace').classList.toggle('on', G.mode === 'race' || G.mode === 'space');
}
const KEYS = {
  race: '<b>↑ / W</b> gas &nbsp; <b>↓ / S</b> brake &nbsp; <b>← → / A D</b> steer (picks ⋎ split route)<br><b>Shift / B</b> or <b>🔥 BOOST</b> afterburner (recharges every 5 pieces)<br><b>R</b> restart &nbsp; <b>🔧 Build</b> button to build',
  build: '<b>Tap a piece</b> to select &nbsp; <b>1–9</b> add/replace &nbsp; <b>Y</b> split &nbsp; <b>[ ]</b> left/right route &nbsp; <b>M</b> auto-join merge<br><b>Del</b> delete &nbsp; <b>Z</b> undo &nbsp; <b>Q</b> insert/replace &nbsp; <b>← →</b> select &nbsp; <b>Esc</b> deselect &nbsp; <b>Enter</b> test<br><b>Drag</b> rotate &nbsp; <b>Right-drag / Shift+drag</b> pan &nbsp; <b>Wheel</b> zoom &nbsp; <b>W A S D</b> pan &nbsp; <b>F</b> fit &nbsp; <b>T</b> top view &nbsp; <b>G</b> go to selected',
  space: '<b>← →</b> launch angle &nbsp; <b>↑ ↓</b> power<br><b>Space</b> launch / boost &nbsp; <b>R</b> retry',
};
function showPanels() {
  document.body.dataset.mode = G.mode;
  $('builder').classList.toggle('hidden', G.mode !== 'build');
  $('raceCtl').classList.toggle('hidden', G.mode !== 'race');
  $('spaceCtl').classList.toggle('hidden', G.mode !== 'space');
  $('speedo').classList.toggle('hidden', G.mode !== 'race');
  $('laneCtl').classList.remove('hidden');
  $('aiSel').classList.toggle('hidden', G.mode === 'space');
  $('standings').classList.toggle('hidden', G.mode !== 'race');
  $('viewCtl').classList.toggle('hidden', G.mode !== 'build');
  $('minimap').classList.toggle('hidden', G.mode !== 'build');
  $('slipTag').classList.add('hidden');
  $('splitArrow').classList.add('hidden');
  document.querySelector('.stat.pos').classList.toggle('hidden', G.mode !== 'race');
  $('keys').innerHTML = KEYS[G.mode];
  hud();
}

// ---------- track handling ----------
function rebuildTrack() {
  if (G.trackMesh) { world.scene.remove(G.trackMesh); G.trackMesh.traverse((o) => o.geometry && o.geometry.dispose()); }
  G.S = buildPath(curTrack());
  G.trackMesh = buildTrackMesh(G.S);
  world.scene.add(G.trackMesh);
  updateSelection(); updateBranchHighlight(); updateGhost();
}
function trackBounds() {
  const b = new THREE.Box3();
  const segs = G.S.allSegments || [G.S];
  for (const seg of segs) seg.pos.forEach((p) => b.expandByPoint(p));
  const lay = layout(curTrack());
  b.expandByPoint(new THREE.Vector3(lay.end.x, 0, lay.end.z));
  return b;
}
function frameBuildCamera() {
  const b = trackBounds(), c = b.getCenter(new THREE.Vector3()), size = Math.max(16, b.getSize(new THREE.Vector3()).length());
  const portrait = camera.aspect < 0.8;
  V.goal = null;
  controls.target.copy(c);
  camera.position.copy(c).add(new THREE.Vector3(0.45, 1.0, 0.8).normalize().multiplyScalar(size * (portrait ? 1.8 : 1.3)));
  if (portrait) { controls.target.z += size * 0.15; camera.position.z += size * 0.15; }
  else {
    // Shift the track upward so the bottom builder panel doesn't cover the start of the track.
    const shift = new THREE.Vector3(V.top ? 0 : 0.45, 0, V.top ? 1 : 0.8).normalize().multiplyScalar(size * 0.19);
    controls.target.add(shift); camera.position.add(shift);
  }
  if (V.top) { const d = camera.position.distanceTo(controls.target); camera.position.set(controls.target.x, controls.target.y + d, controls.target.z + 0.01); }
  camera.lookAt(controls.target);
  updateFog();
}

// ---------- v5 build-view navigation ----------
const V = { top: false, savedDir: null, goal: null, goalDist: null, keys: new Set() };
G.view = V; G.controls = controls; G.camera = camera;
function updateFog() {
  const d = G.mode === 'build' ? camera.position.distanceTo(controls.target) : 0;
  world.scene.fog.near = Math.max(60, d * 1.6); world.scene.fog.far = Math.max(160, d * 4 + 120);
}
function panBy(dx, dy) {
  V.goal = null;
  camera.updateMatrixWorld();
  const right = new THREE.Vector3().setFromMatrixColumn(camera.matrixWorld, 0);
  const up = new THREE.Vector3().setFromMatrixColumn(camera.matrixWorld, 1);
  if (V.top) up.set(0, 0, -1).applyQuaternion(camera.quaternion).setY(0).normalize();
  const m = right.multiplyScalar(dx).addScaledVector(up, dy);
  camera.position.add(m); controls.target.add(m);
}
function zoomBy(f) {
  V.goalDist = null;
  const off = camera.position.clone().sub(controls.target);
  const d = Math.min(controls.maxDistance, Math.max(controls.minDistance, off.length() * f));
  camera.position.copy(controls.target).add(off.setLength(d));
}
function moveViewTo(p, dist) { V.goal = p.clone(); V.goalDist = dist || null; }
function fitTrack() { frameBuildCamera(); drawMinimap(); }
function toggleTopView(on = !V.top) {
  const t = controls.target.clone(), d = camera.position.distanceTo(t);
  if (on && !V.top) {
    V.savedDir = camera.position.clone().sub(t).normalize();
    camera.position.set(t.x, t.y + d, t.z + 0.01);
  } else if (!on && V.top) {
    const dir = V.savedDir || new THREE.Vector3(0.45, 1.0, 0.8).normalize();
    camera.position.copy(t).addScaledVector(dir, d);
  }
  V.top = on;
  controls.enableRotate = !on;
  controls.mouseButtons.LEFT = on ? THREE.MOUSE.PAN : THREE.MOUSE.ROTATE;
  controls.touches.ONE = on ? THREE.TOUCH.PAN : THREE.TOUCH.ROTATE;
  camera.lookAt(t);
  $('btnTop').classList.toggle('on', on); $('btnTop').setAttribute('aria-pressed', String(on));
}
function activeEndPoint() {
  const lay = layout(curTrack());
  let st = lay.end;
  if (lay.fork) {
    if (G.activeRoute === 'left') st = lay.fork.leftEnd;
    else if (G.activeRoute === 'right') st = lay.fork.rightEnd;
    else if (G.activeRoute === 'after' && lay.fork.merged) st = lay.fork.afterEnd;
  }
  return new THREE.Vector3(st.x, BASE_Y + st.level * STEP_H, st.z);
}
function selectedPoint() {
  if (selValid()) return pieceCenterPos(G.S, G.selBranch, G.sel);
  return activeEndPoint();
}
function goToSelected() {
  const p = selectedPoint();
  const d = camera.position.distanceTo(controls.target);
  moveViewTo(p, d > 60 ? 36 : null);
}
function endPoint() { return activeEndPoint(); }
function updateBuildView(dt) {
  const k = keys;
  let dx = 0, dy = 0;
  if (k.has('a')) dx -= 1; if (k.has('d')) dx += 1;
  if (k.has('w')) dy += 1; if (k.has('s')) dy -= 1;
  if (k.has('arrowup')) dy += 1; if (k.has('arrowdown')) dy -= 1;
  if (dx || dy) {
    const dist = camera.position.distanceTo(controls.target);
    const sp = dist * 0.9 * dt, l = Math.hypot(dx, dy);
    panBy(dx / l * sp, dy / l * sp);
  }
  if (k.has('+') || k.has('=')) zoomBy(1 - 1.2 * dt);
  if (k.has('-') || k.has('_')) zoomBy(1 + 1.2 * dt);
  if (V.goal) {
    const e = 1 - Math.exp(-dt * 5);
    const delta = V.goal.clone().sub(controls.target).multiplyScalar(e);
    controls.target.add(delta); camera.position.add(delta);
    if (V.goalDist) {
      const off = camera.position.clone().sub(controls.target), d0 = off.length();
      const d1 = d0 + (V.goalDist - d0) * e;
      camera.position.copy(controls.target).add(off.setLength(d1));
      if (Math.abs(d1 - V.goalDist) < 0.1) V.goalDist = null;
    }
    if (controls.target.distanceTo(V.goal) < 0.03 && !V.goalDist) V.goal = null;
  }
  updateFog();
}

// ---------- v5/v6 minimap (draws all fork segments!) ----------
const mm = $('minimap'), mmc = mm.getContext('2d');
function mmTransform() {
  const b = trackBounds(), w = mm.width, h = mm.height, pad = 14;
  const sx = b.max.x - b.min.x, sz = b.max.z - b.min.z;
  const sc = Math.min((w - pad * 2) / Math.max(4, sx), (h - pad * 2) / Math.max(4, sz));
  const cx = (b.min.x + b.max.x) / 2, cz = (b.min.z + b.max.z) / 2;
  return { sc, toPx: (x, z) => [w / 2 + (x - cx) * sc, h / 2 + (z - cz) * sc], toWorld: (px, py) => [cx + (px - w / 2) / sc, cz + (py - h / 2) / sc] };
}
function drawMinimap() {
  if (G.mode !== 'build' || !G.S) return;
  const T = mmTransform(), S = G.S, w = mm.width, h = mm.height;
  mmc.clearRect(0, 0, w, h);
  mmc.fillStyle = 'rgba(27,27,47,.72)'; mmc.fillRect(0, 0, w, h);
  const drawSeg = (seg, color, width) => {
    mmc.strokeStyle = color; mmc.lineWidth = width; mmc.lineCap = 'round'; mmc.lineJoin = 'round';
    mmc.beginPath();
    for (let i = 0; i < seg.n; i += 3) {
      const [x, y] = T.toPx(seg.pos[i].x, seg.pos[i].z);
      if (i === 0) mmc.moveTo(x, y); else mmc.lineTo(x, y);
    }
    mmc.stroke();
  };
  if (S.isFork) {
    drawSeg(S.trunk, '#ff9a3c', 4);
    drawSeg(S.branches.left, G.activeRoute === 'left' ? '#38bdf8' : '#7dd3fc', G.activeRoute === 'left' ? 4.5 : 3);
    drawSeg(S.branches.right, G.activeRoute === 'right' ? '#fb923c' : '#fdba74', G.activeRoute === 'right' ? 4.5 : 3);
    if (S.after) drawSeg(S.after, G.activeRoute === 'after' ? '#c084fc' : '#ff9a3c', 4);
  } else {
    drawSeg(S, '#ff9a3c', 4);
  }
  const startPos = S.isFork ? S.trunk.pos[0] : S.pos[0];
  const [sx, sy] = T.toPx(startPos.x, startPos.z); mmc.fillStyle = '#33d17a'; mmc.beginPath(); mmc.arc(sx, sy, 4, 0, 7); mmc.fill();
  const ep = endPoint(); const [ex, ey] = T.toPx(ep.x, ep.z); mmc.fillStyle = '#fff'; mmc.fillRect(ex - 3, ey - 3, 6, 6);
  if (selValid()) {
    const p = selectedPoint(); const [x, y] = T.toPx(p.x, p.z);
    mmc.strokeStyle = '#00e5ff'; mmc.lineWidth = 3; mmc.beginPath(); mmc.arc(x, y, 7, 0, 7); mmc.stroke();
  }
  const t = controls.target; const [tx, ty] = T.toPx(t.x, t.z);
  const dir = t.clone().sub(camera.position); const dl = Math.hypot(dir.x, dir.z) || 1;
  const ang = Math.atan2(dir.x / dl, -dir.z / dl);
  const reach = Math.min(34, Math.max(12, camera.position.distanceTo(t) * T.sc * 0.45));
  mmc.fillStyle = 'rgba(255,210,63,.28)';
  mmc.beginPath(); mmc.moveTo(tx, ty); mmc.arc(tx, ty, reach, ang - Math.PI / 2 - 0.5, ang - Math.PI / 2 + 0.5); mmc.closePath(); mmc.fill();
  mmc.fillStyle = '#ffd23f'; mmc.beginPath(); mmc.arc(tx, ty, 4, 0, 7); mmc.fill();
}
function mmJump(e) {
  const r = mm.getBoundingClientRect();
  const px = (e.clientX - r.left) * (mm.width / r.width), py = (e.clientY - r.top) * (mm.height / r.height);
  const [wx, wz] = mmTransform().toWorld(px, py);
  moveViewTo(new THREE.Vector3(wx, controls.target.y, wz));
}
let mmDrag = false;
mm.addEventListener('pointerdown', (e) => { e.stopPropagation(); mmDrag = true; mm.setPointerCapture(e.pointerId); mmJump(e); });
mm.addEventListener('pointermove', (e) => { if (mmDrag) mmJump(e); });
mm.addEventListener('pointerup', () => (mmDrag = false));
mm.addEventListener('pointercancel', () => (mmDrag = false));
$('btnFit').onclick = () => { unlockAudio(); fitTrack(); };
$('btnTop').onclick = () => { unlockAudio(); toggleTopView(); };
$('btnGoto').onclick = () => { unlockAudio(); goToSelected(); };
G.mmTransform = () => { const T = mmTransform(); return { sc: T.sc }; };
G.mmToPx = (x, z) => mmTransform().toPx(x, z);

// ---------- builder ----------
const PIECE_KEY = { straight: '1', curveL: '2', curveR: '3', rampUp: '4', rampDown: '5', booster: '6', loop: '7', jump: '8', finish: '9', split: 'y', merge: 'm' };
const KEY_PIECE = Object.fromEntries(Object.entries(PIECE_KEY).map(([t, k]) => [k, t]));
PALETTE.forEach((type) => {
  const p = PIECES[type], b = document.createElement('button');
  b.className = 'piece' + (type === 'booster' ? ' boost' : '') + (type === 'finish' ? ' fin' : '') + (type === 'split' || type === 'merge' ? ' twin' : '');
  b.dataset.type = type; b.title = `${p.label} (${PIECE_KEY[type].toUpperCase()})`;
  b.innerHTML = `<span class="ic">${p.icon}</span>${p.label}`;
  b.addEventListener('pointerenter', () => { G.ghostType = type; updateGhost(); });
  b.addEventListener('click', () => addPiece(type));
  $('palette').appendChild(b);
});

const label = (t) => (PIECES[t] ? PIECES[t].label : t);
function branchArray(t, branch) {
  if (!t.fork) return t.main;
  if (branch === 'left') return t.fork.left;
  if (branch === 'right') return t.fork.right;
  if (branch === 'after') return t.fork.after;
  return t.main;
}
function totalPieceCount(t) {
  if (!t.fork) return t.main.length - 1;
  return (t.main.length - 1) + t.fork.left.length + t.fork.right.length + t.fork.after.length;
}
function selValid() {
  const t = curTrack();
  if (G.sel == null) return false;
  const br = t.fork ? G.selBranch : 'main';
  const arr = branchArray(t, br);
  return G.sel >= 0 && G.sel < arr.length;
}
function setActiveRoute(route) {
  const t = curTrack();
  if (!t.fork) return;
  if (route === 'after' && !t.fork.merged) return;
  G.activeRoute = route;
  G.sel = null;
  updateBranchHighlight();
  afterEdit();
  keepSelInView();
}

// Work out what tapping palette piece `type` would do on either a flat or forked track.
function planEdit(type) {
  const t = curTrack();

  // --- Non-forked track ---
  if (!t.fork) {
    const base = t.main, n = base.length, hasFin = base[n - 1] === 'finish';
    const sel = selValid() ? G.sel : null;
    if (type === 'merge') return { ok: false, reason: 'Merge needs a Split before it', kind: 'noop' };

    if (type === 'split') {
      // Open a v6 fork!
      let at = sel == null ? n : sel + 1;
      if (G.editMode === 'replace' && sel != null && sel > 0) at = sel;
      if (hasFin && at > n - 1) at = n - 1;
      const before = base.slice(0, at);
      const rest = G.editMode === 'replace' && sel != null && sel > 0 ? base.slice(sel + 1) : base.slice(at);
      const next = {
        v: 6,
        main: before.concat('split'),
        fork: rest.length > 0
          ? { left: [], right: [], merged: true, after: ['merge', ...rest] }
          : { left: [], right: [], merged: false, after: [] },
      };
      const v = validate(next);
      return {
        ...v, track: next, pieces: next.main, idx: next.main.length - 1, branch: 'main',
        nextRoute: 'left', kind: 'insert',
        note: rest.length > 0 ? 'Fork opened (Left & Right routes + Merge)' : 'Fork opened — build Left & Right routes!',
        reason: v.ok ? '' : v.reason,
      };
    }

    let pieces, idx, kind;
    if (type === 'finish') {
      if (hasFin) return { ok: false, reason: 'Finish is already at the end', kind: 'noop' };
      pieces = base.concat('finish'); idx = n; kind = 'insert';
    } else if (G.editMode === 'replace' && sel != null) {
      if (sel === 0) return { ok: false, reason: "Start can't be replaced", kind: 'noop' };
      if (base[sel] === type) return { ok: false, reason: `Already a ${label(type)}`, kind: 'noop' };
      pieces = base.slice(); pieces[sel] = type; idx = sel; kind = 'replace';
    } else {
      let at = sel == null ? n : sel + 1;
      if (hasFin && at > n - 1) at = n - 1;
      pieces = base.slice(0, at).concat(type, base.slice(at)); idx = at; kind = 'insert';
    }
    const next = { v: 6, main: pieces, fork: null };
    const v = validate(next);
    return { ...v, track: next, pieces, idx, branch: 'main', kind, note: '', reason: v.ok ? '' : v.reason };
  }

  // --- Forked track ---
  if (type === 'split') return { ok: false, reason: 'Already split: only one fork per track', kind: 'noop' };

  if (type === 'merge') {
    if (t.fork.merged) return { ok: false, reason: 'Routes are already merged', kind: 'noop' };
    const next = serializeTrack(t);
    next.fork.merged = true;
    next.fork.after = ['merge'];
    const v = validate(next);
    return {
      ...v, track: next, idx: 0, branch: 'after', nextRoute: 'after', kind: 'insert',
      note: 'Auto-joined routes with Merge!',
      reason: v.ok ? '' : v.reason,
    };
  }

  // Determine which branch we are editing
  let targetBranch = selValid() ? G.selBranch : G.activeRoute;
  let sel = selValid() ? G.sel : null;
  // Inserting after 'split' at the end of main puts the piece at the start of the active route
  if (targetBranch === 'main' && sel === t.main.length - 1 && G.editMode === 'insert') {
    targetBranch = (G.activeRoute === 'left' || G.activeRoute === 'right') ? G.activeRoute : 'left';
    sel = -1; // insert at index 0 of branch
  }
  if (targetBranch === 'after' && !t.fork.merged) targetBranch = 'left';

  const next = serializeTrack(t);
  const arr = branchArray(next, targetBranch);
  const n = arr.length;
  const hasFin = n > 0 && arr[n - 1] === 'finish';
  let idx, kind;

  if (type === 'finish') {
    if (targetBranch === 'main') return { ok: false, reason: 'Add Finish to a route or after Merge', kind: 'noop' };
    if ((targetBranch === 'left' || targetBranch === 'right') && next.fork.merged) {
      return { ok: false, reason: 'Finish goes After Merge (or delete Merge first)', kind: 'noop' };
    }
    if (hasFin) return { ok: false, reason: `Finish is already on ${targetBranch} route`, kind: 'noop' };
    arr.push('finish'); idx = arr.length - 1; kind = 'insert';
  } else if (G.editMode === 'replace' && sel != null && sel >= 0) {
    if (targetBranch === 'main' && (sel === 0 || sel === n - 1)) return { ok: false, reason: `${arr[sel] === 'start' ? 'Start' : 'Split'} can't be replaced`, kind: 'noop' };
    if (targetBranch === 'after' && sel === 0 && arr[0] === 'merge') return { ok: false, reason: "Merge can't be replaced", kind: 'noop' };
    if (arr[sel] === type) return { ok: false, reason: `Already a ${label(type)}`, kind: 'noop' };
    arr[sel] = type; idx = sel; kind = 'replace';
  } else {
    let at = sel == null ? n : sel + 1;
    if (targetBranch === 'main' && at > n - 1) at = n - 1; // keep 'split' last in main
    if (hasFin && at > n - 1) at = n - 1;
    if (targetBranch === 'after' && arr[0] === 'merge' && at < 1) at = 1;
    arr.splice(at, 0, type); idx = at; kind = 'insert';
  }

  const v = validate(next);
  return { ...v, track: next, idx, branch: targetBranch, kind, note: '', reason: v.ok ? '' : v.reason };
}

function planDelete() {
  const t = curTrack();
  if (!selValid()) return { ok: false, reason: 'Tap a piece to select it first' };
  const br = t.fork ? G.selBranch : 'main';
  if (br === 'main' && G.sel === 0) return { ok: false, reason: "Start can't be deleted" };

  if (!t.fork) {
    const pieces = t.main.slice();
    pieces.splice(G.sel, 1);
    const next = { v: 6, main: pieces, fork: null };
    const v = validate(next);
    return {
      ...v, track: next, idx: Math.min(Math.max(0, G.sel - 1), pieces.length - 1), branch: 'main',
      note: 'Deleted',
      reason: v.ok ? '' : (v.reason.includes('overlap') ? 'Deleting it would make the track overlap' : v.reason),
    };
  }

  const next = serializeTrack(t);
  // Deleting 'split' collapses the fork back to a single road (keeping main + left + after)
  if (br === 'main' && G.sel === next.main.length - 1) {
    const collapsed = next.main.slice(0, -1).concat(next.fork.left, next.fork.merged ? next.fork.after.slice(1) : []);
    const single = { v: 6, main: collapsed, fork: null };
    const v = validate(single);
    return { ...v, track: single, idx: Math.max(0, next.main.length - 2), branch: 'main', note: 'Removed Split (kept Left route)', reason: v.ok ? '' : v.reason };
  }
  // Deleting 'merge' un-merges the fork cleanly while keeping both routes
  if (br === 'after' && G.sel === 0 && next.fork.after[0] === 'merge') {
    next.fork.merged = false; next.fork.after = [];
    const v = validate(next);
    return { ...v, track: next, idx: null, branch: 'left', nextRoute: 'left', note: 'Removed Merge (routes are open)', reason: v.ok ? '' : v.reason };
  }

  const arr = branchArray(next, br);
  arr.splice(G.sel, 1);
  const v = validate(next);
  const newIdx = arr.length > 0 ? Math.min(Math.max(0, G.sel - 1), arr.length - 1) : null;
  return {
    ...v, track: next, idx: newIdx, branch: br, note: 'Deleted',
    reason: v.ok ? '' : (v.reason.includes('overlap') ? 'Deleting it would make the track overlap' : v.reason),
  };
}

function errToast(txt) { toast('⛔ ' + txt, true); msg('⛔ ' + txt); sfx('bad'); }

function commit(track, sel, selBranch, note, nextRoute) {
  G.hist.push({ track: serializeTrack(curTrack()), sel: G.sel, selBranch: G.selBranch, activeRoute: G.activeRoute });
  if (G.hist.length > 100) G.hist.shift();
  const wasStarter = level().id !== 'custom';
  const norm = serializeTrack(track);
  custom.pieces = norm; G.levelIdx = LEVELS.indexOf(custom);
  G.sel = sel; G.selBranch = selBranch || 'main';
  if (nextRoute) G.activeRoute = nextRoute;
  store.set('custom', norm);
  if (wasStarter) toast('Saved as My Track');
  else if (note) toast(note);
  sfx('snap'); rebuildTrack(); afterEdit(); keepSelInView();
}

function addPiece(type) {
  unlockAudio(); G.ghostType = type;
  const pl = planEdit(type);
  if (!pl.ok) { errToast(pl.reason); updateGhost(); return false; }
  commit(pl.track, pl.idx, pl.branch, pl.note || (pl.kind === 'replace' ? 'Replaced' : ''), pl.nextRoute);
  return true;
}
function autoJoinMerge() { return addPiece('merge'); }
function deleteSel() {
  unlockAudio(); const pl = planDelete();
  if (!pl.ok) { errToast(pl.reason); return false; }
  commit(pl.track, pl.idx, pl.branch, pl.note, pl.nextRoute);
  return true;
}
function undo() {
  const h = G.hist.pop();
  if (!h) { toast('Nothing to undo', true); return; }
  custom.pieces = h.track; G.levelIdx = LEVELS.indexOf(custom);
  G.sel = h.sel; G.selBranch = h.selBranch || 'main'; G.activeRoute = h.activeRoute || 'left';
  store.set('custom', h.track); sfx('snap'); rebuildTrack(); afterEdit(); keepSelInView(); toast('Undone');
}
function clearTrack() {
  const t = curTrack();
  if (!t.fork && t.main.length <= 1) { toast('Track is already empty', true); return; }
  commit({ v: 6, main: ['start'], fork: null }, null, 'main', 'Cleared'); frameBuildCamera();
}
function newBlank() {
  unlockAudio();
  const t = curTrack();
  if (level().id === 'custom' && !t.fork && t.main.length <= 1) { toast('Already a blank track', true); return; }
  commit({ v: 6, main: ['start'], fork: null }, null, 'main', 'New blank track'); frameBuildCamera();
}
function selectPiece(i, branch = null) {
  const t = curTrack();
  G.sel = i == null ? null : i;
  if (branch) {
    G.selBranch = branch;
    if (t.fork && (branch === 'left' || branch === 'right' || branch === 'after')) G.activeRoute = branch;
  } else if (!t.fork) {
    G.selBranch = 'main';
  }
  updateSelection(); updateBranchHighlight(); afterEdit();
}

function keepSelInView() {
  const q = selValid() ? selectedPoint() : endPoint();
  const p = q.clone().project(camera);
  const lowEdge = camera.aspect < 0.8 ? -0.2 : -0.35;
  const margin = 0.65;
  if (Math.abs(p.x) > margin || p.y > margin || p.y < lowEdge || p.z > 1) moveViewTo(q);
}

function isTrackComplete(t, lay) {
  if (lay.closed) return true;
  if (!t.fork) return t.main[t.main.length - 1] === 'finish';
  if (t.fork.merged) return t.fork.after.length > 0 && t.fork.after[t.fork.after.length - 1] === 'finish';
  return lay.bothFinish;
}

function afterEdit() {
  const t = curTrack(), lay = layout(t), fin = isTrackComplete(t, lay);
  if (!selValid()) G.sel = null;
  const ins = G.editMode === 'insert';
  $('modeIns').classList.toggle('on', ins); $('modeRep').classList.toggle('on', !ins);

  // Fork bar UI
  const forkBar = $('forkBar');
  if (t.fork) {
    forkBar.classList.remove('hidden');
    $('tabLeft').classList.toggle('on', G.activeRoute === 'left');
    $('tabRight').classList.toggle('on', G.activeRoute === 'right');
    $('tabAfter').classList.toggle('hidden', !t.fork.merged);
    $('tabAfter').classList.toggle('on', G.activeRoute === 'after');
    const gi = gapInfo(t);
    const gapEl = $('gapInfo'), joinBtn = $('btnAutoJoin');
    if (t.fork.merged) {
      gapEl.textContent = 'Merged ⋏ (spline bridge active)';
      gapEl.classList.remove('bad');
      joinBtn.classList.add('hidden');
    } else if (lay.bothFinish) {
      gapEl.textContent = 'Both routes have 🏁 Finish!';
      gapEl.classList.remove('bad');
      joinBtn.classList.add('hidden');
    } else if (gi) {
      joinBtn.classList.remove('hidden');
      const hTxt = gi.heightDiff > 0.1 ? `, Δh ${gi.heightDiff.toFixed(1)}m` : '';
      if (gi.canMerge) {
        gapEl.textContent = `Ends: ${gi.dist.toFixed(1)}m apart${hTxt} · Ready to auto-join`;
        gapEl.classList.remove('bad');
        joinBtn.disabled = false;
      } else {
        gapEl.textContent = `⛔ ${gi.reason}`;
        gapEl.classList.add('bad');
        joinBtn.disabled = false; // allow click so user gets clear toast too
      }
    }
  } else {
    forkBar.classList.add('hidden');
  }

  const count = totalPieceCount(t);
  let status = 'needs 🏁 Finish (or close the loop)';
  if (lay.closed) status = '🔁 circuit ready';
  else if (fin) status = lay.bothFinish ? '🏁 both routes ready' : '🏁 ready';
  else if (t.fork && !t.fork.merged) {
    if (lay.fork.leftHasFinish && !lay.fork.rightHasFinish) status = 'Right route needs 🏁 Finish';
    else if (lay.fork.rightHasFinish && !lay.fork.leftHasFinish) status = 'Left route needs 🏁 Finish';
    else status = 'add 🏁 to both routes, or ⋏ Auto-Join Merge';
  }
  $('buildInfo').textContent = `${count} pieces · ${status}`;

  if (selValid()) {
    const arr = branchArray(t, t.fork ? G.selBranch : 'main');
    const brTag = t.fork ? ` [${G.selBranch}]` : '';
    $('selInfo').innerHTML = `Selected: <b>${arr[G.sel] === 'start' ? 'Start' : label(arr[G.sel])}</b> (#${G.sel}${brTag})`;
  } else {
    $('selInfo').textContent = t.fork ? `Building on ${G.activeRoute.toUpperCase()} route · Tap any piece to select` : 'Tap a track piece to select it';
  }
  $('btnDelete').disabled = !(selValid() && !(G.selBranch === 'main' && G.sel === 0));
  $('btnUndo').disabled = G.hist.length === 0;

  const hint = selValid()
    ? (ins ? 'Palette adds a piece AFTER the selected one. Yellow ghost = fits, red = blocked.' : 'Palette REPLACES the selected piece.')
    : (t.fork && !t.fork.merged && !fin
      ? `Building ${G.activeRoute.toUpperCase()} route. Switch Left/Right tabs, finish both routes, or tap ⋏ Auto-Join Merge.`
      : fin ? 'Palette adds before 🏁 Finish. Tap a piece to edit the middle.' : 'Snap pieces onto the end. Tap a piece to select it.');
  msg(lay.closed && !selValid() ? `Circuit closed! 🔁 ${G.S ? G.S.laps || 3 : 3} laps. ▶ Test race, or tap a piece to edit it.` : fin && !selValid() ? 'Track complete! ▶ Test race, or tap a piece to edit it.' : hint);
  document.querySelectorAll('.piece').forEach((b) => b.classList.toggle('dis', !planEdit(b.dataset.type).ok));
  updateSelection(); updateBranchHighlight(); updateGhost(); hud();
}

function updateSelection() {
  if (G.hl) { world.scene.remove(G.hl); G.hl.traverse((o) => { if (o.geometry) o.geometry.dispose(); }); G.hl = null; }
  if (G.mode !== 'build' || !selValid() || !G.S) return;
  G.hl = buildHighlight(G.S, G.sel, G.S.isFork ? G.selBranch : 'main');
  if (G.hl) world.scene.add(G.hl);
}
function updateBranchHighlight() {
  if (G.branchHl) { world.scene.remove(G.branchHl); G.branchHl.geometry.dispose(); G.branchHl = null; }
  if (G.mode !== 'build' || !G.S || !G.S.isFork) return;
  G.branchHl = buildBranchHighlight(G.S, G.activeRoute);
  if (G.branchHl) world.scene.add(G.branchHl);
}
function updateGhost() {
  if (G.ghost) { world.scene.remove(G.ghost); G.ghost.geometry.dispose(); G.ghost = null; }
  if (G.mode !== 'build') return;
  const pl = planEdit(G.ghostType);
  if (pl.kind === 'noop' || !pl.track) return;
  G.ghost = buildGhost(pl.track, pl.idx, pl.ok, pl.branch || 'main');
  if (G.ghost) world.scene.add(G.ghost);
}

$('btnUndo').onclick = undo; $('btnClear').onclick = clearTrack; $('btnNew').onclick = newBlank;
$('btnDelete').onclick = deleteSel; $('btnTest').onclick = () => enterRace();
$('modeIns').onclick = () => { G.editMode = 'insert'; afterEdit(); };
$('modeRep').onclick = () => { G.editMode = 'replace'; if (!selValid()) toast('Select a piece to replace', true); afterEdit(); };
$('tabLeft').onclick = () => { unlockAudio(); setActiveRoute('left'); };
$('tabRight').onclick = () => { unlockAudio(); setActiveRoute('right'); };
$('tabAfter').onclick = () => { unlockAudio(); setActiveRoute('after'); };
$('btnAutoJoin').onclick = () => { unlockAudio(); autoJoinMerge(); };

// tap / click a placed piece to select it (works across all fork branches!)
const ray = new THREE.Raycaster(), ndc = new THREE.Vector2(), downs = new Map();
canvas.addEventListener('pointerdown', (e) => { downs.set(e.pointerId, { x: e.clientX, y: e.clientY, t: performance.now(), multi: downs.size > 0 }); if (downs.size > 1) downs.forEach((d) => (d.multi = true)); });
canvas.addEventListener('pointercancel', (e) => downs.delete(e.pointerId));
canvas.addEventListener('pointerup', (e) => {
  const d = downs.get(e.pointerId); downs.delete(e.pointerId);
  if (!d || d.multi || G.mode !== 'build') return;
  if (Math.hypot(e.clientX - d.x, e.clientY - d.y) > 8 || performance.now() - d.t > 600) return;
  unlockAudio(); pickAt(e.clientX, e.clientY);
});
function pickAt(cx, cy) {
  const r = canvas.getBoundingClientRect();
  ndc.set(((cx - r.left) / r.width) * 2 - 1, -((cy - r.top) / r.height) * 2 + 1);
  camera.updateMatrixWorld(); ray.setFromCamera(ndc, camera);
  const S = G.S;
  let bestHit = null, bs = 1e9;
  const segs = S.allSegments || [S];
  for (const seg of segs) {
    for (let i = 0; i < seg.n; i += 2) {
      const p = seg.pos[i], lat = Math.sqrt(ray.ray.distanceSqToPoint(p)), cd = ray.ray.origin.distanceTo(p);
      if (lat > Math.max(0.9, cd * 0.035)) continue;
      const score = lat / Math.max(0.9, cd * 0.035) + cd * 0.004;
      if (score < bs) {
        bs = score;
        const localPi = seg.piece[i];
        const pc = seg.placed[localPi];
        bestHit = S.isFork && pc ? { branch: pc.branch, index: pc.index } : { branch: 'main', index: localPi };
      }
    }
  }
  if (!bestHit) { if (G.sel != null) selectPiece(null); return; }
  if (bestHit.index === G.sel && (!S.isFork || bestHit.branch === G.selBranch)) { selectPiece(null); return; }
  sfx('snap'); selectPiece(bestHit.index, bestHit.branch);
}

// ---------- modes ----------
function setTrackSceneVisible(v) { world.scene.visible = v; }
function loadLevel(idx, mode) {
  G.levelIdx = idx; G.sel = null; G.selBranch = 'main'; G.activeRoute = 'left'; G.hist = []; hideResult();
  if (level().type === 'space') { enterSpace(); return; }
  rebuildTrack();
  if (mode === 'build') enterBuild(); else enterRace();
}
function enterBuild() {
  V.goal = null;
  if (level().type === 'space') { G.levelIdx = LEVELS.indexOf(custom); }
  G.mode = 'build'; hideResult(); setTrackSceneVisible(true);
  rebuildTrack(); controls.enabled = true; world.grid.visible = true;
  G.carMesh.visible = true; resetCar(G.car, G.S, 0, 0); placeCarMesh(true);
  setRivalsVisible(false);
  frameBuildCamera(); showPanels(); afterEdit(); $('time').textContent = '0.00';
}
function enterRace() {
  if (level().type === 'space') { enterSpace(); return; }
  if (V.top) toggleTopView(false);
  V.goal = null; controls.enableRotate = true;
  G.mode = 'race'; hideResult(); setTrackSceneVisible(true);
  updateFog();
  controls.enabled = false; world.grid.visible = false;
  rebuildTrack(); showPanels(); restartRace();
}
function restartRace() {
  const R = G.race; Object.assign(R, { state: 'ready', time: 0, loops: 0, jumps: 0, boosts: 0, respawns: 0, finishCount: 0, resultsShown: false, playerFinishT: null });
  G.laneManual = false; G.loopCamBlend = 0; G.activeLoopInfo = null; G.camLatOff = 0.85;
  setupGrid(); placeCarMesh(true); snapCam();
  Object.assign(G.car, { abT: 0, abPieces: AB_PIECES, abKey: null, abUses: 0 }); G.abReq = false;
  const t = curTrack(), lay = layout(t), fin = isTrackComplete(t, lay);
  const split = G.S.hasSplit ? ' At ⋎ splits steer ← → to pick your route!' : '';
  const rivals = ` ${G.aiCount} AI rival${G.aiCount > 1 ? 's' : ''}: steer ← → to pass.`;
  msg((G.S.closed ? `Circuit, ${G.S.laps} laps! Hold ▶ Gas (↑) to go!`
    : fin ? 'Hold ▶ Gas (↑) to go!' : 'This track has no 🏁 Finish yet — open 🔧 Build to add one.') + (fin || G.S.closed ? split + rivals : ''));
  updateLaneUI();
  hideResult(); hud();
}
function enterSpace() {
  G.levelIdx = LEVELS.findIndex((l) => l.type === 'space');
  G.mode = 'space'; controls.enabled = false; hideResult();
  space.reset(); space.camera.position.set(3, -6, 60); msg(space.msg); showPanels();
  $('time').textContent = '0.00';
}
function restart() { if (G.mode === 'space') enterSpace(); else if (G.mode === 'race') restartRace(); else clearTrack(); }

$('btnBuild').onclick = () => { unlockAudio(); enterBuild(); };
$('btnRace').onclick = () => { unlockAudio(); G.mode === 'space' ? enterSpace() : enterRace(); };
$('btnRestart').onclick = () => { unlockAudio(); restart(); };

// ---------- results ----------
function showResult(title, body, nextOk = true) {
  $('resTitle').textContent = title; $('resBody').innerHTML = body;
  $('resNext').classList.toggle('hidden', !nextOk); $('result').classList.remove('hidden');
}
function hideResult() { $('result').classList.add('hidden'); }
$('resAgain').onclick = () => { hideResult(); G.mode === 'space' ? enterSpace() : restartRace(); };
$('resNext').onclick = () => { loadLevel((G.levelIdx + 1) % LEVELS.length); };
$('resBuild').onclick = () => enterBuild();

const ORD = ['1st', '2nd', '3rd', '4th', '5th', '6th', '7th', '8th'];
function recordFinish(car) {
  const R = G.race;
  if (car.finishTime != null) return;
  car.finishTime = R.time; car.finishPlace = ++R.finishCount;
}
function standingsTable() {
  const order = raceOrder();
  const rows = order.map((c, k) => {
    const place = c.finishPlace || (k + 1);
    const t = c.finishTime != null ? fmt(c.finishTime) : '<i>racing…</i>';
    const col = '#' + c.color.toString(16).padStart(6, '0');
    return `<tr class="${c.idx === 0 ? 'me' : ''}"><td>${ORD[place - 1] || place}</td><td><span class="dot" style="background:${col}"></span>${c.idx === 0 ? 'You' : `${c.name} #${c.num}`}</td><td>${t}</td></tr>`;
  }).join('');
  return `<table class="standtbl"><tbody>${rows}</tbody></table>`;
}
function finishRace() {
  const R = G.race; R.state = 'done'; R.playerFinishT = R.time; sfx('win');
  const t = R.time, key = bestKey(), prev = G.best[key];
  const newBest = prev == null || t < prev; if (newBest) G.best[key] = t;
  const place = G.car.finishPlace || 1, n = G.cars.length;
  const bonus = Math.max(0, (n - place)) * 150 + (place === 1 ? 500 : 0);
  const pts = Math.max(100, Math.round(2000 - t * 80)) + R.loops * 100 + R.jumps * 150 + R.boosts * 25 - R.respawns * 100 + bonus;
  G.score += Math.max(50, pts); store.set('score', G.score); store.set('best', G.best);
  R.pts = Math.max(50, pts); R.newBest = newBest;
  showRaceResult();
  hud();
}
function showRaceResult() {
  const R = G.race, t = R.playerFinishT, place = G.car.finishPlace || 1, n = G.cars.length;
  const title = place === 1 ? (R.newBest ? 'You won! New best! 🏆' : 'You won! 🏆') : `${ORD[place - 1]} place! 🏁`;
  showResult(title,
    `Finished <b>${ORD[place - 1]}</b> of ${n} · Time <b>${fmt(t)}</b> (best ${fmt(G.best[bestKey()])})${G.S.closed ? ` · ${G.S.laps} laps` : ''}<br>${standingsTable()}Loops ${R.loops} · Jumps ${R.jumps} · Boosts ${R.boosts}${R.respawns ? ` · Crashes ${R.respawns}` : ''} · +${R.pts} points`);
}

// ---------- v4: rivals, grid, standings ----------
function setRivalsVisible(v) {
  G.rivals.forEach((r) => { r.mesh.visible = v; r.marker.visible = v; });
  G.markers[0].visible = v && G.mode === 'race';
}
function syncRivals() {
  while (G.rivals.length > G.aiCount) {
    const r = G.rivals.pop(); world.scene.remove(r.mesh); world.scene.remove(r.marker);
  }
  while (G.rivals.length < G.aiCount) {
    const k = G.rivals.length, P = AI_ROSTER[k];
    const car = makeCar(); car.idx = k + 1; car.ai = true; car.prof = P; car.name = P.name; car.num = P.num; car.color = P.color;
    car.prefRel = ((k % 3) - 1) * 0.35;
    const mesh = decorateCar(buildCar(P.color), P.num, 0xffffff);
    const marker = buildMarker(P.color, P.num, false);
    world.scene.add(mesh); world.scene.add(marker);
    G.rivals.push({ car, mesh, marker });
  }
  G.cars = [G.car].concat(G.rivals.map((r) => r.car));
  G.carMeshes = [G.carMesh].concat(G.rivals.map((r) => r.mesh));
  G.markers = [G.markers[0]].concat(G.rivals.map((r) => r.marker));
}
function setupGrid() {
  syncRivals();
  const n = G.cars.length, S = G.S;
  const trunk = S.isFork ? S.trunk : S;
  // Keep v5 spacing on single roads; compress only when a fork starts too close to the start.
  const rows = Math.max(1, Math.ceil(n / 2) - 1);
  const maxGridS = S.isFork ? Math.max(0.6, trunk.total - 1.2) : Infinity;
  const spacing = S.isFork ? Math.min(2.3, Math.max(0, maxGridS - 0.6) / Math.max(1, rows)) : 2.3;
  G.raceNo = (G.raceNo || 0) + 1;
  const slot = (k) => ({ row: Math.floor(k / 2), col: k % 2 === 0 ? -0.62 : 0.62 });
  G.cars.forEach((car, i) => {
    const k = i === 0 ? n - 1 : i - 1;
    const { row, col } = slot(k);
    car.lap = 0; car.wantLane = 1; car.laneManual = false; car.pace = 1; car.splitCount = 0; car.aiSplitFor = -1; car.passT = 0;
    car.aiRace = G.raceNo;
    car.gridS = Math.min(maxGridS, 0.6 + row * spacing); car.gridLat = col;
    resetCar(car, S, car.gridS, 0, col, 'trunk');
  });
  setRivalsVisible(G.mode === 'race');
  updateRaceHud();
}
function progressOf(car) { return trackProgress(G.S, car); }
function raceOrder() {
  return G.cars.slice().sort((a, b) => {
    const af = a.finishTime != null, bf = b.finishTime != null;
    if (af && bf) return a.finishPlace - b.finishPlace;
    if (af) return -1;
    if (bf) return 1;
    return progressOf(b) - progressOf(a);
  });
}
let hudTick = 0;
function updateRaceHud() {
  if (G.mode !== 'race' || !G.S) return;
  const order = raceOrder(), n = G.cars.length;
  const rank = G.car.finishPlace || (order.indexOf(G.car) + 1);
  $('pos').textContent = `${rank}/${n}`;
  const lapStat = $('lapStat');
  if (G.S.closed) { lapStat.classList.remove('hidden'); $('lap').textContent = `${Math.min(G.S.laps, G.car.lap + 1)}/${G.S.laps}`; }
  else lapStat.classList.add('hidden');
  $('aiCount').textContent = G.aiCount;
  $('aiMinus').disabled = G.aiCount <= 1; $('aiPlus').disabled = G.aiCount >= 7;
  const strip = $('standings');
  strip.innerHTML = order.map((c, k) => {
    const col = '#' + c.color.toString(16).padStart(6, '0');
    const place = c.finishPlace || (k + 1);
    return `<span class="sb${c.idx === 0 ? ' me' : ''}" title="${c.idx === 0 ? 'You' : c.name}"><i>${place}</i><b style="background:${col}">${c.num}</b></span>`;
  }).join('');

  // Split approach arrow indicator
  const arr = $('splitArrow');
  if (G.S.isFork && G.car.seg === 'trunk' && G.race.state === 'go' && (G.S.trunk.total - G.car.s) < 16) {
    const left = G.car.wantLane < 0;
    arr.textContent = left ? '⋎ FORK AHEAD · ◀ LEFT ROUTE' : '⋎ FORK AHEAD · RIGHT ROUTE ▶';
    arr.classList.toggle('right', !left);
    arr.classList.remove('hidden');
  } else {
    arr.classList.add('hidden');
  }
}
function setAiCount(n) {
  n = Math.min(7, Math.max(1, n | 0));
  if (n === G.aiCount) return;
  G.aiCount = n; store.set('ai', n);
  $('aiCount').textContent = n;
  if (G.mode === 'race') { restartRace(); toast(`${n} AI car${n > 1 ? 's' : ''}`); }
  else syncRivals();
}
$('aiMinus').onclick = () => { unlockAudio(); setAiCount(G.aiCount - 1); };
$('aiPlus').onclick = () => { unlockAudio(); setAiCount(G.aiCount + 1); };

// ---------- race simulation ----------
function respawn(car) {
  const seg = segPath(G.S, car.seg);
  const segName = car.seg;
  let p = Math.max(0, car.lastPiece - 1);
  if (seg.types[car.lastPiece] === 'loop') {
    let q = p;
    while (q > 0 && p - q < 3 && seg.types[q] !== 'booster') q--;
    if (seg.types[q] === 'booster') p = q;
  }
  const s = (seg.pieceStart[p] || 0) * seg.ds;
  const lap = car.lap;
  resetCar(car, G.S, s, 19, 0, segName);
  car.lap = lap;
}
function stepRace() {
  const R = G.race, car = G.car, S = G.S;
  if (R.state === 'ready') { if (G.input.gas) { R.state = 'go'; toast('GO!'); sfx('go'); msg(''); } else return; }
  if (R.state !== 'go' && R.state !== 'done') return;
  R.time += DT;
  const racing = R.state === 'go';
  for (const c of G.cars) {
    let input;
    if (c.idx === 0) input = racing ? G.input : { gas: 0, brake: 1, steer: 0 };
    else input = aiDrive(c, G.cars, S, R.time);
    if (c.finished && c.mode === 'track') input = { gas: 0, brake: c.v > 0.5 ? 1 : 0, steer: 0 };
    stepCar(c, S, input);
  }
  // v7 afterburner (player only)
  if (G.abReq) { G.abReq = false; if (racing && fireAfterburner(car)) { toast('AFTERBURNER!'); whoosh(); } }
  if (racing) trackAfterburnerPieces(car, S);
  const hits = resolveBumps(G.cars, S);
  updateSlipstream(G.cars, S);
  if (hits.some(([i, j]) => i === 0 || j === 0) && G.car.bumpCd <= 0) { G.car.bumpCd = 0.5; }

  for (const e of car.events) {
    if (e === 'boost') { if (racing) R.boosts++; toast('BOOST!'); sfx('boost'); }
    if (e === 'loopDone') { if (racing) R.loops++; toast('LOOP!'); sfx('loop'); }
    if (e === 'launch') R.inJump = true;
    if (e === 'landed' || (e === 'reattach' && R.inJump)) { R.inJump = false; if (racing) R.jumps++; toast('BIG AIR!'); sfx('land'); }
    if (e === 'launch') sfx('jump');
    if (e === 'crash') { toast('CRASH!'); sfx('crash'); msg(car.crashMsg + ' Respawning…'); }
    if (e === 'lap' && !car.finished && car.lap < S.laps) { toast(`LAP ${car.lap + 1}/${S.laps}`); sfx('loop'); msg(`Lap ${car.lap + 1} of ${S.laps}`); }
    if (e === 'split') { toast(car.laneSide < 0 ? '← LEFT ROUTE' : 'RIGHT ROUTE →'); }
    if (e === 'merge') { if (!car.laneManual) car.wantLane = -car.wantLane; car.laneManual = false; G.laneManual = false; updateLaneUI(); }
    if (e === 'finish') { recordFinish(car); if (racing) finishRace(); }
  }
  car.events.length = 0;

  for (const c of G.rivals.map((r) => r.car)) {
    for (const e of c.events) {
      if (e === 'merge') { c.splitCount++; if (!c.laneManual) c.wantLane = -c.wantLane; }
      if (e === 'finish') recordFinish(c);
    }
    c.events.length = 0;
    if (c.mode === 'crash' && c.crashT > 1.3) respawn(c);
  }
  if (car.mode === 'crash' && car.crashT > 1.3) {
    if (racing) R.respawns++;
    respawn(car); placeCarMesh(true); snapCam(); msg("Back on track with a helpful push!");
    setTimeout(() => { if (G.race.state === 'go' && G.car.mode === 'track') msg(''); }, 1800);
  }
  if (R.state === 'done' && !R.resultsShown) {
    const allDone = G.cars.every((c) => c.finishTime != null);
    if (allDone || R.time - R.playerFinishT > 25) R.resultsShown = true;
    if ((hudTick++ % 15) === 0 || R.resultsShown) showRaceResult();
  }
  if ((hudTick++ % 6) === 0) updateRaceHud();
}

// ---------- car + v6 chase & loop-profile camera visuals ----------
const _m = new THREE.Matrix4(), _q = new THREE.Quaternion(), _side = new THREE.Vector3();
const _up = new THREE.Vector3(0, 1, 0);

// v6: compute exact concave-curve sagitta lift so wheels sit flush on loops and neither wheels nor nose poke through.
export function loopCurvatureLift(kUp) {
  const k = Math.max(0, kUp || 0);
  if (k <= 0.01) return 0.015;
  const R = 1 / k;
  const sag = (z) => (z < R ? R - Math.sqrt(R * R - z * z) : z * z * k * 0.5);
  return Math.max(sag(0.58), sag(1.04) - 0.18) + 0.032;
}

function placeCarMesh(snap) {
  placeOne(G.car, G.carMesh, snap);
  G.markers[0].visible = G.mode === 'race';
  placeMarker(G.markers[0], G.carMesh);
  if (G.mode === 'race') G.rivals.forEach((r) => {
    placeOne(r.car, r.mesh, snap); placeMarker(r.marker, r.mesh); r.mesh.userData.glow.visible = !!r.car._boosting;
    r.marker.visible = r.mesh.visible;
    const ndc = r.mesh.position.clone().project(camera);
    if (ndc.z > 1 || ndc.y < -0.82) r.marker.visible = false;
  });
}
function placeMarker(marker, mesh) {
  marker.position.copy(mesh.position); marker.position.y += marker.userData.base + 0.12 * Math.sin(performance.now() / 250);
  marker.quaternion.identity();
  const badge = marker.children[0];
  if (badge && badge.userData.badge) {
    badge.quaternion.copy(camera.quaternion);
    const dist = camera.position.distanceTo(marker.position);
    badge.scale.setScalar(0.62 * Math.min(1.15, Math.max(0.55, dist / 9)));
  } else if (badge && badge.isMesh) marker.rotation.y = performance.now() / 600;
}
function placeOne(car, mesh, snap) {
  if (car.mode === 'track' || car.mode === 'done') {
    _side.crossVectors(car.T, car.U).normalize();
    _m.makeBasis(_side, car.U, car.T.clone().negate()); _q.setFromRotationMatrix(_m);
    const lift = loopCurvatureLift(car.kUp);
    mesh.position.copy(car.pos).addScaledVector(car.U, lift);
    // v6: zero-lag exact track orientation so high-speed loops never pitch-lag into the track
    mesh.quaternion.copy(_q);
    return;
  } else if (car.mode === 'air') {
    const f = car.vel.clone().normalize(), up = new THREE.Vector3(0, 1, 0);
    up.addScaledVector(f, -up.dot(f)).normalize(); _side.crossVectors(f, up);
    _m.makeBasis(_side, up, f.negate()); _q.setFromRotationMatrix(_m);
    mesh.position.copy(car.pos);
  } else {
    mesh.position.copy(car.pos); mesh.rotateX(0.2); mesh.rotateZ(0.13); return;
  }
  if (snap) mesh.quaternion.copy(_q); else mesh.quaternion.slerp(_q, 0.35);
}

// Detect if player car is inside or just approaching a loop on its current segment.
function findNearbyLoop() {
  const car = G.car, S = G.S;
  if (!S || car.mode !== 'track') return null;
  const seg = segPath(S, car.seg);
  if (!seg.loopCenters || seg.loopCenters.size === 0) return null;
  const i = Math.min(seg.n - 1, Math.max(0, Math.floor(car.s / seg.ds)));
  const pi = seg.piece[i];
  if (seg.loopCenters.has(pi)) return seg.loopCenters.get(pi);
  // Look ~3.5m ahead so the camera starts pulling out smoothly before entry
  const iAhead = Math.min(seg.n - 1, i + Math.round(3.5 / seg.ds));
  const piAhead = seg.piece[iAhead];
  if (seg.loopCenters.has(piAhead)) return seg.loopCenters.get(piAhead);
  return null;
}

function camHeading() {
  const car = G.car, S = G.S;
  const seg = segPath(S, car.seg);
  const pi = seg.piece[Math.min(seg.n - 1, Math.max(0, Math.floor(car.s / seg.ds)))];
  if (seg.types[pi] === 'loop' && car.mode === 'track' && seg.loopCenters && seg.loopCenters.has(pi)) {
    return seg.loopCenters.get(pi).fwd.clone();
  }
  const src = car.mode === 'track' ? car.T : car.vel;
  const h = new THREE.Vector3(src.x, 0, src.z);
  return h.lengthSq() > 0.05 ? h.normalize() : null;
}

function chaseTarget() {
  const portrait = camera.aspect < 0.8;
  // v6: higher chase camera + slight lateral offset for clearer view of car & road ahead
  const back = portrait ? 9.4 : 7.0;
  const upH = portrait ? 5.4 : 4.1;
  const p = G.car.mode === 'crash' ? G.car.pos : G.carMesh.position;
  const right = new THREE.Vector3().crossVectors(G.camHead, _up).normalize();
  const lat = G.camLatOff * (portrait ? 0.85 : 1.0);
  const normalPos = p.clone()
    .addScaledVector(G.camHead, -back)
    .addScaledVector(right, lat)
    .add(new THREE.Vector3(0, upH, 0));
  const normalLook = p.clone()
    .addScaledVector(G.camHead, 3.0)
    .add(new THREE.Vector3(0, 0.55, 0));

  const b = G.loopCamBlend;
  if (b > 1e-3 && G.activeLoopInfo) {
    const info = G.activeLoopInfo;
    const smB = b * b * (3 - 2 * b);
    const sideDist = portrait ? 12.0 : 9.8;
    const upLoop = portrait ? 4.2 : 3.2;
    const loopPos = info.center.clone()
      .addScaledVector(info.side, sideDist)
      .addScaledVector(info.fwd, -2.2)
      .add(new THREE.Vector3(0, upLoop, 0));
    const loopLook = info.center.clone().lerp(p, 0.35);
    return {
      pos: normalPos.lerp(loopPos, smB),
      look: normalLook.lerp(loopLook, smB),
    };
  }
  return { pos: normalPos, look: normalLook };
}

// Keep camera outside all track geometry (never clips through decks or loops).
function enforceCameraClearance(pos) {
  if (!G.S) return;
  const segs = G.S.allSegments || [G.S];
  const minClear = 1.45;
  const minClearSq = minClear * minClear;
  for (const seg of segs) {
    for (let i = 0; i < seg.n; i += 4) {
      const tp = seg.pos[i];
      const dx = pos.x - tp.x, dy = pos.y - tp.y, dz = pos.z - tp.z;
      const d2 = dx * dx + dy * dy + dz * dz;
      if (d2 < minClearSq) {
        const d = Math.sqrt(d2) || 0.01;
        const push = minClear - d + 0.15;
        if (dy >= -0.2) pos.y += push;
        else { pos.x += (dx / d) * push; pos.y += push * 0.7; pos.z += (dz / d) * push; }
      }
    }
  }
  if (pos.y < 0.8) pos.y = 0.8;
}

const camLook = new THREE.Vector3();
function snapCam() {
  const h = camHeading(); if (h) G.camHead.copy(h);
  const c = chaseTarget();
  camera.position.copy(c.pos); enforceCameraClearance(camera.position);
  camLook.copy(c.look); camera.lookAt(camLook);
}
function updateChaseCam(dt) {
  const h = camHeading(); if (h) G.camHead.lerp(h, Math.min(1, dt * 4)).normalize();

  // Gentle curve-outside lateral offset (base +0.85 right, nudged slightly outside turns)
  let targetLat = 0.85;
  if (G.S && G.car.mode === 'track') {
    const seg = segPath(G.S, G.car.seg);
    const i = Math.min(seg.n - 1, Math.max(0, Math.floor(G.car.s / seg.ds)));
    const kS = seg.kSide[i] || 0;
    targetLat = Math.max(0.78, Math.min(1.0, 0.9 - kS * 0.5));
  }
  G.camLatOff += (targetLat - G.camLatOff) * Math.min(1, dt * 2.5);

  // Smooth loop profile camera blend
  const loopInfo = findNearbyLoop();
  if (loopInfo) {
    G.activeLoopInfo = loopInfo;
    G.loopCamBlend = Math.min(1, G.loopCamBlend + dt * 2.2);
  } else {
    G.loopCamBlend = Math.max(0, G.loopCamBlend - dt * 2.0);
  }

  const c = chaseTarget(), k = 1 - Math.exp(-dt * 4.5);
  const step = c.pos.clone().sub(camera.position).multiplyScalar(k);
  const carSpeed = Math.max(Math.abs(G.car.v), G.car.mode === 'track' ? 0 : G.car.vel.length());
  const maxStep = (carSpeed + 16) * dt; // keep up with boosted cars while smoothing camera transitions
  if (step.length() > maxStep) step.setLength(maxStep);
  camera.position.add(step);
  enforceCameraClearance(camera.position);
  camLook.lerp(c.look, Math.min(1, dt * 8));
  camera.lookAt(camLook);
  const v = Math.abs(G.car.v);
  camera.fov += ((55 + Math.min(16, v * 0.55)) - camera.fov) * Math.min(1, dt * 3);
  camera.updateProjectionMatrix();
}

// ---------- v5 slipstream visuals ----------
const slipLines = (() => {
  const g = new THREE.Group(); g.visible = false;
  const mat = new THREE.MeshBasicMaterial({ color: 0xbff6ff, transparent: true, opacity: 0.55, depthWrite: false });
  for (const [x, y, len] of [[-0.62, 0.25, 2.2], [0.62, 0.25, 2.2], [-0.4, 0.62, 1.5], [0.4, 0.62, 1.5]]) {
    const m = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.05, len), mat); m.position.set(x, y, 0.6 + len / 2 - 0.8); g.add(m);
  }
  world.scene.add(g); return g;
})();
let slipShown = 0;
function updateSlipVisual(dt) {
  const c = G.car, on = G.mode === 'race' && c.mode === 'track' && (c.slip || 0) > 0.05 && !c.finished;
  slipShown += ((on ? c.slip : 0) - slipShown) * Math.min(1, dt * 10);
  slipLines.visible = slipShown > 0.05;
  if (slipLines.visible) {
    slipLines.position.copy(G.carMesh.position); slipLines.quaternion.copy(G.carMesh.quaternion);
    const ph = (performance.now() / 90) % 1;
    slipLines.children.forEach((m, i) => { m.position.z = 0.4 + ((ph + i * 0.25) % 1) * 1.6; });
    slipLines.scale.setScalar(0.8 + 0.3 * slipShown);
  }
  const tag = $('slipTag');
  tag.classList.toggle('hidden', !(on && G.race.state === 'go'));
  tag.style.opacity = String(0.55 + 0.45 * slipShown);
}

// ---------- input ----------
const keys = new Set();
window.addEventListener('keydown', (e) => {
  unlockAudio();
  const k = e.key.toLowerCase(); keys.add(k);
  if ([' ', 'arrowup', 'arrowdown', 'arrowleft', 'arrowright'].includes(k)) e.preventDefault();
  if (k === 'r' && G.mode !== 'build') restart();
  if (G.mode === 'race' && (k === 'arrowleft' || k === 'a')) chooseLane(-1);
  if (G.mode === 'race' && (k === 'arrowright' || k === 'd')) chooseLane(1);
  if (k === 'b' && G.mode === 'space') enterBuild();
  // v7: B (or Shift) fires the afterburner during a race
  if ((k === 'b' || k === 'shift') && G.mode === 'race' && !e.repeat) G.abReq = true;
  if (G.mode === 'build') {
    if (KEY_PIECE[k]) addPiece(KEY_PIECE[k]);
    if (k === '[') setActiveRoute('left');
    if (k === ']') setActiveRoute('right');
    if (k === 'z') undo();
    if (k === 'delete' || k === 'backspace') deleteSel();
    if (k === 'q') { G.editMode = G.editMode === 'insert' ? 'replace' : 'insert'; afterEdit(); }
    if (k === 'escape') selectPiece(null);
    if (k === 'arrowleft' || k === 'arrowright') {
      const t = curTrack();
      const br = t.fork ? (selValid() ? G.selBranch : G.activeRoute) : 'main';
      const arr = branchArray(t, br);
      const n = arr.length, d = k === 'arrowright' ? 1 : -1;
      if (n > 0) selectPiece(selValid() ? Math.min(n - 1, Math.max(0, G.sel + d)) : (d > 0 ? 0 : n - 1), br);
    }
    if (k === 'enter') enterRace();
    if (k === 'f') fitTrack();
    if (k === 't') toggleTopView();
    if (k === 'g') goToSelected();
    if (['w', 'a', 's', 'd', '+', '=', '-', '_'].includes(k)) V.goal = null;
  }
  if (G.mode === 'space') {
    if (k === 'arrowleft' || k === 'a') space.adjust(3, 0);
    if (k === 'arrowright' || k === 'd') space.adjust(-3, 0);
    if (k === 'arrowup' || k === 'w') space.adjust(0, 0.4);
    if (k === 'arrowdown' || k === 's') space.adjust(0, -0.4);
    if ((k === ' ' || k === 'enter') && !e.repeat) spaceAction();
  }
});
window.addEventListener('keyup', (e) => keys.delete(e.key.toLowerCase()));
window.addEventListener('blur', () => keys.clear());
const touch = { gas: false, brake: false, left: false, right: false };
function hold(btn, name) {
  const on = (e) => { e.preventDefault(); unlockAudio(); touch[name] = true; btn.classList.add('down'); };
  const off = () => { touch[name] = false; btn.classList.remove('down'); };
  btn.addEventListener('pointerdown', on); btn.addEventListener('pointerup', off);
  btn.addEventListener('pointerleave', off); btn.addEventListener('pointercancel', off);
}
hold($('btnGas'), 'gas'); hold($('btnBrake'), 'brake');
$('btnBoost').addEventListener('pointerdown', (e) => { e.preventDefault(); unlockAudio(); if (G.mode === 'race') G.abReq = true; });
function chooseLane(side) {
  G.car.wantLane = side; G.car.laneManual = true; G.laneManual = true; updateLaneUI();
  if (G.car.laneLocked && G.car.laneSide !== side) toast('Route set for the next split');
}
function updateLaneUI() {
  $('btnLaneL').classList.toggle('on', touch.left); $('btnLaneR').classList.toggle('on', touch.right);
}
for (const [id, name, side] of [['btnLaneL', 'left', -1], ['btnLaneR', 'right', 1]]) {
  const b = $(id);
  b.addEventListener('pointerdown', (e) => { e.preventDefault(); unlockAudio(); touch[name] = true; chooseLane(side); });
  const off = () => { touch[name] = false; updateLaneUI(); };
  b.addEventListener('pointerup', off); b.addEventListener('pointerleave', off); b.addEventListener('pointercancel', off);
}
document.querySelectorAll('#spaceCtl .sm').forEach((b) => b.addEventListener('pointerdown', (e) => {
  e.preventDefault(); space.adjust(+(b.dataset.a || 0), +(b.dataset.p || 0));
}));
$('btnLaunch').addEventListener('pointerdown', (e) => { e.preventDefault(); unlockAudio(); spaceAction(); });
function readInput() {
  G.input.gas = (touch.gas || keys.has('arrowup') || keys.has('w') || keys.has(' ')) ? 1 : 0;
  G.input.brake = (touch.brake || keys.has('arrowdown') || keys.has('s')) ? 1 : 0;
  const L = touch.left || keys.has('arrowleft') || keys.has('a'), Rr = touch.right || keys.has('arrowright') || keys.has('d');
  G.input.steer = G.mode === 'race' ? (L ? -1 : 0) + (Rr ? 1 : 0) : 0;
}
function spaceAction() {
  if (space.state === 'won' || space.state === 'lost') { enterSpace(); return; }
  const r = space.action(); if (r === 'launch') sfx('jump'); if (r === 'boost') { sfx('boost'); toast('NUDGE!'); }
  msg(space.msg + (space.state === 'fly' ? ` Boosts left: ${space.boosts}` : ''));
}
function spaceEvent(ev) {
  msg(space.msg);
  const key = 'space', t = space.t;
  if (ev === 'won') {
    sfx('win'); const prev = G.best[key]; if (prev == null || t < prev) G.best[key] = t;
    const pts = 1500 + space.boosts * 200; G.score += pts; store.set('score', G.score); store.set('best', G.best);
    showResult('Orbit master! 🪐', `Landed on the pad after <b>${fmt(t)}</b> of flight.<br>Boosts left ${space.boosts} · +${pts} points`);
  } else {
    sfx('crash'); setTimeout(() => showResult('So close! 💫', space.msg + '<br>Tip: the dashed line shows where gravity pulls you. Tweak angle & power.', false), 700);
  }
  hud();
}

// ---------- v7 afterburner HUD + exhaust flame ----------
function updateBoostHud() {
  const c = G.car, m = $('boostMeter'), b = $('btnBoost');
  const burning = c.abT > 0;
  const ready = !burning && c.abPieces >= AB_PIECES && !c.finished && G.race.state !== 'done';
  const frac = burning ? c.abT / 1.5 : Math.min(1, c.abPieces / AB_PIECES);
  const fill = $('boostFill');
  fill.style.width = (frac * 100).toFixed(0) + '%';
  m.classList.toggle('ready', ready);
  m.classList.toggle('burning', burning);
  $('boostLbl').textContent = burning ? 'BURN' : ready ? 'READY' : `${Math.min(AB_PIECES, c.abPieces)}/${AB_PIECES}`;
  if (b) { b.classList.toggle('ready', ready); b.classList.toggle('burning', burning); b.disabled = !ready; }
  const fl = G.carMesh.userData.flame;
  if (fl) {
    fl.visible = burning && G.mode === 'race';
    if (fl.visible) {
      const t = performance.now() / 1000, f = 0.85 + 0.25 * Math.sin(t * 47) + 0.1 * Math.sin(t * 83);
      fl.scale.set(1, 1, 1); fl.children.forEach((p) => p.scale.set(1, 1, f * (0.75 + 0.25 * c.abT / 1.5)));
    }
  }
}

// ---------- main loop ----------
function resize() {
  const w = window.innerWidth, h = window.innerHeight;
  renderer.setSize(w, h, false);
  camera.aspect = w / h; camera.updateProjectionMatrix();
  space.camera.aspect = w / h; space.camera.updateProjectionMatrix();
}
window.addEventListener('resize', resize); resize();

let last = performance.now();
function frame(now) {
  const dt = Math.min(0.1, (now - last) / 1000); last = now;
  readInput();
  G.acc += dt;
  let steps = 0;
  while (G.acc >= DT && steps < 24) {
    if (G.mode === 'race') stepRace();
    if (G.mode === 'space') { const ev = space.step(); if (ev) spaceEvent(ev); }
    G.acc -= DT; steps++;
  }
  if (steps >= 24) G.acc = 0;
  if (G.mode === 'space') {
    space.frame(dt); $('time').textContent = space.t.toFixed(2);
    renderer.render(space.scene, space.camera);
  } else {
    if (G.mode === 'race') {
      placeCarMesh(false); updateChaseCam(dt);
      $('time').textContent = raceClock().toFixed(2);
      updateBoostHud();
      updateSlipVisual(dt);
      $('spd').textContent = Math.round(Math.abs(G.car.mode === 'track' ? G.car.v : G.car.vel.length()) * 12);
      G.carMesh.userData.glow.visible = !!G.car._boosting;
      G.carMesh.userData.wheels.forEach((w) => (w.rotation.x -= G.car.v * dt / 0.17));
      G.rivals.forEach((r) => r.mesh.userData.wheels.forEach((w) => (w.rotation.x -= r.car.v * dt / 0.17)));
      if (G.race.state === 'ready') placeCarMesh(false);
    } else {
      updateBuildView(dt);
      controls.update();
      drawMinimap();
      if (G.hl) { const tt = now / 1000; G.hl.userData.mat.opacity = 0.55 + 0.25 * Math.sin(tt * 5); G.hl.userData.arrow.position.y = G.hl.userData.arrow.userData.baseY + 0.25 * Math.sin(tt * 4); G.hl.userData.arrow.rotation.y = tt * 2; }
    }
    renderer.render(world.scene, camera);
  }
  requestAnimationFrame(frame);
}

syncRivals();
loadLevel(0);
$('loading').remove();
requestAnimationFrame(frame);
