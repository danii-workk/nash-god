// E2E-прохождение «Наш год» в мобильном окружении.
//
// По умолчанию — WebKit, iPhone 15 Pro Max (landscape 932×430, touch, DPR 2):
// максимально близко к Safari на iPhone. Для Chromium:
//   BROWSER=chromium node tests/e2e.mjs
//
// Скриншоты этапов сохраняются в docs/screenshots (для WebKit) или tests/output (для Chromium).
import { webkit, chromium, devices } from 'playwright';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BASE = process.env.BASE_URL || 'http://127.0.0.1:5173/';
const BROWSER = process.env.BROWSER || 'webkit';
const SHOTS = process.env.SHOTS_DIR
  ? path.resolve(ROOT, process.env.SHOTS_DIR)
  : BROWSER === 'webkit'
    ? path.join(ROOT, 'docs', 'screenshots')
    : path.join(ROOT, 'tests', 'output', BROWSER);
fs.mkdirSync(SHOTS, { recursive: true });

const log = (...a) => console.log(...a);
const passed = [];
function ok(cond, msg) {
  if (!cond) throw new Error(`FAIL: ${msg}`);
  passed.push(msg);
  log(`  ✓ ${msg}`);
}
async function step(name, fn) {
  log(`\n▶ ${name}`);
  const t = Date.now();
  const result = await fn();
  log(`  (${((Date.now() - t) / 1000).toFixed(1)}s)`);
  return result;
}

const device = devices['iPhone 15 Pro Max'];
const browser = BROWSER === 'webkit'
  ? await webkit.launch({ headless: true })
  : await chromium.launch({ channel: 'chrome', headless: true });
const context = await browser.newContext({
  viewport: { width: 932, height: 430 },
  screen: { width: 932, height: 430 },
  deviceScaleFactor: 2,
  isMobile: true,
  hasTouch: true,
  locale: 'ru-RU',
  colorScheme: 'dark',
  userAgent: device.userAgent,
});
const page = await context.newPage();

const consoleErrors = [];
const pageErrors = [];
const badResponses = [];
const failedRequests = [];
page.on('console', (m) => {
  if (m.type() === 'error') consoleErrors.push(m.text());
});
page.on('pageerror', (e) => pageErrors.push(String(e.stack || e)));
page.on('response', (r) => {
  if (r.status() >= 400) badResponses.push(`${r.status()} ${r.url()}`);
});
page.on('requestfailed', (r) => failedRequests.push(`${r.method()} ${r.url()} ${r.failure()?.errorText}`));

const shot = async (name) => {
  const file = path.join(SHOTS, name.endsWith('.png') ? name : `${name}.png`);
  await page.screenshot({ path: file });
  log(`  📸 ${path.relative(ROOT, file)}`);
};

async function waitScene(key, timeout = 15000) {
  await page.waitForFunction(
    (k) => window.__nashGod?.activeScenes().includes(k),
    key,
    { timeout },
  );
}
async function waitNoScene(key, timeout = 8000) {
  await page.waitForFunction(
    (k) => !window.__nashGod?.activeScenes().includes(k),
    key,
    { timeout },
  );
}
async function box() {
  const b = await page.locator('canvas').boundingBox();
  assert.ok(b, 'canvas must be visible');
  return b;
}
async function point(ix, iy) {
  const b = await box();
  return [b.x + (ix / 466) * b.width, b.y + (iy / 215) * b.height];
}
async function tap(ix, iy) {
  const [x, y] = await point(ix, iy);
  await page.touchscreen.tap(x, y);
}
async function key(k, ms = 70) {
  await page.keyboard.down(k);
  await page.waitForTimeout(ms);
  await page.keyboard.up(k);
}
async function playerState() {
  return await page.evaluate(() => {
    const g = window.__nashGod;
    const s = g.getScene('Game');
    if (!s || !s.player?.body) return null;
    return {
      x: s.player.x,
      y: s.player.y,
      feet: s.player.y + 22,
      vx: s.player.body.velocity.x,
      vy: s.player.body.velocity.y,
      onGround: !!(s.player.body.blocked.down || s.player.body.touching.down),
      hearts: g.state.hearts,
      combo: s.combo,
      season: s.season,
      checkpoint: s.checkpoint,
    };
  });
}
async function albumState() {
  return await page.evaluate(() => {
    const a = window.__nashGod.getScene('Album');
    return {
      zoneIndex: a.zoneIndex,
      hasFrames: a.hasFrames,
      phase: a.phase,
      canAdvance: a.canAdvance,
      frame: a.frame,
      frameLog: a.frameLog,
      caption: a.captionText?.text ?? '',
      sway: a.meta?.sway,
      confetti: a.confetti?.length ?? 0,
      cardAngle: a.card?.angle ?? null,
      cardX: a.card?.x ?? null,
    };
  });
}

const results = { passed: 0, errors: [], screenshots: SHOTS };

try {
  await step('Boot → Title (WebKit iPhone 15 Pro Max landscape)', async () => {
    await page.goto(BASE, { waitUntil: 'load' });
    await page.waitForFunction(() => !!window.__nashGod, null, { timeout: 30000 });
    await waitScene('Title');
    await page.waitForTimeout(900);
    const info = await page.evaluate(() => {
      const g = window.__nashGod;
      const t = g.getScene('Title');
      return {
        optional: g.optional,
        audio: g.audio.getState(),
        titleTexts: t.children.list.filter((c) => c.type === 'Text').map((c) => c.text),
        fontsReady: document.fonts ? document.fonts.check('8px "Press Start 2P"') : null,
        canvas: (() => { const b = document.querySelector('canvas').getBoundingClientRect(); return { w: b.width, h: b.height }; })(),
      };
    });
    log('  info:', JSON.stringify(info));
    ok(info.canvas.w === 932 && info.canvas.h === 430, 'canvas 932×430 (466×215 × 2, FIT)');
    ok(info.titleTexts.includes('НАШ ГОД'), 'title shows «НАШ ГОД»');
    ok(info.fontsReady === true, 'Press Start 2P (кириллица) загружен');
    ok(info.audio.unlocked === false, 'до первого тапа звук ещё не разблокирован');
    ok(info.optional[5] === true && info.optional[6] === true, 'сцены 5/6 подключены (фото «Объятия» и «Вкусности»)');
    await shot('01-title');
  });

  await step('Первый тап: звук после жеста, старт игры', async () => {
    await tap(239, 132);
    await waitScene('Game');
    await page.waitForTimeout(1300);
    await page.waitForFunction(() => window.__nashGod?.audio?.getState()?.unlocked === true, null, { timeout: 4000 }).catch(() => {});
    const info = await page.evaluate(() => ({
      audio: window.__nashGod.audio.getState(),
      state: JSON.parse(JSON.stringify(window.__nashGod.state)),
      active: window.__nashGod.activeScenes(),
      zone: window.__nashGod.getScene('Game').currentZone,
      hud: window.__nashGod.getScene('Game').memoryText.text,
    }));
    log('  info:', JSON.stringify(info));
    ok(info.active.includes('Game') && !info.active.includes('Title'), 'Game активен, Title закрыт');
    ok(info.state.hearts === 5, 'старт: 5 сердечек');
    ok(info.state.season === 'winter', 'старт: зима');
    ok(info.state.memories.every((v) => v === false), 'альбом пуст');
    ok(info.audio.mood === 'explore', 'музыка переключилась на explore');
    if (!info.audio.unlocked) log('  ⚠ WebKit headless: AudioContext не перешёл в running; проверим отдельно в Chromium');
    await shot('02-zone1-start');

    // Замораживаем врагов для детерминированных проверок механики.
    await page.evaluate(() => {
      const s = window.__nashGod.getScene('Game');
      for (const e of s.enemies) {
        e.nextLungeAt = 1e15;
        e.nextDiveAt = 1e15;
        if (e.type === 'icicle') e.nextJumpAt = 1e15;
        if (e.type === 'grinch') { e.amp = 0; e.minX = e.baseX; e.maxX = e.baseX; }
        if (e.sprite.body) { e.speed = 0; e.dir = 0; e.sprite.body.setVelocityX(0); }
      }
    });
  });

  await step('Клавиатура: бег + прыжок одновременно, инерция', async () => {
    // Бежим влево по свободному участку, чтобы не задеть замороженного снежка справа.
    // Свободный участок слева от старта: без врагов и без провала.
    await page.evaluate(() => window.__nashGod.getScene('Game').debugTeleport(118, 176));
    await page.waitForTimeout(180);
    const start = await playerState();
    await page.keyboard.down('ArrowLeft');
    await page.waitForTimeout(300);
    const run = await playerState();
    ok(run.x < start.x - 20, 'героиня разгоняется влево');
    ok(run.onGround === true, 'бежит по земле');
    await page.keyboard.down('Space');
    await page.waitForTimeout(200);
    const air = await playerState();
    await page.keyboard.up('Space');
    await page.keyboard.up('ArrowLeft');
    log(`  run/air: x ${run.x.toFixed(1)} → ${air.x.toFixed(1)}, vx=${air.vx.toFixed(0)}, feet=${air.feet.toFixed(1)}`);
    ok(air.feet < 160, 'в прыжке героиня выше земли');
    ok(air.x < run.x - 3 || air.vx < -100, 'бег и прыжок работают одновременно');
    await page.waitForTimeout(700);
    const landed = await playerState();
    ok(landed.onGround === true, 'после прыжка героиня приземлилась');
  });

  await step('Прыжок: переменная высота (тап vs удержание)', async () => {
    async function measureJump(holdMs) {
      await page.evaluate(() => window.__nashGod.getScene('Game').debugTeleport(300, 176));
      await page.waitForTimeout(220);
      const base = (await playerState()).feet;
      let minFeet = base;
      const t0 = Date.now();
      let released = false;
      await page.keyboard.down('Space');
      while (Date.now() - t0 < 900) {
        if (!released && Date.now() - t0 >= holdMs) {
          await page.keyboard.up('Space');
          released = true;
        }
        const p = await playerState();
        minFeet = Math.min(minFeet, p.feet);
        await page.waitForTimeout(18);
      }
      if (!released) await page.keyboard.up('Space');
      await page.waitForTimeout(520);
      return base - minFeet;
    }
    const shortH = await measureJump(35);
    const longH = await measureJump(360);
    log(`  высота: короткий ${shortH.toFixed(1)} px, длинный ${longH.toFixed(1)} px`);
    ok(shortH > 4, 'короткий тап даёт небольшой прыжок');
    ok(longH > shortH + 12, 'удержание даёт заметно более высокий прыжок');
    ok(longH > 40 && longH < 75, 'полный прыжок в разумных пределах (~56 px)');
  });

  await step('Coyote time: прыжок после схода с края', async () => {
    await page.evaluate(() => window.__nashGod.getScene('Game').debugTeleport(228, 176));
    await page.waitForTimeout(220);
    await page.keyboard.down('ArrowRight');
    await page.waitForFunction(() => window.__nashGod.getScene('Game').player.x > 252, null, { timeout: 1500, polling: 8 });
    await page.keyboard.down('Space');
    await page.waitForTimeout(65);
    const p = await playerState();
    await page.keyboard.up('Space');
    await page.keyboard.up('ArrowRight');
    log(`  после схода с края: x=${p.x.toFixed(1)}, vy=${p.vy.toFixed(1)}, feet=${p.feet.toFixed(1)}`);
    ok(p.vy < -40 || p.feet < 172, 'прыжок сработал в coyote-окне после схода с края');
    await page.waitForTimeout(900);
  });

  await step('Jump buffer: нажатие перед приземлением', async () => {
    await page.evaluate(() => {
      const s = window.__nashGod.getScene('Game');
      s.debugTeleport(320, 162);
      s.player.body.setVelocityY(240);
    });
    await page.waitForTimeout(28);
    await page.keyboard.down('Space');
    await page.waitForTimeout(120);
    const p = await playerState();
    await page.keyboard.up('Space');
    log(`  после буферного прыжка: feet=${p.feet.toFixed(1)}, vy=${p.vy.toFixed(1)}`);
    ok(p.feet < 155 || p.vy < -40, 'буфер прыжка сработал при приземлении');
    await page.waitForTimeout(900);
  });

  await step('AI врагов: шире патруль, рывок снежка и наскок гринча', async () => {
    const walker = await page.evaluate(() => {
      const s = window.__nashGod.getScene('Game');
      s.invincibleUntil = 1e15;
      const e = s.enemies.find((e) => e.zone === 0 && e.type === 'snowball' && !e.dead);
      const before = e.sprite.x;
      e.minX = 50; e.maxX = 220; // широкий патруль
      e.speed = 27; e.nextLungeAt = -1; e.lungeUntil = 0; e.cooldownUntil = 0;
      e.sprite.body.setVelocity(0, 0);
      s.debugTeleport(before + 62, 176);
      return { before, minX: e.minX, maxX: e.maxX, idx: s.enemies.indexOf(e) };
    });
    await page.waitForFunction(() => {
      const s = window.__nashGod.getScene('Game');
      const e = s.enemies.find((e) => e.zone === 0 && e.type === 'snowball' && !e.dead);
      return e && e.lungeUntil > 0;
    }, null, { timeout: 1800 });
    await page.waitForTimeout(220);
    const afterLunge = await page.evaluate(() => {
      const s = window.__nashGod.getScene('Game');
      const e = s.enemies.find((e) => e.zone === 0 && e.type === 'snowball' && !e.dead);
      return { x: e.sprite.x, lungeDir: e.lungeDir, x2: s.player.x };
    });
    log('  walker lunge:', JSON.stringify({ before: walker.before, after: afterLunge, range: walker.maxX - walker.minX }));
    ok(walker.maxX - walker.minX >= 120, 'патруль снежка стал шире (туда-сюда по площадке)');
    ok(afterLunge.x > walker.before + 4, 'снежок сделал рывок в сторону героини');

    // Гринч: короткий наскок к игроку и возврат в небо.
    const fly = await page.evaluate(() => {
      const s = window.__nashGod.getScene('Game');
      const e = s.enemies.find((e) => e.type === 'grinch' && !e.dead);
      e.minX = e.baseX - 55; e.maxX = e.baseX + 55; e.amp = 8; e.nextDiveAt = -1; e.diveUntil = 0; e.cooldownUntil = 0;
      const p = s.player;
      s.debugTeleport(e.baseX - 38, 160);
      s.invincibleUntil = 1e15;
      return { baseX: e.baseX, baseY: e.baseY, groundY: e.groundY, px: p.x };
    });
    await page.waitForFunction(() => {
      const s = window.__nashGod.getScene('Game');
      const e = s.enemies.find((e) => e.type === 'grinch' && !e.dead);
      return e && e.diveUntil > 0;
    }, null, { timeout: 2000 });
    await page.waitForTimeout(260);
    const afterDive = await page.evaluate(() => {
      const s = window.__nashGod.getScene('Game');
      const e = s.enemies.find((e) => e.type === 'grinch' && !e.dead);
      return { x: e.sprite.x, y: e.sprite.y, diveUntil: e.diveUntil, px: s.player.x };
    });
    log('  grinch dive:', JSON.stringify({ start: fly, after: afterDive }));
    ok(Math.abs(afterDive.x - fly.px) < Math.abs(fly.baseX - fly.px), 'гринч подлетел ближе к героине');
    ok(afterDive.y > fly.baseY + 2, 'гринч нырнул ниже в попытке наскока');

    // Возвращаем врагов в замороженное состояние для точных проверок механики.
    await page.evaluate(() => {
      const s = window.__nashGod.getScene('Game');
      s.invincibleUntil = 0;
      for (const e of s.enemies) {
        e.nextLungeAt = 1e15; e.nextDiveAt = 1e15; e.lungeUntil = 0; e.diveUntil = 0;
        if (e.type === 'grinch') { e.amp = 0; e.minX = e.baseX; e.maxX = e.baseX; }
        if (e.type === 'icicle') e.nextJumpAt = 1e15;
        if (e.sprite.body) { e.speed = 0; e.dir = 0; e.sprite.body.setVelocity(0, 0); }
      }
      s.debugTeleport(300, 176);
    });
    await page.waitForTimeout(250);
  });

  await step('Урон сбоку: отбрасывание, −1 сердце, неуязвимость 1 с', async () => {
    const before = await page.evaluate(() => {
      const s = window.__nashGod.getScene('Game');
      const e = s.enemies.find((e) => e.zone === 0 && e.type === 'snowball' && !e.dead);
      s.debugTeleport(e.sprite.x - 27, 176);
      return { id: s.enemies.indexOf(e), x: e.sprite.x };
    });
    await page.waitForTimeout(220);
    const startHearts = (await playerState()).hearts;
    await page.keyboard.down('ArrowRight');
    await page.waitForFunction(() => window.__nashGod.state.hearts < 5, null, { timeout: 1800 });
    await page.keyboard.up('ArrowRight');
    const hurt = await page.evaluate(() => {
      const s = window.__nashGod.getScene('Game');
      return {
        hearts: window.__nashGod.state.hearts,
        invincibleLeft: s.invincibleUntil - s.now,
        x: s.player.x,
        enemyX: s.enemies.find((e) => e.zone === 0 && e.type === 'snowball' && !e.dead)?.sprite.x,
        active: window.__nashGod.activeScenes(),
      };
    });
    log('  hurt:', JSON.stringify(hurt));
    ok(hurt.hearts === startHearts - 1, 'потеряно ровно одно сердце');
    ok(hurt.invincibleLeft > 500 && hurt.invincibleLeft <= 1050, 'неуязвимость ~1 секунда');
    ok(hurt.active.includes('Game'), 'игра продолжается (без game over)');
    await page.waitForTimeout(1150);
    const expired = await page.evaluate(() => {
      const s = window.__nashGod.getScene('Game');
      return s.now >= s.invincibleUntil;
    });
    ok(expired, 'через секунду неуязвимость заканчивается');
    await page.evaluate(() => { window.__nashGod.state.hearts = 5; window.__nashGod.getScene('Game').updateHud(); });
    void before;
  });

  await step('Прыжок сверху: победа, отскок, снег, сердечко', async () => {
    const r = await page.evaluate(() => {
      const s = window.__nashGod.getScene('Game');
      const e = s.enemies.find((e) => e.zone === 0 && e.type === 'snowball' && !e.dead);
      s.debugTeleport(e.sprite.x, e.sprite.y - e.hitH - 26);
      return { target: s.enemies.indexOf(e) };
    });
    await page.waitForFunction(() => window.__nashGod.getScene('Game').zoneStates[0].defeated >= 1, null, { timeout: 2500 });
    const after = await page.evaluate(() => {
      const s = window.__nashGod.getScene('Game');
      return {
        defeated: s.zoneStates[0].defeated,
        combo: s.combo,
        dead: s.enemies.filter((e) => e.zone === 0 && e.dead).length,
        vy: s.player.body.velocity.y,
        particles: s.fx.items.length,
        hearts: window.__nashGod.state.hearts,
      };
    });
    log('  stomp:', JSON.stringify(after));
    ok(after.defeated === 1 && after.dead === 1, 'снежок побеждён прыжком сверху');
    ok(after.combo >= 1, 'комбо учитывает победу');
    ok(after.vy < -80, 'героиня отскочила вверх');
    ok(after.particles > 0, 'снежные частицы/искры появились');
  });

  await step('Комбо: два врага подряд без касания земли', async () => {
    const r = await page.evaluate(() => {
      const s = window.__nashGod.getScene('Game');
      const e = s.enemies.find((e) => e.zone === 0 && e.type === 'snowball' && !e.dead);
      if (!e) return { error: 'no second snowball' };
      s.debugTeleport(e.sprite.x, e.sprite.y - e.hitH - 17);
      return { x: e.sprite.x };
    });
    assert.ok(!r.error, r.error);
    await page.waitForFunction(() => window.__nashGod.getScene('Game').zoneStates[0].defeated >= 2, null, { timeout: 2500 });
    const combo = await page.evaluate(() => {
      const s = window.__nashGod.getScene('Game');
      return { combo: s.combo, text: s.comboText.text, visible: s.comboText.visible, max: s.maxCombo };
    });
    log('  combo:', JSON.stringify(combo));
    ok(combo.combo >= 2, 'комбо = 2');
    ok(combo.text.includes('×2'), 'на экране «КОМБО ×2»');
    await shot('mech-combo');
    await page.waitForTimeout(900);
    const afterLand = await page.evaluate(() => window.__nashGod.getScene('Game').combo);
    ok(afterLand === 0, 'после приземления комбо сбрасывается');
  });

  await step('Сердечки-дуга: подбор и лечение', async () => {
    const target = await page.evaluate(() => {
      const g = window.__nashGod;
      const s = g.getScene('Game');
      const before = s.heartPickups.filter((h) => h.taken).length;
      const h = s.heartPickups.find((h) => !h.taken);
      if (!h) return null;
      g.state.hearts = 3;
      s.updateHud();
      s.debugTeleport(h.x, h.y + 18);
      return { x: h.x, y: h.y, before };
    });
    assert.ok(target, 'нужно хотя бы одно неподобранное сердечко');
    await page.waitForFunction((before) => window.__nashGod.getScene('Game').heartPickups.filter((h) => h.taken).length > before, target.before, { timeout: 1500 });
    await page.waitForTimeout(100);
    const st = await page.evaluate(() => ({ hearts: window.__nashGod.state.hearts, takenCount: window.__nashGod.getScene('Game').heartPickups.filter((h) => h.taken).length }));
    log('  heart:', JSON.stringify(st));
    ok(st.takenCount > target.before, 'сердечко из дуги подобрано');
    ok(st.hearts > 3, 'сердечки из дуги восстановили жизни');
    await page.waitForTimeout(500);
  });

  await step('Пружина, платформа и секрет', async () => {
    await page.evaluate(() => {
      const g = window.__nashGod;
      g.state.hearts = 3;
      const s = g.getScene('Game');
      s.updateHud();
      s.debugTeleport(606, 176);
    });
    await page.waitForTimeout(180);
    await page.keyboard.down('ArrowRight');
    let secret = false;
    try {
      await page.waitForFunction(() => window.__nashGod.getScene('Game').secretPickups[0].taken === true, null, { timeout: 4000, polling: 12 });
      secret = true;
    } finally {
      await page.keyboard.up('ArrowRight');
    }
    await page.waitForTimeout(220);
    const st = await page.evaluate(() => {
      const s = window.__nashGod.getScene('Game');
      return {
        secret: s.secretPickups[0].taken,
        secrets: [...window.__nashGod.state.secrets],
        hearts: window.__nashGod.state.hearts,
        feet: s.player.y + 22,
        onGround: !!(s.player.body.blocked.down || s.player.body.touching.down),
        x: s.player.x,
      };
    });
    log('  spring/secret:', JSON.stringify(st));
    ok(secret && st.secret, 'секрет на верхней платформе найден через пружину');
    ok(st.secrets.includes(0), 'секрет зоны 1 засчитан');
    ok(st.hearts >= 4, 'секрет подлечил героиню');
    ok(st.onGround && st.feet <= 100, 'героиня стоит на платформе (y≈96)');
    await shot('mech-secret-platform');
  });

  await step('Падение в провал → возврат к фонарю без game over', async () => {
    const cp = await page.evaluate(() => {
      const s = window.__nashGod.getScene('Game');
      s.debugTeleport(262, 190);
      return { ...s.checkpoint };
    });
    await page.waitForFunction(() => {
      const s = window.__nashGod.getScene('Game');
      return s.respawning === false && s.player.x < 100 && window.__nashGod.state.hearts === 5;
    }, null, { timeout: 3000 });
    const st = await playerState();
    log('  respawn:', JSON.stringify({ x: st.x, cp }));
    ok(Math.abs(st.x - cp.x) < 4, 'героиня вернулась к чекпоинту-фонарю');
    ok(st.hearts === 5, 'сердечки восстановлены, game over не наступил');
    ok((await page.evaluate(() => window.__nashGod.activeScenes())).includes('Game'), 'игра осталась активной');
    await page.waitForTimeout(450);
  });

  await step('Сердечки до нуля → возврат к фонарю (без game over)', async () => {
    const target = await page.evaluate(() => {
      const g = window.__nashGod;
      const s = g.getScene('Game');
      const e = s.enemies.find((e) => e.zone === 0 && e.type === 'icicle' && !e.dead);
      if (!e) return null;
      e.nextJumpAt = 1e15;
      e.sprite.body.setVelocity(0, 0);
      s.invincibleUntil = 0;
      g.state.hearts = 1;
      s.updateHud();
      // Icicle стоит у левого края поднятой площадки (x=528, земля с 510):
      // ставим героиню вплотную слева, чтобы касание сбоку случилось сразу.
      s.debugTeleport(e.sprite.x - 12, 176);
      return { x: e.sprite.x };
    });
    assert.ok(target, 'icicle must exist');
    await page.waitForTimeout(220);
    await page.keyboard.down('ArrowRight');
    await page.waitForFunction(() => window.__nashGod.state.hearts <= 0, null, { timeout: 1800 });
    await page.keyboard.up('ArrowRight');
    await page.waitForFunction(() => {
      const s = window.__nashGod.getScene('Game');
      return s.respawning === false && window.__nashGod.state.hearts === 5 && s.player.x < 100;
    }, null, { timeout: 3000 });
    const st = await playerState();
    log('  zero hearts respawn:', JSON.stringify({ x: st.x, hearts: st.hearts }));
    ok(st.hearts === 5 && st.x < 100, 'при нуле сердец — возврат к фонарю с полными сердечками');
    await page.waitForTimeout(300);
  });

  await step('Пауза: кнопка/клавиша, звук и возврат', async () => {
    await page.keyboard.press('p');
    await waitScene('Pause');
    await page.waitForTimeout(350);
    const paused = await page.evaluate(() => ({
      active: window.__nashGod.activeScenes(),
      paused: window.__nashGod.pausedScenes(),
      audio: window.__nashGod.audio.getState(),
    }));
    log('  paused:', JSON.stringify(paused));
    ok(paused.active.includes('Pause'), 'оверлей паузы открыт');
    ok(paused.paused.includes('Game'), 'игровая сцена на паузе');
    await shot('17-pause');
    await page.keyboard.press('p');
    await waitNoScene('Pause');
    await waitScene('Game');
    await page.waitForTimeout(300);
    ok(!(await page.evaluate(() => window.__nashGod.pausedScenes())).includes('Game'), 'игра продолжилась');
  });

  await step('Пауза при сворачивании (visibilitychange)', async () => {
    await page.evaluate(() => {
      Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await waitScene('Pause');
    await page.waitForTimeout(300);
    ok((await page.evaluate(() => window.__nashGod.pausedScenes())).includes('Game'), 'сворачивание ставит игру на паузу');
    await page.evaluate(() => {
      Object.defineProperty(document, 'hidden', { configurable: true, get: () => false });
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await page.waitForTimeout(300);
    ok((await page.evaluate(() => window.__nashGod.activeScenes())).includes('Pause'), 'после возврата ждёт кнопки «Продолжить»');
    await tap(233, 82);
    await waitNoScene('Pause');
    await waitScene('Game');
    await page.waitForTimeout(350);
    ok(!(await page.evaluate(() => window.__nashGod.pausedScenes())).includes('Game'), 'возврат по кнопке продолжает игру');
  });

  await step('Сезон: лёд ↔ лианы; колючка зимой неуязвима, весной побеждается', async () => {
    await page.evaluate(() => {
      const g = window.__nashGod;
      const s = g.getScene('Game');
      g.state.hearts = 5;
      s.updateHud();
      const e = s.enemies.find((e) => e.zone === 3 && e.type === 'spiky' && !e.dead);
      e.nextJumpAt = 1e15;
      e.sprite.body.setVelocityX(0);
      s.debugTeleport(e.sprite.x, e.sprite.y - e.hitH - 26);
    });
    await page.waitForTimeout(460);
    const winter = await page.evaluate(() => {
      const s = window.__nashGod.getScene('Game');
      const e = s.enemies.find((e) => e.zone === 3 && e.type === 'spiky' && !e.dead);
      return { season: s.season, dead: e?.dead, marker: e?.marker?.texture.key, bridges: s.bridgeVisuals.map((b) => ({ ice: b.ice.visible, vine: b.vine.visible })) };
    });
    log('  winter:', JSON.stringify(winter));
    ok(winter.season === 'winter', 'старт сезона — зима');
    ok(winter.dead === false, 'зимой колючка не побеждается прыжком сверху');
    ok(winter.marker === 'snowflake_icon', 'у колючки зимний значок');
    ok(winter.bridges.every((b) => b.ice && !b.vine), 'мостики — лёд');
    // Отводим героиню на соседнюю площадку, чтобы она не приземлилась на колючку
    // ещё раз в момент смены сезона — проверяем именно уязвимость весной.
    await page.evaluate(() => {
      const s = window.__nashGod.getScene('Game');
      s.debugTeleport(3090, 160);
      s.invincibleUntil = 1e15;
    });
    await page.waitForTimeout(320);
    await page.keyboard.press('e');
    await page.waitForTimeout(500);
    const spring = await page.evaluate(() => {
      const s = window.__nashGod.getScene('Game');
      const e = s.enemies.find((e) => e.zone === 3 && e.type === 'spiky');
      return {
        season: s.season, stateSeason: window.__nashGod.state.season, weather: s.weather.mode, bgSpring: s.background.spring,
        marker: e.marker.texture.key,
        bridges: s.bridgeVisuals.map((b) => ({ ice: b.ice.visible, vine: b.vine.visible })),
        spikyDead: e.dead,
      };
    });
    log('  spring:', JSON.stringify(spring));
    ok(spring.season === 'spring' && spring.stateSeason === 'spring', 'сезон переключился на весну');
    ok(spring.weather === 'spring' && spring.bgSpring === true, 'фон и погода стали весенними');
    ok(spring.bridges.every((b) => !b.ice && b.vine), 'мостики — лианы');
    ok(spring.marker === 'leaf_icon' && spring.spikyDead === false, 'колючка помечена как уязвимая');
    await shot('mech-spring');
    await page.evaluate(() => {
      const s = window.__nashGod.getScene('Game');
      const e = s.enemies.find((e) => e.zone === 3 && e.type === 'spiky' && !e.dead);
      s.debugTeleport(e.sprite.x, e.sprite.y - e.hitH - 24);
    });
    await page.waitForFunction(() => {
      const s = window.__nashGod.getScene('Game');
      return s.enemies.filter((e) => e.zone === 3 && e.type === 'spiky' && e.dead).length >= 1;
    }, null, { timeout: 2500 });
    ok(true, 'весной колючка побеждена прыжком сверху');
    // возвращаем зиму для остальных сцен
    await page.keyboard.press('e');
    await page.waitForTimeout(550);
    const back = await page.evaluate(() => window.__nashGod.getScene('Game').season);
    ok(back === 'winter', 'сезон возвращается в зиму');
    await page.evaluate(() => { window.__nashGod.getScene('Game').invincibleUntil = 0; });
    await page.waitForTimeout(500);
  });

  await step('Прохождение зон 1–4: враги, полароиды, подписи, кадры, тап', async () => {
    const expected = [
      { lines: ['Март.', 'Наша первая встреча'], full: 'Март. Наша первая встреча', interval: 700 },
      { lines: ['Весна.', 'Наши прогулки'], full: 'Весна. Наши прогулки', interval: 250 },
      { lines: ['16 июня.', 'Ты сказала да'], full: '16 июня. Ты сказала да', interval: 700 },
      { lines: ['5 июля.', 'Теперь наш дом'], full: '5 июля. Теперь наш дом', interval: 700 },
    ];
    for (let i = 0; i < 4; i++) {
      log(`  — зона ${i + 1}`);
      await page.evaluate((zi) => {
        const s = window.__nashGod.getScene('Game');
        s.debugFinishEnemies(zi);
      }, i);
      await page.waitForTimeout(520);
      const ready = await page.evaluate((zi) => window.__nashGod.getScene('Game').zoneStates[zi].ready, i);
      ok(ready, `зона ${i + 1}: все монстрики побеждены`);
      await page.evaluate((zi) => {
        const s = window.__nashGod.getScene('Game');
        const lamp = s.memoryLamps[zi];
        s.debugTeleport(lamp.data.x - 6, 176);
      }, i);
      await waitScene('Album', 5000);
      await page.waitForFunction(() => window.__nashGod.getScene('Album')?.canAdvance === true, null, { timeout: 12000 });
      await page.waitForTimeout(120);
      const a = await albumState();
      log('    album:', JSON.stringify({ zone: a.zoneIndex, frames: a.frameLog.map((f) => Math.round(f.at)), caption: a.caption, sway: a.sway, confetti: a.confetti }));
      ok(a.zoneIndex === i, `альбом ${i + 1}: открыт нужный полароид`);
      ok(a.hasFrames === true, `альбом ${i + 1}: кадры загружены`);
      ok(a.frameLog.length === 4, `альбом ${i + 1}: проиграны все 4 кадра`);
      ok(a.caption.replace(/\n/g, ' ') === expected[i].full, `альбом ${i + 1}: подпись «${expected[i].full}»`);
      const gaps = a.frameLog.slice(1).map((f, k) => f.at - a.frameLog[k].at);
      log('    intervals:', gaps.map((g) => Math.round(g)).join(', '));
      ok(gaps.every((g) => g >= expected[i].interval - 90 && g <= expected[i].interval + 180), `альбом ${i + 1}: интервал кадров ~${expected[i].interval} мс`);
      if (i === 1) {
        ok(a.sway === true, '2_walk: включено покачивание');
        const a1 = (await albumState()).cardAngle;
        await page.waitForTimeout(180);
        const a2 = (await albumState()).cardAngle;
        ok(Math.abs(a2 - a1) > 0.15, '2_walk: карточка покачивается');
      }
      if (i === 0) ok(a.sway === false, '1_meet: без покачивания');
      if (i === 3) ok(a.confetti > 0, '4_home: конфетти-частицы активны');
      else ok(a.confetti === 0, `альбом ${i + 1}: без лишнего конфетти`);
      await shot(`album-${i + 1}`);
      // Тап = дальше (только после паузы и появления подсказки).
      await tap(300, 120);
      await waitNoScene('Album', 5000);
      await waitScene('Game', 5000);
      await page.waitForTimeout(420);
      const after = await page.evaluate((zi) => {
        const g = window.__nashGod;
        const s = g.getScene('Game');
        const b = s.barriers[zi];
        return {
          memoryTaken: s.zoneStates[zi].memoryTaken,
          stateMemory: g.state.memories[zi],
          barrierOpen: b.open,
          active: g.activeScenes(),
        };
      }, i);
      ok(after.memoryTaken && after.stateMemory, `зона ${i + 1}: воспоминание сохранено`);
      ok(after.barrierOpen, `зона ${i + 1}: сияющая завеса открыта`);
      ok(after.active.includes('Game'), `зона ${i + 1}: управление вернулось`);
    }
  });

  await step('Сцены 5–6: настоящие фото «Объятия» и «Вкусности», затем финал', async () => {
    for (let i = 4; i < 6; i++) {
      log(`  — сцена ${i + 1}`);
      await page.evaluate((zi) => window.__nashGod.getScene('Game').debugFinishEnemies(zi), i);
      await page.waitForTimeout(500);
      await page.evaluate((zi) => {
        const s = window.__nashGod.getScene('Game');
        const lamp = s.memoryLamps[zi];
        s.debugTeleport(lamp.data.x - 6, 176);
      }, i);
      await waitScene('Album', 5000);
      await page.waitForFunction(() => window.__nashGod.getScene('Album')?.canAdvance === true, null, { timeout: 10000 });
      const a = await albumState();
      log('    slot:', JSON.stringify({ zone: a.zoneIndex, hasFrames: a.hasFrames, caption: a.caption }));
      ok(a.zoneIndex === i && a.hasFrames === true, `сцена ${i + 1}: фото-лист подключён`);
      ok(a.frameLog.length === 4, `сцена ${i + 1}: проиграны 4 кадра лёгкой анимации фото`);
      ok(a.caption === (i === 4 ? 'Объятия' : 'Вкусности'), `сцена ${i + 1}: подпись «${i === 4 ? 'Объятия' : 'Вкусности'}»`);
      const gaps = a.frameLog.slice(1).map((f, k) => f.at - a.frameLog[k].at);
      ok(gaps.every((g) => g >= 560 && g <= 900), `сцена ${i + 1}: кадры фото сменяются ~700 мс`);
      await shot(`album-${i + 1}`);
      await tap(300, 120);
      await waitNoScene('Album', 5000);
      await page.waitForTimeout(450);
      const a2 = await page.evaluate(() => window.__nashGod.activeScenes());
      ok(a2.includes('Game') || a2.includes('Finale'), `сцена ${i + 1}: альбом закрывается`);
    }
  });

  await step('Финал: автоходьба, печатающееся облачко, кнопка «Взять за руки»', async () => {
    await waitScene('Finale', 10000);
    await page.waitForFunction(() => window.__nashGod.getScene('Finale')?.phase === 'ready', null, { timeout: 16000 });
    await page.waitForTimeout(420);
    const f = await page.evaluate(() => {
      const s = window.__nashGod.getScene('Finale');
      return {
        phase: s.phase,
        full: s.fullDialogue,
        l1: s.dialogLine1.text,
        l2: s.dialogLine2.text,
        typed: s.typed,
        len: s.fullDialogue.length,
        buttonVisible: s.handsButton.container.visible,
        buttonLabel: s.handsButton.labelText.text,
        heroX: s.heroX,
        girlFlip: s.girl.flipX,
        boyFlip: s.boy.flipX,
      };
    });
    log('  finale ready:', JSON.stringify(f));
    ok(f.full === 'Спасибо за этот год. Я люблю тебя ♥', 'текст облачка точный');
    ok(f.l1 === 'Спасибо за этот год.' && f.l2 === 'Я люблю тебя ♥', 'обе строки напечатаны полностью');
    ok(f.typed === f.len, 'печать дошла до конца');
    ok(f.buttonVisible && f.buttonLabel === 'ВЗЯТЬ ЗА РУКИ', 'кнопка «Взять за руки» появилась');
    ok(f.girlFlip === true && f.boyFlip === false, 'в момент признания герои смотрят друг на друга');
    await shot('14-finale-dialogue');
    await tap(354, 176);
    await page.waitForFunction(() => window.__nashGod.getScene('Finale')?.phase === 'portal', null, { timeout: 4000 });
    await page.waitForTimeout(750);
    const p = await page.evaluate(() => {
      const s = window.__nashGod.getScene('Finale');
      return {
        phase: s.phase,
        portalText: s.portalText?.text,
        portalActive: !!s.portal?.active,
        portalFrames: s.portalFrame,
        coupleX: s.couple.x,
        particles: s.fx.items.length,
      };
    });
    log('  portal:', JSON.stringify(p));
    ok(p.portalActive && p.portalText === '2027', 'портал «2027» открыт');
    ok(p.coupleX > 148, 'пара идёт к порталу вместе');
    await shot('15-portal');
  });

  await step('Фейерверк, «Пройти ещё раз» и новый забег', async () => {
    await page.waitForFunction(() => window.__nashGod.getScene('Finale')?.phase === 'ending', null, { timeout: 6000 });
    await page.waitForTimeout(900);
    const e = await page.evaluate(() => {
      const s = window.__nashGod.getScene('Finale');
      return {
        phase: s.phase,
        fireworks: s.fxEnd.items.length,
        replayVisible: !!s.replayButton?.container.visible,
        replayAlpha: s.replayButton?.container.alpha,
        replayLabel: s.replayButton?.labelText.text,
        endingRoot: !!s.endingRoot?.active,
        audio: window.__nashGod.audio.getState(),
      };
    });
    log('  ending:', JSON.stringify(e));
    ok(e.phase === 'ending' && e.endingRoot, 'финальный экран 2027 показан');
    ok(e.fireworks > 0, 'частицы фейерверка активны');
    ok(e.replayVisible && e.replayLabel === 'ПРОЙТИ ЕЩЁ РАЗ', 'кнопка «Пройти ещё раз» на месте');
    await shot('16-ending');
    await tap(239, 193);
    await waitScene('Game', 6000);
    await page.waitForTimeout(700);
    const r = await page.evaluate(() => ({
      active: window.__nashGod.activeScenes(),
      hearts: window.__nashGod.state.hearts,
      memories: window.__nashGod.state.memories,
      season: window.__nashGod.state.season,
      secrets: window.__nashGod.state.secrets,
      zone: window.__nashGod.getScene('Game').currentZone,
    }));
    log('  replay:', JSON.stringify(r));
    ok(r.active.includes('Game') && !r.active.includes('Finale'), '«Пройти ещё раз» запускает игру заново');
    ok(r.hearts === 5 && r.memories.every((v) => v === false) && r.season === 'winter' && r.secrets.length === 0, 'состояние нового забега чистое');
    await page.waitForTimeout(700);
    await shot('18-replay');
  });

  log(`\n=== Итог: ${passed.length} проверок пройдено ===`);
} catch (err) {
  results.errors.push(String(err.stack || err));
  console.error('\n✖ ТЕСТ УПАЛ:', err.stack || err);
  try { await page.screenshot({ path: path.join(SHOTS, 'FAILED.png') }); } catch { /* ignore */ }
} finally {
  // Ожидаемые 404 от проб необязательных листов (их нет в основном прогоне) не считаем ошибками.
  const allowedBad = badResponses.filter((s) => /album\/[56]_(hugs|treats)_sheet\.png/.test(s));
  const realBad = badResponses.filter((s) => !allowedBad.includes(s));
  const realConsole = consoleErrors.filter((t) => !(/album\/[56]_(hugs|treats)_sheet\.png/.test(t) || /Failed to load resource.*(hugs|treats)/.test(t)));
  results.consoleErrors = realConsole;
  results.expectedOptionalProbe404 = allowedBad;
  results.pageErrors = pageErrors;
  results.failedRequests = failedRequests;
  results.badResponses = realBad;
  results.passed = passed.length;
  log('\n=== Диагностика ===');
  log('bad responses (real):', realBad);
  log('optional probe 404 (expected):', allowedBad);
  log('console errors:', realConsole);
  log('page errors:', pageErrors);
  log('failed requests:', failedRequests);
  fs.writeFileSync(path.join(SHOTS, 'e2e-report.json'), JSON.stringify(results, null, 2));
  await browser.close();
  if (results.errors.length || pageErrors.length || realConsole.length || realBad.length || failedRequests.length) {
    process.exitCode = 1;
  }
}
