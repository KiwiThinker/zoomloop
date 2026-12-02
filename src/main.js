// ZoomLoop – boot, game modes (build / race / space), input, HUD.
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { PIECES, PALETTE, validate, buildPath, layout, partnerOf } from './track.js';
import { DT, makeCar, resetCar, stepCar } from './physics.js';
import { makeRenderer, makeWorld, buildTrackMesh, buildGhost, buildHighlight, buildCar } from './render.js';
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
controls.enableDamping = true; controls.maxPolarAngle = Math.PI * 0.47; controls.minDistance = 6; controls.maxDistance = 120;
controls.enabled = false;
const space = new SpaceLevel(renderer);

const custom = LEVELS.find((l) => l.id === 'custom');
custom.pieces = store.get('custom', ['start']);

const G = {
  levelIdx: 0, mode: 'race', score: store.get('score', 0), best: store.get('best', {}),
  S: null, trackMesh: null, ghost: null, ghostType: 'straight', sel: null, hl: null, hist: [], editMode: 'insert',
  car: makeCar(), carMesh: buildCar(0xe8202a),
  race: { state: 'ready', time: 0, loops: 0, jumps: 0, boosts: 0, respawns: 0 },
  input: { gas: 0, brake: 0 }, acc: 0, camHead: new THREE.Vector3(0, 0, -1),
};
world.scene.add(G.carMesh);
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
  race: '<b>↑ / W</b> gas &nbsp; <b>↓ / S</b> brake &nbsp; <b>← →</b> lane at ⋎ splits<br><b>R</b> restart &nbsp; <b>B</b> build',
  build: '<b>Tap a piece</b> to select it &nbsp; <b>1–9</b> add/replace &nbsp; <b>Y</b> split <b>M</b> merge<br><b>Del</b> delete &nbsp; <b>Z</b> undo &nbsp; <b>Q</b> insert/replace<br><b>← →</b> select &nbsp; <b>Esc</b> deselect &nbsp; <b>Enter</b> test',
  space: '<b>← →</b> launch angle &nbsp; <b>↑ ↓</b> power<br><b>Space</b> launch / boost &nbsp; <b>R</b> retry',
};
function showPanels() {
  $('builder').classList.toggle('hidden', G.mode !== 'build');
  $('raceCtl').classList.toggle('hidden', G.mode !== 'race');
  $('spaceCtl').classList.toggle('hidden', G.mode !== 'space');
  $('speedo').classList.toggle('hidden', G.mode !== 'race');
  $('laneCtl').classList.toggle('hidden', !(G.mode === 'race' && G.S && G.S.hasSplit));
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
  controls.target.copy(c);
  camera.position.copy(c).add(new THREE.Vector3(0.45, 1.0, 0.8).normalize().multiplyScalar(size * (portrait ? 1.8 : 1.15)));
  if (portrait) { controls.target.z += size * 0.15; camera.position.z += size * 0.15; }
  camera.lookAt(c);
}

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
  let q;
  if (selValid() && G.S.pieceStart[G.sel] !== undefined) q = G.S.pos[G.S.pieceStart[G.sel]].clone();
  else { const { end } = layout(curPieces()); q = new THREE.Vector3(end.x, 1, end.z); }
  const p = q.project(camera);
  const lowEdge = camera.aspect < 0.8 ? -0.2 : -0.35;
  if (Math.abs(p.x) > 0.8 || p.y > 0.8 || p.y < lowEdge || p.z > 1) frameBuildCamera();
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
  if (level().type === 'space') { G.levelIdx = LEVELS.indexOf(custom); }
  G.mode = 'build'; hideResult(); setTrackSceneVisible(true);
  rebuildTrack(); controls.enabled = true; world.grid.visible = true;
  G.carMesh.visible = true; resetCar(G.car, G.S, 0, 0); placeCarMesh(true);
  frameBuildCamera(); showPanels(); afterEdit(); $('time').textContent = '0.00';
}
function enterRace() {
  if (level().type === 'space') { enterSpace(); return; }
  G.mode = 'race'; hideResult(); setTrackSceneVisible(true);
  controls.enabled = false; world.grid.visible = false;
  rebuildTrack(); showPanels(); restartRace();
}
function restartRace() {
  const R = G.race; Object.assign(R, { state: 'ready', time: 0, loops: 0, jumps: 0, boosts: 0, respawns: 0 });
  G.car.lap = 0; G.car.wantLane = 1; G.laneManual = false;
  resetCar(G.car, G.S, 0, 0); placeCarMesh(true); snapCam();
  const fin = level().pieces[level().pieces.length - 1] === 'finish';
  const split = G.S.hasSplit ? ' At ⋎ splits pick a lane with ← → (inside lane on a curve is shorter!).' : '';
  msg(G.S.closed ? `Circuit! ${G.S.laps} laps. Hold ▶ Gas (↑) to go!${split}`
    : fin ? 'Hold ▶ Gas (↑) to go! Boosters ⚡ give speed — loops need it.' + split : 'This track has no 🏁 Finish yet — open 🔧 Build to add one.');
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

function finishRace() {
  const R = G.race; R.state = 'done'; sfx('win');
  const t = R.time, key = bestKey(), prev = G.best[key];
  const newBest = prev == null || t < prev; if (newBest) G.best[key] = t;
  const pts = Math.max(100, Math.round(2000 - t * 80)) + R.loops * 100 + R.jumps * 150 + R.boosts * 25 - R.respawns * 100;
  G.score += Math.max(50, pts); store.set('score', G.score); store.set('best', G.best);
  showResult(newBest ? 'New best! 🏆' : 'Finished! 🏁',
    `Time <b>${fmt(t)}</b> (best ${fmt(G.best[key])})${G.S.closed ? ` · ${G.S.laps} laps` : ''}<br>Loops ${R.loops} · Jumps ${R.jumps} · Boosts ${R.boosts}${R.respawns ? ` · Crashes ${R.respawns}` : ''}<br>+${Math.max(50, pts)} points`);
  hud();
}

// ---------- race simulation ----------
function stepRace() {
  const R = G.race, car = G.car;
  if (R.state === 'ready') { if (G.input.gas) { R.state = 'go'; toast('GO!'); sfx('go'); msg(''); } else return; }
  if (R.state !== 'go' && R.state !== 'done') return;
  if (R.state === 'done') { stepCar(car, G.S, { gas: 0, brake: 1 }); car.events.length = 0; return; }
  R.time += DT;
  stepCar(car, G.S, G.input);
  for (const e of car.events) {
    if (e === 'boost') { R.boosts++; toast('BOOST!'); sfx('boost'); }
    if (e === 'loopDone') { R.loops++; toast('LOOP!'); sfx('loop'); }
    if (e === 'launch') R.inJump = true;
    if (e === 'landed' || (e === 'reattach' && R.inJump)) { R.inJump = false; R.jumps++; toast('BIG AIR!'); sfx('land'); }
    if (e === 'launch') sfx('jump');
    if (e === 'crash') { toast('CRASH!'); sfx('crash'); msg(car.crashMsg + ' Respawning…'); }
    if (e === 'lap' && !car.finished && car.lap < G.S.laps) { toast(`LAP ${car.lap + 1}/${G.S.laps}`); sfx('loop'); msg(`Lap ${car.lap + 1} of ${G.S.laps}`); }
    if (e === 'split') { toast(car.laneSide < 0 ? '← LEFT LANE' : 'RIGHT LANE →'); }
    if (e === 'merge') { if (!G.laneManual) car.wantLane = -car.wantLane; G.laneManual = false; updateLaneUI(); } // alternate by default
    if (e === 'finish') finishRace();
  }
  car.events.length = 0;
  if (car.mode === 'crash' && car.crashT > 1.3) {
    R.respawns++;
    const p = Math.max(0, car.lastPiece - 1);
    let s = (G.S.pieceStart[p] || 0) * G.S.ds;
    resetCar(car, G.S, s, 17); placeCarMesh(true); snapCam(); msg("Back on track with a helpful push!");
    setTimeout(() => { if (G.race.state === 'go' && G.car.mode === 'track') msg(''); }, 1800);
  }
}

// ---------- car + camera visuals ----------
const _m = new THREE.Matrix4(), _q = new THREE.Quaternion(), _side = new THREE.Vector3();
function placeCarMesh(snap) {
  const car = G.car, mesh = G.carMesh;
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
const touch = { gas: false, brake: false };
function hold(btn, name) {
  const on = (e) => { e.preventDefault(); unlockAudio(); touch[name] = true; btn.classList.add('down'); };
  const off = () => { touch[name] = false; btn.classList.remove('down'); };
  btn.addEventListener('pointerdown', on); btn.addEventListener('pointerup', off);
  btn.addEventListener('pointerleave', off); btn.addEventListener('pointercancel', off);
}
hold($('btnGas'), 'gas'); hold($('btnBrake'), 'brake');
// twin lanes: choose which lane to take at the next Split (locked while on the split lanes)
function chooseLane(side) {
  G.car.wantLane = side; G.laneManual = true; updateLaneUI();
  if (G.car.laneLocked && G.car.laneSide !== side) toast('Lane set for the next split');
}
function updateLaneUI() {
  $('btnLaneL').classList.toggle('on', G.car.wantLane < 0); $('btnLaneR').classList.toggle('on', G.car.wantLane > 0);
}
$('btnLaneL').addEventListener('pointerdown', (e) => { e.preventDefault(); chooseLane(-1); });
$('btnLaneR').addEventListener('pointerdown', (e) => { e.preventDefault(); chooseLane(1); });
document.querySelectorAll('#spaceCtl .sm').forEach((b) => b.addEventListener('pointerdown', (e) => {
  e.preventDefault(); space.adjust(+(b.dataset.a || 0), +(b.dataset.p || 0));
}));
$('btnLaunch').addEventListener('pointerdown', (e) => { e.preventDefault(); unlockAudio(); spaceAction(); });
function readInput() {
  G.input.gas = (touch.gas || keys.has('arrowup') || keys.has('w') || keys.has(' ')) ? 1 : 0;
  G.input.brake = (touch.brake || keys.has('arrowdown') || keys.has('s')) ? 1 : 0;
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
      $('spd').textContent = Math.round(Math.abs(G.car.mode === 'track' ? G.car.v : G.car.vel.length()) * 12);
      G.carMesh.userData.glow.visible = !!G.car._boosting;
      G.carMesh.userData.wheels.forEach((w) => (w.rotation.x -= G.car.v * dt / 0.17));
    } else {
      controls.update();
      if (G.hl) { const tt = now / 1000; G.hl.userData.mat.opacity = 0.55 + 0.25 * Math.sin(tt * 5); G.hl.userData.arrow.position.y = G.hl.userData.arrow.userData.baseY + 0.25 * Math.sin(tt * 4); G.hl.userData.arrow.rotation.y = tt * 2; }
    }
    renderer.render(world.scene, camera);
  }
  requestAnimationFrame(frame);
}

loadLevel(0);
$('loading').remove();
requestAnimationFrame(frame);
