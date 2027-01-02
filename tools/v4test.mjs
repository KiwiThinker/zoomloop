// v4 feature test: node tools/v4test.mjs  (server on :8765 + playwright-core)
// AI rivals (1-7 selectable), free lateral passing, steering, standings, results, Orbit Hop.
import { chromium } from '/workspace/zoomloop-testenv/node_modules/playwright-core/index.mjs';
const OUT = '/workspace/projects/zoomloop/previews/';
const errors = [], fails = [];
const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails.push(m); };
const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });

async function run(w, h, tag, mobile) {
  const ctx = await browser.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: 1, hasTouch: mobile, isMobile: mobile });
  const page = await ctx.newPage();
  page.on('console', (m) => { if (['error', 'warning'].includes(m.type())) errors.push(`[${tag}] ${m.type()}: ${m.text()}`); });
  page.on('pageerror', (e) => errors.push(`[${tag}] pageerror ${e.message}`));
  await page.goto('http://localhost:8765/index.html'); await page.waitForFunction(() => window.__zl && !document.getElementById('loading'));
  await page.evaluate(() => localStorage.clear()); await page.reload(); await page.waitForFunction(() => window.__zl && !document.getElementById('loading'));
  const T = (m) => `[${tag}] ${m}`;
  ok(await page.evaluate(() => document.body.dataset.build) === 'v6', T('body data-build = v6'));
  const cars = () => page.evaluate(() => window.__zl.cars.map((c) => ({ num: c.num, s: c.s, lat: c.lat, v: c.v, mode: c.mode, lap: c.lap, ai: c.ai, color: c.color, fin: c.finishTime, place: c.finishPlace })));
  const gas = async (down) => { if (mobile) await page.locator('#btnGas').dispatchEvent(down ? 'pointerdown' : 'pointerup'); else if (down) await page.keyboard.down('ArrowUp'); else await page.keyboard.up('ArrowUp'); };
  const shot = (n) => page.screenshot({ path: `${OUT}${n}` });

  // selector visible and usable
  const selBox = await page.locator('#aiSel').boundingBox();
  ok(!!selBox && selBox.width > 60 && selBox.x >= 0 && selBox.x + selBox.width <= w, T('AI selector visible in viewport ' + JSON.stringify(selBox)));
  ok((await page.textContent('#aiCount')).trim() === '3', T('default AI count is 3'));
  let c0 = await cars();
  ok(c0.length === 4 && !c0[0].ai && c0.slice(1).every((c) => c.ai), T('default grid: human + 3 AI = ' + c0.length));
  const colors = new Set(c0.map((c) => c.color));
  ok(colors.size === c0.length, T('each racer has a distinct colour'));
  // no overlap on the grid
  let overlap = false;
  for (let i = 0; i < c0.length; i++) for (let j = i + 1; j < c0.length; j++) if (Math.abs(c0[i].s - c0[j].s) < 1.9 && Math.abs(c0[i].lat - c0[j].lat) < 1.0) overlap = true;
  ok(!overlap, T('starting grid has no overlapping cars'));
  const visibleMeshes = await page.evaluate(() => window.__zl.carMeshes.filter((m) => m.visible).length);
  ok(visibleMeshes === 4, T('4 car meshes visible (' + visibleMeshes + ')'));
  await page.waitForTimeout(500);
  await shot(mobile ? 'v4-mobile-390-ready.png' : 'v4-desktop-1440-ready.png');

  // race: cars advance, lateral offsets change, standings update
  // v5: sample from the starting grid; with fair AI speeds the player can take the lead within the first second
  const posSeen = new Set();
  const standingsSeen = new Set();
  const samplePos = async () => {
    const v = await page.evaluate(() => ({ pos: document.getElementById('pos').textContent.trim(),
      order: [...document.querySelectorAll('#standings .sb b')].map((e) => e.textContent).join(',') }));
    posSeen.add(v.pos); standingsSeen.add(v.order);
  };
  await samplePos();
  await gas(true);
  for (let k = 0; k < 14; k++) { await page.waitForTimeout(50); await samplePos(); }
  const a = await cars();
  await shot(mobile ? 'v4-mobile-390.png' : 'v4-desktop-1440.png'); const latMin = a.map((c) => c.lat), latMax = a.map((c) => c.lat);
  let ranks = new Set(); let alongside = false;
  const t0 = Date.now();
  while (Date.now() - t0 < 30000) {
    const cs = await cars();
    cs.forEach((c, i) => { latMin[i] = Math.min(latMin[i], c.lat); latMax[i] = Math.max(latMax[i], c.lat); });
    await samplePos();
    const p = await page.textContent('#pos'); ranks.add(p.trim());
    if (!alongside) alongside = await page.evaluate(() => window.__zl.cars.some((c, i, arr) => arr.some((o) => o !== c && c.mode !== 'done' && o.mode !== 'done' && Math.abs(o.s - c.s) < 3 && Math.abs(o.lat - c.lat) > 0.9)));
    if ((await page.evaluate(() => window.__zl.race.state)) === 'done') break;
    await page.waitForTimeout(100);
  }
  const b = await cars();
  ok(b.every((c, i) => c.s > c0[i].s + 5 || c.fin != null || c.lap > 0), T('all cars advanced: ' + b.map((c) => c.s.toFixed(1)).join(',')));
  const bEnd = await cars();
  const moved = latMax.filter((m, i) => m - latMin[i] > 0.15).length;
  ok(moved >= 2, T(`cars changed lateral offset (${moved} cars moved sideways > 0.15): ` + latMax.map((m, i) => (m - latMin[i]).toFixed(2)).join(',')));
  ok(alongside, T('cars run side by side / alongside each other during the race'));
  await page.waitForFunction(() => window.__zl.race.state === 'done', null, { timeout: 40000 }).catch(() => {});
  await gas(false);
  await page.waitForTimeout(2500);
  const res = await page.evaluate(() => ({ st: window.__zl.race.state, hidden: document.getElementById('result').classList.contains('hidden'), title: document.getElementById('resTitle').textContent,
    rows: [...document.querySelectorAll('.standtbl tr')].map((r) => r.innerText.replace(/\s+/g, ' ')), places: window.__zl.cars.map((c) => [c.num, c.finishPlace, c.finishTime]), pos: document.getElementById('pos').textContent }));
  console.log(T('result ' + JSON.stringify(res)));
  ok(res.st === 'done' && !res.hidden, T('race finished and results overlay shown'));
  ok(res.rows.length === 4, T('results list all 4 cars'));
  ok(res.places.every((p) => p[1] >= 1) && new Set(res.places.map((p) => p[1])).size === 4, T('finish order recorded for every car'));
  ok(res.places.filter((p) => p[2] != null).every((p) => p[2] > 0), T('finish times recorded'));
  ok(/1st|2nd|3rd|4th|You won/.test(res.title), T('result title shows finishing place: ' + res.title));
  await shot(mobile ? 'v4-mobile-390-results.png' : 'v4-desktop-1440-results.png');
  if (!mobile) ok(posSeen.size >= 1 && /^\d\/4$/.test(res.pos), T('position badge format ' + res.pos));

  // v5: the player can lead the whole first race under the fair AI speeds.
  // Check the position badge and standings in a separate race with the player first at the back, then at the front.
  await page.click('#resAgain'); await page.waitForTimeout(200);
  await gas(true);
  await page.waitForFunction(() => window.__zl.race.state === 'go' && window.__zl.race.time > 0, null, { timeout: 30000 });
  for (const front of [false, true]) {
    await page.evaluate(async (front) => {
      const P = await import('/src/physics.js'); const G = window.__zl;
      const roles = G.rivals.map((r) => r.car);
      const order = front ? [G.car, ...roles] : [...roles, G.car];
      order.forEach((c, i) => P.resetCar(c, G.S, 16 - i * 3, 6, 0));
    }, front);
    await page.waitForFunction((front) => document.getElementById('pos').textContent.trim() === (front ? '1/4' : '4/4'), front, { timeout: 10000 }).catch(() => {});
    await samplePos();
    const hud = await page.evaluate(() => ({
      shown: [...document.querySelectorAll('#standings .sb b')].map((e) => +e.textContent),
      actual: window.__zl.cars.slice().sort((a, b) => (b.lap * window.__zl.S.total + b.s) - (a.lap * window.__zl.S.total + a.s)).map((c) => c.num),
      pos: document.getElementById('pos').textContent.trim()
    }));
    console.log(T('standings ' + JSON.stringify(hud)));
  }
  await gas(false);
  console.log(T('POS readings seen: ' + [...posSeen].join(' ')));
  ok(posSeen.has('4/4') && posSeen.has('1/4') && standingsSeen.size >= 2,
    T('position badge / standings change during the race: ' + [...posSeen].join(' ')));
  await page.click('#btnRestart'); await page.waitForTimeout(200);

  // AI count selector: 1, 5, 7
  for (const n of [1, 5, 7]) {
    await page.evaluate((n) => { const G = window.__zl; let guard = 0; while (G.aiCount !== n && guard++ < 10) document.getElementById(G.aiCount < n ? 'aiPlus' : 'aiMinus').click(); }, n);
    await page.waitForTimeout(400);
    const cs = await cars();
    const label = (await page.textContent('#aiCount')).trim();
    const vis = await page.evaluate(() => window.__zl.carMeshes.filter((m) => m.visible).length);
    ok(cs.length === n + 1 && label === String(n) && vis === n + 1, T(`selector ${n} AI -> ${cs.length} cars (label ${label}, visible meshes ${vis})`));
    let ov = false;
    for (let i = 0; i < cs.length; i++) for (let j = i + 1; j < cs.length; j++) if (Math.abs(cs[i].s - cs[j].s) < 1.9 && Math.abs(cs[i].lat - cs[j].lat) < 1.0) ov = true;
    ok(!ov && cs.every((c) => c.s >= 0), T(`${n} AI grid clean, all on track`));
    if (n === 7) {
      await shot(mobile ? 'v4-mobile-390-7ai.png' : 'v4-desktop-1440-7ai.png');
      await gas(true);
      await page.waitForTimeout(3000);
      const cs2 = await cars();
      ok(cs2.every((c) => c.v > 1 || c.s > cs[0].s), T('8-car race runs: ' + cs2.map((c) => c.s.toFixed(0)).join(',')));
      await shot(mobile ? 'v4-mobile-390-7ai-race.png' : 'v4-desktop-1440-7ai-race.png');
      await page.waitForFunction(() => window.__zl.race.state === 'done', null, { timeout: 40000 }).catch(() => {});
      await gas(false);
      ok(await page.evaluate(() => window.__zl.race.state === 'done' && window.__zl.race.respawns === 0), T('8-car race reaches the finish without player crashes'));
      await page.click('#resAgain'); await page.waitForTimeout(300);
    }
  }
  // limits
  await page.evaluate(() => { for (let k = 0; k < 4; k++) document.getElementById('aiPlus').click(); });
  ok((await cars()).length === 8, T('AI count capped at 7'));
  await page.evaluate(() => { for (let k = 0; k < 9; k++) document.getElementById('aiMinus').click(); });
  ok((await cars()).length === 2, T('AI count floored at 1'));

  // steering: 1 AI alongside on the right, so steer left (open side), then right
  await page.click('#btnRestart'); await page.waitForTimeout(200);
  const lat0 = (await cars())[0].lat;
  const steer = async (dir, down) => {
    if (mobile) await page.locator(dir < 0 ? '#btnLaneL' : '#btnLaneR').dispatchEvent(down ? 'pointerdown' : 'pointerup');
    else if (down) await page.keyboard.down(dir < 0 ? 'ArrowLeft' : 'ArrowRight'); else await page.keyboard.up(dir < 0 ? 'ArrowLeft' : 'ArrowRight');
  };
  await gas(true);
  // hold each steer for a fixed amount of game time (wall-clock waits were flaky under slow software rendering)
  const holdGame = async (sec) => { const t0 = await page.evaluate(() => window.__zl.race.time); for (let k = 0; k < 200; k++) { if ((await page.evaluate(() => window.__zl.race.time)) - t0 >= sec) break; await page.waitForTimeout(25); } };
  await steer(-1, true); await holdGame(0.5); await steer(-1, false);
  const latL = (await cars())[0].lat;
  await steer(1, true); await holdGame(0.45); await steer(1, false);
  const latR = (await cars())[0].lat;
  await gas(false);
  console.log(T(`steer lat0=${lat0.toFixed(2)} left=${latL.toFixed(2)} right=${latR.toFixed(2)}`));
  ok(latL < lat0 - 0.1, T('steering left moves the car left'));
  ok(latR > latL + 0.1, T('steering right moves the car right'));
  const bound = await page.evaluate(() => window.__zl.cars.every((c) => Math.abs(c.lat) <= 1.3));
  ok(bound, T('cars stay within the road edges'));

  // circuits with laps: build rectangle circuit via palette and race with AI
  await page.click('#btnBuild'); await page.waitForTimeout(200);
  await page.click('#btnNew');
  for (const t of ['curveR', 'curveR', 'straight', 'curveR', 'curveR']) { await page.locator(`.piece[data-type="${t}"]`).scrollIntoViewIfNeeded(); await page.click(`.piece[data-type="${t}"]`); await page.waitForTimeout(50); }
  ok(await page.evaluate(() => window.__zl.S.closed), T('rectangle circuit built'));
  ok(await page.evaluate(() => window.__zl.rivals.every((r) => !r.mesh.visible)), T('rivals hidden in build mode'));
  await page.evaluate(() => { const G = window.__zl; while (G.aiCount < 3) document.getElementById('aiPlus').click(); });
  await page.click('#btnTest'); await page.waitForTimeout(300);
  ok((await cars()).length === 4, T('circuit race has 4 cars'));
  await gas(true);
  let lapShown = '';
  const t1 = Date.now();
  while (Date.now() - t1 < 60000) {
    lapShown = (await page.evaluate(() => document.getElementById('lapStat').classList.contains('hidden') ? 'hidden' : document.getElementById('lap').textContent)) || lapShown;
    if ((await page.evaluate(() => window.__zl.race.state)) === 'done') break;
    await page.waitForTimeout(150);
  }
  await gas(false);
  const cr = await page.evaluate(() => ({ st: window.__zl.race.state, lap: window.__zl.car.lap, crashes: window.__zl.race.respawns, aiLaps: window.__zl.cars.slice(1).map((c) => c.lap), aiCrash: window.__zl.cars.slice(1).map((c) => c.mode) }));
  console.log(T('circuit ' + JSON.stringify(cr) + ' lapHUD=' + lapShown));
  ok(cr.st === 'done' && cr.lap >= 3 && cr.crashes === 0, T('circuit race with AI runs 3 laps, no player crash'));
  ok(/\d\/3/.test(lapShown), T('lap counter shown on circuit: ' + lapShown));
  await page.waitForTimeout(1500);
  await shot(mobile ? 'v4-mobile-390-circuit.png' : 'v4-desktop-1440-circuit.png');

  // split / merge with AI
  await page.click('#resBuild').catch(() => {}); await page.waitForTimeout(200);
  await page.click('#btnBuild'); await page.click('#btnNew');
  const addP = async (t) => { await page.locator(`.piece[data-type="${t}"]`).scrollIntoViewIfNeeded(); await page.click(`.piece[data-type="${t}"]`); await page.waitForTimeout(50); };
  for (const t of ['straight', 'split', 'straight', 'booster', 'rampUp', 'curveL', 'rampDown']) await addP(t);
  await page.click('#tabRight'); await page.waitForTimeout(60);
  for (const t of ['straight', 'booster', 'rampUp', 'curveL', 'rampDown', 'merge', 'straight', 'finish']) await addP(t);
  await page.click('#btnTest'); await page.waitForTimeout(300);
  if (mobile) await page.locator('#btnLaneL').dispatchEvent('pointerdown'); else await page.keyboard.press('ArrowLeft');
  if (mobile) await page.locator('#btnLaneL').dispatchEvent('pointerup');
  await gas(true);
  const sides = new Set(), aiSides = new Set();
  const t2 = Date.now();
  while (Date.now() - t2 < 40000) {
    const s = await page.evaluate(() => window.__zl.cars.map((c) => (c.laneLocked ? c.laneSide : 0)));
    if (s[0]) sides.add(s[0]); s.slice(1).forEach((x) => x && aiSides.add(x));
    if ((await page.evaluate(() => window.__zl.race.state)) === 'done') break;
    await page.waitForTimeout(100);
  }
  await gas(false);
  const sr = await page.evaluate(() => ({ st: window.__zl.race.state, crashes: window.__zl.race.respawns }));
  ok(sr.st === 'done' && sr.crashes === 0, T('split/merge track with AI reaches the finish ' + JSON.stringify(sr)));
  ok(sides.has(-1), T('Left steer picks the left lane at the split'));
  console.log(T('AI lanes used: ' + [...aiSides].join(',')));
  ok(aiSides.size >= 1, T('AI cars drive the split lanes'));
  await page.waitForTimeout(800);
  await shot(mobile ? 'v4-mobile-390-split.png' : 'v4-desktop-1440-split.png');

  // Orbit Hop
  await page.selectOption('#levelSel', '5'); await page.waitForTimeout(800);
  ok(await page.evaluate(() => window.__zl.mode === 'space'), T('Orbit Hop loads'));
  ok(await page.evaluate(() => document.getElementById('aiSel').classList.contains('hidden')), T('AI selector hidden on Orbit Hop'));
  if (mobile) { for (let k = 0; k < 2; k++) await page.locator('#spaceCtl .sm[data-a="-3"]').dispatchEvent('pointerdown'); }
  else { await page.keyboard.press('ArrowRight'); await page.keyboard.press('ArrowRight'); }
  await page.evaluate(() => { window.__zlSpace.power = 8.4; window.__zlSpace.adjust(0, 0); });
  if (mobile) await page.locator('#btnLaunch').dispatchEvent('pointerdown'); else await page.keyboard.press('Space');
  await page.waitForFunction(() => ['won', 'lost'].includes(window.__zlSpace.state), null, { timeout: 20000 }).catch(() => {});
  const sp = await page.evaluate(() => ({ s: window.__zlSpace.state, t: window.__zlSpace.t }));
  ok(sp.s === 'won', T('Orbit Hop winning shot still lands on the pad ' + JSON.stringify(sp)));
  await page.waitForTimeout(600);
  await shot(mobile ? 'v4-mobile-390-space.png' : 'v4-desktop-1440-space.png');
  ok(errors.length === 0, T('no console errors/warnings so far'));
  await ctx.close();
}
await run(1440, 900, 'desktop-1440x900', false);
await run(390, 844, 'mobile-390x844', true);
await browser.close();
console.log('ERRORS:', errors.length ? '\n' + errors.join('\n') : 'none');
console.log('FAILS:', fails.length ? fails.join('; ') : 'none');
