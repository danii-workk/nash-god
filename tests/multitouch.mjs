// Проверка настоящего мультитача (два одновременных касания) в Chromium через CDP.
// Запуск: node tests/multitouch.mjs  (требуется установленный Chrome; Vite уже запущен)
import { chromium, devices } from 'playwright';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const BASE = process.env.BASE_URL || 'http://127.0.0.1:5173/';
const browser = await chromium.launch({ channel: 'chrome', headless: true });
const context = await browser.newContext({
  viewport: { width: 932, height: 430 },
  screen: { width: 932, height: 430 },
  deviceScaleFactor: 2,
  isMobile: true,
  hasTouch: true,
  locale: 'ru-RU',
  userAgent: devices['iPhone 15 Pro Max'].userAgent,
});
const page = await context.newPage();
const errors = [];
const pageErrors = [];
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
page.on('pageerror', (e) => pageErrors.push(String(e)));
const passed = [];
const ok = (cond, msg) => { if (!cond) throw new Error('FAIL: ' + msg); passed.push(msg); console.log('  ✓ ' + msg); };
const sleep = (ms) => page.waitForTimeout(ms);

let b;
const toPage = (ix, iy) => [b.x + (ix / 466) * b.width, b.y + (iy / 215) * b.height];
const tap = async (ix, iy) => { const [x, y] = toPage(ix, iy); await page.touchscreen.tap(x, y); };
const state = () => page.evaluate(() => {
  const s = window.__nashGod.getScene('Game');
  return {
    x: s.player.x, feet: s.player.y + 22, vx: s.player.body.velocity.x, vy: s.player.body.velocity.y,
    onGround: !!(s.player.body.blocked.down || s.player.body.touching.down),
    press: { ...s._pressState }, season: s.season, phase: s.phase,
  };
});

try {
  await page.goto(BASE, { waitUntil: 'load' });
  await page.waitForFunction(() => window.__nashGod && window.__nashGod.activeScenes().includes('Title'), null, { timeout: 30000 });
  b = await page.locator('canvas').boundingBox();
  await sleep(600);
  await tap(239, 132);
  await page.waitForFunction(() => window.__nashGod.activeScenes().includes('Game'), null, { timeout: 10000 });
  await sleep(1300);
  const audio = await page.evaluate(() => window.__nashGod.audio.getState());
  console.log('  audio:', JSON.stringify(audio));
  ok(audio.unlocked === true, 'Chromium: AudioContext разблокирован первым касанием');
  ok(audio.mood === 'explore', 'Chromium: музыка explore запущена');

  // Врагов замораживаем; встаём на ровный участок.
  await page.evaluate(() => {
    const s = window.__nashGod.getScene('Game');
    for (const e of s.enemies) {
      e.nextLungeAt = 1e15;
      e.nextDiveAt = 1e15;
      if (e.type === 'icicle') e.nextJumpAt = 1e15;
      if (e.sprite.body) { e.speed = 0; e.dir = 0; e.sprite.body.setVelocityX(0); }
    }
    s.debugTeleport(300, 176);
  });
  await sleep(260);
  const start = await state();
  console.log('  start:', JSON.stringify(start));

  const cdp = await context.newCDPSession(page);
  const [rx, ry] = toPage(82, 184);
  const [jx, jy] = toPage(432, 181);
  // Два пальца одновременно: правый бег + прыжок.
  await cdp.send('Input.dispatchTouchEvent', {
    type: 'touchStart',
    touchPoints: [
      { x: rx, y: ry, id: 1, radiusX: 8, radiusY: 8, force: 1 },
      { x: jx, y: jy, id: 2, radiusX: 8, radiusY: 8, force: 1 },
    ],
  });
  await sleep(150);
  const mid = await state();
  console.log('  mid:', JSON.stringify(mid));
  ok(mid.press.right === true && mid.press.jump === true, 'оба касания распознаны одновременно (right + jump)');
  await sleep(280);
  const air = await state();
  console.log('  air:', JSON.stringify(air));
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await sleep(900);
  const landed = await state();
  console.log('  landed:', JSON.stringify(landed));
  ok(air.x > start.x + 18, 'героиня бежит вправо, пока палец держит кнопку');
  ok(air.feet < 166, 'героиня прыгнула, пока палец держит прыжок');
  ok(air.onGround === false, 'в момент удержания двух кнопок героиня в воздухе');
  ok(landed.onGround === true, 'после отпускания героиня приземлилась');
  ok(landed.x > start.x + 30, 'инерция сохранилась после отпускания');

  // Касание кнопки сезона (обычный тап).
  await tap(384, 186);
  await sleep(280);
  ok((await state()).season === 'spring', 'касание кнопки сезона переключает на весну');
  await tap(384, 186);
  await sleep(280);
  ok((await state()).season === 'winter', 'повторное касание возвращает зиму');

  // Касание паузы и возврат.
  await tap(441, 20);
  await page.waitForFunction(() => window.__nashGod.activeScenes().includes('Pause'), null, { timeout: 3000 });
  ok(true, 'касание кнопки паузы открывает паузу');
  await sleep(250);
  await tap(233, 82);
  await page.waitForFunction(() => !window.__nashGod.activeScenes().includes('Pause') && window.__nashGod.activeScenes().includes('Game'), null, { timeout: 4000 });
  ok(true, 'касание «Продолжить» возвращает в игру');

  console.log(`\n=== Мультитач: ${passed.length} проверок пройдено ===`);
} catch (err) {
  console.error('\n✖ ТЕСТ УПАЛ:', err.stack || err);
  process.exitCode = 1;
  try { await page.screenshot({ path: path.join(process.cwd(), 'tests', 'output', 'multitouch-FAILED.png') }); } catch { /* ignore */ }
} finally {
  const realErrors = errors.filter((t) => !/hugs_sheet|treats_sheet/.test(t));
  console.log('console errors:', realErrors);
  console.log('page errors:', pageErrors);
  if (realErrors.length || pageErrors.length) process.exitCode = 1;
  await browser.close();
}
