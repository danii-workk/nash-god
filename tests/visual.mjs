// Красивые скриншоты всех зон для визуальной проверки и docs/screenshots.
// Запуск: node tests/visual.mjs (Vite уже запущен)
import { webkit, devices } from 'playwright';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BASE = process.env.BASE_URL || 'http://127.0.0.1:5173/';
const SHOTS = process.env.SHOTS_DIR ? path.resolve(ROOT, process.env.SHOTS_DIR) : path.join(ROOT, 'docs', 'screenshots');
fs.mkdirSync(SHOTS, { recursive: true });

const browser = await webkit.launch({ headless: true });
const context = await browser.newContext({
  viewport: { width: 932, height: 430 }, screen: { width: 932, height: 430 },
  deviceScaleFactor: 2, isMobile: true, hasTouch: true, locale: 'ru-RU',
  userAgent: devices['iPhone 15 Pro Max'].userAgent,
});
const page = await context.newPage();
const errors = [];
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
page.on('pageerror', (e) => errors.push('PAGEERROR ' + String(e)));
const sleep = (ms) => page.waitForTimeout(ms);
async function tap(ix, iy) {
  const b = await page.locator('canvas').boundingBox();
  await page.touchscreen.tap(b.x + (ix / 466) * b.width, b.y + (iy / 215) * b.height);
}
const shot = async (name) => {
  const p = path.join(SHOTS, name + '.png');
  await page.screenshot({ path: p });
  console.log('  📸', path.relative(ROOT, p));
};

const spots = [
  { zone: 0, x: 300, name: '02b-zone1-yard' },
  { zone: 1, x: 1260, name: '03-zone2-park' },
  { zone: 2, x: 2045, name: '04-zone3-embankment' },
  { zone: 3, x: 2935, name: '05-zone4-arches' },
  { zone: 4, x: 3815, name: '06-zone5-roofs' },
  { zone: 5, x: 5275, name: '07-zone6-square' },
];

try {
  await page.goto(BASE, { waitUntil: 'load' });
  await page.waitForFunction(() => !!window.__nashGod, null, { timeout: 30000 });
  await page.waitForFunction(() => window.__nashGod.activeScenes().includes('Title'), null, { timeout: 15000 });
  await sleep(900);
  await shot('01-title');
  await tap(239, 132);
  await page.waitForFunction(() => window.__nashGod.activeScenes().includes('Game'), null, { timeout: 10000 });
  await sleep(1000);

  // Бессмертие и отсутствие случайного урона на скриншотах; враги пусть живут.
  await page.evaluate(() => {
    const s = window.__nashGod.getScene('Game');
    s.invincibleUntil = 1e15;
    s.controlsLocked = true;
    window.__nashGod.state.hearts = 5;
    s.updateHud();
  });

  for (const spot of spots) {
    // Для зоны 4 (индекс 3) в начале стоит зима — как и должно быть до встречи с колючкой.
    await page.evaluate(({ x }) => {
      const s = window.__nashGod.getScene('Game');
      s.debugTeleport(x, 176);
      s.invincibleUntil = 1e15;
      s.clearTransientUi();
      s.updateHud();
    }, { x: spot.x });
    await sleep(550);
    await shot(spot.name);
  }

  // Весенний вариант: зона «Парк» или «Арки».
  await page.evaluate(() => {
    const s = window.__nashGod.getScene('Game');
    s.debugTeleport(2935, 176);
    s.clearTransientUi();
    s.toggleSeason();
    s.clearTransientUi();
    s.invincibleUntil = 1e15;
    s.updateHud();
  });
  await sleep(700);
  await shot('08-spring-arches');
  console.log('Готово. console errors:', errors.filter((t) => !/hugs_sheet|treats_sheet/.test(t)));
} catch (e) {
  console.error('VISUAL FAILED:', e);
  process.exitCode = 1;
} finally {
  await browser.close();
}
