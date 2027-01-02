// v6 feature test: node tools/v6test.mjs  (server on :8765 + playwright-core)
// Diverging forks, route tabs, both-finish, auto-join merge, legacy migration, player & AI route choice,
// standings across routes, respawn on route, chase/loop camera smoothness & clearance, loop no-clipping.
import { chromium } from '/workspace/zoomloop-testenv/node_modules/playwright-core/index.mjs';
const OUT = '/workspace/projects/zoomloop/screenshots-review/';
const errors = [], fails = [];
const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails.push(m); };
const browser = await chromium.launch({
  executablePath: '/usr/bin/google-chrome',
  args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'],
});

async function open(w, h, mobile) {
  const ctx = await browser.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: 1, hasTouch: mobile, isMobile: mobile });
  const page = await ctx.newPage();
  const tag = mobile ? 'mobile-390' : 'desktop-1440';
  page.on('console', (m) => { if (['error', 'warning'].includes(m.type())) errors.push('[' + tag + '] ' + m.type() + ': ' + m.text()); });
  page.on('pageerror', (e) => errors.push('[' + tag + '] pageerror ' + e.message));
  await page.goto('http://localhost:8765/index.html');
  await page.waitForFunction(() => window.__zl && !document.getElementById('loading'));
  await page.evaluate(() => localStorage.clear());
  await page.reload();
  await page.waitForFunction(() => window.__zl && !document.getElementById('loading'));
  return { ctx, page, tag };
}

const pal = async (page, t) => {
  await page.locator(`.piece[data-type="${t}"]`).scrollIntoViewIfNeeded();
  await page.locator(`.piece[data-type="${t}"]`).click();
  await page.waitForTimeout(70);
};

// ===================== DESKTOP 1440x900 =====================
{
  const { ctx, page, tag } = await open(1440, 900, false);
  const T = (m) => '[' + tag + '] ' + m;

  ok(await page.evaluate(() => document.body.dataset.build) === 'v7', T('body data-build = v7'));

  // --- 1. Legacy v3-v5 saved custom track migration (both open & closed circuit) ---
  const legacyOpen = ['start', 'straight', 'split', 'straight', 'booster', 'merge', 'straight', 'finish'];
  await page.evaluate((arr) => localStorage.setItem('zoomloop.custom', JSON.stringify(arr)), legacyOpen);
  await page.reload();
  await page.waitForFunction(() => window.__zl && !document.getElementById('loading'));
  await page.selectOption('#levelSel', '6'); // My Track
  await page.waitForTimeout(250);
  const migOpen = await page.evaluate(() => {
    const t = window.__zl.curTrack();
    return { v: t.v, isFork: window.__zl.S.isFork, merged: t.fork && t.fork.merged, left: t.fork && t.fork.left, right: t.fork && t.fork.right, after: t.fork && t.fork.after };
  });
  ok(migOpen.v === 6 && migOpen.isFork && migOpen.merged && migOpen.left.join(',') === 'straight,booster' && migOpen.right.join(',') === 'straight,booster',
    T('legacy open split/merge migrated to v6 fork: ' + JSON.stringify(migOpen)));

  const legacyCircuit = ['start', 'split', 'curveR', 'curveR', 'straight', 'merge', 'curveR', 'curveR'];
  await page.evaluate((arr) => localStorage.setItem('zoomloop.custom', JSON.stringify(arr)), legacyCircuit);
  await page.reload();
  await page.waitForFunction(() => window.__zl && !document.getElementById('loading'));
  await page.selectOption('#levelSel', '6');
  await page.waitForTimeout(250);
  const migCirc = await page.evaluate(() => ({ isFork: window.__zl.S.isFork, closed: window.__zl.S.closed, laps: window.__zl.S.laps }));
  ok(migCirc.isFork && migCirc.closed && migCirc.laps === 3, T('legacy split/merge circuit migrated & stays closed 3-lap circuit: ' + JSON.stringify(migCirc)));

  // --- 2. Build a fork in UI: different pieces per route, route switching, gap indicator, impossible merge, auto-join ---
  await page.click('#btnBuild'); await page.waitForTimeout(200);
  await page.click('#btnNew'); await page.waitForTimeout(150);
  await pal(page, 'straight');
  await pal(page, 'booster');
  await pal(page, 'split');
  ok(await page.evaluate(() => !document.getElementById('forkBar').classList.contains('hidden')), T('forkBar visible after adding Split'));

  // Build Left route: curveL, straight, curveR, booster, loop
  await pal(page, 'curveL');
  await pal(page, 'straight');
  await pal(page, 'curveR');
  await pal(page, 'booster');
  await pal(page, 'loop');

  // Switch to Right route tab and build a different design: curveR, straight, curveL, rampUp, booster, jump, rampDown
  await page.click('#tabRight'); await page.waitForTimeout(100);
  ok(await page.evaluate(() => window.__zl.activeRoute === 'right'), T('switched activeRoute to right via tab'));
  await pal(page, 'curveR');
  await pal(page, 'straight');
  await pal(page, 'curveL');
  await pal(page, 'rampUp');
  await pal(page, 'booster');
  await pal(page, 'jump');
  await pal(page, 'rampDown');

  // Verify gap indicator shows distance and ready to auto-join
  const gap1 = await page.evaluate(() => document.getElementById('gapInfo').textContent);
  ok(gap1.includes('Ends:') && gap1.includes('Ready to auto-join'), T('gap indicator shows distance & ready: ' + gap1));

  // Take build mode screenshot with fork & route tabs (desktop 1440)
  await page.click('#btnFit'); await page.waitForTimeout(300);
  await page.screenshot({ path: OUT + 'v6-desktop-1440-fork-build.png' });

  // Test impossible merge: turn right route 180 deg (curveR, curveR) so ends face opposite ways
  await pal(page, 'curveR');
  await pal(page, 'curveR');
  const gapBad = await page.evaluate(() => ({ text: document.getElementById('gapInfo').textContent, bad: document.getElementById('gapInfo').classList.contains('bad') }));
  ok(gapBad.bad && gapBad.text.toLowerCase().includes('opposite'), T('impossible merge gap flagged clearly: ' + gapBad.text));
  await page.click('#btnAutoJoin'); await page.waitForTimeout(100);
  ok(await page.evaluate(() => !window.__zl.curTrack().fork.merged), T('auto-join refused when facing opposite ways'));

  // Undo those two curveR pieces, then auto-join!
  await page.click('#btnUndo'); await page.waitForTimeout(80);
  await page.click('#btnUndo'); await page.waitForTimeout(80);
  await page.click('#btnAutoJoin'); await page.waitForTimeout(200);
  const afterJoin = await page.evaluate(() => {
    const t = window.__zl.curTrack();
    return { merged: t.fork.merged, activeRoute: window.__zl.activeRoute, after: t.fork.after, ok: window.__zl.S.mergeInfo && window.__zl.S.mergeInfo.ok };
  });
  ok(afterJoin.merged && afterJoin.ok && afterJoin.activeRoute === 'after', T('auto-join created smooth merge spline: ' + JSON.stringify(afterJoin)));

  // Add straight + finish after merge, then test-drive through the auto-joined spline!
  await pal(page, 'straight');
  await pal(page, 'finish');
  await page.click('#btnTest'); await page.waitForTimeout(300);
  // Drive smoothly through the merged fork (deterministic physics check + real race)
  const mergeDrive = await page.evaluate(async () => {
    const P = await import('/src/physics.js');
    const S = window.__zl.S;
    const res = {};
    for (const side of [-1, 1]) {
      const c = P.makeCar(); c.wantLane = side; P.resetCar(c, S, 0.5, 0, 0, 'trunk');
      let sawSplit = false, sawMerge = false, crashed = false, finished = false;
      for (let k = 0; k < 2400; k++) {
        P.stepCar(c, S, { gas: 1, brake: 0, steer: 0 });
        for (const e of c.events) { if (e === 'split') sawSplit = true; if (e === 'merge') sawMerge = true; if (e === 'crash') crashed = true; if (e === 'finish') finished = true; }
        c.events.length = 0;
        if (finished || crashed) break;
      }
      res[side < 0 ? 'left' : 'right'] = { sawSplit, sawMerge, crashed, finished, seg: c.seg };
    }
    return res;
  });
  ok(mergeDrive.left.sawSplit && mergeDrive.left.sawMerge && mergeDrive.left.finished && !mergeDrive.left.crashed,
    T('car drives smoothly through Left route + auto-join merge to finish: ' + JSON.stringify(mergeDrive.left)));
  ok(mergeDrive.right.sawSplit && mergeDrive.right.sawMerge && mergeDrive.right.finished && !mergeDrive.right.crashed,
    T('car drives smoothly through Right route + auto-join merge to finish: ' + JSON.stringify(mergeDrive.right)));

  // --- 3. Tapping a piece on the Left route selects that route ---
  await page.click('#btnBuild'); await page.waitForTimeout(250);
  await page.click('#tabRight'); await page.waitForTimeout(100);
  const ptLeft = await page.evaluate(() => window.__zl.screenOf(3, 'left'));
  await page.mouse.click(ptLeft.x, ptLeft.y); await page.waitForTimeout(150);
  const tapped = await page.evaluate(() => ({ sel: window.__zl.sel, selBranch: window.__zl.selBranch, activeRoute: window.__zl.activeRoute }));
  ok(tapped.selBranch === 'left' && tapped.activeRoute === 'left', T('tapping a piece on Left route switches activeRoute to left: ' + JSON.stringify(tapped)));

  // --- 4. Built-in Fork & Fury (level 3): player picks route with steering, AI uses both routes, standings sane, respawn stays on route ---
  await page.selectOption('#levelSel', '3'); // Fork & Fury
  await page.click('#btnRace'); await page.waitForTimeout(300);

  // Screenshot racing at a fork (approaching split with splitArrow visible)
  await page.keyboard.down('ArrowUp');
  await page.keyboard.down('ArrowLeft');
  await page.waitForTimeout(600);
  await page.screenshot({ path: OUT + 'v6-desktop-1440-fork-race.png' });
  await page.waitForFunction(() => window.__zl.car.seg !== 'trunk', null, { timeout: 10000 }).catch(() => {});
  await page.keyboard.up('ArrowLeft');
  const playerLeftSeg = await page.evaluate(() => window.__zl.car.seg);
  await page.keyboard.up('ArrowUp');
  ok(playerLeftSeg === 'left' || playerLeftSeg === 'after', T('player steered Left at split -> entered left route (seg=' + playerLeftSeg + ')'));

  // Test steering Right at split
  await page.click('#btnRestart'); await page.waitForTimeout(200);
  await page.keyboard.down('ArrowUp');
  await page.keyboard.down('ArrowRight');
  await page.waitForFunction(() => window.__zl.car.seg !== 'trunk', null, { timeout: 10000 }).catch(() => {});
  const playerRightSeg = await page.evaluate(() => window.__zl.car.seg);
  await page.keyboard.up('ArrowRight');
  await page.keyboard.up('ArrowUp');
  ok(playerRightSeg === 'right' || playerRightSeg === 'after', T('player steered Right at split -> entered right route (seg=' + playerRightSeg + ')'));

  // Deterministic multi-race check on Fork & Fury: AI uses both routes, standings stay sane, slipstream/bumps route-isolated, respawn stays on route
  const forkSim = await page.evaluate(async () => {
    const P = await import('/src/physics.js');
    const A = await import('/src/ai.js');
    const TR = await import('/src/track.js');
    const S = window.__zl.S;
    const seenRoutes = new Set();
    let standingsOk = true;
    let crossRouteSlip = false;

    const cars = [0, 1, 2, 3, 4, 5, 6, 7].map((i) => {
      const c = P.makeCar(); c.idx = i; c.ai = i > 0; c.prof = i > 0 ? A.AI_ROSTER[i - 1] : null;
      c.name = i > 0 ? c.prof.name : 'You'; c.wantLane = -1; c.splitCount = 0; c.aiSplitFor = -1;
      P.resetCar(c, S, 0.5 + Math.floor(i / 2) * 1.8, 0, i % 2 ? 0.6 : -0.6, 'trunk');
      return c;
    });
    for (let step = 0; step < 1800; step++) {
      for (const c of cars) {
        const inp = c.ai ? A.aiDrive(c, cars, S, step * P.DT) : { gas: 1, brake: 0, steer: 0 };
        P.stepCar(c, S, inp);
        if (c.ai && (c.seg === 'left' || c.seg === 'right')) seenRoutes.add(c.seg);
      }
      P.resolveBumps(cars, S);
      P.updateSlipstream(cars, S);
      // Verify progress is finite and monotonically reasonable
      for (const c of cars) {
        const pr = TR.trackProgress(S, c);
        if (!Number.isFinite(pr) || pr < 0 || pr > S.total * 2) standingsOk = false;
      }
      // Verify isolated slipstream when only 1 car is on a route
      const onL = cars.filter((c) => c.seg === 'left'), onR = cars.filter((c) => c.seg === 'right');
      if (onL.length === 1 && onL[0].slip > 0) crossRouteSlip = true;
      if (onR.length === 1 && onR[0].slip > 0) crossRouteSlip = true;
    }

    // Respawn route check: place car on 'left' and 'right', crash & respawn
    const rLeft = P.makeCar(); P.resetCar(rLeft, S, 8, 5, 0, 'left');
    const segL = TR.segPath(S, 'left'); const pL = Math.max(0, rLeft.lastPiece - 1);
    P.resetCar(rLeft, S, (segL.pieceStart[pL] || 0) * segL.ds, 19, 0, rLeft.seg);
    const rRight = P.makeCar(); P.resetCar(rRight, S, 8, 5, 0, 'right');
    const segR = TR.segPath(S, 'right'); const pR = Math.max(0, rRight.lastPiece - 1);
    P.resetCar(rRight, S, (segR.pieceStart[pR] || 0) * segR.ds, 19, 0, rRight.seg);

    return { seenRoutes: [...seenRoutes], standingsOk, crossRouteSlip, respawnLeft: rLeft.seg, respawnRight: rRight.seg };
  });
  ok(forkSim.seenRoutes.includes('left') && forkSim.seenRoutes.includes('right'), T('AI cars use both routes: ' + forkSim.seenRoutes.join(',')));
  ok(forkSim.standingsOk, T('standings/progress stay finite and sane across different route lengths'));
  ok(!forkSim.crossRouteSlip, T('slipstream stays isolated to cars on the same route'));
  ok(forkSim.respawnLeft === 'left' && forkSim.respawnRight === 'right', T('respawn keeps car on the route it was on'));

  // --- 5. Built-in Twin Finishes (level 4): crossing EITHER Finish ends the race ---
  await page.selectOption('#levelSel', '4'); // Twin Finishes
  await page.click('#btnRace'); await page.waitForTimeout(300);
  const bothFinSim = await page.evaluate(async () => {
    const P = await import('/src/physics.js');
    const S = window.__zl.S;
    const out = {};
    for (const side of [-1, 1]) {
      const c = P.makeCar(); c.wantLane = side; P.resetCar(c, S, 0.5, 0, 0, 'trunk');
      let fin = false, segAtFin = '';
      for (let k = 0; k < 2400; k++) {
        P.stepCar(c, S, { gas: 1, brake: 0, steer: 0 });
        if (c.finished) { fin = true; segAtFin = c.seg; break; }
      }
      out[side < 0 ? 'left' : 'right'] = { fin, segAtFin };
    }
    return { bothFinish: S.bothFinish, ...out };
  });
  ok(bothFinSim.bothFinish && bothFinSim.left.fin && bothFinSim.left.segAtFin === 'left' && bothFinSim.right.fin && bothFinSim.right.segAtFin === 'right',
    T('both-finish level: crossing either Left or Right Finish ends the race: ' + JSON.stringify(bothFinSim)));
  await page.screenshot({ path: OUT + 'v6-desktop-1440-both-finish.png' });

  // --- 6. Chase camera on straight + Loop camera smoothness & outside-geometry check + Loop NO-CLIPPING check ---
  await page.selectOption('#levelSel', '0'); // Sunny Loop
  await page.click('#btnRace'); await page.waitForTimeout(300);
  // Straight screenshot
  await page.screenshot({ path: OUT + 'v6-desktop-1440-chase-straight.png' });

  // Drive through Sunny Loop's loop, recording camera positions per rendered frame + taking mid-loop screenshot
  await page.evaluate(() => {
    const G = window.__zl;
    G._camPts = []; G._camTimes = []; G._camSpeeds = []; G._loopBlendMax = 0; G._minCamClear = 999;
    // Sample rendered frames, not a wall-clock timer: software rendering can take several hundred ms per frame.
    let first = true;
    const orig = window.requestAnimationFrame.bind(window);
    G._camHook = true;
    const record = (t) => {
      if (!G._camHook) return;
      if (G.mode === 'race' && G.S) {
        const p = G.camera.position;
        G._camPts.push([p.x, p.y, p.z]);
        G._camTimes.push(t);
        G._camSpeeds.push(Math.max(Math.abs(G.car.v), G.car.mode === 'track' ? 0 : G.car.vel.length()));
        G._loopBlendMax = Math.max(G._loopBlendMax, G.loopCamBlend || 0);
        for (const seg of (G.S.allSegments || [G.S])) {
          for (let i = 0; i < seg.n; i += 4) {
            const d = p.distanceTo(seg.pos[i]);
            if (d < G._minCamClear) G._minCamClear = d;
          }
        }
      }
      orig(record);
    };
    orig(record);
  });
  await page.keyboard.down('ArrowUp');
  // Wait until car is inside the loop for the mid-loop screenshot
  await page.waitForFunction(() => window.__zl.car.inLoop, null, { timeout: 10000 }).catch(() => {});
  await page.waitForTimeout(180);
  await page.screenshot({ path: OUT + 'v6-desktop-1440-loop-cam.png' });
  await page.waitForTimeout(1400);
  await page.keyboard.up('ArrowUp');
  const camCheck = await page.evaluate(() => {
    const G = window.__zl;
    G._camHook = false;
    let maxStep = 0, maxCamSpeed = 0, maxExcess = -999;
    for (let i = 1; i < G._camPts.length; i++) {
      const a = G._camPts[i - 1], b = G._camPts[i];
      const d = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
      const dt = Math.min(0.1, (G._camTimes[i] - G._camTimes[i - 1]) / 1000);
      const v = Math.max(G._camSpeeds[i - 1], G._camSpeeds[i]);
      maxStep = Math.max(maxStep, d);
      if (dt > 0) maxCamSpeed = Math.max(maxCamSpeed, d / dt);
      maxExcess = Math.max(maxExcess, d - (v + 20) * dt);
    }
    return { samples: G._camPts.length, loopBlendMax: G._loopBlendMax, minCamClear: G._minCamClear, maxStep, maxCamSpeed, maxExcess };
  });
  ok(camCheck.loopBlendMax > 0.4, T('loop profile camera activated during loop (max blend=' + camCheck.loopBlendMax.toFixed(2) + ')'));
  ok(camCheck.minCamClear >= 1.2, T('camera stayed outside track geometry (min clearance=' + camCheck.minCamClear.toFixed(2) + ')'));
  ok(camCheck.samples > 10 && camCheck.maxStep < 4.5 && camCheck.maxExcess < 0.3,
    T('camera motion stayed smooth with no snapping (max frame step=' + camCheck.maxStep.toFixed(2) + ', max camera speed=' + camCheck.maxCamSpeed.toFixed(1) + '/s)'));

  // --- 7. Loop NO-CLIPPING geometric verification on BOTH single road (Sunny Loop) AND fork route (Fork & Fury) ---
  const clipCheck = await page.evaluate(async () => {
    const THREE = await import('three');
    const P = await import('/src/physics.js');
    const TR = await import('/src/track.js');
    const M = await import('/src/main.js');
    const G = window.__zl;

    // Sample all lowest points of the car mesh (wheel bottoms + body bottom + nose bottom) in local space
    const localPts = [
      // Front wheels bottom (y=0, z=-0.55)
      [-0.42, 0.0, -0.55], [0.42, 0.0, -0.55],
      // Rear wheels bottom (y=0, z=+0.50)
      [-0.44, 0.0, 0.50], [0.44, 0.0, 0.50],
      // Nose bottom corners (y=0.19, z=-1.04)
      [-0.37, 0.19, -1.04], [0.37, 0.19, -1.04],
      // Body bottom corners (y=0.18, z=±0.73)
      [-0.39, 0.18, -0.73], [0.39, 0.18, -0.73], [-0.39, 0.18, 0.73], [0.39, 0.18, 0.73],
    ].map(([x, y, z]) => new THREE.Vector3(x, y, z));

    function checkTrackLoops(trackData) {
      const S = TR.buildPath(trackData);
      let minClear = 999, loopSamples = 0;
      const _side = new THREE.Vector3(), _m = new THREE.Matrix4(), _q = new THREE.Quaternion();
      for (const seg of (S.allSegments || [S])) {
        for (let i = 0; i < seg.n; i++) {
          if (!seg.loop[i]) continue;
          loopSamples++;
          const s = i * seg.ds;
          const q = TR.sampleAt(seg, s);
          const kUp = seg.kUp[i];
          const lift = M.loopCurvatureLift(kUp);
          _side.crossVectors(q.t, q.u).normalize();
          _m.makeBasis(_side, q.u, q.t.clone().negate()); _q.setFromRotationMatrix(_m);
          const origin = q.p.clone().addScaledVector(q.u, lift);
          for (const lp of localPts) {
            const wp = lp.clone().applyQuaternion(_q).add(origin);
            // Find nearest road sample within ±20 samples along the loop
            let bestI = i, bd = 1e9;
            for (let j = Math.max(0, i - 25); j <= Math.min(seg.n - 1, i + 25); j++) {
              const d = seg.pos[j].distanceToSquared(wp);
              if (d < bd) { bd = d; bestI = j; }
            }
            const clear = wp.clone().sub(seg.pos[bestI]).dot(seg.up[bestI]);
            if (clear < minClear) minClear = clear;
          }
        }
      }
      return { loopSamples, minClear };
    }

    const { LEVELS } = await import('/src/levels.js');
    return {
      sunny: checkTrackLoops(LEVELS[0].pieces),
      forkFury: checkTrackLoops(LEVELS[3].pieces),
      twinFin: checkTrackLoops(LEVELS[4].pieces),
    };
  });
  ok(clipCheck.sunny.loopSamples > 100 && clipCheck.sunny.minClear >= 0,
    T('Sunny Loop no-clipping check: min clearance = ' + clipCheck.sunny.minClear.toFixed(4) + ' (' + clipCheck.sunny.loopSamples + ' samples)'));
  ok(clipCheck.forkFury.loopSamples > 100 && clipCheck.forkFury.minClear >= 0,
    T('Fork & Fury loop no-clipping check: min clearance = ' + clipCheck.forkFury.minClear.toFixed(4) + ' (' + clipCheck.forkFury.loopSamples + ' samples)'));
  ok(clipCheck.twinFin.loopSamples > 100 && clipCheck.twinFin.minClear >= 0,
    T('Twin Finishes loop no-clipping check: min clearance = ' + clipCheck.twinFin.minClear.toFixed(4) + ' (' + clipCheck.twinFin.loopSamples + ' samples)'));

  await ctx.close();
}

// ===================== MOBILE 390x844 =====================
{
  const { ctx, page, tag } = await open(390, 844, true);
  const T = (m) => '[' + tag + '] ' + m;

  // Open Fork & Fury in build mode at 390px and take screenshot
  await page.selectOption('#levelSel', '3');
  await page.click('#btnBuild'); await page.waitForTimeout(300);
  ok(await page.evaluate(() => !document.getElementById('forkBar').classList.contains('hidden')), T('forkBar visible at 390px'));
  await page.click('#tabRight'); await page.waitForTimeout(150);
  ok(await page.evaluate(() => window.__zl.activeRoute === 'right'), T('route tab switches at 390px'));
  await page.screenshot({ path: OUT + 'v6-mobile-390-fork-build.png' });

  // Switch to Race mode and verify touch controls & no errors
  await page.click('#btnRace'); await page.waitForTimeout(300);
  await page.locator('#btnGas').dispatchEvent('pointerdown');
  await page.waitForTimeout(600);
  await page.locator('#btnGas').dispatchEvent('pointerup');
  ok(await page.evaluate(() => window.__zl.race.state === 'go' && window.__zl.car.v > 1), T('mobile race runs on fork level'));

  await ctx.close();
}

await browser.close();
ok(errors.length === 0, 'zero console/page errors' + (errors.length ? ': ' + errors.join(' | ') : ''));
console.log(`\nSUMMARY: ${fails.length} failures, ${errors.length} console errors`);
if (fails.length || errors.length) process.exit(1);
