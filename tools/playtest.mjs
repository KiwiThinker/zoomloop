// Headless playtest: node tools/playtest.mjs  (needs a server on :8765 and playwright-core)
import { chromium } from '/workspace/zoomloop-testenv/node_modules/playwright-core/index.mjs';
const URL = 'http://localhost:8765/index.html';
const OUT = '/workspace/projects/zoomloop/previews/';
const errors = [];
const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
async function session(w, h, tag, mobile) {
  const ctx = await browser.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: 1, hasTouch: mobile, isMobile: mobile });
  const page = await ctx.newPage();
  page.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warning') errors.push(`[${tag}] ${m.type()}: ${m.text()}`); });
  page.on('pageerror', (e) => errors.push(`[${tag}] pageerror: ${e.message}`));
  await page.goto(URL); await page.waitForFunction(() => window.__zl && !document.getElementById('loading'), null, { timeout: 30000 });
  await page.evaluate(() => localStorage.clear());
  await page.waitForTimeout(800);
  await page.screenshot({ path: `${OUT}${tag}-1-race-ready.png` });
  // race level 1 holding gas
  const gas = mobile ? '#btnGas' : null;
  if (mobile) { await page.locator('#btnGas').dispatchEvent('pointerdown'); } else await page.keyboard.down('ArrowUp');
  await page.waitForTimeout(1900);
  await page.screenshot({ path: `${OUT}${tag}-2-racing.png` });
  await page.waitForFunction(() => window.__zl.race.state === 'done', null, { timeout: 40000 }).catch(() => errors.push(`[${tag}] race 1 did not finish`));
  if (mobile) await page.locator('#btnGas').dispatchEvent('pointerup'); else await page.keyboard.up('ArrowUp');
  const r1 = await page.evaluate(() => ({ t: window.__zl.race.time, loops: window.__zl.race.loops, score: window.__zl.score, crashes: window.__zl.race.respawns }));
  console.log(tag, 'race1', JSON.stringify(r1));
  await page.waitForTimeout(400);
  await page.screenshot({ path: `${OUT}${tag}-3-finish.png` });
  // builder: clear and build a custom track
  await page.click('#resBuild');
  await page.waitForTimeout(300);
  await page.click('#btnClear');
  const seq = ['booster', 'straight', 'loop', 'curveR', 'rampUp', 'booster', 'jump', 'straight', 'curveR', 'rampDown', 'curveR', 'curveR', 'curveL', 'finish'];
  for (const [k, t] of seq.entries()) {
    await page.click(`.piece[data-type="${t}"]`);
    if (k === 7) { await page.locator('.piece[data-type="curveR"]').hover().catch(() => {}); await page.waitForTimeout(400); await page.screenshot({ path: `${OUT}${tag}-4a-builder-ghost.png` }); }
  }
  await page.locator('.piece[data-type="straight"]').hover().catch(() => {});
  await page.waitForTimeout(600);
  const pcs = await page.evaluate(() => window.__zl.S.types.join(','));
  console.log(tag, 'built', pcs);
  await page.click('#btnUndo'); await page.click('.piece[data-type="finish"]');
  await page.waitForTimeout(400);
  await page.screenshot({ path: `${OUT}${tag}-4-builder.png` });
  await page.click('#btnTest');
  if (mobile) await page.locator('#btnGas').dispatchEvent('pointerdown'); else await page.keyboard.down('ArrowUp');
  await page.waitForTimeout(2600);
  await page.screenshot({ path: `${OUT}${tag}-5-custom-race.png` });
  await page.waitForFunction(() => window.__zl.race.state === 'done', null, { timeout: 40000 }).catch(() => errors.push(`[${tag}] custom race did not finish`));
  if (mobile) await page.locator('#btnGas').dispatchEvent('pointerup'); else await page.keyboard.up('ArrowUp');
  console.log(tag, 'custom', await page.evaluate(() => JSON.stringify(window.__zl.race)));
  // loop failure check: tap gas briefly on level 1 -> too slow for loop
  // space level
  await page.selectOption('#levelSel', '3');
  await page.waitForTimeout(800);
  // aim 26 power 8.4 is a winner: from 32/9.0 -> angle -6 (2 presses), power -0.6? adjust via evaluate for determinism
  await page.evaluate(() => { const sp = window.__zlSpace; });
  await page.screenshot({ path: `${OUT}${tag}-6-space-aim.png` });
  if (mobile) { for (let k = 0; k < 2; k++) await page.locator('#spaceCtl .sm[data-a="-3"]').dispatchEvent('pointerdown'); }
  else { await page.keyboard.press('ArrowRight'); await page.keyboard.press('ArrowRight'); }
  await page.evaluate(() => { window.__zlSpace.power = 8.4; window.__zlSpace.adjust(0, 0); });
  if (mobile) await page.locator('#btnLaunch').dispatchEvent('pointerdown'); else await page.keyboard.press('Space');
  await page.waitForTimeout(1500);
  await page.screenshot({ path: `${OUT}${tag}-7-space-flight.png` });
  await page.waitForFunction(() => ['won', 'lost'].includes(window.__zlSpace.state), null, { timeout: 20000 }).catch(() => {});
  console.log(tag, 'space', await page.evaluate(() => `${window.__zlSpace.state} aim=${window.__zlSpace.aim} pow=${window.__zlSpace.power} t=${window.__zlSpace.t.toFixed(2)}`));
  await page.waitForTimeout(900);
  await page.screenshot({ path: `${OUT}${tag}-8-space-result.png` });
  await ctx.close();
}
await session(1440, 900, 'desktop-1440x900', false);
await session(390, 844, 'mobile-390x844', true);
await browser.close();
console.log('ERRORS:', errors.length ? '\n' + errors.join('\n') : 'none');
