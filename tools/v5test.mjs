// v5 feature test: node tools/v5test.mjs  (server on :8765 + playwright-core)
// Fair AI top speed, slipstream, catch-and-pass, no blocking, wider track, build-view navigation.
import { chromium } from '/workspace/zoomloop-testenv/node_modules/playwright-core/index.mjs';
const OUT = '/workspace/projects/zoomloop/screenshots-review/';
const errors = [], fails = [];
const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails.push(m); };
const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });

// a big custom track: a snake of long rows joined by pairs of curves (66 pieces)
function bigTrack() {
  const pcs = ['start'];
  for (let row = 0; row < 6; row++) {
    for (let k = 0; k < 8; k++) pcs.push(row % 3 === 1 && k === 4 ? 'booster' : 'straight');
    if (row < 5) { const c = row % 2 ? 'curveL' : 'curveR'; pcs.push(c, c); }
  }
  pcs.push('finish');
  return pcs;
}

async function open(w, h, mobile) {
  const ctx = await browser.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: 1, hasTouch: mobile, isMobile: mobile });
  const page = await ctx.newPage();
  const tag = mobile ? 'mobile-390' : 'desktop-1440';
  page.on('console', (m) => { if (['error', 'warning'].includes(m.type())) errors.push('[' + tag + '] ' + m.type() + ': ' + m.text()); });
  page.on('pageerror', (e) => errors.push('[' + tag + '] pageerror ' + e.message));
  await page.goto('http://localhost:8765/index.html'); await page.waitForFunction(() => window.__zl && !document.getElementById('loading'));
  await page.evaluate(() => localStorage.clear()); await page.reload(); await page.waitForFunction(() => window.__zl && !document.getElementById('loading'));
  return { ctx, page, tag };
}
const setCustom = (page, pcs) => page.evaluate((p) => { localStorage.setItem('zoomloop.custom', JSON.stringify(p)); }, pcs);

// ---------------- desktop: racing fairness ----------------
{
  const { ctx, page, tag } = await open(1440, 900, false);
  const T = (m) => '[' + tag + '] ' + m;
  ok(await page.evaluate(() => document.body.dataset.build) === 'v5', T('body data-build = v5'));

  const straight = ['start', ...Array(40).fill('straight'), 'finish'];
  await setCustom(page, straight); await page.reload(); await page.waitForFunction(() => window.__zl && !document.getElementById('loading'));
  await page.selectOption('#levelSel', '4'); await page.waitForTimeout(300);
  await page.evaluate(() => { window.__zl.aiCount = 7; });
  await page.click('#btnRestart'); await page.waitForTimeout(200);
  ok(await page.evaluate(() => window.__zl.S.types.length) === 42, T('long straight custom track loaded'));

  // deterministic simulation inside the page using the game's own physics + AI modules
  const sim = await page.evaluate(async () => {
    const P = await import('/src/physics.js');
    const A = await import('/src/ai.js');
    const TR = await import('/src/track.js');
    const S = window.__zl.S;
    const DT = P.DT;
    const mk = (prof, idx) => { const c = P.makeCar(); c.idx = idx; c.ai = !!prof; c.prof = prof; c.name = prof ? prof.name : 'You'; c.pace = 1; c.splitCount = 0; c.aiSplitFor = -1; c.passT = 0; c.wantLane = 1; return c; };
    const roster = A.AI_ROSTER;

    // 1. top speeds on a straight, each car alone
    const tops = {};
    const runAlone = (prof, idx) => {
      const c = mk(prof, idx); P.resetCar(c, S, 2, 0, 0); const cars = prof ? [mk(null, 0), c] : [c];
      if (prof) { P.resetCar(cars[0], S, -500, 0, 0); cars[0].lap = -50; } // player far away: no banding
      let vmax = 0;
      for (let k = 0; k < 120 * 12; k++) {
        const inp = prof ? A.aiDrive(c, cars, S, k * DT) : { gas: 1, brake: 0, steer: 0 };
        P.stepCar(c, S, inp); P.updateSlipstream(cars, S);
        if (c.s > 20 && c.s < S.total - 6) vmax = Math.max(vmax, c.v);
        if (c.mode !== 'track' || c.s > S.total - 4) break;
      }
      return vmax;
    };
    tops.player = runAlone(null, 0);
    for (let i = 0; i < roster.length; i++) tops[roster[i].name] = runAlone(roster[i], i + 1);

    // 2. slipstream trigger: player 3 units behind a car, in line
    const lead = mk(roster[0], 1), me = mk(null, 0);
    P.resetCar(lead, S, 30, 10, 0); P.resetCar(me, S, 27, 10, 0);
    P.updateSlipstream([me, lead], S);
    const slipBehind = me.slip, slipLead = lead.slip;
    me.lat = lead.lat + 1.2; P.updateSlipstream([me, lead], S);
    const slipBeside = me.slip;
    P.resetCar(me, S, 22, 10, 0); P.updateSlipstream([me, lead], S);
    const slipFar = me.slip;

    // 3. catch and pass: fastest AI (Bolt) starts 4 units ahead of the player, both on a straight.
    const chase = (aiIdx, gap, steerPolicy) => {
      const ai = mk(roster[aiIdx], 1), pl = mk(null, 0);
      P.resetCar(ai, S, 10 + gap, 8, 0); P.resetCar(pl, S, 10, 8, 0);
      const cars = [pl, ai];
      let slipSeen = false, passed = null, passedAt = null, t = 0, maxAiTop = 0, cut = 0;
      for (let k = 0; k < 120 * 40; k++) {
        t = k * DT;
        const aiIn = A.aiDrive(ai, cars, S, t);
        let steer = 0;
        if (steerPolicy) steer = steerPolicy(pl, ai);
        P.stepCar(pl, S, { gas: 1, brake: 0, steer });
        P.stepCar(ai, S, aiIn);
        P.resolveBumps(cars, S); P.updateSlipstream(cars, S);
        if (pl.slip > 0.05) slipSeen = true;
        if (passed == null && pl.s > ai.s + 1.0) { passed = t; passedAt = pl.s - 10; }
        if (pl.s > S.total - 5 || ai.s > S.total - 5) break;
      }
      return { slipSeen, passed, passedAt, endGap: ai.s - pl.s };
    };
    // steer out to pass once close, hold the side
    // draft in line behind, then pull out to the left once close (within 2.6) and hold that side until past
    const passLeft = (pl, ai) => (ai.s - pl.s < 2.6 && pl.s < ai.s + 2.5 ? -1 : 0);
    const results = {};
    for (let i = 0; i < roster.length; i++) results[roster[i].name] = chase(i, 4, passLeft);

    // 4. no blocking: player draws alongside the AI on its left and pulls ahead; AI must not steer into the player
    const block = [];
    for (let i = 0; i < roster.length; i++) {
      const ai = mk(roster[i], 1), pl = mk(null, 0);
      P.resetCar(ai, S, 20, 11, 0.3); P.resetCar(pl, S, 18.2, 12.6, -0.9);
      const cars = [pl, ai];
      let worst = 0, startLat = ai.lat, minSep = 9;
      for (let k = 0; k < 120 * 2.2; k++) {
        const aiIn = A.aiDrive(ai, cars, S, k * DT);
        // player holds its line on the left
        P.stepCar(pl, S, { gas: 1, brake: 0, steer: 0 });
        P.stepCar(ai, S, aiIn);
        P.resolveBumps(cars, S); P.updateSlipstream(cars, S);
        if (Math.abs(ai.s - pl.s) < 2.2) { worst = Math.min(worst, ai.lat - startLat); minSep = Math.min(minSep, ai.lat - pl.lat); }
      }
      block.push({ name: roster[i].name, movedToward: -worst, minSep, endLat: ai.lat });
    }
    return { tops, slipBehind, slipLead, slipBeside, slipFar, results, block, trackW: TR.TRACK_W, lane: TR.LANE };
  });
  console.log(T('sim ' + JSON.stringify(sim)));
  const aiTops = Object.entries(sim.tops).filter(([n]) => n !== 'player');
  ok(aiTops.every(([, v]) => v <= sim.tops.player + 0.01), T('no AI top speed exceeds the player on a straight: player ' + sim.tops.player.toFixed(2) + ', ' + aiTops.map(([n, v]) => n + ' ' + v.toFixed(2)).join(', ')));
  ok(sim.slipBehind > 0.5 && sim.slipLead === 0, T('slipstream triggers for the car behind (' + sim.slipBehind.toFixed(2) + '), not the leader'));
  ok(sim.slipBeside === 0 && sim.slipFar === 0, T('no slipstream when beside (' + sim.slipBeside + ') or far behind (' + sim.slipFar + ')'));
  const res = Object.entries(sim.results);
  ok(res.every(([, r]) => r.passed != null), T('player on full gas catches and passes every AI that starts 4 ahead: ' + res.map(([n, r]) => n + ' ' + (r.passed == null ? 'not passed (gap ' + r.endGap.toFixed(1) + ')' : r.passedAt.toFixed(0) + 'u/' + r.passed.toFixed(1) + 's')).join(', ')));
  ok(sim.results.Bolt.slipSeen && sim.results.Berry.slipSeen, T('the chase uses the slipstream (Bolt, Berry)'));
  ok(sim.block.every((b) => b.movedToward < 0.15), T('AI cars do not cut across a passing car: ' + sim.block.map((b) => b.name + ' moved ' + b.movedToward.toFixed(2) + ' toward, min sep ' + b.minSep.toFixed(2)).join('; ')));

  // live race: slipstream visual + wider road renders
  await page.evaluate(() => { window.__zl.aiCount = 3; });
  await page.click('#btnRestart'); await page.waitForTimeout(200);
  // line the player up right behind the nearest rival ahead, then hold gas
  await page.evaluate(async () => {
    const P = await import('/src/physics.js'); const G = window.__zl;
    const lead = G.rivals.map((r) => r.car).filter((c) => c.s > G.car.s).sort((a, b) => a.s - b.s)[0] || G.rivals[0].car;
    P.resetCar(G.car, G.S, lead.s - 3.2, 0, lead.lat);
  });
  await page.keyboard.down('ArrowUp');
  let slipLive = false, shotDone = false;
  const t0 = Date.now();
  while (Date.now() - t0 < 25000) {
    const st = await page.evaluate(() => ({ slip: window.__zl.car.slip, tag: !document.getElementById('slipTag').classList.contains('hidden'), state: window.__zl.race.state, s: window.__zl.car.s }));
    if (st.slip > 0.05 && st.tag) { slipLive = true; if (!shotDone) { await page.screenshot({ path: '/tmp/v5-test-desktop-1440-slipstream.png' }); shotDone = true; } }
    if (st.state === 'done') break;
    await page.waitForTimeout(40);
  }
  await page.keyboard.up('ArrowUp');
  ok(slipLive, T('live race: slipstream happens and the SLIPSTREAM tag shows'));
  if (!shotDone) await page.screenshot({ path: '/tmp/v5-test-desktop-1440-slipstream.png' });
  const w = await page.evaluate(async () => { const TR = await import('/src/track.js'); return { W: TR.TRACK_W, L: TR.LANE }; });
  ok(w.W >= 2.6 * 1.15 && w.W <= 2.6 * 1.2 && w.L >= 1.75 * 1.15 && w.L <= 1.75 * 1.2, T('road and twin lanes 15-20% wider: TRACK_W ' + w.W + ', LANE ' + w.L));
  await ctx.close();
}

// ---------------- build view on a big track, desktop + mobile ----------------
for (const [w, h, mobile] of [[1440, 900, false], [390, 844, true]]) {
  const { ctx, page, tag } = await open(w, h, mobile);
  const T = (m) => '[' + tag + '] ' + m;
  const pcs = bigTrack();
  await setCustom(page, pcs); await page.reload(); await page.waitForFunction(() => window.__zl && !document.getElementById('loading'));
  await page.selectOption('#levelSel', '4'); await page.waitForTimeout(300);
  await page.click('#btnBuild'); await page.waitForTimeout(800);
  const n = await page.evaluate(() => window.__zl.S.types.length);
  ok(n >= 60, T('big custom track in build mode: ' + n + ' pieces'));
  const view = () => page.evaluate(() => { const c = window.__zl.camera, t = window.__zl.controls.target; return { cx: c.position.x, cy: c.position.y, cz: c.position.z, tx: t.x, ty: t.y, tz: t.z, d: c.position.distanceTo(t) }; });
  const settle = () => page.waitForTimeout(900);
  ok(await page.evaluate(() => !document.getElementById('viewCtl').classList.contains('hidden') && !document.getElementById('minimap').classList.contains('hidden')), T('view buttons and minimap visible in build mode'));

  await page.click('#btnFit'); await settle();
  const fit = await view();
  // whole track inside the view?
  const inside = () => page.evaluate(() => { const G = window.__zl, c = G.camera; let out = 0; for (let i = 0; i < G.S.n; i += 10) { const p = G.S.pos[i].clone().project(c); if (Math.abs(p.x) > 1 || Math.abs(p.y) > 1) out++; } return out; });
  ok((await inside()) === 0, T('Fit track frames the whole layout (off-screen samples: ' + (await inside()) + ')'));
  if (!mobile) await page.screenshot({ path: OUT + 'v5-desktop-1440-build-normal.png' });
  else await page.screenshot({ path: OUT + 'v5-mobile-390-build.png' });

  // zoom out much further with the wheel (desktop) / keys
  if (!mobile) {
    await page.mouse.move(w / 2, h / 2);
    for (let k = 0; k < 25; k++) { await page.mouse.wheel(0, 240); await page.waitForTimeout(30); }
    await settle();
  } else {
    await page.keyboard.down('-'); await page.waitForTimeout(2500); await page.keyboard.up('-'); await settle();
  }
  const zo = await view();
  ok(zo.d > fit.d * 1.5 && zo.d > 120, T('zoom goes far out: ' + fit.d.toFixed(0) + ' -> ' + zo.d.toFixed(0) + ' (old max 120)'));
  await page.click('#btnFit'); await settle();

  // pan
  const before = await view();
  if (!mobile) {
    await page.mouse.move(w / 2, h / 2 - 60); await page.mouse.down({ button: 'right' });
    for (let k = 1; k <= 10; k++) await page.mouse.move(w / 2 + k * 15, h / 2 - 60 + k * 4);
    await page.mouse.up({ button: 'right' });
  } else {
    await page.keyboard.down('d'); await page.waitForTimeout(700); await page.keyboard.up('d');
  }
  await settle();
  const after = await view();
  const panD = Math.hypot(after.tx - before.tx, after.tz - before.tz);
  const camD = Math.hypot(after.cx - before.cx, after.cz - before.cz);
  ok(panD > 2 && Math.abs(panD - camD) < 0.5, T((mobile ? 'D key' : 'right-drag') + ' pans the view by ' + panD.toFixed(1)));
  if (!mobile) {
    const b2 = await view();
    await page.keyboard.down('Shift');
    await page.mouse.move(w / 2, h / 2 - 60); await page.mouse.down();
    for (let k = 1; k <= 10; k++) await page.mouse.move(w / 2 - k * 15, h / 2 - 60);
    await page.mouse.up(); await page.keyboard.up('Shift'); await settle();
    const a2 = await view();
    ok(Math.hypot(a2.tx - b2.tx, a2.tz - b2.tz) > 2, T('Shift+drag pans the view by ' + Math.hypot(a2.tx - b2.tx, a2.tz - b2.tz).toFixed(1)));
    const b3 = await view();
    await page.keyboard.down('a'); await page.waitForTimeout(600); await page.keyboard.up('a'); await settle();
    const a3 = await view();
    ok(Math.hypot(a3.tx - b3.tx, a3.tz - b3.tz) > 2, T('A key pans the view'));
  }
  // arrows still select
  const sel0 = await page.evaluate(() => window.__zl.sel);
  await page.keyboard.press('ArrowRight');
  const sel1 = await page.evaluate(() => window.__zl.sel);
  await page.keyboard.press('ArrowRight'); const sel2 = await page.evaluate(() => window.__zl.sel);
  const tb = await view(); await page.waitForTimeout(300);
  ok(sel1 === 0 && sel2 === 1, T('arrow keys still select pieces (sel ' + sel0 + ' -> ' + sel1 + ' -> ' + sel2 + ')'));

  // top view
  await page.click('#btnFit'); await settle();
  await page.click('#btnTop'); await settle();
  const tv = await view();
  const horiz = Math.hypot(tv.cx - tv.tx, tv.cz - tv.tz);
  ok(horiz < tv.d * 0.05 && tv.cy > tv.ty, T('Top view looks straight down (horizontal offset ' + horiz.toFixed(2) + ' of ' + tv.d.toFixed(1) + ')'));
  ok(await page.evaluate(() => document.getElementById('btnTop').classList.contains('on')), T('Top view button shows active'));
  await page.screenshot({ path: OUT + (mobile ? 'v5-mobile-390-build-top.png' : 'v5-desktop-1440-build-top-minimap.png') });

  // minimap tap: tap near the start marker area -> view moves there
  const mmBox = await page.locator('#minimap').boundingBox();
  const tgtBefore = await view();
  const startPx = await page.evaluate(() => { const G = window.__zl; return G.mmToPx(G.S.pos[0].x, G.S.pos[0].z); });
  const mx = mmBox.x + startPx[0] / 180 * mmBox.width, my = mmBox.y + startPx[1] / 180 * mmBox.height;
  if (mobile) await page.touchscreen.tap(mx, my); else await page.mouse.click(mx, my);
  await page.waitForTimeout(200); await page.waitForFunction(() => !window.__zl.view.goal, null, { timeout: 15000 }).catch(() => {});
  const tgtAfter = await view();
  const sp = await page.evaluate(() => ({ x: window.__zl.S.pos[0].x, z: window.__zl.S.pos[0].z }));
  const dStart = Math.hypot(tgtAfter.tx - sp.x, tgtAfter.tz - sp.z), dStart0 = Math.hypot(tgtBefore.tx - sp.x, tgtBefore.tz - sp.z);
  ok(dStart < 3 && dStart < dStart0, T('minimap tap moves the view there (distance to tapped start ' + dStart0.toFixed(1) + ' -> ' + dStart.toFixed(1) + ')'));

  // go to selected
  await page.evaluate(() => { window.__zl.sel = 30; });
  await page.keyboard.press('ArrowRight'); await page.keyboard.press('ArrowLeft'); // refresh selection display
  await page.click('#btnGoto'); await page.waitForTimeout(200); await page.waitForFunction(() => !window.__zl.view.goal, null, { timeout: 15000 }).catch(() => {});
  const g = await view();
  const selP = await page.evaluate(() => { const G = window.__zl; const i = G.sel; const a = G.S.pieceStart[i]; return { x: G.S.pos[a].x, z: G.S.pos[a].z, sel: i }; });
  const dg = Math.hypot(g.tx - selP.x, g.tz - selP.z);
  ok(dg < 4, T('Go to selected centres on piece #' + selP.sel + ' (distance ' + dg.toFixed(1) + ')'));

  // back to normal angle
  await page.click('#btnTop'); await settle();
  const nv = await view();
  ok(Math.hypot(nv.cx - nv.tx, nv.cz - nv.tz) > nv.d * 0.3, T('Top view toggles back to the normal angle'));

  // follow the end while adding pieces: pan away from the end, then add pieces and record every frame
  await page.keyboard.press('Escape');
  await page.keyboard.down('a'); await page.waitForTimeout(2500); await page.keyboard.up('a'); await settle();
  const away = await view();
  await page.evaluate(() => {
    const G = window.__zl; G._camLog = []; G._camRec = true;
    const rec = () => { if (!G._camRec) return; const t = G.controls.target; G._camLog.push([t.x, t.z]); requestAnimationFrame(rec); };
    requestAnimationFrame(rec);
  });
  for (let k = 0; k < 6; k++) {
    await page.evaluate(() => { window.__zl.sel = null; });
    const type = await page.evaluate(() => ['straight', 'curveL', 'curveR'].find((t) => window.__zl.plan(t).ok));
    await page.evaluate((t) => document.querySelector('.piece[data-type="' + t + '"]').click(), type);
    await page.waitForTimeout(500);
  }
  await page.waitForTimeout(200); await page.waitForFunction(() => !window.__zl.view.goal, null, { timeout: 15000 }).catch(() => {});
  const res = await page.evaluate(() => {
    const G = window.__zl; G._camRec = false;
    let maxStep = 0, moving = 0;
    for (let i = 1; i < G._camLog.length; i++) {
      const d = Math.hypot(G._camLog[i][0] - G._camLog[i-1][0], G._camLog[i][1] - G._camLog[i-1][1]);
      maxStep = Math.max(maxStep, d); if (d > 0.05) moving++;
    }
    const e = G.S.pos[G.S.n - 1], t = G.controls.target;
    return { count: G.S.types.length, maxStep, moving, dist: Math.hypot(e.x - t.x, e.z - t.z) };
  });
  ok(res.count > n, T('pieces added at the end (' + n + ' -> ' + res.count + ')'));
  ok(res.dist < 10 && res.moving >= 3 && res.maxStep < 20,
    T('camera glides to the end when adding pieces (distance to end ' + res.dist.toFixed(1) + ', moving frames ' + res.moving + ', largest frame step ' + res.maxStep.toFixed(2) + ')'));
  await ctx.close();
}
await browser.close();
console.log('ERRORS:', errors.length ? '\n' + errors.join('\n') : 'none');
console.log('FAILS:', fails.length ? fails.join('; ') : 'none');
