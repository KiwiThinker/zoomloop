// Space level "Orbit Hop": launch off a ramp on a mini planet, coast under a = G*M/r^2, land on the pad.
import * as THREE from 'three';
import { DT, stepOrbit, hitBody, predict } from './physics.js';
import { buildCar } from './render.js';

export const SPACE = {
  planet: { x: 0, y: 0, GM: 420, r: 6 },     // surface gravity = GM/r^2 ~ 11.7
  moon:   { x: 17, y: 9, GM: 45, r: 1.8 },
  padAngle: (300 * Math.PI) / 180,             // target pad position on the planet (radians)
  padHalf: (11 * Math.PI) / 180,
  launchAngle: Math.PI / 2,                    // launch site at the top of the planet
  PREVIEW_STEPS: 420,                          // predicted path shown = 3.5 s ahead
};

function starfield() {
  const g = new THREE.BufferGeometry(), pts = [];
  for (let k = 0; k < 1500; k++) {
    const v = new THREE.Vector3().randomDirection().multiplyScalar(150 + Math.random() * 100); pts.push(v.x, v.y, v.z);
  }
  g.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
  return new THREE.Points(g, new THREE.PointsMaterial({ color: 0xffffff, size: 0.8 }));
}

function planetTex(c1, c2) {
  const cv = document.createElement('canvas'); cv.width = 256; cv.height = 128;
  const g = cv.getContext('2d'); g.fillStyle = c1; g.fillRect(0, 0, 256, 128);
  g.fillStyle = c2;
  for (let k = 0; k < 40; k++) { g.beginPath(); g.arc(Math.random() * 256, Math.random() * 128, 4 + Math.random() * 14, 0, 7); g.fill(); }
  const t = new THREE.CanvasTexture(cv); t.colorSpace = THREE.SRGBColorSpace; return t;
}

export class SpaceLevel {
  constructor(renderer) {
    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0x0b0b2a);
    this.scene.add(starfield());
    this.scene.add(new THREE.HemisphereLight(0xbfd8ff, 0x332255, 1.0));
    const sun = new THREE.DirectionalLight(0xffffff, 2.5); sun.position.set(-20, 30, 40); this.scene.add(sun);
    const { planet, moon } = SPACE;
    this.bodies = [planet, moon];
    const pm = new THREE.Mesh(new THREE.SphereGeometry(planet.r, 48, 32),
      new THREE.MeshStandardMaterial({ map: planetTex('#7b5cff', '#5a3fe0'), roughness: 0.7 }));
    this.scene.add(pm); this.planetMesh = pm;

    const mm = new THREE.Mesh(new THREE.SphereGeometry(moon.r, 32, 20),
      new THREE.MeshStandardMaterial({ map: planetTex('#cfd6e6', '#aab2c8'), roughness: 0.9 }));
    mm.position.set(moon.x, moon.y, 0); this.scene.add(mm);

    // launch ramp (orange toy track) on top of the planet
    const rampMat = new THREE.MeshStandardMaterial({ color: 0xff7a1a, roughness: 0.35 });
    this.ramp = new THREE.Mesh(new THREE.BoxGeometry(3, 0.15, 1.3), rampMat);
    this.scene.add(this.ramp);
    // target pad
    const a = SPACE.padAngle, R = planet.r;
    const pad = new THREE.Group();
    const disc = new THREE.Mesh(new THREE.CylinderGeometry(1.0, 1.1, 0.25, 24), new THREE.MeshStandardMaterial({ color: 0x33ff88, emissive: 0x11aa44, emissiveIntensity: 0.8 }));
    pad.add(disc);
    const beacon = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.05, 2.5), new THREE.MeshBasicMaterial({ color: 0x33ff88 }));
    beacon.position.y = 1.3; pad.add(beacon);
    pad.position.set(Math.cos(a) * R, Math.sin(a) * R, 0);
    pad.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), new THREE.Vector3(Math.cos(a), Math.sin(a), 0));
    this.scene.add(pad); this.pad = pad;

    this.car = buildCar(0x1e90ff); this.car.scale.setScalar(1.5); this.scene.add(this.car);
    this.pathGeo = new THREE.BufferGeometry();
    this.pathLine = new THREE.Points(this.pathGeo, new THREE.PointsMaterial({ color: 0xffe14d, size: 0.45 }));
    this.scene.add(this.pathLine);
    this.trail = []; this.trailGeo = new THREE.BufferGeometry();
    this.scene.add(new THREE.Line(this.trailGeo, new THREE.LineBasicMaterial({ color: 0x5ff7ff })));

    this.camera = new THREE.PerspectiveCamera(50, 1, 0.1, 600);
    this.reset();
  }
  reset() {
    this.aim = this.aim ?? 32;        // degrees above local horizon
    this.power = this.power ?? 9.0;   // launch speed
    this.state = 'aim'; this.t = 0; this.boosts = 3; this.trail.length = 0;
    this.msg = 'Set angle (← →) and power (↑ ↓), follow the yellow path, then 🚀 Launch (Space)!';
    this.placeOnRamp();
    this.updatePreview();
  }
  launchState() {
    const L = SPACE.launchAngle, R = this.bodies[0].r + 0.35;
    const nx = Math.cos(L), ny = Math.sin(L);          // outward normal
    const tx = Math.sin(L), ty = -Math.cos(L);          // local horizon (clockwise travel)
    const a = (this.aim * Math.PI) / 180;
    const dx = tx * Math.cos(a) + nx * Math.sin(a), dy = ty * Math.cos(a) + ny * Math.sin(a);
    return { x: nx * R, y: ny * R, vx: dx * this.power, vy: dy * this.power };
  }
  placeOnRamp() {
    const st = this.launchState(), L = SPACE.launchAngle, a = (this.aim * Math.PI) / 180;
    const dir = Math.atan2(st.vy, st.vx);
    this.ramp.position.set(st.x - Math.cos(dir) * 1.2, st.y - Math.sin(dir) * 1.2 - 0.2, 0);
    this.ramp.rotation.set(0, 0, dir);
    this.st = st; this.orientCar(st.vx, st.vy, Math.cos(L), Math.sin(L));
    this.car.position.set(st.x, st.y, 0);
  }
  orientCar(vx, vy, ux, uy) {
    const fwd = new THREE.Vector3(vx, vy, 0).normalize();
    let up = new THREE.Vector3(ux, uy, 0); up.addScaledVector(fwd, -up.dot(fwd)).normalize();
    if (up.lengthSq() < 0.1) up.set(0, 0, 1);
    const side = new THREE.Vector3().crossVectors(fwd, up);
    this.car.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(side, up, fwd.clone().negate()));
  }
  updatePreview() {
    const pts = predict(this.bodies, this.st, SPACE.PREVIEW_STEPS);
    const arr = new Float32Array(pts.length * 3);
    pts.forEach((p, k) => { arr[k * 3] = p[0]; arr[k * 3 + 1] = p[1]; arr[k * 3 + 2] = 0.05; });
    this.pathGeo.setAttribute('position', new THREE.BufferAttribute(arr, 3));
    this.pathGeo.setDrawRange(0, pts.length);
    
  }
  adjust(dAim, dPow) {
    if (this.state !== 'aim') return;
    this.aim = Math.min(85, Math.max(5, this.aim + dAim));
    this.power = Math.min(14, Math.max(4, this.power + dPow));
    this.placeOnRamp(); this.updatePreview();
  }
  action() { // Space: launch, or mid-flight boost
    if (this.state === 'aim') { this.state = 'fly'; this.t = 0; this.msg = 'Flying! Tap 🚀 / Space for a nudge.'; return 'launch'; }
    if (this.state === 'fly' && this.boosts > 0) {
      this.boosts--; const s = this.st, v = Math.hypot(s.vx, s.vy), k = 1 + 0.9 / Math.max(1, v);
      s.vx *= k; s.vy *= k; return 'boost';
    }
    return null;
  }
  // fixed-step update; returns event string or null
  step() {
    if (this.state !== 'fly') return null;
    stepOrbit(this.bodies, this.st, DT);
    this.t += DT;
    const s = this.st;
    const hit = hitBody(this.bodies, s, 0.3);
    if (hit === 0) {
      let ang = Math.atan2(s.y, s.x); let d = Math.abs(((ang - SPACE.padAngle + Math.PI * 3) % (Math.PI * 2)) - Math.PI);
      const R = this.bodies[0].r + 0.3; s.x = Math.cos(ang) * R; s.y = Math.sin(ang) * R;
      if (d <= SPACE.padHalf) { this.state = 'won'; this.msg = 'Touchdown on the pad! 🎉'; return 'won'; }
      if (this.t < 0.4) return null; // still leaving the ramp
      this.state = 'lost'; this.msg = 'Crash landing! Missed the pad.'; return 'lost';
    }
    if (hit === 1) { this.state = 'lost'; this.msg = 'Bonk! You hit the moon.'; return 'lost'; }
    if (Math.hypot(s.x, s.y) > 90) { this.state = 'lost'; this.msg = 'Escaped into deep space!'; return 'lost'; }
    if (this.t > 40) { this.state = 'lost'; this.msg = 'Stuck in orbit forever...'; return 'lost'; }
    return null;
  }
  frame(dtReal) {
    const s = this.st;
    this.car.position.set(s.x, s.y, 0);
    if (this.state === 'fly') {
      const r = Math.hypot(s.x, s.y);
      this.orientCar(s.vx, s.vy, s.x / r, s.y / r);
      this.trail.push(s.x, s.y, 0); if (this.trail.length > 3000) this.trail.splice(0, 3);
      this.trailGeo.setAttribute('position', new THREE.Float32BufferAttribute(this.trail, 3));
      if (Math.floor(this.t * 20) % 3 === 0) this.updatePreview();
    }
    this.planetMesh.rotation.y += dtReal * 0.1;
    // camera: frame whole system, ease toward car
    const portrait = this.camera.aspect < 0.8;
    const cam = this.camera, tgt = new THREE.Vector3(s.x * 0.25 + (portrait ? 5 : 3), s.y * 0.25 + (portrait ? 1 : 0), 0);
    const dist = portrait ? 88 : 46;
    const want = tgt.clone().add(new THREE.Vector3(0, -6, dist));
    cam.position.lerp(want, Math.min(1, dtReal * 2)); cam.lookAt(tgt);
  }
}
