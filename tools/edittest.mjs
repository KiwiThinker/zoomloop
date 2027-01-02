// Builder editing test: node tools/edittest.mjs  (server on :8765 + playwright-core)
import { chromium } from '/workspace/zoomloop-testenv/node_modules/playwright-core/index.mjs';
const OUT = '/workspace/projects/zoomloop/previews/';
const errors = [], fails = [];
const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails.push(m); };
const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
async function run(w, h, tag, mobile) {
  const ctx = await browser.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: 1, hasTouch: mobile, isMobile: mobile });
  const page = await ctx.newPage();
  page.on('console', (m) => { if (['error', 'warning'].includes(m.type())) errors.push(`[${tag}] ${m.text()}`); });
  page.on('pageerror', (e) => errors.push(`[${tag}] pageerror ${e.message}`));
  await page.goto('http://localhost:8765/index.html'); await page.waitForFunction(() => window.__zl && !document.getElementById('loading'));
  await page.evaluate(() => localStorage.clear()); await page.reload(); await page.waitForFunction(() => window.__zl && !document.getElementById('loading'));
  const T = (m) => `[${tag}] ${m}`;
  ok(await page.evaluate(() => document.body.dataset.build) === 'v7', T('body data-build = v7'));
  const pcs = () => page.evaluate(() => window.__zl.S.types.join(','));
  const sel = () => page.evaluate(() => window.__zl.sel);
  const lvl = () => page.evaluate(() => document.getElementById('levelSel').selectedOptions[0].textContent);
  const tap = async (x, y) => { if (mobile) await page.touchscreen.tap(x, y); else await page.mouse.click(x, y); };
  const pal = async (t) => { await page.locator(`.piece[data-type="${t}"]`).scrollIntoViewIfNeeded(); await page.locator(`.piece[data-type="${t}"]`).click(); await page.waitForTimeout(150); };
  const shot = (n) => page.screenshot({ path: `${OUT}${tag}-edit-${n}.png` });

  // 1. starter track + Build; append with Finish present -> inserts before Finish
  await page.selectOption('#levelSel', '1'); await page.waitForTimeout(200);
  await page.click('#btnBuild'); await page.waitForTimeout(500);
  const before = (await pcs()).split(',');
  await pal('straight');
  let now = (await pcs()).split(',');
  ok(now.length === before.length + 1 && now[now.length - 1] === 'finish' && now[now.length - 2] === 'straight', T('palette with Finish present inserts before Finish'));
  ok((await lvl()).includes('My Track'), T('editing starter saves to My Track'));
  ok(await page.evaluate(() => JSON.parse(localStorage.getItem('zoomloop.custom')).main.length) === now.length, T('My Track persisted'));
  await page.click('#btnUndo'); ok((await pcs()) === before.join(','), T('undo of insert'));
  await page.click('#btnUndo').catch(() => {}); // starter: nothing more to undo -> disabled
  await page.waitForTimeout(200);
  await shot('1-start');

  // 2. tap a piece on the canvas to select it
  const idx = 3; // rampUp in Canyon Jump
  const sp = await page.evaluate((i) => window.__zl.screenOf(i), idx);
  await tap(sp.x, sp.y); await page.waitForTimeout(250);
  ok((await sel()) === idx, T(`tap selects piece #${idx} (got ${await sel()})`));
  ok(await page.evaluate(() => !!window.__zl.hl), T('highlight shown'));
  await shot('2-selected');

  // 3. insert after selection
  await pal('booster');
  now = (await pcs()).split(',');
  ok(now[idx + 1] === 'booster' && (await sel()) === idx + 1 && now.length === before.length + 1, T('insert after selection (+ selection moves to new piece)'));
  await shot('3-inserted');

  // 4. replace
  await page.click('#modeRep');
  await pal('straight');
  now = (await pcs()).split(',');
  ok(now[idx + 1] === 'straight' && now.length === before.length + 1, T('replace swaps selected piece'));
  await page.click('#modeIns');

  // 5. invalid edit refused with toast
  const bad = await page.evaluate(() => {
    const G = window.__zl, types = ['straight', 'curveL', 'curveR', 'rampUp', 'rampDown', 'loop', 'jump', 'booster'], n = G.S.types.length;
    for (let i = 0; i < n - 1; i++) for (const mode of ['insert', 'replace']) for (const t of types) {
      G.sel = i; G.editMode = mode; const p = G.plan(t);
      if (!p.ok && p.kind !== 'noop' && p.reason.includes('overlap')) return { i, mode, t, reason: p.reason };
    }
    return null;
  });
  console.log(T('invalid case: ' + JSON.stringify(bad)));
  if (bad) {
    await page.evaluate((b) => { const G = window.__zl; G.sel = b.i; G.editMode = b.mode; document.getElementById(b.mode === 'insert' ? 'modeIns' : 'modeRep').click(); }, bad);
    const snapshot = await pcs();
    await page.locator(`.piece[data-type="${bad.t}"]`).hover().catch(() => {});
    await page.waitForTimeout(300);
    await page.locator(`.piece[data-type="${bad.t}"]`).evaluate((b) => b.classList.remove('dis'));
    await shot('4-invalid-ghost');
    await pal(bad.t);
    ok((await pcs()) === snapshot, T('invalid edit refused (track unchanged)'));
    ok(await page.evaluate(() => document.getElementById('toast').classList.contains('show') && document.getElementById('toast').textContent.includes('overlap')), T('clear toast: ' + await page.evaluate(() => document.getElementById('toast').textContent)));
    await shot('4b-invalid-toast');
    await page.click('#modeIns');
  } else ok(false, T('no invalid case found to test'));
  await page.waitForTimeout(1900);

  // 6. delete (Del key on desktop, button on touch)
  await page.evaluate((i) => { window.__zl.sel = i; }, idx + 1); await page.evaluate(() => document.getElementById('modeIns').click());
  const nBefore = (await pcs()).split(',').length;
  if (mobile) await page.click('#btnDelete'); else await page.keyboard.press('Delete');
  await page.waitForTimeout(200);
  ok((await pcs()).split(',').length === nBefore - 1, T('delete removes selected piece'));
  await page.click('#btnUndo'); ok((await pcs()).split(',').length === nBefore, T('undo of delete'));
  // start can't be deleted
  await page.evaluate(() => { window.__zl.sel = 0; document.getElementById('modeIns').click(); });
  ok(await page.evaluate(() => document.getElementById('btnDelete').disabled), T('Delete disabled for Start'));

  // 7. new blank + undo
  await page.click('#btnNew'); await page.waitForTimeout(250);
  ok((await pcs()) === 'start', T('New blank track = start only'));
  await shot('5-new-blank');
  await page.click('#btnUndo'); ok((await pcs()).split(',').length === nBefore, T('undo of New blank'));
  await page.click('#btnClear'); ok((await pcs()) === 'start', T('Clear'));
  await page.click('#btnUndo'); ok((await pcs()).split(',').length === nBefore, T('undo of Clear'));

  // 8. build/edit a track then race it: Sunny Loop edited (insert booster, replace, delete) and raced
  await page.selectOption('#levelSel', '0'); await page.waitForTimeout(400);
  ok(await page.evaluate(() => window.__zl.mode) === 'build', T('level change keeps build mode'));
  const e0 = await sp1(page, 2); await tap(e0.x, e0.y); await page.waitForTimeout(200);
  await pal('booster');                      // insert after piece 2
  await page.evaluate(() => { document.getElementById('modeRep').click(); });
  const e1 = await sp1(page, 1); await tap(e1.x, e1.y); await page.waitForTimeout(200);
  await pal('booster');                      // replace piece 1 with a booster
  await page.click('#modeIns');
  console.log(T('edited track: ' + await pcs()));
  await shot('6-edited');
  await page.click('#btnTest'); await page.waitForTimeout(300);
  if (mobile) await page.locator('#btnGas').dispatchEvent('pointerdown'); else await page.keyboard.down('ArrowUp');
  await page.waitForFunction(() => window.__zl.race.state === 'done', null, { timeout: 60000 }).catch(() => {});
  if (mobile) await page.locator('#btnGas').dispatchEvent('pointerup'); else await page.keyboard.up('ArrowUp');
  const race = await page.evaluate(() => ({ s: window.__zl.race.state, t: window.__zl.race.time, c: window.__zl.race.respawns }));
  ok(race.s === 'done', T('edited track raced to the finish ' + JSON.stringify(race)));
  await shot('7-race-finish');
  // back to build: tap empty ground deselects
  await page.click('#resBuild'); await page.waitForTimeout(400);
  await page.evaluate(() => { window.__zl.sel = 2; });
  await tap(w - 12, h * 0.35); await page.waitForTimeout(200);
  ok((await sel()) === null, T('tap empty ground deselects'));
  await shot('8-final-builder');
  await ctx.close();
}
async function sp1(page, i) { return page.evaluate((k) => window.__zl.screenOf(k), i); }
await run(1440, 900, 'desktop-1440x900', false);
await run(390, 844, 'mobile-390x844', true);
await browser.close();
console.log('ERRORS:', errors.length ? '\n' + errors.join('\n') : 'none');
console.log('FAILS:', fails.length ? fails.join('; ') : 'none');
