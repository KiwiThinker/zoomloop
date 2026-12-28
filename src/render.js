// Scene, toy-like materials, track meshes, car model.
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

  // playroom floor: soft checker "play mat"
  const cv = document.createElement('canvas'); cv.width = cv.height = 256;
  const g = cv.getContext('2d');
  g.fillStyle = '#5cc76a'; g.fillRect(0, 0, 256, 256);
  g.fillStyle = '#52b85f'; g.fillRect(0, 0, 128, 128); g.fillRect(128, 128, 128, 128);
  g.strokeStyle = 'rgba(255,255,255,0.35)'; g.lineWidth = 3; g.strokeRect(1, 1, 254, 254);
  const tex = new THREE.CanvasTexture(cv); tex.wrapS = tex.wrapT = THREE.RepeatWrapping; tex.repeat.set(50, 50);
  tex.colorSpace = THREE.SRGBColorSpace;
  const floor = new THREE.Mesh(new THREE.PlaneGeometry(400, 400), new THREE.MeshStandardMaterial({ map: tex, roughness: 0.95 }));
  floor.rotation.x = -Math.PI / 2; floor.receiveShadow = true; scene.add(floor);

  // a few toy blocks for scale and colour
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

// Sweep a U-shaped road profile along path samples [i0, i1].
// `off(i)` (optional) shifts the profile sideways, used for the twin lanes after a Split.
function sweep(S, i0, i1, mat, { rails = true, thick = 0.12, lift = 0, widen = 0, off = null } = {}) {
  const w = TRACK_W / 2 + widen, rh = 0.22;
  // profile in (side, up)
  const prof = rails
    ? [[-w - 0.08, rh], [-w - 0.08, -thick], [w + 0.08, -thick], [w + 0.08, rh], [w, rh], [w, 0], [-w, 0], [-w, rh]]
    : [[-w, 0], [w, 0], [w, -thick], [-w, -thick]];
  const P = prof.length, pos = [], uv = [], idx = [];
  const count = i1 - i0 + 1;
  for (let i = i0; i <= i1; i++) {
    const p = S.pos[i], u = S.up[i], sd = S.side[i], o = off ? off(i) : 0;
    for (let k = 0; k < P; k++) {
      const [a0, b0] = prof[k], a = a0 + o, b = b0 + lift;
      pos.push(p.x + sd.x * a + u.x * b, p.y + sd.y * a + u.y * b, p.z + sd.z * a + u.z * b);
      uv.push(k / (P - 1), (i - i0) * S.ds / TRACK_W);
    }
  }
  for (let r = 0; r < count - 1; r++) for (let k = 0; k < P; k++) {
    const k2 = (k + 1) % P; if (!rails && false) continue;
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

const twinAt = (S, i) => S.lane[i] > 1e-3;
// half-width of the deck at sample i (twin lanes are wider)
const halfW = (S, i) => TRACK_W / 2 + 0.1 + LANE * S.lane[i];

// Top of the highest deck that lies under world point (x, z) and below height `below`,
// so pillars stand on a lower crossing track instead of piercing it. Ground = 0.
export function supportBase(S, x, z, below, pad = 0.2, self = -1) {
  let top = 0;
  const near = Math.round(CELL * 1.2 / S.ds), m = S.n - 1;
  for (let i = 0; i < S.n; i++) {
    if (S.gap[i]) continue;
    if (self >= 0) { let d = Math.abs(i - self); if (S.closed) d = Math.min(d, m - d); if (d < near) continue; } // own slope
    const q = S.pos[i];
    if (q.y > below - 0.9 || q.y + 0.24 <= top) continue; // must be clearly lower (≥ ~1 level)
    const dx = q.x - x, dz = q.z - z, r = halfW(S, i) + pad;
    if (dx * dx + dz * dz < r * r) top = q.y + 0.24; // road surface + rail height
  }
  return top;
}
function post(x, z, y0, y1, r0, r1) {
  const h = y1 - y0; if (h < 0.08) return null;
  const m = new THREE.Mesh(new THREE.CylinderGeometry(r0, r1, h, 10), MAT.pillar);
  m.position.set(x, y0 + h / 2, z); m.castShadow = true; return m;
}

export function buildTrackMesh(S) {
  const group = new THREE.Group();
  // split into runs by material (and single vs twin lanes)
  const matOf = (i) => {
    if (S.gap[i]) return null;
    const t = S.types[S.piece[i]];
    const tw = twinAt(S, i) ? '2' : '';
    if (t === 'booster') return 'boost' + tw;
    if (t === 'loop') return 'loop';
    return 'road' + tw;
  };
  let i0 = 0, cur = matOf(0);
  for (let i = 1; i <= S.n; i++) {
    const m = i < S.n ? matOf(i) : '__end';
    if (m !== cur) {
      if (cur) {
        const e = Math.min(S.n - 1, i);
        if (cur.endsWith('2')) {
          const mat = MAT[cur.slice(0, -1)];
          for (const sg of [-1, 1]) group.add(sweep(S, Math.max(0, i0 - 1), e, mat, { off: (k) => sg * LANE * S.lane[k] }));
        } else group.add(sweep(S, i0, e, MAT[cur]));
      }
      i0 = i; cur = m;
    }
  }
  // finish strip, booster chevrons, start/finish gates, split/merge markers, pillars
  S.placed.forEach((pc, pi) => {
    const a = S.pieceStart[pi], b = S.pieceStart[pi + 1] ?? S.n - 1;
    if (pc.type === 'finish') {
      const k = Math.floor((a + b) / 2);
      const strip = sweep(S, Math.max(a, k - 5), Math.min(b, k + 5), MAT.finish, { rails: false, thick: -0.01 });
      group.add(strip); group.add(gate(S.pos[k], S.tan[k], 0x111111, 'finish'));
    }
    if (pc.type === 'start') group.add(gate(S.pos[a + 4], S.tan[a + 4], 0x2a9df4, 'start'));
    if (pc.type === 'booster') {
      const k = Math.floor((a + b) / 2), tw = S.lane[k] > 0.5;
      const arch = new THREE.Mesh(new THREE.TorusGeometry(TRACK_W / 2 + 0.5, 0.16, 8, 20, Math.PI), MAT.boost);
      arch.position.copy(S.pos[k]); arch.lookAt(S.pos[k].clone().add(S.tan[k]));
      if (tw) arch.scale.set((LANE + TRACK_W / 2 + 0.5) / (TRACK_W / 2 + 0.5), 1, 1);
      group.add(arch);
      for (const lo of tw ? [-LANE, LANE] : [0]) for (let c = -1; c <= 1; c++) {
        const ch = new THREE.Mesh(new THREE.ConeGeometry(0.3, 0.5, 3), new THREE.MeshBasicMaterial({ color: 0xffffff }));
        const kk = k + c * 10; ch.position.copy(S.pos[kk]).addScaledVector(S.up[kk], 0.03).addScaledVector(S.side[kk], lo);
        ch.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(S.side[kk], S.tan[kk], S.up[kk]));
        ch.scale.set(1, 1, 0.12); group.add(ch);
      }
    }
    if (pc.type === 'split' || pc.type === 'merge') {
      // yellow divider nose where the lanes part / join, plus a little lane sign
      const k = pc.type === 'split' ? Math.floor(a + (b - a) * 0.8) : Math.floor(a + (b - a) * 0.2);
      const t = S.tan[k], p = S.pos[k];
      const nose = new THREE.Mesh(new THREE.ConeGeometry(0.22, 1.4, 3), MAT.divider);
      nose.position.copy(p).addScaledVector(S.up[k], 0.12);
      nose.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(S.side[k], pc.type === 'split' ? t.clone().negate() : t, S.up[k]));
      nose.scale.set(1, 1, 0.25); group.add(nose);
      const sign = new THREE.Mesh(new THREE.BoxGeometry(0.9, 0.55, 0.06), pc.type === 'split' ? MAT.splitSign : MAT.mergeSign);
      const sp = p.clone().addScaledVector(S.up[k], 1.6);
      sign.position.copy(sp); sign.lookAt(sp.clone().sub(t)); group.add(sign);
      const pole = post(sp.x, sp.z, p.y, sp.y - 0.25, 0.05, 0.05); if (pole) group.add(pole);
    }
    if (pc.type === 'loop') {
      // loop stand: a post just outside the loop's road holding an axle at the loop centre,
      // so it never pierces the loop deck (or a lower track under it)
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
  // pillars every few samples where track is raised (not on loops). Each pillar stops on top
  // of any lower track below it, otherwise it reaches the ground.
  const pillars = [];
  for (let i = 0; i < S.n - (S.closed ? 1 : 0); i += Math.round(CELL / S.ds)) {
    const p = S.pos[i];
    if (S.gap[i] || S.loop[i] || p.y < BASE_Y + 0.5) continue;
    const topY = p.y - 0.12, base = supportBase(S, p.x, p.z, p.y, 0.2, i);
    const pil = post(p.x, p.z, base, topY, 0.14, 0.2);
    if (pil) { pil.userData = { pillar: true, top: topY, base, x: p.x, z: p.z }; group.add(pil); pillars.push(pil.userData); }
  }
  group.userData.pillars = pillars;
  return group;
}

// Translucent preview of the piece at `idx` in the (hypothetical) piece list `types`.
export function buildGhost(types, idx, ok) {
  try {
    const S = buildPath(types, 0.15);
    const a = S.pieceStart[idx];
    if (a === undefined) return null;
    const b = idx + 1 < types.length && S.pieceStart[idx + 1] !== undefined ? S.pieceStart[idx + 1] : S.n - 1;
    let lw = 0; for (let i = a; i <= b; i++) lw = Math.max(lw, S.lane[i]);
    const m = sweep(S, Math.max(0, a - 1), b, ok ? MAT.ghostOk : MAT.ghostBad, { rails: false, thick: 0.1, lift: 0.14, widen: 0.1 + LANE * lw });
    m.castShadow = false; m.receiveShadow = false; m.renderOrder = 6;
    return m;
  } catch (e) { return null; }
}

// Highlight for the selected piece: pulsing cyan ribbon + bobbing arrow marker.
export function buildHighlight(S, idx) {
  const a = S.pieceStart[idx];
  if (a === undefined) return null;
  const b = idx + 1 < S.types.length && S.pieceStart[idx + 1] !== undefined ? S.pieceStart[idx + 1] : S.n - 1;
  const mat = new THREE.MeshBasicMaterial({ color: 0x00e5ff, transparent: true, opacity: 0.7, depthWrite: false });
  const g = new THREE.Group();
  let lw = 0; for (let i = a; i <= b; i++) lw = Math.max(lw, S.lane[i]);
  const ribbon = sweep(S, a, Math.min(S.n - 1, b + 1), mat, { rails: false, thick: 0.05, lift: 0.07, widen: 0.12 + LANE * lw });
  ribbon.castShadow = false; ribbon.receiveShadow = false; ribbon.renderOrder = 4; g.add(ribbon);
  const k = Math.floor((a + b) / 2), p = S.pos[k];
  const arrow = new THREE.Mesh(new THREE.ConeGeometry(0.45, 0.9, 4), new THREE.MeshBasicMaterial({ color: 0xffffff }));
  arrow.rotation.x = Math.PI; arrow.scale.setScalar(1.9); arrow.position.set(p.x, p.y + 4.2, p.z); arrow.userData.baseY = p.y + 4.2;
  const ring = new THREE.Mesh(new THREE.TorusGeometry(0.5, 0.09, 8, 20), new THREE.MeshBasicMaterial({ color: 0x00e5ff }));
  ring.rotation.x = Math.PI / 2; ring.scale.setScalar(1.8); ring.position.set(p.x, p.y + 3.0, p.z);
  g.add(arrow); g.add(ring);
  g.userData = { mat, arrow };
  return g;
}

// --- the car: chunky die-cast toy -------------------------------------------
export function buildCar(color = 0xe8202a) {
  const car = new THREE.Group();
  const paint = new THREE.MeshPhysicalMaterial({ color, metalness: 0.6, roughness: 0.22, clearcoat: 1, clearcoatRoughness: 0.08 });
  const dark = new THREE.MeshStandardMaterial({ color: 0x15151c, roughness: 0.6 });
  const chrome = new THREE.MeshStandardMaterial({ color: 0xffffff, metalness: 1, roughness: 0.12 });
  const glass = new THREE.MeshPhysicalMaterial({ color: 0x223355, metalness: 0.2, roughness: 0.05, transmission: 0, opacity: 0.9 });
  const stripe = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.3 });
  const body = new THREE.Mesh(new THREE.BoxGeometry(0.78, 0.22, 1.5), paint); body.position.y = 0.26; car.add(body);
  const nose = new THREE.Mesh(new THREE.BoxGeometry(0.74, 0.14, 0.4), paint); nose.position.set(0, 0.22, -0.88); car.add(nose);
  const cab = new THREE.Mesh(new THREE.BoxGeometry(0.6, 0.2, 0.62), glass); cab.position.set(0, 0.46, 0.08); car.add(cab);
  const roof = new THREE.Mesh(new THREE.BoxGeometry(0.62, 0.05, 0.5), paint); roof.position.set(0, 0.57, 0.1); car.add(roof);
  const st = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.01, 1.9), stripe); st.position.set(0, 0.375, -0.15); car.add(st);
  const wing = new THREE.Mesh(new THREE.BoxGeometry(0.86, 0.05, 0.2), dark); wing.position.set(0, 0.55, 0.72); car.add(wing);
  for (const sx of [-0.3, 0.3]) { const p = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.18, 0.08), dark); p.position.set(sx, 0.45, 0.72); car.add(p); }
  const engine = new THREE.Mesh(new THREE.CylinderGeometry(0.09, 0.09, 0.3, 10), chrome);
  engine.rotation.x = Math.PI / 2; engine.position.set(0, 0.44, 0.55); car.add(engine);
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
  // flame-free booster glow at the back
  const glow = new THREE.Mesh(new THREE.ConeGeometry(0.16, 0.8, 10), new THREE.MeshBasicMaterial({ color: 0x5ff7ff, transparent: true, opacity: 0.85 }));
  glow.rotation.x = -Math.PI / 2; glow.position.set(0, 0.3, 1.15); glow.visible = false; car.add(glow);
  car.userData.glow = glow;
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
// Dress a car as racer `num`: roof number roundel + side stripe colour.
export function decorateCar(car, num, stripeColor = 0xffffff) {
  const tex = numberTex(num, '#ffffff', '#1b1b2f');
  const roundel = new THREE.Mesh(new THREE.CircleGeometry(0.2, 20), new THREE.MeshBasicMaterial({ map: tex }));
  roundel.rotation.x = -Math.PI / 2; roundel.position.set(0, 0.6, 0.1); car.add(roundel);
  const stripe = new THREE.MeshStandardMaterial({ color: stripeColor, roughness: 0.4 });
  for (const sx of [-0.39, 0.39]) {
    const s = new THREE.Mesh(new THREE.BoxGeometry(0.02, 0.08, 1.2), stripe); s.position.set(sx, 0.3, -0.1); car.add(s);
  }
  return car;
}
// Floating marker above a car: a bobbing arrow for the player, a coloured number badge for rivals.
export function buildMarker(color, num, isPlayer) {
  const g = new THREE.Group();
  if (isPlayer) {
    const arrow = new THREE.Mesh(new THREE.ConeGeometry(0.28, 0.55, 4), new THREE.MeshBasicMaterial({ color: 0xffe14d }));
    arrow.rotation.x = Math.PI; arrow.position.y = 0.3; g.add(arrow);
  } else {
    const tex = numberTex(num, '#' + new THREE.Color(color).getHexString(), '#ffffff');
    // a camera-facing plane rather than a THREE.Sprite: sprites were drawn offset and oversized here
    const badge = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshBasicMaterial({ map: tex, depthTest: false, transparent: true, opacity: 0.92 }));
    badge.userData.badge = true; badge.scale.setScalar(0.62); badge.renderOrder = 5; g.add(badge);
  }
  g.userData.base = isPlayer ? 2.0 : 1.7;
  return g;
}
