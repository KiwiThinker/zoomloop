// v3 feature test: node tools/v3test.mjs  (server on :8765 + playwright-core)
// closed circuits + laps, Split/Merge twin lanes, figure-eight crossing, pillar heights, builder edits.
import { chromium } from '/workspace/zoomloop-testenv/node_modules/playwright-core/index.mjs';
const OUT = '/workspace/projects/zoomloop/previews/';
const errors = [], fails = [];
const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails.push(m); };
const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
const RECT = ['curveR', 'curveR', 'straight', 'curveR', 'curveR'];
const FIG8 = ['straight', 'straight', 'rampUp', 'curveL', 'curveL', 'straight', 'curveL', 'straight', 'rampDown', 'curveR', 'straight', 'straight', 'curveR', 'straight', 'curveR'];
const SPLITC = ['split', 'curveR', 'curveR', 'straight', 'merge', 'curveR', 'curveR'];
const SPLITO = ['straight', 'split', 'straight', 'booster', 'rampUp', 'curveL', 'rampDown', 'merge', 'straight', 'finish'];

async function run(w, h, tag, mobile) {
  const ctx = await browser.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: 1, hasTouch: mobile, isMobile: mobile });
  const page = await ctx.newPage();
  page.on('console', (m) => { if (['error', 'warning'].includes(m.type())) errors.push(`[${tag}] ${m.text()}`); });
  page.on('pageerror', (e) => errors.push(`[${tag}] pageerror ${e.message}`));
  await page.goto('http://localhost:8765/index.html'); await page.waitForFunction(() => window.__zl && !document.getElementById('loading'));
  await page.evaluate(() => localStorage.clear()); await page.reload(); await page.waitForFunction(() => window.__zl && !document.getElementById('loading'));
  const T = (m) => `[${tag}] ${m}`;
  ok(await page.evaluate(() => document.body.dataset.build) === 'v3', T('body data-build = v3'));
  const pcs = () => page.evaluate(() => window.__zl.S.types.join(','));
  const pal = async (t) => { await page.locator(`.piece[data-type="${t}"]`).scrollIntoViewIfNeeded(); await page.locator(`.piece[data-type="${t}"]`).click(); await page.waitForTimeout(60); };
  const shot = (n) => page.screenshot({ path: `${OUT}${tag}-v3-${n}.png` });
  const gas = async (down) => { if (mobile) await page.locator('#btnGas').dispatchEvent(down ? 'pointerdown' : 'pointerup'); else if (down) await page.keyboard.down('ArrowUp'); else await page.keyboard.up('ArrowUp'); };

  // --- pure logic checks
  const logic = await page.evaluate(async ([RECT, FIG8, SPLITC, SPLITO]) => {
    const tr = await import('/src/track.js');
    const st = ['start'];
    const r = (a) => ({ v: tr.validate(st.concat(a)), c: tr.isClosed(st.concat(a)) });
    return { rect: r(RECT), fig8: r(FIG8), splitc: r(SPLITC), splito: r(SPLITO), open: r(['straight', 'curveR']),
      mergeNoSplit: r(['straight', 'merge']), finInTwin: r(['split', 'straight', 'finish']), loopInTwin: r(['split', 'loop']),
      doubleSplit: r(['split', 'split']), openTwinNotClosed: tr.isClosed(['start', 'split', 'curveR', 'curveR', 'straight', 'straight', 'curveR', 'curveR']),
      fig8Cross: (() => { const L = tr.layout(st.concat(FIG8)); const ij = {}; for (const k of L.occ.keys()) { const [i, j, l] = k.split(','); (ij[i + ',' + j] = ij[i + ',' + j] || new Set()).add(+l); } return Object.entries(ij).filter(([, s]) => s.size > 1).map(([k, s]) => k + ':' + [...s].join('/')); })() };
  }, [RECT, FIG8, SPLITC, SPLITO]);
  console.log(T('logic ' + JSON.stringify(logic)));
  ok(logic.rect.v.ok && logic.rect.c, T('closed rectangle validates + is a circuit'));
  ok(logic.fig8.v.ok && logic.fig8.c, T('figure-eight validates + is a circuit'));
  ok(logic.fig8Cross.length >= 1, T('figure-eight has a grade-separated crossing ' + logic.fig8Cross));
  ok(logic.splitc.v.ok && logic.splitc.c, T('split/merge circuit validates + closed'));
  ok(logic.splito.v.ok && !logic.splito.c, T('open split/merge track validates'));
  ok(logic.open.v.ok && !logic.open.c, T('open track is not a circuit'));
  ok(!logic.mergeNoSplit.v.ok && !logic.finInTwin.v.ok && !logic.loopInTwin.v.ok && !logic.doubleSplit.v.ok, T('invalid split/merge combos refused: ' + [logic.mergeNoSplit.v.reason, logic.finInTwin.v.reason, logic.loopInTwin.v.reason, logic.doubleSplit.v.reason].join(' | ')));
  ok(!logic.openTwinNotClosed, T('track that closes with lanes still split is not a circuit'));

  async function buildAndRace(name, seq, opts = {}) {
    await page.click('#btnBuild'); await page.waitForTimeout(200);
    await page.click('#btnNew'); await page.waitForTimeout(150);
    for (const t of seq) await pal(t);
    const got = await pcs();
    ok(got === ['start'].concat(seq).join(','), T(`${name}: built via palette (${got})`));
    await page.waitForTimeout(300);
    const info = await page.evaluate(() => document.getElementById('buildInfo').textContent);
    console.log(T(`${name} buildInfo: ${info}`));
    if (opts.buildShot) await shot(opts.buildShot);
    if (opts.inspect) await opts.inspect();
    await page.click('#btnTest'); await page.waitForTimeout(300);
    if (opts.lane) { if (mobile) await page.locator(opts.lane < 0 ? '#btnLaneL' : '#btnLaneR').dispatchEvent('pointerdown'); else await page.keyboard.press(opts.lane < 0 ? 'ArrowLeft' : 'ArrowRight'); }
    await gas(true);
    const lanesSeen = new Set(); const offs = []; let lapsSeen = 0, raceShot = false;
    const t0 = Date.now();
    while (Date.now() - t0 < 70000) {
      const s = await page.evaluate(() => { const G = window.__zl; return { st: G.race.state, lap: G.car.lap, mode: G.car.mode, lock: G.car.laneLocked, side: G.car.laneSide, off: G.car.laneOff, cr: G.race.respawns }; });
      if (s.lock) { lanesSeen.add(s.side); offs.push(Math.abs(s.off)); }
      lapsSeen = Math.max(lapsSeen, s.lap);
      if (opts.raceShot && !raceShot && (opts.raceShotWhen ? opts.raceShotWhen(s) : s.lap >= 1)) { await shot(opts.raceShot); raceShot = true; }
      if (s.st === 'done') break;
      await page.waitForTimeout(120);
    }
    await gas(false);
    const r = await page.evaluate(() => ({ st: window.__zl.race.state, t: +window.__zl.race.time.toFixed(2), lap: window.__zl.car.lap, crashes: window.__zl.race.respawns, closed: window.__zl.S.closed, laps: window.__zl.S.laps }));
    console.log(T(`${name} race ${JSON.stringify(r)} lanes=${[...lanesSeen]} maxOff=${offs.length ? Math.max(...offs).toFixed(2) : 0}`));
    await page.waitForTimeout(500);
    if (opts.endShot) await shot(opts.endShot);
    return { r, lanesSeen, maxOff: offs.length ? Math.max(...offs) : 0, lapsSeen };
  }

  // 1. closed rectangle: 3 laps, no crash
  let res = await buildAndRace('rectangle', RECT, { buildShot: 'circuit-build', raceShot: 'circuit-lap2' });
  ok(res.r.closed && res.r.st === 'done' && res.r.lap >= 3 && res.r.crashes === 0, T('closed rectangle runs 3 laps continuously, no crash'));
  await page.click('#resBuild').catch(() => {});

  // 2. figure-eight with an overpass + pillar heights
  res = await buildAndRace('figure8', FIG8, { buildShot: 'crossing-build', raceShotWhen: (s) => s.lap >= 1, raceShot: 'crossing-race',
    inspect: async () => {
      const p = await page.evaluate(() => window.__zl.trackMesh.userData.pillars.map((q) => ({ x: +q.x.toFixed(2), z: +q.z.toFixed(2), base: +q.base.toFixed(2), top: +q.top.toFixed(2) })));
      console.log(T('fig8 pillars ' + JSON.stringify(p)));
      // crossing cell (0,-2): x in [-2,2], z in [-10,-6]; level-0 deck top = 0.35 + 0.24
      const over = p.filter((q) => Math.abs(q.x) < 2 && q.z < -6 && q.z > -10);
      ok(over.length >= 1 && over.every((q) => Math.abs(q.base - 0.59) < 0.02 && q.top > q.base), T('pillars over the crossing stop on top of the lower track ' + JSON.stringify(over)));
      const rest = p.filter((q) => !(Math.abs(q.x) < 2 && q.z < -6 && q.z > -10));
      ok(rest.length >= 1 && rest.every((q) => q.base === 0), T('other pillars reach the ground'));
    } });
  ok(res.r.closed && res.r.st === 'done' && res.r.lap >= 3 && res.r.crashes === 0, T('figure-eight drives 3 laps (under + over the crossing), no crash'));
  await page.click('#resBuild').catch(() => {});

  // 3. split/merge circuit: chose left lane; lanes alternate by default afterwards
  res = await buildAndRace('splitCircuit', SPLITC, { buildShot: 'splitmerge-build', lane: -1, raceShotWhen: (s) => s.lock, raceShot: 'splitmerge-race' });
  ok(res.r.st === 'done' && res.r.crashes === 0 && res.lap !== 0, T('split/merge circuit drives to the finish'));
  ok(res.lanesSeen.has(-1), T('player-chosen left lane taken'));
  ok(res.lanesSeen.has(1), T('lanes alternate on later laps by default'));
  ok(res.maxOff > 0.9, T('car rides offset on the twin lane (max off ' + res.maxOff.toFixed(2) + ')'));
  await page.click('#resBuild').catch(() => {});

  // 4. open track with split/merge, ramps on the twin lanes, then Finish
  res = await buildAndRace('splitOpen', SPLITO, { lane: 1 });
  ok(res.r.st === 'done' && !res.r.closed && res.r.crashes === 0 && res.lanesSeen.has(1), T('open split/merge track with twin ramps drives to the Finish'));
  await page.click('#resBuild').catch(() => {}); await page.waitForTimeout(300);

  // 5. builder edits with the new pieces (track = start + SPLITO)
  const sel = (i) => page.evaluate((k) => { window.__zl.sel = k; document.getElementById('modeIns').click(); }, i);
  const base = await pcs();
  // select piece 3 (straight inside twin), replace with booster
  await sel(3); await page.click('#modeRep'); await pal('booster');
  ok((await pcs()).split(',')[3] === 'booster', T('replace inside twin lanes'));
  // replace with loop refused
  const before = await pcs(); await page.locator('.piece[data-type="loop"]').evaluate((b) => b.classList.remove('dis')); await pal('loop');
  ok((await pcs()) === before && (await page.evaluate(() => document.getElementById('toast').textContent)).includes('split lanes'), T('loop on twin lanes refused with toast: ' + await page.evaluate(() => document.getElementById('toast').textContent)));
  await page.click('#modeIns');
  // insert merge where no split -> refused ; insert split after piece 1 -> refused (already split ahead? no: double split)
  await sel(9); await pal('merge');
  ok((await pcs()) === before, T('Merge without Split refused'));
  // delete the split -> pair removed, then undo
  await sel(2);
  if (mobile) await page.click('#btnDelete'); else await page.keyboard.press('Delete');
  await page.waitForTimeout(150);
  const afterDel = (await pcs()).split(',');
  ok(!afterDel.includes('split') && !afterDel.includes('merge') && afterDel.length === before.split(',').length - 2, T('deleting Split removes its Merge too: ' + afterDel.join(',')));
  await page.click('#btnUndo'); ok((await pcs()) === before, T('undo restores Split + Merge'));
  // insert a new Split after piece 9 (straight after merge): its Merge comes along; then add a straight between
  await sel(9); await pal('split');
  let ins = (await pcs()).split(',');
  ok(ins.slice(10, 12).join(',') === 'split,merge' && ins[ins.length - 1] === 'finish', T('Split inserted mid-track auto-adds its Merge: ' + ins.join(',')));
  await pal('straight'); ins = (await pcs()).split(',');
  ok(ins.slice(10, 13).join(',') === 'split,straight,merge', T('insert after Split goes onto the twin lanes: ' + ins.join(',')));
  // replace a plain straight with a Split (Merge added after it)
  await sel(1); await page.click('#modeRep'); await pal('split'); await page.click('#modeIns');
  ins = (await pcs()).split(',');
  ok(ins.slice(1, 3).join(',') === 'split,merge' && ins.length === 15, T('replace with Split adds its Merge: ' + ins.join(',')));
  await page.click('#btnUndo'); await page.waitForTimeout(100);
  // keyboard shortcuts Y/M (desktop)
  if (!mobile) {
    await page.click('#btnNew'); await page.keyboard.press('1'); await page.keyboard.press('y'); await page.keyboard.press('3'); await page.keyboard.press('m'); await page.keyboard.press('9');
    ok((await pcs()) === 'start,straight,split,curveR,merge,finish', T('keys 1 Y 3 M 9 build start,straight,split,curveR,merge,finish: ' + await pcs()));
  }
  for (let k = 0; k < 6; k++) await page.click('#btnUndo').catch(() => {});
  await page.waitForTimeout(200);
  ok(errors.length === 0, T('no console errors/warnings so far'));
  await ctx.close();
}
await run(1440, 900, 'desktop-1440x900', false);
await run(390, 844, 'mobile-390x844', true);
await browser.close();
console.log('ERRORS:', errors.length ? '\n' + errors.join('\n') : 'none');
console.log('FAILS:', fails.length ? fails.join('; ') : 'none');
