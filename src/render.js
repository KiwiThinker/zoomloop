// Scene, toy-like materials, track meshes (single + v6 diverging forks), car model.
import * as THREE from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { TRACK_W, CELL, BASE_Y, STEP_H, LANE, LOOP_R, buildPath } from './track.js';

export function makeRenderer(canvas) {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, preserveDrawingBuffer: true });
  renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.toneMapping = THREE.NeutralToneMapping; renderer.toneMappingExposure = 0.95;
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  return renderer;
}

export function makeWorld(renderer) {
  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x8fd3ff);
  scene.fog = new THREE.Fog(0x8fd3ff, 60, 160);
  const pmrem = new THREE.PMREMGenerator(renderer);
  scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture; scene.environmentIntensity = 0.45;

  const hemi = new THREE.HemisphereLight(0xffffff, 0x88aaff, 0.8); scene.add(hemi);
  const sun = new THREE.DirectionalLight(0xffffff, 1.9);
  sun.position.set(30, 50, 20); sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  const sc = sun.shadow.camera; sc.left = -60; sc.right = 60; sc.top = 60; sc.bottom = -60; sc.far = 150;
  scene.add(sun); scene.add(sun.target);

  const cv = document.createElement('canvas'); cv.width = cv.height = 256;
  const g = cv.getContext('2d');
  g.fillStyle = '#5cc76a'; g.fillRect(0, 0, 256, 256);
  g.fillStyle = '#52b85f'; g.fillRect(0, 0, 128, 128); g.fillRect(128, 128, 128, 128);
  g.strokeStyle = 'rgba(255,255,255,0.35)'; g.lineWidth = 3; g.strokeRect(1, 1, 254, 254);
  const tex = new THREE.CanvasTexture(cv); tex.wrapS = tex.wrapT = THREE.RepeatWrapping; tex.repeat.set(50, 50);
  tex.colorSpace = THREE.SRGBColorSpace;
  const floor = new THREE.Mesh(new THREE.PlaneGeometry(400, 400), new THREE.MeshStandardMaterial({ map: tex, roughness: 0.95 }));
  floor.rotation.x = -Math.PI / 2; floor.receiveShadow = true; scene.add(floor);

  const blockCols = [0xff5a5f, 0xffd23f, 0x3fa7ff, 0xb06bff];
  for (let k = 0; k < 18; k++) {
    const sz = 1.5 + Math.random() * 2.5;
    const m = new THREE.Mesh(new THREE.BoxGeometry(sz, sz, sz), new THREE.MeshStandardMaterial({ color: blockCols[k % 4], roughness: 0.4 }));
    const a = Math.random() * Math.PI * 2, r = 45 + Math.random() * 40;
    m.position.set(Math.cos(a) * r, sz / 2, Math.sin(a) * r); m.rotation.y = Math.random() * 3;
    m.castShadow = true; m.receiveShadow = true; scene.add(m);
  }
  const grid = new THREE.GridHelper(CELL * 30, 30, 0xffffff, 0xffffff);
  grid.material.transparent = true; grid.material.opacity = 0.35; grid.position.set(CELL / 2, 0.02, CELL / 2);
  scene.add(grid);
  return { scene, sun, grid, floor };
}

// --- track meshes ----------------------------------------------------------
const MAT = {
  road: new THREE.MeshStandardMaterial({ color: 0xff6a00, roughness: 0.45, metalness: 0.0 }),
  rail: new THREE.MeshStandardMaterial({ color: 0xff9a3c, roughness: 0.3 }),
  boost: new THREE.MeshStandardMaterial({ color: 0x29e3ff, emissive: 0x0a8fb0, emissiveIntensity: 0.6, roughness: 0.3 }),
  loop: new THREE.MeshStandardMaterial({ color: 0xff6a00, roughness: 0.35, side: THREE.DoubleSide }),
  mergeRoad: new THREE.MeshStandardMaterial({ color: 0xff8224, roughness: 0.42 }),
  pillar: new THREE.MeshStandardMaterial({ color: 0x3355ff, roughness: 0.5 }),
  gate: new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.4 }),
  divider: new THREE.MeshStandardMaterial({ color: 0xffd23f, roughness: 0.4 }),
  splitSign: new THREE.MeshStandardMaterial({ color: 0x2a9df4, roughness: 0.4 }),
  mergeSign: new THREE.MeshStandardMaterial({ color: 0xb06bff, roughness: 0.4 }),
  ghostOk: new THREE.MeshBasicMaterial({ color: 0xfff25a, transparent: true, opacity: 0.7, depthWrite: false }),
  ghostBad: new THREE.MeshBasicMaterial({ color: 0xff2244, transparent: true, opacity: 0.8, depthWrite: false }),
};
function checkerMat() {
  const cv = document.createElement('canvas'); cv.width = 64; cv.height = 64;
  const g = cv.getContext('2d');
  for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) { g.fillStyle = (x + y) % 2 ? '#111' : '#fff'; g.fillRect(x * 8, y * 8, 8, 8); }
  const t = new THREE.CanvasTexture(cv); t.colorSpace = THREE.SRGBColorSpace; t.magFilter = THREE.NearestFilter;
  return new THREE.MeshStandardMaterial({ map: t, roughness: 0.5 });
}
MAT.finish = checkerMat();

function labelTex(text, bg, fg = '#ffffff') {
  const cv = document.createElement('canvas'); cv.width = 128; cv.height = 64;
  const g = cv.getContext('2d');
  g.fillStyle = bg;
  g.beginPath(); g.roundRect(4, 4, 120, 56, 16); g.fill();
  g.strokeStyle = '#ffffff'; g.lineWidth = 4; g.stroke();
  g.fillStyle = fg; g.font = 'bold 30px Trebuchet MS, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
  g.fillText(text, 64, 34);
  const t = new THREE.CanvasTexture(cv); t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

function sweep(seg, i0, i1, mat, { rails = true, thick = 0.12, lift = 0, widen = 0, off = null } = {}) {
  const w = TRACK_W / 2 + widen, rh = 0.22;
  const prof = rails
    ? [[-w - 0.08, rh], [-w - 0.08, -thick], [w + 0.08, -thick], [w + 0.08, rh], [w, rh], [w, 0], [-w, 0], [-w, rh]]
    : [[-w, 0], [w, 0], [w, -thick], [-w, -thick]];
  const P = prof.length, pos = [], uv = [], idx = [];
  const count = i1 - i0 + 1;
  for (let i = i0; i <= i1; i++) {
    const p = seg.pos[i], u = seg.up[i], sd = seg.side[i], o = off ? off(i) : 0;
    for (let k = 0; k < P; k++) {
      const [a0, b0] = prof[k], a = a0 + o, b = b0 + lift;
      pos.push(p.x + sd.x * a + u.x * b, p.y + sd.y * a + u.y * b, p.z + sd.z * a + u.z * b);
      uv.push(k / (P - 1), (i - i0) * seg.ds / TRACK_W);
    }
  }
  for (let r = 0; r < count - 1; r++) for (let k = 0; k < P; k++) {
    const k2 = (k + 1) % P;
    const a = r * P + k, b = r * P + k2, c = (r + 1) * P + k, d = (r + 1) * P + k2;
    idx.push(a, c, b, b, c, d);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  geo.setIndex(idx); geo.computeVertexNormals();
  const m = new THREE.Mesh(geo, mat); m.castShadow = true; m.receiveShadow = true;
  return m;
}

function gate(p, t, color, label) {
  const g = new THREE.Group();
  const mat = new THREE.MeshStandardMaterial({ color, roughness: 0.4 });
  const postGeo = new THREE.BoxGeometry(0.2, 2.6, 0.2);
  const side = new THREE.Vector3().crossVectors(t, new THREE.Vector3(0, 1, 0)).normalize();
  for (const sg of [-1, 1]) {
    const post = new THREE.Mesh(postGeo, mat); post.castShadow = true;
    post.position.copy(p).addScaledVector(side, sg * (TRACK_W / 2 + 0.3)); post.position.y += 1.3; g.add(post);
  }
  const bar = new THREE.Mesh(new THREE.BoxGeometry(TRACK_W + 0.9, 0.5, 0.15), label === 'finish' ? MAT.finish : mat);
  bar.position.copy(p); bar.position.y += 2.6; bar.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(side, new THREE.Vector3(0, 1, 0), t.clone().negate()));
  bar.castShadow = true; g.add(bar);
  return g;
}

// Top of the highest deck across ALL segments that lies under world point (x, z) and below height `below`.
export function supportBase(S, x, z, below, pad = 0.2, self = -1, selfSeg = null) {
  let top = 0;
  const segs = S.allSegments || [S];
  for (const seg of segs) {
    const near = Math.round(CELL * 1.2 / seg.ds), m = seg.n - 1;
    const isSelf = (!selfSeg && seg === S) || seg === selfSeg;
    for (let i = 0; i < seg.n; i++) {
      if (seg.gap[i]) continue;
      if (isSelf && self >= 0) {
        let d = Math.abs(i - self);
        if (seg.closed) d = Math.min(d, m - d);
        if (d < near) continue;
      }
      const q = seg.pos[i];
      if (q.y > below - 0.9 || q.y + 0.24 <= top) continue;
      const dx = q.x - x, dz = q.z - z, r = TRACK_W / 2 + 0.1 + pad;
      if (dx * dx + dz * dz < r * r) top = q.y + 0.24;
    }
  }
  return top;
}

function post(x, z, y0, y1, r0, r1) {
  const h = y1 - y0; if (h < 0.08) return null;
  const m = new THREE.Mesh(new THREE.CylinderGeometry(r0, r1, h, 10), MAT.pillar);
  m.position.set(x, y0 + h / 2, z); m.castShadow = true; return m;
}

// Render one sampled PathSeg into `group` and append pillar records into `pillars`.
function buildSegmentMesh(S, seg, group, pillars) {
  const matOf = (i) => {
    if (seg.gap[i]) return null;
    const t = seg.types[seg.piece[i]];
    if (t === 'booster') return 'boost';
    if (t === 'loop') return 'loop';
    if (t === 'merge') return 'mergeRoad';
    return 'road';
  };
  let i0 = 0, cur = matOf(0);
  for (let i = 1; i <= seg.n; i++) {
    const m = i < seg.n ? matOf(i) : '__end';
    if (m !== cur) {
      if (cur) {
        const e = Math.min(seg.n - 1, i);
        group.add(sweep(seg, i0, e, MAT[cur]));
      }
      i0 = i; cur = m;
    }
  }

  seg.placed.forEach((pc, pi) => {
    const a = seg.pieceStart[pi];
    if (a === undefined) return;
    const b = seg.pieceStart[pi + 1] ?? seg.n - 1;
    if (pc.type === 'finish') {
      const k = Math.floor((a + b) / 2);
      const strip = sweep(seg, Math.max(a, k - 5), Math.min(b, k + 5), MAT.finish, { rails: false, thick: -0.01 });
      group.add(strip); group.add(gate(seg.pos[k], seg.tan[k], 0x111111, 'finish'));
    }
    if (pc.type === 'start') group.add(gate(seg.pos[Math.min(seg.n - 1, a + 4)], seg.tan[Math.min(seg.n - 1, a + 4)], 0x2a9df4, 'start'));
    if (pc.type === 'booster') {
      const k = Math.floor((a + b) / 2);
      const arch = new THREE.Mesh(new THREE.TorusGeometry(TRACK_W / 2 + 0.5, 0.16, 8, 20, Math.PI), MAT.boost);
      arch.position.copy(seg.pos[k]); arch.lookAt(seg.pos[k].clone().add(seg.tan[k]));
      group.add(arch);
      for (let c = -1; c <= 1; c++) {
        const kk = Math.min(seg.n - 1, Math.max(0, k + c * 10));
        const ch = new THREE.Mesh(new THREE.ConeGeometry(0.3, 0.5, 3), new THREE.MeshBasicMaterial({ color: 0xffffff }));
        ch.position.copy(seg.pos[kk]).addScaledVector(seg.up[kk], 0.03);
        ch.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(seg.side[kk], seg.tan[kk], seg.up[kk]));
        ch.scale.set(1, 1, 0.12); group.add(ch);
      }
    }
    if (pc.type === 'loop') {
      const st = pc.state, D = [[0, -1], [1, 0], [0, 1], [-1, 0]];
      const [dx, dz] = D[st.dir], [sx, sz] = D[(st.dir + 1) % 4];
      const cy = BASE_Y + st.level * STEP_H + LOOP_R, sAx = 0.8, sPost = -(TRACK_W / 2 + 0.42);
      const fx = st.x + dx * CELL, fz = st.z + dz * CELL;
      const px = fx + sx * sPost, pz = fz + sz * sPost;
      const p1 = post(px, pz, supportBase(S, px, pz, cy, 0.1), cy + 0.1, 0.12, 0.16); if (p1) group.add(p1);
      const axL = sAx - sPost;
      const ax = new THREE.Mesh(new THREE.CylinderGeometry(0.09, 0.09, axL, 10), MAT.pillar);
      ax.position.set(fx + sx * (sPost + axL / 2), cy, fz + sz * (sPost + axL / 2));
      ax.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), new THREE.Vector3(sx, 0, sz));
      ax.castShadow = true; group.add(ax);
      const hub = new THREE.Mesh(new THREE.SphereGeometry(0.2, 12, 8), MAT.divider);
      hub.position.set(fx + sx * sAx, cy, fz + sz * sAx); group.add(hub);
    }
  });

  // Overpass-aware pillars for raised sections
  for (let i = 0; i < seg.n - (seg.closed ? 1 : 0); i += Math.round(CELL / seg.ds)) {
    const p = seg.pos[i];
    if (seg.gap[i] || seg.loop[i] || p.y < BASE_Y + 0.5) continue;
    const topY = p.y - 0.12, base = supportBase(S, p.x, p.z, p.y, 0.2, i, seg);
    const pil = post(p.x, p.z, base, topY, 0.14, 0.2);
    if (pil) { pil.userData = { pillar: true, top: topY, base, x: p.x, z: p.z }; group.add(pil); pillars.push(pil.userData); }
  }
}

function addBranchSign(group, pos, tan, text, bg) {
  const mat = new THREE.MeshBasicMaterial({ map: labelTex(text, bg), transparent: true, side: THREE.DoubleSide });
  const sign = new THREE.Mesh(new THREE.PlaneGeometry(1.6, 0.8), mat);
  sign.position.copy(pos).add(new THREE.Vector3(0, 1.9, 0));
  sign.lookAt(sign.position.clone().sub(tan));
  group.add(sign);
  const pole = post(pos.x, pos.z, pos.y, sign.position.y - 0.35, 0.05, 0.05);
  if (pole) group.add(pole);
}

export function buildTrackMesh(S) {
  const group = new THREE.Group();
  const pillars = [];

  if (!S.isFork) {
    buildSegmentMesh(S, S, group, pillars);
    group.userData.pillars = pillars;
    return group;
  }

  for (const seg of S.allSegments) {
    buildSegmentMesh(S, seg, group, pillars);
  }

  // Split divider nose + sign + Left/Right route labels
  if (S.splitState) {
    const st = S.splitState;
    const D = [[0, -1], [1, 0], [0, 1], [-1, 0]];
    const [dx, dz] = D[st.dir], [sx, sz] = D[(st.dir + 1) % 4];
    const t = new THREE.Vector3(dx, 0, dz), sd = new THREE.Vector3(sx, 0, sz), up = new THREE.Vector3(0, 1, 0);
    const p = new THREE.Vector3(st.x + dx * CELL * 0.85, BASE_Y + st.level * STEP_H, st.z + dz * CELL * 0.85);
    const nose = new THREE.Mesh(new THREE.ConeGeometry(0.26, 1.5, 3), MAT.divider);
    nose.position.copy(p).addScaledVector(up, 0.14);
    nose.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(sd, t.clone().negate(), up));
    nose.scale.set(1, 1, 0.25); group.add(nose);

    // Keep sign poles beside the road, outside the driving surface.
    const outer = LANE + TRACK_W / 2 + 0.65;
    addBranchSign(group, new THREE.Vector3(st.x, BASE_Y + st.level * STEP_H, st.z).addScaledVector(sd, -(TRACK_W / 2 + 0.65)), t, '⋎ SPLIT', '#2a9df4');

    // Small branch labels just after the split, outside Left & Right
    const pL = new THREE.Vector3(st.x + dx * (CELL + 0.6) - sx * outer, BASE_Y + st.level * STEP_H, st.z + dz * (CELL + 0.6) - sz * outer);
    const pR = new THREE.Vector3(st.x + dx * (CELL + 0.6) + sx * outer, BASE_Y + st.level * STEP_H, st.z + dz * (CELL + 0.6) + sz * outer);
    addBranchSign(group, pL, t, '◀ LEFT', '#0ea5e9');
    addBranchSign(group, pR, t, 'RIGHT ▶', '#f97316');
  }

  // Merge divider nose + sign
  if (S.merged && S.mergeInfo && S.mergeInfo.ok) {
    const m = S.mergeInfo;
    const D = [[0, -1], [1, 0], [0, 1], [-1, 0]];
    const [dx, dz] = D[m.mergeDir], [sx, sz] = D[(m.mergeDir + 1) % 4];
    const t = new THREE.Vector3(dx, 0, dz), sd = new THREE.Vector3(sx, 0, sz), up = new THREE.Vector3(0, 1, 0);
    const p = m.endPos.clone().addScaledVector(t, -1.0);
    const nose = new THREE.Mesh(new THREE.ConeGeometry(0.26, 1.4, 3), MAT.divider);
    nose.position.copy(p).addScaledVector(up, 0.14);
    nose.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(sd, t, up));
    nose.scale.set(1, 1, 0.25); group.add(nose);
    addBranchSign(group, m.endPos.clone().addScaledVector(sd, -(TRACK_W / 2 + 0.65)), t, '⋏ MERGE', '#9b4dff');
  }

  group.userData.pillars = pillars;
  return group;
}

// Helper to resolve a segment + local piece index from (S, branch, index)
function resolvePieceInPath(S, branch, index) {
  if (!S.isFork) {
    const a = S.pieceStart[index];
    if (a === undefined) return null;
    const b = index + 1 < S.types.length && S.pieceStart[index + 1] !== undefined ? S.pieceStart[index + 1] : S.n - 1;
    return { seg: S, a, b };
  }
  let seg = S.trunk, pi = index;
  if (branch === 'main') {
    if (index === S.track.main.length - 1) { // the 'split' piece itself
      seg = S.branches.left; pi = 0;
    } else {
      seg = S.trunk; pi = index;
    }
  } else if (branch === 'left') {
    seg = S.branches.left; pi = index + 1; // offset by split ramp at 0
  } else if (branch === 'right') {
    seg = S.branches.right; pi = index + 1;
  } else if (branch === 'after') {
    if (index === 0 && S.track.fork.after[0] === 'merge') {
      seg = S.branches.left; pi = seg.types.length - 1;
    } else if (S.after) {
      seg = S.after; pi = S.track.fork.after[0] === 'merge' ? index - 1 : index;
    } else return null;
  }
  const a = seg.pieceStart[pi];
  if (a === undefined) return null;
  const b = pi + 1 < seg.types.length && seg.pieceStart[pi + 1] !== undefined ? seg.pieceStart[pi + 1] : seg.n - 1;
  return { seg, a, b };
}

// Translucent preview of a piece in a hypothetical track.
export function buildGhost(track, idx, ok, branch = 'main') {
  try {
    const S = buildPath(track, 0.15);
    const hit = resolvePieceInPath(S, branch, idx);
    if (!hit) return null;
    const m = sweep(hit.seg, Math.max(0, hit.a - 1), hit.b, ok ? MAT.ghostOk : MAT.ghostBad, { rails: false, thick: 0.1, lift: 0.14, widen: 0.1 });
    m.castShadow = false; m.receiveShadow = false; m.renderOrder = 6;
    return m;
  } catch (e) { return null; }
}

// Highlight for the selected piece: pulsing cyan ribbon + bobbing arrow marker.
export function buildHighlight(S, idx, branch = 'main') {
  const hit = resolvePieceInPath(S, branch, idx);
  if (!hit) return null;
  const { seg, a, b } = hit;
  const mat = new THREE.MeshBasicMaterial({ color: 0x00e5ff, transparent: true, opacity: 0.7, depthWrite: false });
  const g = new THREE.Group();
  const ribbon = sweep(seg, a, Math.min(seg.n - 1, b + 1), mat, { rails: false, thick: 0.05, lift: 0.07, widen: 0.12 });
  ribbon.castShadow = false; ribbon.receiveShadow = false; ribbon.renderOrder = 4; g.add(ribbon);
  const k = Math.floor((a + b) / 2), p = seg.pos[k];
  const arrow = new THREE.Mesh(new THREE.ConeGeometry(0.45, 0.9, 4), new THREE.MeshBasicMaterial({ color: 0xffffff }));
  arrow.rotation.x = Math.PI; arrow.scale.setScalar(1.9); arrow.position.set(p.x, p.y + 4.2, p.z); arrow.userData.baseY = p.y + 4.2;
  const ring = new THREE.Mesh(new THREE.TorusGeometry(0.5, 0.09, 8, 20), new THREE.MeshBasicMaterial({ color: 0x00e5ff }));
  ring.rotation.x = Math.PI / 2; ring.scale.setScalar(1.8); ring.position.set(p.x, p.y + 3.0, p.z);
  g.add(arrow); g.add(ring);
  g.userData = { mat, arrow };
  return g;
}

// Subtle highlight ribbon along the currently active fork route in build mode.
export function buildBranchHighlight(S, activeBranch) {
  if (!S.isFork || (activeBranch !== 'left' && activeBranch !== 'right')) return null;
  const seg = activeBranch === 'left' ? S.branches.left : S.branches.right;
  const color = activeBranch === 'left' ? 0x38bdf8 : 0xfb923c;
  const mat = new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.28, depthWrite: false });
  const m = sweep(seg, 0, seg.n - 1, mat, { rails: false, thick: 0.03, lift: 0.04, widen: 0.18 });
  m.castShadow = false; m.receiveShadow = false; m.renderOrder = 3;
  return m;
}

// --- the car: chunky die-cast toy (v6: raised nose/body clearance so nothing pokes through loops) ---
export function buildCar(color = 0xe8202a) {
  const car = new THREE.Group();
  const paint = new THREE.MeshPhysicalMaterial({ color, metalness: 0.6, roughness: 0.22, clearcoat: 1, clearcoatRoughness: 0.08 });
  const dark = new THREE.MeshStandardMaterial({ color: 0x15151c, roughness: 0.6 });
  const chrome = new THREE.MeshStandardMaterial({ color: 0xffffff, metalness: 1, roughness: 0.12 });
  const glass = new THREE.MeshPhysicalMaterial({ color: 0x223355, metalness: 0.2, roughness: 0.05, transmission: 0, opacity: 0.9 });
  const stripe = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.3 });
  // v6: body bottom at y = 0.18 (was 0.15) and nose bottom at y = 0.19 (was 0.15) for clean loop clearance
  const body = new THREE.Mesh(new THREE.BoxGeometry(0.78, 0.21, 1.46), paint); body.position.y = 0.285; car.add(body);
  const nose = new THREE.Mesh(new THREE.BoxGeometry(0.74, 0.12, 0.36), paint); nose.position.set(0, 0.25, -0.86); car.add(nose);
  const cab = new THREE.Mesh(new THREE.BoxGeometry(0.6, 0.2, 0.62), glass); cab.position.set(0, 0.48, 0.08); car.add(cab);
  const roof = new THREE.Mesh(new THREE.BoxGeometry(0.62, 0.05, 0.5), paint); roof.position.set(0, 0.59, 0.1); car.add(roof);
  const st = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.01, 1.84), stripe); st.position.set(0, 0.395, -0.14); car.add(st);
  const wing = new THREE.Mesh(new THREE.BoxGeometry(0.86, 0.05, 0.2), dark); wing.position.set(0, 0.57, 0.72); car.add(wing);
  for (const sx of [-0.3, 0.3]) { const p = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.18, 0.08), dark); p.position.set(sx, 0.47, 0.72); car.add(p); }
  const engine = new THREE.Mesh(new THREE.CylinderGeometry(0.09, 0.09, 0.3, 10), chrome);
  engine.rotation.x = Math.PI / 2; engine.position.set(0, 0.46, 0.55); car.add(engine);
  const wheelGeo = new THREE.CylinderGeometry(0.17, 0.17, 0.16, 18); wheelGeo.rotateZ(Math.PI / 2);
  const hubGeo = new THREE.CylinderGeometry(0.09, 0.09, 0.17, 12); hubGeo.rotateZ(Math.PI / 2);
  car.userData.wheels = [];
  for (const [x, z, s] of [[-0.42, -0.55, 1], [0.42, -0.55, 1], [-0.44, 0.5, 1.15], [0.44, 0.5, 1.15]]) {
    const w = new THREE.Group();
    w.add(new THREE.Mesh(wheelGeo, dark)); w.add(new THREE.Mesh(hubGeo, chrome));
    w.position.set(x, 0.17 * s, z); w.scale.setScalar(s); car.add(w); car.userData.wheels.push(w);
  }
  car.traverse((o) => { if (o.isMesh) { o.castShadow = true; } });
  car.userData.paint = paint;
  const glow = new THREE.Mesh(new THREE.ConeGeometry(0.16, 0.8, 10), new THREE.MeshBasicMaterial({ color: 0x5ff7ff, transparent: true, opacity: 0.85 }));
  glow.rotation.x = -Math.PI / 2; glow.position.set(0, 0.32, 1.15); glow.visible = false; car.add(glow);
  car.userData.glow = glow;
  // v7 afterburner: twin exhaust plumes from the back corners, streaming backwards (+z) and angled down toward the
  // road so the chase camera (behind and above) sees their length. They sit either side of the cyan booster-pad glow.
  const flame = new THREE.Group();
  const mk = (r, h, color, op) => { const m = new THREE.Mesh(new THREE.ConeGeometry(r, h, 10), new THREE.MeshBasicMaterial({ color, transparent: true, opacity: op })); m.rotation.x = -Math.PI / 2; return m; };
  for (const sx of [-0.3, 0.3]) {
    const plume = new THREE.Group();
    const outer = mk(0.2, 1.9, 0xff3b00, 1), inner = mk(0.1, 1.25, 0xffb020, 1), core = mk(0.045, 0.5, 0xfff4b0, 1);
    outer.position.z = 0.95; inner.position.z = 0.65; core.position.z = 0.3;
    plume.add(outer, inner, core);
    plume.rotation.x = 0.5; // tilt the tail down so it is seen side-on from the chase camera
    plume.position.set(sx, 0, 0);
    flame.add(plume);
  }
  flame.position.set(0, 0.36, 0.72); flame.visible = false; car.add(flame);
  car.userData.flame = flame;
  return car;
}

// --- v4: racer numbers, stripes and floating markers -------------------------------
function numberTex(num, bg, fg) {
  const cv = document.createElement('canvas'); cv.width = cv.height = 64;
  const g = cv.getContext('2d');
  g.fillStyle = bg; g.beginPath(); g.arc(32, 32, 30, 0, 7); g.fill();
  g.fillStyle = fg; g.font = 'bold 40px Trebuchet MS, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
  g.fillText(String(num), 32, 35);
  const t = new THREE.CanvasTexture(cv); t.colorSpace = THREE.SRGBColorSpace; return t;
}
export function decorateCar(car, num, stripeColor = 0xffffff) {
  const tex = numberTex(num, '#ffffff', '#1b1b2f');
  const roundel = new THREE.Mesh(new THREE.CircleGeometry(0.2, 20), new THREE.MeshBasicMaterial({ map: tex }));
  roundel.rotation.x = -Math.PI / 2; roundel.position.set(0, 0.62, 0.1); car.add(roundel);
  const stripe = new THREE.MeshStandardMaterial({ color: stripeColor, roughness: 0.4 });
  for (const sx of [-0.39, 0.39]) {
    const s = new THREE.Mesh(new THREE.BoxGeometry(0.02, 0.08, 1.2), stripe); s.position.set(sx, 0.32, -0.1); car.add(s);
  }
  return car;
}
export function buildMarker(color, num, isPlayer) {
  const g = new THREE.Group();
  if (isPlayer) {
    const arrow = new THREE.Mesh(new THREE.ConeGeometry(0.28, 0.55, 4), new THREE.MeshBasicMaterial({ color: 0xffe14d }));
    arrow.rotation.x = Math.PI; arrow.position.y = 0.3; g.add(arrow);
  } else {
    const tex = numberTex(num, '#' + new THREE.Color(color).getHexString(), '#ffffff');
    const badge = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshBasicMaterial({ map: tex, depthTest: false, transparent: true, opacity: 0.92 }));
    badge.userData.badge = true; badge.scale.setScalar(0.62); badge.renderOrder = 5; g.add(badge);
  }
  g.userData.base = isPlayer ? 2.0 : 1.7;
  return g;
}
