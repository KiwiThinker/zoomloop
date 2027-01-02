// v7 feature test: node tools/v7test.mjs  (server on :8765 + playwright-core)
// Timer freezes at the finish (normal + Twin Finishes), afterburner: charged at start, 5-piece recharge,
// speed rise then decay, fork-route piece counting, AI has no afterburner, touch BOOST button at 390 px, no console errors.
import { chromium } from '/usr/local/lib/pnpm/5/.pnpm/playwright-core@1.59.1/node_modules/playwright-core/index.mjs';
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
const st = (page) => page.evaluate(() => {
  const G = window.__zl, c = G.car;
  return { state: G.race.state, time: G.race.time, hud: document.getElementById('time').textContent, pft: G.race.playerFinishT,
    v: c.v, abT: c.abT, abPieces: c.abPieces, abUses: c.abUses, seg: c.seg, piece: c.lastPiece, mode: c.mode, finished: c.finished,
    aiAb: G.rivals.map((r) => r.car.abT), slip: c.slip };
});
// Swiftshader renders slowly, so game time runs behind wall time: wait in game seconds.
async function gwait(page, secs) {
  const t0 = await page.evaluate(() => window.__zl.race.time);
  await page.waitForFunction(([t0, secs]) => window.__zl.race.time - t0 >= secs , [t0, secs], { timeout: 90000 });
}
async function level(page, i) { await page.selectOption('#levelSel', String(i)); await page.waitForTimeout(300); }

// ===================== DESKTOP =====================
{
  const { ctx, page, tag } = await open(1440, 900, false);
  const T = (m) => '[' + tag + '] ' + m;
  ok(await page.evaluate(() => document.body.dataset.build) === 'v7', T('body data-build = v7'));

  // --- boost at start ---
  let s = await st(page);
  ok(s.abPieces === 5 && s.abT === 0, T('afterburner charged at race start: ' + JSON.stringify({ abPieces: s.abPieces })));
  ok(await page.evaluate(() => document.getElementById('boostMeter').classList.contains('ready')), T('meter shows ready at start'));
  ok(await page.evaluate(() => document.getElementById('keys').innerHTML.includes('Shift / B')), T('controls help lists Shift / B afterburner'));

  await page.keyboard.down('ArrowUp');
  await page.waitForFunction(() => window.__zl.race.state === 'go');
  await gwait(page, 0.6);
  const before = await st(page);
  await page.keyboard.press('Shift');
  await page.waitForFunction(() => window.__zl.car.abUses >= 1, null, { timeout: 30000 }).catch(() => {});
  await gwait(page, 0.1);
  const fired = await st(page);
  ok(fired.abUses === 1 && fired.abT > 0, T('Shift fires the afterburner: ' + JSON.stringify({ uses: fired.abUses, abT: +fired.abT.toFixed(2) })));
  ok(fired.abPieces < 5, T('recharge resets after use (pieces since use: ' + fired.abPieces + ')'));
  await page.screenshot({ path: OUT + 'v7-desktop-1440-boost.png' });
  const flameOn = await page.evaluate(() => window.__zl.carMesh.userData.flame.visible);
  ok(flameOn, T('exhaust flame visible while burning'));
  // can't refire while burning / before 5 pieces
  await page.keyboard.press('b');
  await gwait(page, 0.1);
  let mid = await st(page);
  ok(mid.abUses === 1, T('B does not refire while burning / before recharge'));
  ok(await page.evaluate(() => window.__zl.mode) === 'race', T('B no longer leaves the race for Build'));
  // peak speed during burn
  let peak = 0; const samples = [];
  for (let k = 0; k < 16; k++) { const q = await st(page); peak = Math.max(peak, q.v); samples.push(+q.v.toFixed(2) + (q.abT > 0 ? '' : '*')); if (q.abT === 0 && k > 2) break; await gwait(page, 0.1); }
  const after = await st(page);
  ok(peak > 12.5 * 1.2, T('boost raises speed above motor top 12.5: peak ' + peak.toFixed(2) + ' samples ' + samples.join(',')));
  ok(peak <= 12.5 * 1.3 * 1.05 + 0.01 || after.mode !== 'track', T('boost speed capped near +30% (12.5*1.3=16.25) unless booster/slope: peak ' + peak.toFixed(2)));
  // wait for burn end then decay
  await page.waitForFunction(() => window.__zl.car.abT === 0, null, { timeout: 5000 });
  const endBurn = await st(page);
  await gwait(page, 1.2);
  const decayed = await st(page);
  ok(decayed.v < Math.max(endBurn.v, peak) - 0.5 || decayed.finished, T('speed decays after the burst: ' + endBurn.v.toFixed(2) + ' -> ' + decayed.v.toFixed(2)));
  ok(!(await page.evaluate(() => window.__zl.carMesh.userData.flame.visible)), T('flame off after burst'));
  // recharge: pieces count up, cannot fire before 5
  let blocked = true, seen = [];
  for (let k = 0; k < 60; k++) {
    const q = await st(page); seen.push(q.abPieces);
    if (q.finished) break;
    if (q.abPieces < 5) { await page.keyboard.press('b'); await gwait(page, 0.05); const r = await st(page); if (r.abUses !== 1) blocked = false; }
    else break;
    await gwait(page, 0.2);
  }
  const rc = await st(page);
  ok(blocked, T('cannot refire until 5 pieces passed; piece counts seen ' + seen.join(',')));
  ok(rc.abPieces === 5 || rc.finished, T('recharged after 5 pieces: ' + rc.abPieces));
  if (rc.abPieces === 5 && !rc.finished) {
    await page.keyboard.press('b'); await page.waitForFunction(() => window.__zl.car.abUses >= 2, null, { timeout: 30000 }).catch(() => {});
    ok((await st(page)).abUses === 2, T('B fires again once recharged'));
  }
  ok((await st(page)).aiAb.every((x) => !x), T('AI cars have no afterburner'));

  // --- timer freezes at finish: Sunny Loop ---
  await page.waitForFunction(() => window.__zl.race.state === 'done', null, { timeout: 60000 }).catch(() => {});
  await page.keyboard.up('ArrowUp');
  const f1 = await st(page);
  await gwait(page, 2.0);
  const f2 = await st(page);
  ok(f1.state === 'done', T('Sunny Loop finished'));
  ok(f1.hud === f2.hud && Math.abs(+f2.hud - f2.pft) < 0.011, T('timer frozen after finish: ' + f1.hud + ' -> ' + f2.hud + ' (finish ' + f2.pft.toFixed(2) + ', clock ' + f2.time.toFixed(2) + ')'));
  ok(f2.time > f1.time + 0.5, T('race clock itself keeps running for AI finish times'));

  // --- Twin Finishes (both-finish fork), left route, piece counting across the split ---
  await level(page, 4);
  await page.click('#btnRestart');
  await page.keyboard.down('ArrowUp');
  await page.waitForFunction(() => window.__zl.race.state === 'go');
  await page.keyboard.down('ArrowLeft');
  await page.keyboard.press('b');
  const seq = [];
  for (let k = 0; k < 200; k++) {
    const q = await st(page);
    const key = q.seg + ':' + q.piece;
    if (!seq.length || seq[seq.length - 1].key !== key) seq.push({ key, ab: q.abPieces, uses: q.abUses });
    if (q.state === 'done') break;
    await page.waitForTimeout(60);
  }
  await page.keyboard.up('ArrowLeft');
  console.log(T('route pieces: ' + seq.map((x) => x.key + '=' + x.ab).join(' ')));
  ok(seq.some((x) => x.key.startsWith('left:')), T('player took the left route on Twin Finishes'));
  // expected count = number of forward piece transitions since the boost, capped at 5
  const at = (k) => (seq.find((x) => x.key === k) || {}).ab;
  const good = at('trunk:1') === 1 && at('trunk:2') === 2 && at('left:0') === 2 && at('left:1') === 3 && at('left:2') === 4 && at('left:3') === 5;
  ok(good, T('fork route: each piece driven through adds 1 to the recharge, split ramp not double counted'));
  // pieces counted should increase by 1 per piece boundary (never jump by more than pieces traversed)
  await page.waitForFunction(() => window.__zl.race.state === 'done', null, { timeout: 30000 }).catch(() => {});
  await page.keyboard.up('ArrowUp');
  const t1 = await st(page);
  await gwait(page, 2.0);
  const t2 = await st(page);
  ok(t1.state === 'done', T('Twin Finishes finished'));
  ok(t1.hud === t2.hud && Math.abs(+t2.hud - t2.pft) < 0.011, T('timer frozen after Twin Finishes finish: ' + t1.hud + ' -> ' + t2.hud));
  await page.screenshot({ path: OUT + 'v7-desktop-1440-twin-finish.png' });
  await ctx.close();
}

// ===================== MOBILE 390 =====================
{
  const { ctx, page, tag } = await open(390, 844, true);
  const T = (m) => '[' + tag + '] ' + m;
  const box = async (sel) => page.locator(sel).boundingBox();
  const vis = await page.locator('#btnBoost').isVisible();
  const bb = await box('#btnBoost'), gas = await box('#btnGas'), brake = await box('#btnBrake'), ll = await box('#btnLaneL'), lr = await box('#btnLaneR'), sp = await box('#speedo'), meter = await box('#boostMeter');
  ok(vis && bb && bb.width > 40, T('BOOST touch button present: ' + JSON.stringify(bb)));
  const overlap = (a, b) => a && b && a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
  ok(!overlap(bb, gas) && !overlap(bb, brake) && !overlap(bb, ll) && !overlap(bb, lr) && !overlap(bb, sp), T('BOOST button does not overlap other touch controls or speedo'));
  ok(bb && bb.x >= 0 && bb.x + bb.width <= 390 && bb.y + bb.height <= 844, T('BOOST button inside the 390 px screen'));
  ok(meter && sp && meter.x >= sp.x - 1 && meter.x + meter.width <= sp.x + sp.width + 1 && meter.x + meter.width <= 390, T('boost meter sits next to the speed and is readable: ' + JSON.stringify(meter)));
  await page.screenshot({ path: OUT + 'v7-mobile-390-ready.png' });
  await page.locator('#btnGas').dispatchEvent('pointerdown');
  await page.waitForFunction(() => window.__zl.race.state === 'go');
  await gwait(page, 0.5);
  await page.locator('#btnBoost').dispatchEvent('pointerdown');
  await page.waitForFunction(() => window.__zl.car.abUses >= 1, null, { timeout: 30000 }).catch(() => {});
  await gwait(page, 0.2);
  const m = await st(page);
  ok(m.abUses === 1 && m.abT > 0, T('touch BOOST fires the afterburner'));
  await page.screenshot({ path: OUT + 'v7-mobile-390-boost.png' });
  await page.waitForFunction(() => window.__zl.race.state === 'done', null, { timeout: 60000 }).catch(() => {});
  await page.locator('#btnGas').dispatchEvent('pointerup');
  const a = await st(page); await page.waitForTimeout(2000); const b = await st(page);
  ok(a.state === 'done' && a.hud === b.hud, T('mobile timer frozen after finish: ' + a.hud + ' -> ' + b.hud));
  await ctx.close();
}
await browser.close();
console.log('ERRORS:', errors.length ? '\n' + errors.join('\n') : 'none');
console.log('FAILS:', fails.length ? fails.join('; ') : 'none');
