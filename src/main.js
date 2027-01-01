// ZoomLoop – boot, game modes (build / race / space), input, HUD.
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { PIECES, PALETTE, validate, buildPath, layout, partnerOf, LANE, BASE_Y, STEP_H } from './track.js';
import { DT, makeCar, resetCar, stepCar, resolveBumps, placeOnRoad, updateSlipstream } from './physics.js';
import { AI_ROSTER, aiDrive } from './ai.js';
import { makeRenderer, makeWorld, buildTrackMesh, buildGhost, buildHighlight, buildCar, decorateCar, buildMarker } from './render.js';
import { SpaceLevel } from './space.js';
import { LEVELS } from './levels.js';
import { sfx, unlockAudio } from './audio.js';

const $ = (id) => document.getElementById(id);
const store = {
  get(k, d) { try { const v = localStorage.getItem('zoomloop.' + k); return v ? JSON.parse(v) : d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem('zoomloop.' + k, JSON.stringify(v)); } catch {} },
};

// ---------- setup ----------
const canvas = $('game');
const renderer = makeRenderer(canvas);
const world = makeWorld(renderer);
const camera = new THREE.PerspectiveCamera(55, 1, 0.1, 500);
camera.position.set(14, 18, 22);
const controls = new OrbitControls(camera, canvas);
controls.enableDamping = true; controls.dampingFactor = 0.12; controls.maxPolarAngle = Math.PI * 0.47; controls.minDistance = 6; controls.maxDistance = 120;
// v5 build view: zoom far out, smooth wheel / pinch zoom, right-drag pans (Shift+left-drag pans too)
controls.maxDistance = 700; controls.zoomSpeed = 0.9; controls.screenSpacePanning = true;
controls.mouseButtons = { LEFT: THREE.MOUSE.ROTATE, MIDDLE: THREE.MOUSE.DOLLY, RIGHT: THREE.MOUSE.PAN };
controls.touches = { ONE: THREE.TOUCH.ROTATE, TWO: THREE.TOUCH.DOLLY_PAN };
camera.far = 3000; camera.updateProjectionMatrix();
canvas.addEventListener('contextmenu', (e) => e.preventDefault());
window.addEventListener('keydown', (e) => { if (e.key === 'Shift' && G.mode === 'build') if (!V.top) controls.mouseButtons.LEFT = THREE.MOUSE.PAN; });
window.addEventListener('keyup', (e) => { if (e.key === 'Shift') controls.mouseButtons.LEFT = V.top ? THREE.MOUSE.PAN : THREE.MOUSE.ROTATE; });
window.addEventListener('blur', () => { controls.mouseButtons.LEFT = V.top ? THREE.MOUSE.PAN : THREE.MOUSE.ROTATE; });
controls.enabled = false;
const space = new SpaceLevel(renderer);

const custom = LEVELS.find((l) => l.id === 'custom');
custom.pieces = store.get('custom', ['start']);

const G = {
  levelIdx: 0, mode: 'race', score: store.get('score', 0), best: store.get('best', {}),
  S: null, trackMesh: null, ghost: null, ghostType: 'straight', sel: null, hl: null, hist: [], editMode: 'insert',
  car: makeCar(), carMesh: decorateCar(buildCar(0xe8202a), 1),
  race: { state: 'ready', time: 0, loops: 0, jumps: 0, boosts: 0, respawns: 0 },
  input: { gas: 0, brake: 0, steer: 0 }, acc: 0, camHead: new THREE.Vector3(0, 0, -1),
  aiCount: Math.min(7, Math.max(1, store.get('ai', 3) | 0)), rivals: [], // rivals: AI {car, mesh, marker}
};
G.car.idx = 0; G.car.name = 'You'; G.car.num = 1; G.car.color = 0xe8202a;
G.cars = [G.car]; G.carMeshes = [G.carMesh]; G.markers = [buildMarker(0xe8202a, 1, true)];
world.scene.add(G.carMesh); world.scene.add(G.markers[0]);
window.__zlSpace = space; window.__zl = G; // handy for debugging / automated tests
G.plan = (t) => planEdit(t); G.screenOf = (i) => { const q = G.S.pos[G.S.pieceStart[i] + 6].clone(); const v = q.project(camera); const r = canvas.getBoundingClientRect(); return { x: r.left + (v.x + 1) / 2 * r.width, y: r.top + (1 - v.y) / 2 * r.height }; };

// ---------- HUD ----------
LEVELS.forEach((l, i) => {
  const o = document.createElement('option'); o.value = i;
  o.textContent = `${i + 1}. ${l.name}${l.type === 'space' ? ' 🪐' : ''}`; $('levelSel').appendChild(o);
});
$('levelSel').addEventListener('change', (e) => { loadLevel(+e.target.value, G.mode === 'build' ? 'build' : undefined); e.target.blur(); });

function level() { return LEVELS[G.levelIdx]; }
function bestKey() { const L = level(); return L.id === 'custom' ? 'custom:' + L.pieces.join(',') : L.id; }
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
  race: '<b>↑ / W</b> gas &nbsp; <b>↓ / S</b> brake &nbsp; <b>← → / A D</b> steer (picks ⋎ split lane)<br><b>R</b> restart &nbsp; <b>B</b> build',
  build: '<b>Tap a piece</b> to select it &nbsp; <b>1–9</b> add/replace &nbsp; <b>Y</b> split <b>M</b> merge<br><b>Del</b> delete &nbsp; <b>Z</b> undo &nbsp; <b>Q</b> insert/replace<br><b>← →</b> select &nbsp; <b>Esc</b> deselect &nbsp; <b>Enter</b> test<br><b>Drag</b> rotate &nbsp; <b>Right-drag / Shift+drag</b> pan &nbsp; <b>Wheel</b> zoom<br><b>W A S D</b> pan &nbsp; <b>+ −</b> zoom &nbsp; <b>F</b> fit &nbsp; <b>T</b> top view &nbsp; <b>G</b> go to selected',
  space: '<b>← →</b> launch angle &nbsp; <b>↑ ↓</b> power<br><b>Space</b> launch / boost &nbsp; <b>R</b> retry',
};
function showPanels() {
  document.body.dataset.mode = G.mode;
  $('builder').classList.toggle('hidden', G.mode !== 'build');
  $('raceCtl').classList.toggle('hidden', G.mode !== 'race');
  $('spaceCtl').classList.toggle('hidden', G.mode !== 'space');
  $('speedo').classList.toggle('hidden', G.mode !== 'race');
  $('laneCtl').classList.remove('hidden'); // v4: Left/Right steer everywhere
  $('aiSel').classList.toggle('hidden', G.mode === 'space');
  $('standings').classList.toggle('hidden', G.mode !== 'race');
  $('viewCtl').classList.toggle('hidden', G.mode !== 'build');
  $('minimap').classList.toggle('hidden', G.mode !== 'build');
  $('slipTag').classList.add('hidden');
  document.querySelector('.stat.pos').classList.toggle('hidden', G.mode !== 'race');
  $('keys').innerHTML = KEYS[G.mode];
  hud();
}

// ---------- track handling ----------
function rebuildTrack() {
  if (G.trackMesh) { world.scene.remove(G.trackMesh); G.trackMesh.traverse((o) => o.geometry && o.geometry.dispose()); }
  G.S = buildPath(level().pieces);
  G.trackMesh = buildTrackMesh(G.S);
  world.scene.add(G.trackMesh);
  updateSelection(); updateGhost();
}
function trackBounds() {
  const b = new THREE.Box3(); G.S.pos.forEach((p) => b.expandByPoint(p));
  const { end } = layout(level().pieces); b.expandByPoint(new THREE.Vector3(end.x, 0, end.z));
  return b;
}
function frameBuildCamera() {
  const b = trackBounds(), c = b.getCenter(new THREE.Vector3()), size = Math.max(16, b.getSize(new THREE.Vector3()).length());
  const portrait = camera.aspect < 0.8;
  V.goal = null;
  controls.target.copy(c);
  camera.position.copy(c).add(new THREE.Vector3(0.45, 1.0, 0.8).normalize().multiplyScalar(size * (portrait ? 1.8 : 1.15)));
  if (portrait) { controls.target.z += size * 0.15; camera.position.z += size * 0.15; }
  if (V.top) { const d = camera.position.distanceTo(controls.target); camera.position.set(controls.target.x, controls.target.y + d, controls.target.z + 0.01); }
  camera.lookAt(controls.target);
  updateFog();
}

// ---------- v5 build-view navigation ----------
const V = { top: false, savedDir: null, goal: null, goalDist: null, keys: new Set() };
G.view = V; G.controls = controls; G.camera = camera;
function updateFog() {
  // big / zoomed-out tracks should stay visible: push the fog back with the camera distance in build mode
  const d = G.mode === 'build' ? camera.position.distanceTo(controls.target) : 0;
  world.scene.fog.near = Math.max(60, d * 1.6); world.scene.fog.far = Math.max(160, d * 4 + 120);
}
function panBy(dx, dy) {
  // dx: screen right, dy: screen up, in world units; moves camera and target together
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
function moveViewTo(p, dist) {
  V.goal = p.clone(); V.goalDist = dist || null;
}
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
  // top view stays straight down; in top view a plain drag / one finger pans instead of rotating
  controls.enableRotate = !on;
  controls.mouseButtons.LEFT = on ? THREE.MOUSE.PAN : THREE.MOUSE.ROTATE;
  controls.touches.ONE = on ? THREE.TOUCH.PAN : THREE.TOUCH.ROTATE;
  camera.lookAt(t);
  $('btnTop').classList.toggle('on', on); $('btnTop').setAttribute('aria-pressed', String(on));
}
function selectedPoint() {
  if (selValid() && G.S.pieceStart[G.sel] !== undefined) {
    const a = G.S.pieceStart[G.sel];
    const b = G.sel + 1 < curPieces().length && G.S.pieceStart[G.sel + 1] !== undefined ? G.S.pieceStart[G.sel + 1] : G.S.n - 1;
    return G.S.pos[Math.floor((a + b) / 2)].clone();
  }
  const { end } = layout(curPieces()); return new THREE.Vector3(end.x, BASE_Y + end.level * STEP_H, end.z);
}
function goToSelected() {
  const p = selectedPoint();
  const d = camera.position.distanceTo(controls.target);
  moveViewTo(p, d > 60 ? 36 : null); // from far out, come in closer so the piece is easy to see
}
function endPoint() { const { end } = layout(curPieces()); return new THREE.Vector3(end.x, BASE_Y + end.level * STEP_H, end.z); }
// smooth camera motion toward V.goal, and keyboard panning
const _panR = new THREE.Vector3();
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

// ---------- v5 minimap ----------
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
  const line = (off, color, width) => {
    mmc.strokeStyle = color; mmc.lineWidth = width; mmc.lineCap = 'round'; mmc.lineJoin = 'round';
    mmc.beginPath();
    for (let i = 0; i < S.n; i += 3) {
      const o = off ? off(i) : 0;
      const [x, y] = T.toPx(S.pos[i].x + S.side[i].x * o, S.pos[i].z + S.side[i].z * o);
      if (i === 0) mmc.moveTo(x, y); else mmc.lineTo(x, y);
    }
    mmc.stroke();
  };
  if (S.hasSplit) { for (const sg of [-1, 1]) line((i) => sg * LANE * S.lane[i], '#ff9a3c', 3); }
  else line(null, '#ff9a3c', 4);
  // start + end markers
  const [sx, sy] = T.toPx(S.pos[0].x, S.pos[0].z); mmc.fillStyle = '#33d17a'; mmc.beginPath(); mmc.arc(sx, sy, 4, 0, 7); mmc.fill();
  const ep = endPoint(); const [ex, ey] = T.toPx(ep.x, ep.z); mmc.fillStyle = '#fff'; mmc.fillRect(ex - 3, ey - 3, 6, 6);
  // selected piece
  if (selValid() && S.pieceStart[G.sel] !== undefined) {
    const p = selectedPoint(); const [x, y] = T.toPx(p.x, p.z);
    mmc.strokeStyle = '#00e5ff'; mmc.lineWidth = 3; mmc.beginPath(); mmc.arc(x, y, 7, 0, 7); mmc.stroke();
  }
  // where the camera is looking: target dot + view direction wedge
  const t = controls.target; const [tx, ty] = T.toPx(t.x, t.z);
  const dir = t.clone().sub(camera.position); const dl = Math.hypot(dir.x, dir.z) || 1;
  const ang = Math.atan2(dir.x / dl, -dir.z / dl); // screen angle: +z is down on the map
  const reach = Math.min(34, Math.max(12, camera.position.distanceTo(t) * T.sc * 0.45));
  mmc.fillStyle = 'rgba(255,225,77,.28)'; mmc.beginPath(); mmc.moveTo(tx, ty);
  mmc.arc(tx, ty, reach, ang - Math.PI / 2 - 0.5, ang - Math.PI / 2 + 0.5); mmc.closePath(); mmc.fill();
  mmc.fillStyle = '#ffe14d'; mmc.beginPath(); mmc.arc(tx, ty, 3.5, 0, 7); mmc.fill();
}
function minimapTap(e) {
  const r = mm.getBoundingClientRect();
  const px = (e.clientX - r.left) / r.width * mm.width, py = (e.clientY - r.top) / r.height * mm.height;
  const [x, z] = mmTransform().toWorld(px, py);
  moveViewTo(new THREE.Vector3(x, controls.target.y, z));
}
mm.addEventListener('pointerdown', (e) => { e.preventDefault(); e.stopPropagation(); minimapTap(e); });
$('btnFit').onclick = () => { unlockAudio(); fitTrack(); };
$('btnTop').onclick = () => { unlockAudio(); toggleTopView(); };
$('btnGoto').onclick = () => { unlockAudio(); goToSelected(); };
G.mmTransform = () => { const T = mmTransform(); return { sc: T.sc }; };
G.mmToPx = (x, z) => mmTransform().toPx(x, z);

// ---------- builder ----------
// keyboard shortcuts: 1–8 as before, 9 = Finish, Y = Split, M = Merge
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
// ----- selection-based editing: select / insert after / replace / delete, with undo -----
const label = (t) => (PIECES[t] ? PIECES[t].label : t);
function curPieces() { return level().pieces; }
function selValid() { return G.sel != null && G.sel >= 0 && G.sel < curPieces().length; }
// Work out what tapping palette piece `type` would do. Returns {ok, pieces, idx, reason, kind}.
function planEdit(type) {
  const base = curPieces(), n = base.length, hasFin = base[n - 1] === 'finish';
  const sel = selValid() ? G.sel : null;
  let pieces, idx, kind;
  if (type === 'finish') {
    if (hasFin) return { ok: false, reason: 'Finish is already at the end', kind: 'noop' };
    pieces = base.concat('finish'); idx = n; kind = 'insert';
  } else if (G.editMode === 'replace' && sel != null) {
    if (sel === 0) return { ok: false, reason: "Start can't be replaced", kind: 'noop' };
    if (base[sel] === type) return { ok: false, reason: `Already a ${label(type)}`, kind: 'noop' };
    pieces = base.slice(); pieces[sel] = type; idx = sel; kind = 'replace';
  } else {
    // insert after selection (or at the end); never after Finish -> goes just before it
    let at = sel == null ? n : sel + 1;
    if (hasFin && at > n - 1) at = n - 1;
    pieces = base.slice(0, at).concat(type, base.slice(at)); idx = at; kind = 'insert';
  }
  let v = validate(pieces), note = '';
  // a Split dropped into the middle of a track brings its Merge along, so the rest stays single-lane
  if (!v.ok && type === 'split') {
    const withMerge = pieces.slice(0, idx + 1).concat('merge', pieces.slice(idx + 1));
    const v2 = validate(withMerge);
    if (v2.ok) { pieces = withMerge; v = v2; note = 'Split + Merge added'; }
  }
  return { ...v, pieces, idx, kind, note, reason: v.ok ? '' : v.reason };
}
function planDelete() {
  const base = curPieces();
  if (!selValid()) return { ok: false, reason: 'Tap a piece to select it first' };
  if (G.sel === 0) return { ok: false, reason: "Start can't be deleted" };
  const pieces = base.slice();
  // a Split and its Merge are deleted together (the lanes in between become a single track)
  const mate = partnerOf(base, G.sel);
  const gone = mate >= 0 ? [G.sel, mate].sort((a, b) => b - a) : [G.sel];
  gone.forEach((k) => pieces.splice(k, 1));
  const v = validate(pieces);
  const first = Math.min(...gone);
  return { ...v, pieces, pair: mate >= 0, idx: Math.min(Math.max(0, first - (mate >= 0 ? 1 : 0)), pieces.length - 1),
    reason: v.ok ? '' : (v.reason.includes('overlap') ? 'Deleting it would make the track overlap' : v.reason) };
}
function errToast(txt) { toast('⛔ ' + txt, true); msg('⛔ ' + txt); sfx('bad'); }
// Commit a new piece list. Editing a starter track copies it into "My Track".
function commit(pieces, sel, note) {
  G.hist.push({ pieces: curPieces().slice(), sel: G.sel });
  if (G.hist.length > 100) G.hist.shift();
  const wasStarter = level().id !== 'custom';
  custom.pieces = pieces; G.levelIdx = LEVELS.indexOf(custom); G.sel = sel;
  store.set('custom', pieces);
  if (wasStarter) toast('Saved as My Track');
  else if (note) toast(note);
  sfx('snap'); rebuildTrack(); afterEdit(); keepSelInView();
}
function addPiece(type) {
  unlockAudio(); G.ghostType = type;
  const pl = planEdit(type);
  if (!pl.ok) { errToast(pl.reason); updateGhost(); return false; }
  commit(pl.pieces, pl.idx, pl.note || (pl.kind === 'replace' ? 'Replaced' : ''));
  return true;
}
function deleteSel() {
  unlockAudio(); const pl = planDelete();
  if (!pl.ok) { errToast(pl.reason); return false; }
  commit(pl.pieces, pl.idx, pl.pair ? 'Deleted Split + Merge' : 'Deleted'); return true;
}
function undo() {
  const h = G.hist.pop();
  if (!h) { toast('Nothing to undo', true); return; }
  custom.pieces = h.pieces; G.levelIdx = LEVELS.indexOf(custom); G.sel = h.sel;
  store.set('custom', h.pieces); sfx('snap'); rebuildTrack(); afterEdit(); keepSelInView(); toast('Undone');
}
function clearTrack() {
  if (curPieces().length <= 1) { toast('Track is already empty', true); return; }
  commit(['start'], null, 'Cleared'); frameBuildCamera();
}
function newBlank() {
  unlockAudio();
  if (level().id === 'custom' && curPieces().length <= 1) { toast('Already a blank track', true); return; }
  commit(['start'], null, 'New blank track'); frameBuildCamera();
}
function selectPiece(i) {
  G.sel = i == null ? null : i; updateSelection(); afterEdit();
}
function keepSelInView() {
  // v5: glide the view to the edited piece / end of the track instead of jumping to a full reframe
  const atEnd = !selValid() || G.sel >= curPieces().length - 1 || (curPieces()[curPieces().length - 1] === 'finish' && G.sel >= curPieces().length - 2);
  const q = atEnd ? endPoint() : selectedPoint();
  const p = q.clone().project(camera);
  const lowEdge = camera.aspect < 0.8 ? -0.2 : -0.35;
  const margin = atEnd ? 0.6 : 0.8; // follow the end a bit earlier so it never drifts off screen
  if (Math.abs(p.x) > margin || p.y > margin || p.y < lowEdge || p.z > 1) moveViewTo(q);
}
function afterEdit() {
  const pcs = curPieces(), n = pcs.length, lay = layout(pcs), fin = pcs[n - 1] === 'finish' || lay.closed;
  if (!selValid()) G.sel = null;
  const ins = G.editMode === 'insert';
  $('modeIns').classList.toggle('on', ins); $('modeRep').classList.toggle('on', !ins);
  $('buildInfo').textContent = `${n - 1} pieces · ${lay.closed ? '🔁 circuit ready' : fin ? '🏁 ready' : lay.twinOpen ? 'needs ⋏ Merge + 🏁 Finish' : 'needs 🏁 Finish (or close the loop)'}`;
  $('selInfo').innerHTML = selValid()
    ? `Selected: <b>${pcs[G.sel] === 'start' ? 'Start' : label(pcs[G.sel])}</b> (#${G.sel})`
    : 'Tap a track piece to select it';
  $('btnDelete').disabled = !(selValid() && G.sel > 0);
  $('btnUndo').disabled = G.hist.length === 0;
  const hint = selValid()
    ? (ins ? 'Palette adds a piece AFTER the selected one. Yellow ghost = fits, red = blocked.' : 'Palette REPLACES the selected piece.')
    : (fin ? 'Palette adds before 🏁 Finish. Tap a piece to edit the middle.' : lay.twinOpen ? 'Lanes are split: add pieces, then ⋏ Merge them.' : 'Snap pieces onto the end. Tap a piece to select it.');
  msg(lay.closed && !selValid() ? `Circuit closed! 🔁 ${G.S ? G.S.laps || 3 : 3} laps. ▶ Test race, or tap a piece to edit it.` : fin && !selValid() ? 'Track complete! ▶ Test race, or tap a piece to edit it.' : hint);
  document.querySelectorAll('.piece').forEach((b) => b.classList.toggle('dis', !planEdit(b.dataset.type).ok));
  updateSelection(); updateGhost(); hud();
}
function updateSelection() {
  if (G.hl) { world.scene.remove(G.hl); G.hl.traverse((o) => { if (o.geometry) o.geometry.dispose(); }); G.hl = null; }
  if (G.mode !== 'build' || !selValid() || !G.S) return;
  G.hl = buildHighlight(G.S, G.sel);
  if (G.hl) world.scene.add(G.hl);
}
function updateGhost() {
  if (G.ghost) { world.scene.remove(G.ghost); G.ghost.geometry.dispose(); G.ghost = null; }
  if (G.mode !== 'build') return;
  const pl = planEdit(G.ghostType);
  if (pl.kind === 'noop') return;
  G.ghost = buildGhost(pl.pieces, pl.idx, pl.ok);
  if (G.ghost) world.scene.add(G.ghost);
}
$('btnUndo').onclick = undo; $('btnClear').onclick = clearTrack; $('btnNew').onclick = newBlank;
$('btnDelete').onclick = deleteSel; $('btnTest').onclick = () => enterRace();
$('modeIns').onclick = () => { G.editMode = 'insert'; afterEdit(); };
$('modeRep').onclick = () => { G.editMode = 'replace'; if (!selValid()) toast('Select a piece to replace', true); afterEdit(); };

// tap / click a placed piece to select it (ignore drags used for orbiting the camera)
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
  const S = G.S; let best = -1, bs = 1e9;
  for (let i = 0; i < S.n; i += 2) {
    const p = S.pos[i], lat = Math.sqrt(ray.ray.distanceSqToPoint(p)), cd = ray.ray.origin.distanceTo(p);
    if (lat > Math.max(0.9, cd * 0.035)) continue;
    const score = lat / Math.max(0.9, cd * 0.035) + cd * 0.004; // nearest to the cursor, front pieces win ties
    if (score < bs) { bs = score; best = i; }
  }
  if (best < 0) { if (G.sel != null) { selectPiece(null); } return; }
  const pi = S.piece[best];
  if (pi === G.sel) { selectPiece(null); return; }
  sfx('snap'); selectPiece(pi);
}

// ---------- modes ----------
function setTrackSceneVisible(v) { world.scene.visible = v; }
function loadLevel(idx, mode) {
  G.levelIdx = idx; G.sel = null; G.hist = []; hideResult();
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
  G.laneManual = false;
  setupGrid(); placeCarMesh(true); snapCam();
  const fin = level().pieces[level().pieces.length - 1] === 'finish';
  const split = G.S.hasSplit ? ' At ⋎ splits pick a lane with ← → (inside lane on a curve is shorter!).' : '';
  const rivals = ` ${G.aiCount} AI rival${G.aiCount > 1 ? 's' : ''}: steer ← → to pass.`;
  msg((G.S.closed ? `Circuit, ${G.S.laps} laps! Hold ▶ Gas (↑) to go!`
    : fin ? 'Hold ▶ Gas (↑) to go!' : 'This track has no 🏁 Finish yet — open 🔧 Build to add one.') + (fin || G.S.closed ? rivals : ''));
  updateLaneUI();
  hideResult(); hud();
}
function enterSpace() {
  G.levelIdx = LEVELS.findIndex((l) => l.type === 'space');
  G.mode = 'space'; controls.enabled = false; hideResult();
  space.reset(); space.camera.position.set(3, -6, 60); msg(space.msg); showPanels();
  $('time').textContent = '0.00';
}
function restart() { if (G.mode === 'space') enterSpace(); else if (G.mode === 'race') restartRace(); else clearTrack(); } // (clear is undoable)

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
  // make sure there are exactly aiCount AI cars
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
// Staggered starting grid: two columns, rows going back from the start line area.
function setupGrid() {
  syncRivals();
  const n = G.cars.length, S = G.S;
  // staggered two-column grid starting just after s = 0, so every car gets the full run-up to the first
  // booster / loop. The player starts on the back row (left); rivals line up ahead, 2.3 apart per row.
  const slot = (k) => ({ row: Math.floor(k / 2), col: k % 2 === 0 ? -0.62 : 0.62 });
  G.cars.forEach((car, i) => {
    const k = i === 0 ? n - 1 : i - 1; // player takes the last grid slot
    const { row, col } = slot(k);
    car.lap = 0; car.wantLane = 1; car.laneManual = false; car.pace = 1; car.splitCount = 0; car.aiSplitFor = -1; car.passT = 0;
    car.gridS = 0.6 + row * 2.3; car.gridLat = col;
    resetCar(car, S, car.gridS, 0, col);
  });
  setRivalsVisible(G.mode === 'race');
  updateRaceHud();
}
function progressOf(car) {
  const S = G.S;
  let s = car.s;
  if (car.mode === 'air' || car.mode === 'crash') { // estimate from position while off the road
    s = car.s;
  }
  return car.lap * S.total + s;
}
function raceOrder() {
  return G.cars.slice().sort((a, b) => {
    const af = a.finishTime != null, bf = b.finishTime != null;
    if (af && bf) return a.finishPlace - b.finishPlace;
    if (af) return -1;
    if (bf) return 1;
    return progressOf(b) - progressOf(a);
  });
}
function playerRank() { return raceOrder().indexOf(G.car) + 1; }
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
function S_types_loop(car) { return G.S.types[car.lastPiece] === 'loop'; }
function respawn(car) {
  // go back to the start of the previous piece, and further back past any booster just before a loop,
  // so the respawn push is always enough to clear the loop again
  let p = Math.max(0, car.lastPiece - 1);
  if (S_types_loop(car) ) { let q = p; while (q > 0 && p - q < 3 && G.S.types[q] !== 'booster') q--; if (G.S.types[q] === 'booster') p = q; }
  let s = (G.S.pieceStart[p] || 0) * G.S.ds;
  const lat = car.lat;
  const lap = car.lap;
  resetCar(car, G.S, s, 19, 0);
  car.lap = lap;
  return lat;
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
  const hits = resolveBumps(G.cars, S);
  updateSlipstream(G.cars, S);
  if (hits.some(([i, j]) => i === 0 || j === 0) && G.car.bumpCd <= 0) { G.car.bumpCd = 0.5; }

  // player events (sounds, toasts, scoring)
  for (const e of car.events) {
    if (e === 'boost') { if (racing) R.boosts++; toast('BOOST!'); sfx('boost'); }
    if (e === 'loopDone') { if (racing) R.loops++; toast('LOOP!'); sfx('loop'); }
    if (e === 'launch') R.inJump = true;
    if (e === 'landed' || (e === 'reattach' && R.inJump)) { R.inJump = false; if (racing) R.jumps++; toast('BIG AIR!'); sfx('land'); }
    if (e === 'launch') sfx('jump');
    if (e === 'crash') { toast('CRASH!'); sfx('crash'); msg(car.crashMsg + ' Respawning…'); }
    if (e === 'lap' && !car.finished && car.lap < S.laps) { toast(`LAP ${car.lap + 1}/${S.laps}`); sfx('loop'); msg(`Lap ${car.lap + 1} of ${S.laps}`); }
    if (e === 'split') { toast(car.laneSide < 0 ? '← LEFT LANE' : 'RIGHT LANE →'); }
    if (e === 'merge') { if (!car.laneManual) car.wantLane = -car.wantLane; car.laneManual = false; G.laneManual = false; updateLaneUI(); } // alternate by default
    if (e === 'finish') { recordFinish(car); if (racing) finishRace(); }
  }
  car.events.length = 0;
  // AI events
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
  // after the player finishes, let rivals finish too, then refresh the results table
  if (R.state === 'done' && !R.resultsShown) {
    const allDone = G.cars.every((c) => c.finishTime != null);
    if (allDone || R.time - R.playerFinishT > 25) {
      // cars still racing are ranked by progress; give them an estimated time
      R.resultsShown = true;
    }
    if ((hudTick++ % 15) === 0 || R.resultsShown) showRaceResult();
  }
  if ((hudTick++ % 6) === 0) updateRaceHud();
}

// ---------- car + camera visuals ----------
const _m = new THREE.Matrix4(), _q = new THREE.Quaternion(), _side = new THREE.Vector3();
function placeCarMesh(snap) {
  placeOne(G.car, G.carMesh, snap);
  G.markers[0].visible = G.mode === 'race';
  placeMarker(G.markers[0], G.carMesh);
  if (G.mode === 'race') G.rivals.forEach((r, k) => {
    placeOne(r.car, r.mesh, snap); placeMarker(r.marker, r.mesh); r.mesh.userData.glow.visible = !!r.car._boosting;
    r.marker.visible = r.mesh.visible;
    // hide a rival's badge when its car is beside / behind the chase camera or right at the bottom edge,
    // where the badge would float over the grass or the controls with its car out of view
    const ndc = r.mesh.position.clone().project(camera);
    if (ndc.z > 1 || ndc.y < -0.82) r.marker.visible = false;
  });
}
function placeMarker(marker, mesh) {
  marker.position.copy(mesh.position); marker.position.y += marker.userData.base + 0.12 * Math.sin(performance.now() / 250);
  marker.quaternion.identity();
  const badge = marker.children[0];
  if (badge && badge.userData.badge) {
    badge.quaternion.copy(camera.quaternion); // face the camera
    // keep number badges a steady on-screen size: cars near the chase camera (rivals ahead on the grid)
    // would otherwise get huge badges that cover the road and the cars
    const dist = camera.position.distanceTo(marker.position);
    badge.scale.setScalar(0.62 * Math.min(1.15, Math.max(0.55, dist / 9)));
  } else if (badge && badge.isMesh) marker.rotation.y = performance.now() / 600;
}
function placeOne(car, mesh, snap) {
  if (car.mode === 'track' || car.mode === 'done') {
    _side.crossVectors(car.T, car.U).normalize();
    _m.makeBasis(_side, car.U, car.T.clone().negate()); _q.setFromRotationMatrix(_m);
    mesh.position.copy(car.pos).addScaledVector(car.U, 0.02);
  } else if (car.mode === 'air') {
    const f = car.vel.clone().normalize(), up = new THREE.Vector3(0, 1, 0);
    up.addScaledVector(f, -up.dot(f)).normalize(); _side.crossVectors(f, up);
    _m.makeBasis(_side, up, f.negate()); _q.setFromRotationMatrix(_m);
    mesh.position.copy(car.pos);
  } else { // crash tumble
    mesh.position.copy(car.pos); mesh.rotateX(0.2); mesh.rotateZ(0.13); return;
  }
  if (snap) mesh.quaternion.copy(_q); else mesh.quaternion.slerp(_q, 0.35);
}
function camHeading() {
  const car = G.car, S = G.S;
  const pi = S.piece[Math.min(S.n - 1, Math.floor(car.s / S.ds))];
  if (S.types[pi] === 'loop' && car.mode === 'track') {
    const d = S.placed[pi].state.dir; return new THREE.Vector3([0, 1, 0, -1][d], 0, [-1, 0, 1, 0][d]);
  }
  const src = car.mode === 'track' ? car.T : car.vel;
  const h = new THREE.Vector3(src.x, 0, src.z);
  return h.lengthSq() > 0.05 ? h.normalize() : null;
}
function chaseTarget() {
  const portrait = camera.aspect < 0.8;
  const back = portrait ? 9 : 6.5, upH = portrait ? 4.5 : 3.0;
  const p = G.car.mode === 'crash' ? G.car.pos : G.carMesh.position;
  return { pos: p.clone().addScaledVector(G.camHead, -back).add(new THREE.Vector3(0, upH, 0)),
    look: p.clone().addScaledVector(G.camHead, 2.5).add(new THREE.Vector3(0, 0.6, 0)) };
}
const camLook = new THREE.Vector3();
function snapCam() { const h = camHeading(); if (h) G.camHead.copy(h); const c = chaseTarget(); camera.position.copy(c.pos); camLook.copy(c.look); camera.lookAt(camLook); }
function updateChaseCam(dt) {
  const h = camHeading(); if (h) G.camHead.lerp(h, Math.min(1, dt * 4)).normalize();
  const c = chaseTarget(), k = Math.min(1, dt * 5);
  camera.position.lerp(c.pos, k); camLook.lerp(c.look, Math.min(1, dt * 8));
  if (camera.position.y < 0.6) camera.position.y = 0.6;
  camera.lookAt(camLook);
  const v = Math.abs(G.car.v); camera.fov += ((55 + Math.min(18, v * 0.6)) - camera.fov) * Math.min(1, dt * 3); camera.updateProjectionMatrix();
}

// ---------- v5 slipstream visuals: streaks beside the player + a HUD tag ----------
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
  if (k === 'b' && G.mode !== 'build') enterBuild();
  if (G.mode === 'build') {
    if (KEY_PIECE[k]) addPiece(KEY_PIECE[k]);
    if (k === 'z') undo();
    if (k === 'delete' || k === 'backspace') deleteSel();
    if (k === 'q') { G.editMode = G.editMode === 'insert' ? 'replace' : 'insert'; afterEdit(); }
    if (k === 'escape') selectPiece(null);
    if (k === 'arrowleft' || k === 'arrowright') {
      const n = curPieces().length, d = k === 'arrowright' ? 1 : -1;
      selectPiece(selValid() ? Math.min(n - 1, Math.max(0, G.sel + d)) : (d > 0 ? 0 : n - 1));
    }
    if (k === 'enter') enterRace();
    // v5 view shortcuts (WASD pans while held, see updateBuildView)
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
// twin lanes: choose which lane to take at the next Split (locked while on the split lanes)
function chooseLane(side) {
  G.car.wantLane = side; G.car.laneManual = true; G.laneManual = true; updateLaneUI();
  if (G.car.laneLocked && G.car.laneSide !== side) toast('Lane set for the next split');
}
function updateLaneUI() {
  $('btnLaneL').classList.toggle('on', touch.left); $('btnLaneR').classList.toggle('on', touch.right);
}
// Left/Right touch buttons: hold to steer; the press also picks that side for the next Split.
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
      $('time').textContent = G.race.time.toFixed(2);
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
