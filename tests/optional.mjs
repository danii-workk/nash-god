// Проверка необязательных слотов альбома: кладём временные листы 5_hugs_sheet.png
// и 6_treats_sheet.png в assets/album/ и убеждаемся, что слоты оживают без правок кода.
// Запуск: node tests/optional.mjs (Vite уже запущен; main-прогон арта завершён)
import { webkit, devices } from 'playwright';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BASE = process.env.BASE_URL || 'http://127.0.0.1:5173/';
const OUT = path.join(ROOT, 'tests', 'output');
fs.mkdirSync(OUT, { recursive: true });
const albumDir = path.join(ROOT, 'assets', 'album');
const dst5 = path.join(albumDir, '5_hugs_sheet.png');
const dst6 = path.join(albumDir, '6_treats_sheet.png');
const slotsPath = path.join(albumDir, 'slots.json');
const src5 = path.join(ROOT, 'art_src', 'album', '2_walk_sheet.png');
const src6 = path.join(ROOT, 'art_src', 'album', '3_flowers_sheet.png');

const backups = [];
for (const dst of [dst5, dst6]) {
  if (fs.existsSync(dst)) {
    backups.push([dst, fs.readFileSync(dst)]);
    fs.unlinkSync(dst);
  }
}
fs.copyFileSync(src5, dst5);
fs.copyFileSync(src6, dst6);
const slotsBackup = fs.existsSync(slotsPath) ? fs.readFileSync(slotsPath) : null;
fs.writeFileSync(slotsPath, JSON.stringify({ 5: true, 6: true }, null, 2) + '\n');
console.log('Временные листы 5_hugs/6_treats положены в assets/album/');

const browser = await webkit.launch({ headless: true });
const context = await browser.newContext({
  viewport: { width: 932, height: 430 }, screen: { width: 932, height: 430 },
  deviceScaleFactor: 2, isMobile: true, hasTouch: true, locale: 'ru-RU',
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
const box = await Promise.resolve(null);
async function tap(ix, iy) {
  const b = await page.locator('canvas').boundingBox();
  await page.touchscreen.tap(b.x + (ix / 466) * b.width, b.y + (iy / 215) * b.height);
}
const waitScene = (k, timeout = 12000) => page.waitForFunction((key) => window.__nashGod?.activeScenes().includes(key), k, { timeout });
const albumState = () => page.evaluate(() => {
  const a = window.__nashGod.getScene('Album');
  return {
    hasFrames: a.hasFrames, frame: a.frame, frames: a.frameLog?.length ?? 0,
    caption: a.captionText?.text ?? '', frameLog: a.frameLog ?? [],
    textures: [0, 1, 2, 3].map((i) => window.__nashGod.game.textures.exists(`album${a.zoneIndex + 1}_${i}`)),
  };
});

try {
  await page.goto(BASE, { waitUntil: 'load' });
  await page.waitForFunction(() => !!window.__nashGod, null, { timeout: 30000 });
  await waitScene('Title');
  await sleep(700);
  const opt = await page.evaluate(() => ({ optional: window.__nashGod.optional, activeScenes: window.__nashGod.activeScenes() }));
  console.log('  boot optional:', JSON.stringify(opt));
  ok(opt.optional[5] === true && opt.optional[6] === true, 'Boot увидел оба необязательных листа');
  await tap(239, 132);
  await waitScene('Game', 10000);
  await sleep(1100);

  // Сцена 5 «Объятия» (зона 5 «Крыши»).
  await page.evaluate(() => {
    const s = window.__nashGod.getScene('Game');
    s.debugFinishEnemies(4);
  });
  await sleep(520);
  await page.evaluate(() => {
    const s = window.__nashGod.getScene('Game');
    const lamp = s.memoryLamps[4];
    s.debugTeleport(lamp.data.x - 6, 176);
  });
  await waitScene('Album');
  await page.waitForFunction(() => window.__nashGod.getScene('Album')?.canAdvance === true, null, { timeout: 11000 });
  const a5 = await albumState();
  console.log('  slot 5:', JSON.stringify({ hasFrames: a5.hasFrames, frames: a5.frames, caption: a5.caption, textures: a5.textures, intervals: a5.frameLog.slice(1).map((f, i) => Math.round(f.at - a5.frameLog[i].at)) }));
  ok(a5.hasFrames === true, 'слот 5 ожил: hasFrames=true');
  ok(a5.frames === 4 && a5.textures.every(Boolean), 'слот 5: 4 кадра из листа созданы');
  ok(a5.caption === 'Объятия', 'слот 5: подпись «Объятия»');
  const gaps5 = a5.frameLog.slice(1).map((f, i) => f.at - a5.frameLog[i].at);
  ok(gaps5.every((g) => g >= 550 && g <= 900), 'слот 5: кадры меняются с интервалом ~700 мс');
  await page.screenshot({ path: path.join(OUT, 'optional-5-hugs.png') });
  await tap(300, 120);
  await page.waitForFunction(() => !window.__nashGod.activeScenes().includes('Album') && window.__nashGod.activeScenes().includes('Game'), null, { timeout: 5000 });
  await sleep(450);

  // Сцена 6 «Вкусности» (зона 6 «Площадь»).
  await page.evaluate(() => {
    const s = window.__nashGod.getScene('Game');
    s.debugFinishEnemies(5);
  });
  await sleep(520);
  await page.evaluate(() => {
    const s = window.__nashGod.getScene('Game');
    const lamp = s.memoryLamps[5];
    s.debugTeleport(lamp.data.x - 6, 176);
  });
  await waitScene('Album');
  await page.waitForFunction(() => window.__nashGod.getScene('Album')?.canAdvance === true, null, { timeout: 11000 });
  const a6 = await albumState();
  console.log('  slot 6:', JSON.stringify({ hasFrames: a6.hasFrames, frames: a6.frames, caption: a6.caption, textures: a6.textures }));
  ok(a6.hasFrames === true, 'слот 6 ожил: hasFrames=true');
  ok(a6.frames === 4 && a6.textures.every(Boolean), 'слот 6: 4 кадра из листа созданы');
  ok(a6.caption === 'Вкусности', 'слот 6: подпись «Вкусности»');
  await page.screenshot({ path: path.join(OUT, 'optional-6-treats.png') });
  await tap(300, 120);
  await sleep(600);
  console.log(`\n=== Слоты 5/6: ${passed.length} проверок пройдено ===`);
} catch (err) {
  console.error('\n✖ ТЕСТ УПАЛ:', err.stack || err);
  process.exitCode = 1;
  try { await page.screenshot({ path: path.join(OUT, 'optional-FAILED.png') }); } catch { /* ignore */ }
} finally {
  await browser.close();
  for (const dst of [dst5, dst6]) {
    if (fs.existsSync(dst)) fs.unlinkSync(dst);
  }
  for (const [dst, data] of backups) fs.writeFileSync(dst, data);
  if (slotsBackup) fs.writeFileSync(slotsPath, slotsBackup);
  else fs.writeFileSync(slotsPath, JSON.stringify({ 5: false, 6: false }, null, 2) + '\n');
  console.log('Временные листы удалены, assets/album/ восстановлен.');
  console.log('console errors:', errors);
  console.log('page errors:', pageErrors);
  if (errors.length || pageErrors.length) process.exitCode = 1;
}
