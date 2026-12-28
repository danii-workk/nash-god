import Phaser from 'phaser';
import {
  VIEW_W, VIEW_H, WORLD_W, BASE_GROUND_Y, ZONE_W,
  PHYS, COYOTE_MS, JUMP_BUFFER_MS, MAX_HEARTS,
  clamp, approach, pad2,
} from '../constants.js';
import { buildLevel } from '../level.js';
import { gameState, healHeart, damageHeart, addSecret } from '../state.js';
import { Background } from '../background.js';
import { Weather } from '../weather.js';
import { PixelParticles } from '../particles.js';
import { addToast, pixelText } from '../ui.js';
import { audio } from '../../audio.js';

// Экранные хит-зоны сенсорных кнопок (внутренние 466×215).
const TOUCH_RECTS = {
  left: { x: 8, y: 158, w: 49, h: 51 },
  right: { x: 57, y: 158, w: 49, h: 51 },
  jump: { x: 405, y: 155, w: 52, h: 53 },
  season: { x: 362, y: 164, w: 42, h: 42 },
};

const ENEMY_TEXTURE = {
  snowball: 'enemy/snowball',
  icicle: 'enemy/icicle',
  grinch: 'enemy/grinch',
  spiky: 'enemy/spiky',
};
const ENEMY_HIT = {
  snowball: { w: 22, h: 22 },
  icicle: { w: 21, h: 24 },
  grinch: { w: 25, h: 22 },
  spiky: { w: 24, h: 22 },
};

const inRect = (p, r) => p.x >= r.x && p.x <= r.x + r.w && p.y >= r.y && p.y <= r.y + r.h;

export default class GameScene extends Phaser.Scene {
  constructor() {
    super('Game');
  }

  create() {
    // Новый забег — чистое состояние.
    gameState.reset();
    this.level = buildLevel();
    this.zoneStates = this.level.zones.map((z, i) => ({
      index: i, total: z.enemyTotal, defeated: 0, ready: false, memoryTaken: false, inAlbum: false,
    }));
    this.currentZone = 0;
    this.season = gameState.season;
    this.inAlbum = false;
    this.isPaused = false;
    this.respawning = false;
    this.finaleStarted = false;
    this.controlsLocked = false;
    this.cinematicWalk = null;
    this.pendingRespawnAt = 0;
    this.hurtStunUntil = 0;
    this.invincibleUntil = 0;
    this.jumpBufferUntil = 0;
    this.lastGroundedAt = -1e9;
    this.jumpActive = false;
    this.wasOnGround = true;
    this.prevJumpHeld = false;
    this.prevSeasonHeld = false;
    this.prevFeetY = BASE_GROUND_Y;
    this.prevVy = 0;
    this.facing = 1;
    this.combo = 0;
    this.maxCombo = 0;
    this.joyStart = -1;
    this.joyUntil = -1;
    this.runPhase = 0;
    this.walkCycle = 0;
    this.lastDustAt = 0;
    this.lastMemoryHintAt = -1e9;
    this.lastBarrierHintAt = -1e9;
    this.lastSeasonToastAt = -1e9;
    this.hudDirty = true;
    this.hintsShown = new Set();
    this.now = 0;
    this.shadowY = BASE_GROUND_Y;
    this._pressState = {};

    this.cam = this.cameras.main;
    this.cam.setBackgroundColor('#080d20');
    this.cam.scrollX = 0;
    this.cam.scrollY = 0;

    this.background = new Background(this, this.level);
    this.background.setZone(0, true);
    this.background.setSeason(this.season);
    this.weather = new Weather(this, { mode: this.season, depth: 900, wind: -10 });
    this.fx = new PixelParticles(this, { depth: 36 });

    this.buildTerrain();
    this.buildSprings();
    this.buildPickups();
    this.buildLampsAndBarriers();
    this.buildEnemies();
    this.createPlayer();
    this.setupColliders();
    this.setupInput();
    this.createHud();
    this.setupEvents();

    // Стартовый фонарь уже горит; это первая точка возврата.
    const startLamp = this.lampObjects.find((l) => l.data.kind === 'start' && l.data.zone === 0);
    if (startLamp) this.activateCheckpoint(startLamp, true);

    this.background.update(0, 0);
    this.updateHud();
    this.cameras.main.fadeIn(420, 5, 9, 22);

    this.time.delayedCall(280, () => this.enterZonePresentation(0));
  }

  // ─────────────────────────── МИР И ФИЗИКА ───────────────────────────

  makeSolid(x, y, w, h) {
    const r = this.add.rectangle(x + w / 2, y + h / 2, w, h, 0x000000, 1).setVisible(false);
    this.solids.add(r);
    return r;
  }

  buildTerrain() {
    this.solids = this.physics.add.staticGroup();
    this.bridgeVisuals = [];

    // Земля: 16-пиксельные тайлы (верх + заполнение), физика — прямоугольники.
    for (const g of this.level.grounds) {
      const brick = g.style === 'brick';
      const topKey = brick ? 'tile/brick_top' : 'tile/ground_top';
      const fillKey = brick ? 'tile/brick_fill' : 'tile/ground_fill';
      const w = g.x1 - g.x0;
      const h = VIEW_H - g.y;
      this.add.tileSprite(g.x0, g.y, w, Math.min(16, h), topKey).setOrigin(0, 0).setDepth(0);
      if (h > 16) {
        this.add.tileSprite(g.x0, g.y + 16, w, h - 16 + 12, fillKey).setOrigin(0, 0).setDepth(0);
      }
      this.makeSolid(g.x0, g.y, w, 90);
    }

    // Парящие платформы из кирпичных тайлов: левый/средние/правый.
    for (const p of this.level.platforms) {
      const n = Math.round(p.w / 16);
      for (let i = 0; i < n; i++) {
        let key;
        if (n === 1) key = 'tile/brick_top';
        else if (i === 0) key = 'tile/brick_left';
        else if (i === n - 1) key = 'tile/brick_right';
        else key = 'tile/brick_top';
        this.add.image(p.x + i * 16, p.y, key).setOrigin(0, 0).setDepth(3);
      }
      this.makeSolid(p.x, p.y, p.w, 16);
    }

    // Сезонные мостики: геометрия одна, визуал — лёд или лианы.
    for (const b of this.level.bridges) {
      const w = b.x1 - b.x0;
      const ice = this.add.tileSprite(b.x0, b.y, w, 16, 'tile/ice_bridge').setOrigin(0, 0).setDepth(2);
      const vine = this.add.tileSprite(b.x0, b.y, w, 16, 'tile/vine_bridge').setOrigin(0, 0).setDepth(2);
      ice.setVisible(this.season === 'winter');
      vine.setVisible(this.season === 'spring');
      this.bridgeVisuals.push({ ice, vine, zone: b.zone });
      this.makeSolid(b.x0, b.y, w, 16);
    }
  }

  buildSprings() {
    this.springs = this.level.springs.map((sp) => {
      const img = this.add.image(sp.x, sp.y + 1, 'tile/spring').setOrigin(0.5, 1).setDepth(5);
      return { ...sp, img, cooldownUntil: 0 };
    });
  }

  buildPickups() {
    this.heartPickups = this.level.arcs.map((h, i) => {
      const img = this.add.image(h.x, h.y, 'ui/heart').setDisplaySize(12, 12).setDepth(12);
      this.tweens.add({
        targets: img,
        y: h.y - 2,
        duration: 700 + (i % 5) * 70,
        yoyo: true,
        repeat: -1,
        delay: (i % 5) * 90,
        ease: 'Sine.easeInOut',
      });
      return { ...h, img, taken: false };
    });

    this.secretPickups = this.level.secrets.map((s) => {
      const halo = this.add.image(s.x, s.y, 'star').setDisplaySize(22, 22).setDepth(11).setAlpha(0.28).setBlendMode('ADD');
      const img = this.add.image(s.x, s.y, 'star').setDisplaySize(13, 13).setDepth(13);
      this.tweens.add({ targets: halo, alpha: { from: 0.15, to: 0.5 }, duration: 900, yoyo: true, repeat: -1, ease: 'Sine.easeInOut' });
      this.tweens.add({ targets: img, y: s.y - 2.5, duration: 950, yoyo: true, repeat: -1, ease: 'Sine.easeInOut' });
      return { ...s, img, halo, taken: false };
    });
  }

  groundYAt(x, zone) {
    for (const g of this.level.grounds) {
      if (g.zone === zone && x >= g.x0 && x <= g.x1) return g.y;
    }
    return BASE_GROUND_Y;
  }

  makeMiniCard(zoneIndex) {
    const c = this.add.container(0, 0);
    const shadow = this.add.rectangle(2, 3, 25, 29, 0x030512, 0.35);
    const paper = this.add.rectangle(0, 0, 24, 29, 0xf8e8c6, 1).setStrokeStyle(1, 0x3b2a2d, 1);
    paper.setOrigin(0.5, 0.5);
    c.add([shadow, paper]);
    const key = `album${zoneIndex + 1}_0`;
    if (this.textures.exists(key)) {
      const compact = zoneIndex === 0 || zoneIndex >= 4;
      const pw = zoneIndex === 0 ? 13 : zoneIndex === 4 ? 10 : 12;
      const photo = this.add.image(0, -2, key).setDisplaySize(compact ? pw : 18, compact ? 13 : 12);
      c.add(photo);
    } else {
      const heart = this.add.image(0, -2, 'ui/heart').setDisplaySize(12, 12);
      c.add(heart);
      const q = pixelText(this, 0, 9, '?', { size: 8, color: '#5a3a3a', strokeThickness: 0, shadow: false });
      c.add(q);
    }
    c.add(this.add.rectangle(0, -14, 13, 4, 0xe9d6b0, 0.92));
    c.setAngle(-4);
    return c;
  }

  buildLampsAndBarriers() {
    this.lampObjects = [];
    this.memoryLamps = new Array(this.level.zones.length).fill(null);
    this.barriers = [];

    for (const data of this.level.lamps) {
      const cont = this.add.container(data.x, data.y).setDepth(8);
      const glow = this.add
        .image(0, -40, 'prop/lamp_glow')
        .setDisplaySize(64, 64)
        .setAlpha(0.55)
        .setBlendMode('ADD');
      const lamp = this.add.image(0, 0, 'prop/lamp').setOrigin(0.5, 1);
      cont.add([glow, lamp]);
      const obj = {
        data, container: cont, glow, lamp, lit: false, card: null,
        phase: Math.random() * Math.PI * 2,
      };
      if (data.kind === 'memory') {
        const card = this.makeMiniCard(data.zone);
        card.setPosition(0, -70);
        cont.add(card);
        obj.card = card;
        this.memoryLamps[data.zone] = obj;
      }
      this.tweens.add({
        targets: glow,
        alpha: { from: 0.42, to: 0.68 },
        duration: 900 + Math.random() * 500,
        yoyo: true,
        repeat: -1,
        ease: 'Sine.easeInOut',
      });
      this.lampObjects.push(obj);
    }

    for (const b of this.level.barriers) {
      const cont = this.add.container(b.x, b.y).setDepth(14);
      const aura = this.add.rectangle(0, 0, 12, 84, 0xffd88a, 0.2).setOrigin(0.5, 1);
      const core = this.add.rectangle(0, 0, 3, 82, 0xffefba, 0.9).setOrigin(0.5, 1);
      const lock = this.add.image(0, -88, 'lock').setDisplaySize(12, 13);
      cont.add([aura, core, lock]);
      const sparks = [];
      for (let i = 0; i < 7; i++) {
        const sp = this.add
          .image((i % 2 ? 1 : -1) * (4 + (i % 3) * 3), -12 - i * 10, 'star_small')
          .setDisplaySize(5 + (i % 3), 5 + (i % 3))
          .setAlpha(0.55 + (i % 3) * 0.13);
        cont.add(sp);
        sparks.push(sp);
        this.tweens.add({
          targets: sp,
          y: sp.y - 5,
          alpha: { from: 0.3, to: 0.95 },
          duration: 550 + i * 110,
          yoyo: true,
          repeat: -1,
          ease: 'Sine.easeInOut',
        });
      }
      this.tweens.add({ targets: lock, y: -92, duration: 900, yoyo: true, repeat: -1, ease: 'Sine.easeInOut' });
      this.tweens.add({ targets: [aura, core], alpha: { from: 0.65, to: 1 }, duration: 650, yoyo: true, repeat: -1, ease: 'Sine.easeInOut' });
      const rect = this.makeSolid(b.x - 3, b.y - 120, 6, 120);
      this.barriers.push({ ...b, container: cont, rect, lock, aura, core, sparks, open: false });
    }
  }

  buildEnemies() {
    this.enemies = [];
    for (const def of this.level.enemies) {
      const tex = ENEMY_TEXTURE[def.type];
      const hit = ENEMY_HIT[def.type];
      const isFly = def.type === 'grinch';
      let groundY = null;
      let minX = def.minX;
      let maxX = def.maxX;
      let startX = def.x;
      const zoneStart = def.zone * ZONE_W;
      const zoneBarrier = this.level.barriers[def.zone]?.x ?? (zoneStart + ZONE_W - 12);
      if (isFly) {
        // Гринчи летают шире и могут делать короткие выпады к героине.
        const half = Math.min(58, Math.max(46, (def.maxX - def.minX) / 2 + 24));
        minX = Math.max(zoneStart + 82, def.x - half);
        maxX = Math.min(zoneBarrier - 32, def.x + half);
        groundY = (def.anchorY ?? def.y) + 18;
      } else {
        const ground = this.level.grounds.find((g) => g.zone === def.zone && def.x >= g.x0 && def.x <= g.x1);
        if (ground) {
          groundY = ground.y;
          if (def.type === 'icicle') {
            // Прыгуны патрулируют чуть шире и подпрыгивают в сторону героини.
            minX = Math.max(zoneStart + 24, ground.x0 + 22, def.x - 34);
            maxX = Math.min(zoneBarrier - 26, ground.x1 - 22, def.x + 34);
            minX = Math.max(minX, zoneStart + 82);
            startX = Math.max(startX, minX + 12);
          } else {
            // Снежки и колючки гуляют почти по всей своей площадке.
            minX = Math.max(zoneStart + 82, ground.x0 + 24);
            maxX = Math.min(zoneBarrier - 28, ground.x1 - 24);
            // Не ставим монстрика на голову героине при входе в зону.
            if (startX < minX + 12) startX = minX + 12;
            if (maxX < startX + 26) maxX = Math.min(zoneBarrier - 16, startX + 26);
          }
        }
      }
      let s;
      if (isFly) {
        s = this.add.sprite(def.x, def.anchorY ?? def.y, tex).setOrigin(0.5, 1);
      } else {
        s = this.physics.add.sprite(startX, groundY, tex).setOrigin(0.5, 1);
        s.body.setSize(hit.w, hit.h, true);
        s.body.setOffset((48 - hit.w) / 2, 32 - hit.h);
        s.body.setMaxVelocity(300, 520);
      }
      s.setDepth(18);

      let shadow = null;
      if (!isFly) {
        shadow = this.add.image(startX, groundY + 1, 'shadow').setDisplaySize(18, 5).setAlpha(0.32).setDepth(17);
      }
      let marker = null;
      if (def.type === 'spiky') {
        marker = this.add
          .image(startX, s.y - 37, this.season === 'spring' ? 'leaf_icon' : 'snowflake_icon')
          .setDisplaySize(10, 10)
          .setDepth(19)
          .setAlpha(0.9);
      }
      const enemy = {
        ...def,
        sprite: s,
        shadow,
        marker,
        hitW: hit.w,
        hitH: hit.h,
        dead: false,
        groundY,
        minX,
        maxX,
        baseX: isFly ? def.x : startX,
        baseY: isFly ? (def.anchorY ?? def.y) : groundY,
        dir: def.type === 'spiky' ? -1 : 1,
        speed: def.speed ?? (def.type === 'snowball' ? 27 : 16),
        phase: Math.random() * Math.PI * 2,
        nextJumpAt: 500 + Math.random() * 900,
        nextLungeAt: 0,
        nextDiveAt: 0,
        lungeUntil: 0,
        diveUntil: 0,
        attackFlashUntil: 0,
        cooldownUntil: 0,
        homeY: isFly ? (def.anchorY ?? def.y) : groundY,
      };
      this.enemies.push(enemy);
    }
  }

  createPlayer() {
    const z0 = this.level.zones[0];
    const x = z0.base + z0.spawnX;
    const feet = BASE_GROUND_Y;

    // Невидимое физическое тело (16×44): визуальный спрайт живёт отдельно,
    // чтобы анимации (наклон, squash/stretch, покачивание) не ломали коллайдер.
    this.player = this.add.zone(x, feet - 22, 16, 44).setOrigin(0.5, 0.5);
    this.physics.add.existing(this.player);
    const body = this.player.body;
    body.setSize(16, 44, true);
    body.setMaxVelocity(500, 700);
    body.setCollideWorldBounds(false);

    this.girl = this.add.sprite(x, feet, 'char/girl').setOrigin(0.5, 1).setDepth(22);
    this.girlShadow = this.add.image(x, feet + 1, 'shadow').setDisplaySize(20, 6).setAlpha(0.34).setDepth(21);
    this.shadowY = feet;
  }

  setupColliders() {
    this.physics.add.collider(this.player, this.solids);
    for (const e of this.enemies) {
      if (e.type !== 'grinch') this.physics.add.collider(e.sprite, this.solids);
    }
  }

  setupInput() {
    this.keys = this.input.keyboard.addKeys('LEFT,RIGHT,UP,A,D,W,SPACE,SHIFT,E,Q,P,ESC,ENTER');
    if (this.input.manager.pointers.length < 5) this.input.addPointer(4);
    // Пауза по событию, а не по опросу JustDown: короткий тап P/Esc между кадрами не теряется.
    this.input.keyboard.on('keydown-P', () => { if (!this.finaleStarted) this.pauseGame(); });
    this.input.keyboard.on('keydown-ESC', () => { if (!this.finaleStarted) this.pauseGame(); });
    // Сезон и прыжок по клавиатуре — тоже через события, чтобы короткий тап не терялся между кадрами.
    const onSeasonKey = (ev) => {
      if (ev?.repeat || !this.scene.isActive() || this.controlsLocked || this.respawning) return;
      if (this.now < this.hurtStunUntil || this.inAlbum) return;
      this.toggleSeason();
    };
    for (const k of ['E', 'Q', 'SHIFT']) this.input.keyboard.on(`keydown-${k}`, onSeasonKey);
    const onJumpKey = (ev) => {
      if (ev?.repeat || !this.scene.isActive() || this.controlsLocked || this.respawning || this.inAlbum) return;
      this.jumpBufferUntil = this.time.now + JUMP_BUFFER_MS;
    };
    for (const k of ['SPACE', 'UP', 'W']) this.input.keyboard.on(`keydown-${k}`, onJumpKey);
    // Сенсорные прыжок/сезон — тоже по pointerdown, чтобы даже самый короткий тап не потерялся.
    this.input.on('pointerdown', (pointer) => {
      if (!this.scene.isActive() || this.inAlbum || this.isPaused || this.respawning || this.controlsLocked) return;
      if (inRect(pointer, TOUCH_RECTS.season)) {
        if (this.now >= this.hurtStunUntil) this.toggleSeason();
      } else if (inRect(pointer, TOUCH_RECTS.jump)) {
        this.jumpBufferUntil = this.time.now + JUMP_BUFFER_MS;
      }
    });
  }

  // ─────────────────────────── HUD ───────────────────────────

  createHud() {
    this.uiObjects = [];
    const ui = (obj, depth = 1000) => {
      obj.setScrollFactor(0).setDepth(depth);
      this.uiObjects.push(obj);
      return obj;
    };

    this.hudBar = ui(this.add.image(8, 6, 'ui/hud_bar').setOrigin(0, 0), 1000);
    const hm = this.cache.json.get('hudMetrics') || {};
    const slot = hm.slot || { x: 44, y: 16, w: 68, h: 29 };
    const n = MAX_HEARTS - 1;
    const hsize = Math.max(8, Math.min(12, Math.floor((slot.w - 6 * (n + 1)) / n)));
    const gap = Math.max(2, Math.floor((slot.w - hsize * n) / (n + 1)));
    this.hudHearts = [];
    for (let i = 0; i < n; i++) {
      const hx = 8 + slot.x + gap + i * (hsize + gap) + Math.floor(hsize / 2);
      const hy = 6 + slot.y + Math.floor(slot.h / 2);
      const img = ui(this.add.image(hx, hy, 'ui/heart').setDisplaySize(hsize, hsize), 1001);
      this.hudHearts.push(img);
    }

    this.zoneLabel = ui(pixelText(this, VIEW_W / 2, 15, '01 · ДВОР', { size: 8, color: '#ffe7ad' }), 1000);
    this.memoryText = ui(
      pixelText(this, 12, 69, '', { size: 8, color: '#fff1d0', originX: 0, originY: 0 }),
      1000,
    );
    this.seasonLabel = ui(
      pixelText(this, 456, 38, 'ЗИМА', { size: 8, color: '#d6ebff', originX: 1, originY: 0 }),
      1000,
    );
    this.seasonIcon = ui(
      this.add.image(412, 48, 'snowflake_icon').setDisplaySize(10, 10),
      1000,
    );

    this.pauseBtn = ui(this.add.image(441, 20, 'ui/btn_pause').setDisplaySize(26, 26), 1001);
    this.pauseBtn.setInteractive({ useHandCursor: true });
    this.pauseBtn.on('pointerdown', () => this.pauseGame());

    // Сенсорные кнопки. Нажатие определяется мультитач-опросами указателей.
    this.touchButtons = {
      left: ui(this.add.image(32, 184, 'ui/btn_left').setDisplaySize(44, 44).setAlpha(0.94), 1001),
      right: ui(this.add.image(82, 184, 'ui/btn_right').setDisplaySize(44, 44).setAlpha(0.94), 1001),
      jump: ui(this.add.image(432, 181, 'ui/btn_jump').setDisplaySize(46, 46).setAlpha(0.94), 1001),
      season: ui(this.add.image(384, 186, 'ui/btn_season').setDisplaySize(36, 36).setAlpha(0.94), 1001),
    };

    this.comboText = pixelText(this, VIEW_W / 2, 60, 'КОМБО ×2', {
      size: 12, color: '#ffe8a0', strokeThickness: 3,
    }).setScrollFactor(0).setDepth(1200).setVisible(false).setAlpha(0);
  }

  setUiVisible(v) {
    for (const o of this.uiObjects) o.setVisible(v);
    if (this.pauseBtn?.input) {
      if (v) this.pauseBtn.setInteractive({ useHandCursor: true });
      else this.pauseBtn.disableInteractive();
    }
  }

  updateHud() {
    this.hudDirty = false;
    for (let i = 0; i < this.hudHearts.length; i++) {
      this.hudHearts[i].setVisible(i < Math.max(0, gameState.hearts - 1));
    }
    const zi = this.currentZone;
    const zs = this.zoneStates[zi];
    const def = this.level.zones[zi];
    let txt;
    let color = '#fff1d0';
    if (zs.memoryTaken) {
      txt = 'ВОСПОМИНАНИЕ СОХРАНЕНО ♥';
      color = '#bde6c1';
    } else if (zs.ready) {
      txt = 'ПОЛАРОИД ЖДЁТ У ФОНАРЯ';
      color = '#ffe6a1';
    } else {
      txt = `МОНСТРИКИ ${zs.defeated}/${zs.total}`;
    }
    this.memoryText.setText(txt).setColor(color);
    this.zoneLabel.setText(`${pad2(zi + 1)} · ${def.name}`);
    const spring = this.season === 'spring';
    this.seasonLabel.setText(spring ? 'ВЕСНА' : 'ЗИМА').setColor(spring ? '#dcf6bd' : '#d6ebff');
    this.seasonIcon.setTexture(spring ? 'leaf_icon' : 'snowflake_icon').setDisplaySize(10, 10);
  }

  showToast(text, duration = 1800) {
    if (this.toastObj) {
      this.toastObj.destroy();
      this.toastObj = null;
    }
    this.toastObj = addToast(this, { x: VIEW_W / 2, y: 100, text, depth: 1180, duration });
    this.toastObj.show(duration);
  }

  clearTransientUi() {
    if (this.toastObj) { this.toastObj.destroy(); this.toastObj = null; }
    if (this.banner) { this.banner.destroy(true); this.banner = null; }
    this.comboText?.setVisible(false).setAlpha(0);
    if (this.comboHideTimer) { this.comboHideTimer.remove(false); this.comboHideTimer = null; }
  }

  showZoneBanner(index) {
    if (this.banner) { this.banner.destroy(true); this.banner = null; }
    const z = this.level.zones[index];
    const cont = this.add.container(0, 0).setScrollFactor(0).setDepth(1150).setAlpha(0);
    const bg = this.add.graphics();
    bg.fillStyle(0x081127, 0.88);
    bg.fillRect(68, 48, 330, 46);
    bg.lineStyle(1, 0xffdfa0, 0.85);
    bg.strokeRect(69, 49, 328, 44);
    bg.fillStyle(0xffdfa0, 0.95);
    bg.fillRect(65, 48, 4, 46);
    bg.fillRect(397, 48, 4, 46);
    const name = pixelText(this, 233, 63, `${pad2(index + 1)} · ${z.name}`, { size: 16, color: '#ffe8ab', strokeThickness: 3 });
    const sub = pixelText(this, 233, 82, z.subtitle, { size: 8, color: '#d7e4ff' });
    cont.add([bg, name, sub]);
    this.banner = cont;
    this.tweens.add({
      targets: cont,
      alpha: 1,
      duration: 220,
      hold: 1350,
      yoyo: true,
      ease: 'Sine.easeInOut',
      onComplete: () => {
        if (this.banner === cont) { cont.destroy(true); this.banner = null; }
      },
    });
  }

  enterZonePresentation(index) {
    if (this.inAlbum || this.finaleStarted) return;
    this.showZoneBanner(index);
    if (!this.hintsShown.has(index)) {
      this.hintsShown.add(index);
      const def = this.level.zones[index];
      this.time.delayedCall(1750, () => {
        if (this.currentZone === index && !this.inAlbum && !this.finaleStarted && this.scene.isActive()) {
          this.showToast(def.hint, 3800);
        }
      });
    }
  }

  showCombo(n) {
    if (n < 2) return;
    if (this.comboHideTimer) { this.comboHideTimer.remove(false); this.comboHideTimer = null; }
    this.comboText.setText(`КОМБО ×${n}`).setVisible(true).setAlpha(1).setScale(0.65);
    this.tweens.add({ targets: this.comboText, scale: 1, duration: 190, ease: 'Back.easeOut' });
    this.comboHideTimer = this.time.delayedCall(1150, () => {
      this.tweens.add({
        targets: this.comboText, alpha: 0, duration: 240,
        onComplete: () => { if (this.comboText.alpha === 0) this.comboText.setVisible(false); },
      });
    });
  }

  hideCombo() {
    if (this.comboHideTimer) { this.comboHideTimer.remove(false); this.comboHideTimer = null; }
    this.comboText.setVisible(false).setAlpha(0);
  }

  // ─────────────────────────── ВВОД ───────────────────────────

  readInputs() {
    const k = this.keys;
    const pointers = this.input.manager.pointers;
    let tLeft = false, tRight = false, tJump = false, tSeason = false;
    for (const p of pointers) {
      if (!p || !p.isDown) continue;
      if (inRect(p, TOUCH_RECTS.left)) tLeft = true;
      if (inRect(p, TOUCH_RECTS.right)) tRight = true;
      if (inRect(p, TOUCH_RECTS.jump)) tJump = true;
      if (inRect(p, TOUCH_RECTS.season)) tSeason = true;
    }
    const left = !!(k.LEFT.isDown || k.A.isDown || tLeft);
    const right = !!(k.RIGHT.isDown || k.D.isDown || tRight);
    const jumpHeld = !!(k.UP.isDown || k.W.isDown || k.SPACE.isDown || tJump);
    // Клавиатурный сезон обрабатывается keydown-событием (см. setupInput); здесь — только сенсор.
    const seasonHeld = tSeason;
    const jumpPressed = jumpHeld && !this.prevJumpHeld;
    const seasonPressed = seasonHeld && !this.prevSeasonHeld;
    return {
      left, right, jumpHeld, jumpPressed, seasonHeld, seasonPressed,
      touch: { left: tLeft, right: tRight, jump: tJump, season: tSeason },
    };
  }

  updateButtonVisuals(c) {
    // Кнопки уже имеют нужный displaySize; масштаб меняем только как отклик нажатия.
    const map = { left: c.touch.left, right: c.touch.right, jump: c.touch.jump, season: c.touch.season };
    for (const [name, pressed] of Object.entries(map)) {
      const img = this.touchButtons[name];
      if (!img) continue;
      if (this._pressState[name] !== pressed) {
        this._pressState[name] = pressed;
        const base = img.getData('baseScaleX') ?? img.scaleX;
        if (!img.getData('baseScaleX')) img.setData('baseScaleX', base);
        img.setScale(base * (pressed ? 0.9 : 1));
        img.setAlpha(pressed ? 1 : 0.94);
      }
    }
  }

  // ─────────────────────────── СОБЫТИЯ / ПАУЗА ───────────────────────────

  setupEvents() {
    this._onVisibility = () => {
      if (document.hidden) {
        audio.setPaused(true);
        if (this.scene.isActive() && !this.inAlbum) this.pauseGame();
      }
    };
    document.addEventListener('visibilitychange', this._onVisibility);
    this.events.on(Phaser.Scenes.Events.RESUME, this.onResume, this);
    this.events.once(Phaser.Scenes.Events.SHUTDOWN, this.onShutdown, this);
  }

  onResume() {
    this.isPaused = false;
    audio.setPaused(false);
    if (this.comboHideTimer) this.comboHideTimer.paused = false;
    // Если палец всё ещё на кнопке после возврата — не прыгаем самопроизвольно.
    this.prevJumpHeld = true;
    this.prevSeasonHeld = true;
    this.wasOnGround = true;
  }

  pauseGame() {
    if (this.isPaused || this.inAlbum || this.finaleStarted || this.respawning) return;
    this.isPaused = true;
    audio.setPaused(true);
    if (this.comboHideTimer) { this.comboHideTimer.paused = true; }
    this.scene.launch('Pause', { zoneIndex: this.currentZone });
    this.scene.pause();
  }

  onShutdown() {
    document.removeEventListener('visibilitychange', this._onVisibility);
    this.events.off(Phaser.Scenes.Events.RESUME, this.onResume, this);
    this.weather?.destroy();
    this.fx?.clear();
    audio.setPaused(false);
  }

  // ─────────────────────────── ИГРОВОЙ ЦИКЛ ───────────────────────────

  update(time, delta) {
    if (this.inAlbum || this.isPaused) return;
    this.now = time;
    const dt = Math.min(delta, 50) / 1000;

    const c = this.readInputs();
    this.updateButtonVisuals(c);

    if (this.pendingRespawnAt && time >= this.pendingRespawnAt) {
      this.pendingRespawnAt = 0;
      this.respawn('hearts');
    }

    const body = this.player.body;
    const onGround = !!(body.blocked.down || body.touching.down);
    const locked = this.controlsLocked || this.respawning || time < this.hurtStunUntil;

    if (onGround) {
      if (!this.wasOnGround) this.onLand(time);
      this.lastGroundedAt = time;
    }

    // Прыжок: буфер и coyote time.
    if (c.jumpPressed && !locked) this.jumpBufferUntil = time + JUMP_BUFFER_MS;
    if (!locked && time <= this.jumpBufferUntil &&
        (onGround || time - this.lastGroundedAt <= COYOTE_MS) && !this.jumpActive) {
      this.doJump(time);
    }

    // Горизонтальное движение: разгон, инерция, торможение.
    let dir = 0;
    if (this.cinematicWalk) {
      dir = 1;
    } else if (!locked) {
      if (c.left) dir -= 1;
      if (c.right) dir += 1;
    }
    const accel = onGround ? PHYS.groundAccel : PHYS.airAccel;
    if (dir !== 0) {
      body.velocity.x = approach(body.velocity.x, dir * PHYS.maxSpeed, accel * dt);
      if (!this.cinematicWalk) this.facing = dir;
    } else {
      body.velocity.x = approach(body.velocity.x, 0, (onGround ? PHYS.groundDrag : PHYS.airDrag) * dt);
    }

    // Переменная высота прыжка и «обрезание» при отпускании.
    if (this.jumpActive) {
      if (body.velocity.y >= 0) {
        this.jumpActive = false;
        body.setGravityY(0);
      } else {
        body.setGravityY(c.jumpHeld ? PHYS.jumpHoldGravity : 0);
        if (!c.jumpHeld && body.velocity.y < PHYS.jumpCutVelocity) body.velocity.y = PHYS.jumpCutVelocity;
      }
    } else {
      body.setGravityY(0);
    }

    // Границы мира по горизонтали.
    if (this.player.x < 10) {
      this.player.x = 10;
      if (body.velocity.x < 0) body.velocity.x = 0;
    } else if (this.player.x > WORLD_W - 10) {
      this.player.x = WORLD_W - 10;
      if (body.velocity.x > 0) body.velocity.x = 0;
    }

    // Зона и фон.
    const zNow = this.level.zoneAt(this.player.x);
    if (zNow !== this.currentZone) {
      const prev = this.currentZone;
      this.currentZone = zNow;
      this.background.setZone(zNow, false);
      this.hudDirty = true;
      if (zNow > prev) {
        audio.sfx('whoosh');
        this.enterZonePresentation(zNow);
      } else {
        this.showZoneBanner(zNow);
      }
    }

    // Камера.
    const lookAhead = this.facing * 16 + clamp(body.velocity.x * 0.12, -18, 18);
    const camTarget = clamp(this.player.x - 150 + lookAhead, 0, WORLD_W - VIEW_W);
    this.cam.scrollX += (camTarget - this.cam.scrollX) * Math.min(1, dt * 6.5);
    if (this.cam.scrollX < 0) this.cam.scrollX = 0;
    if (this.cam.scrollX > WORLD_W - VIEW_W) this.cam.scrollX = WORLD_W - VIEW_W;
    this.background.update(this.cam.scrollX, dt);
    this.weather.update(dt, time);

    this.updateEnemies(time, dt);
    this.checkSprings(time, onGround);
    this.collectPickups(time);
    this.updateLampsAndMemory(time, onGround);
    this.checkEnemyHits(time);

    // Падение в провал.
    const feetNow = this.player.y + 22;
    if (!this.respawning && feetNow > 230) {
      this.respawn('fall');
    }

    // Автоходьба к финалу (после последнего воспоминания).
    if (this.cinematicWalk && !this.cinematicWalk.done && this.player.x >= this.cinematicWalk.targetX) {
      this.cinematicWalk.done = true;
      this.player.body.setVelocityX(0);
      const cb = this.cinematicWalk.cb;
      this.cinematicWalk = null;
      cb?.();
    }

    this.updatePlayerVisual(time, dt, onGround, c, locked);
    this.updateMemoryCards(time);
    this.fx.update(dt);
    if (this.hudDirty) this.updateHud();

    this.prevJumpHeld = c.jumpHeld;
    this.prevSeasonHeld = c.seasonHeld;
    this.prevFeetY = this.player.y + 22;
    this.prevVy = body.velocity.y;
    this.wasOnGround = onGround;
  }

  onLand(time) {
    const b = this.player.body;
    if (this.jumpActive) { this.jumpActive = false; b.setGravityY(0); }
    if (this.prevVy > 170) {
      const feet = this.player.y + 22;
      this.fx.burst(this.player.x, feet - 1, {
        texture: 'dust', colors: [0xe8f4ff, 0xbfdcff], count: 5,
        speed: [10, 38], angle: [-Math.PI * 0.95, -Math.PI * 0.05], gravity: 30, life: [220, 430], scale: [0.5, 1.1],
      });
    }
    if (this.combo > 0) {
      this.combo = 0;
    }
    this.lastDustAt = 0;
  }

  doJump(time) {
    const b = this.player.body;
    this.jumpActive = true;
    this.jumpBufferUntil = 0;
    this.lastGroundedAt = -1e9;
    b.setGravityY(PHYS.jumpHoldGravity);
    b.setVelocityY(PHYS.jumpVelocity);
    this.coyoteUsed = true;
    audio.sfx('jump');
    this.fx.burst(this.player.x, this.player.y + 22, {
      texture: 'dust', colors: [0xe6f2ff, 0xbfdcff], count: 4,
      speed: [12, 42], angle: [-Math.PI * 0.9, -Math.PI * 0.1], gravity: 30, life: [180, 360], scale: [0.5, 1],
    });
  }

  toggleSeason() {
    const next = this.season === 'winter' ? 'spring' : 'winter';
    this.season = next;
    gameState.season = next;
    this.background.setSeason(next);
    this.weather.setSeason(next);
    for (const b of this.bridgeVisuals) {
      b.ice.setVisible(next === 'winter');
      b.vine.setVisible(next === 'spring');
    }
    for (const e of this.enemies) {
      if (e.type === 'spiky' && e.marker && !e.dead) {
        e.marker.setTexture(next === 'spring' ? 'leaf_icon' : 'snowflake_icon').setDisplaySize(10, 10);
      }
    }
    audio.sfx('season');
    this.fx.burst(this.player.x, this.player.y - 8, {
      texture: next === 'spring' ? 'petal' : 'snow_big',
      colors: next === 'spring' ? [0xffc3d6, 0xffe29c, 0xcdeca8] : [0xffffff, 0xcbeaff, 0xa8d8ff],
      count: 20, speed: [25, 88], angle: [-Math.PI, 0], gravity: 65, life: [380, 780], scale: [0.7, 1.5],
    });
    this.cameras.main.shake(90, 0.0025);
    this.hudDirty = true;
    if (this.now - this.lastSeasonToastAt > 900) {
      this.lastSeasonToastAt = this.now;
      this.showToast(next === 'spring' ? 'ВЕСНА · лианы выросли, колючки уязвимы' : 'ЗИМА · лёд снова на месте', 1700);
    }
    this.updateHud();
  }

  // ─────────────────────────── ВРАГИ ───────────────────────────

  updateEnemies(time, dt) {
    const t = time / 1000;
    const pFeet = this.player.y + 22;
    for (const e of this.enemies) {
      if (e.dead) continue;
      const s = e.sprite;
      const dx = this.player.x - s.x;
      const dy = pFeet - s.y;

      if (e.type === 'grinch') {
        if (!e.nextDiveAt) e.nextDiveAt = time + 1000 + Math.random() * 900;
        const half = ((e.maxX - e.minX) * 0.5) || 22;
        const cx = (e.minX + e.maxX) * 0.5;
        const near = Math.abs(dx) < 88 && Math.abs(dy) < 84;
        if (near && time >= e.nextDiveAt && time >= e.cooldownUntil) {
          // Короткий выпад-наскок в сторону героини; потом гринч возвращается в небо.
          e.diveUntil = time + 780;
          e.nextDiveAt = time + 2300 + Math.random() * 1000;
          e.attackFlashUntil = time + 150;
        }
        const diving = time < e.diveUntil;
        let tx = cx + Math.sin(t * 1.05 + e.phase) * half * 0.85;
        let ty = e.baseY + Math.sin(t * 2.4 + e.phase) * (e.amp ?? 8);
        if (diving) {
          const gY = e.groundY ?? (e.baseY + 18);
          tx = clamp(this.player.x, e.minX, e.maxX);
          ty = clamp(pFeet + 2, e.baseY - 12, gY - 8);
        }
        s.x += (tx - s.x) * Math.min(1, dt * (diving ? 4.2 : 2.2));
        s.y += (ty - s.y) * Math.min(1, dt * (diving ? 4.2 : 2.9));
        s.flipX = diving ? dx < 0 : Math.cos(t * 1.05 + e.phase) < 0;
        // Лёгкое трепыхание и наклон — «анимация» полёта.
        s.angle = Math.sin(t * 12 + e.phase) * (diving ? 6 : 3.5);
        s.setScale(1 + Math.sin(t * 13 + e.phase) * 0.055, 1 - Math.sin(t * 13 + e.phase) * 0.05);
      } else if (e.type === 'icicle') {
        const onG = s.body.blocked.down;
        const near = Math.abs(dx) < 82 && Math.abs(dy) < 58;
        if (onG) {
          s.body.setVelocityX(0);
          s.angle = 0;
          if (time >= e.nextJumpAt && time >= e.cooldownUntil) {
            // Прыгун прыгает в сторону героини, если она рядом, иначе — туда-сюда по площадке.
            if (near) e.dir = Math.sign(dx) || e.dir || 1;
            else if (s.x <= e.minX + 2) e.dir = 1;
            else if (s.x >= e.maxX - 2) e.dir = -1;
            else if (!e.dir) e.dir = 1;
            s.body.setVelocityX(e.dir * (near ? 64 : 34));
            s.body.setVelocityY(-205);
            e.nextJumpAt = time + 850 + Math.random() * 650;
            e.attackFlashUntil = time + 150;
            this.fx.burst(s.x, s.y - 2, {
              texture: 'dust', colors: [0xe8f4ff, 0xc9e5ff], count: 4,
              speed: [10, 36], angle: [-Math.PI * 0.9, -Math.PI * 0.1], gravity: 30, life: [200, 400], scale: [0.5, 1],
            });
          }
          s.flipX = e.dir < 0;
        } else {
          s.angle = (e.dir || 1) * 6;
          if (s.x <= e.minX) { s.x = e.minX; s.body.setVelocityX(0); e.dir = 1; }
          else if (s.x >= e.maxX) { s.x = e.maxX; s.body.setVelocityX(0); e.dir = -1; }
        }
      } else {
        // Снежок / колючка: широкий патруль + короткие попытки наскока.
        if (!e.nextLungeAt) e.nextLungeAt = time + 700 + Math.random() * 900;
        const near = Math.abs(dx) < 72 && Math.abs(dy) < 44;
        if (near && time >= e.nextLungeAt && time >= e.cooldownUntil) {
          e.lungeUntil = time + 380;
          e.lungeDir = Math.sign(dx) || e.dir || 1;
          e.nextLungeAt = time + 1650 + Math.random() * 900;
          e.attackFlashUntil = time + 180;
          if (s.body.blocked.down) s.body.setVelocityY(-152);
          this.fx.burst(s.x, s.y - 2, {
            texture: 'dust', colors: [0xe8f4ff, 0xc9e5ff], count: 4,
            speed: [10, 38], angle: [-Math.PI * 0.9, -Math.PI * 0.1], gravity: 30, life: [200, 420], scale: [0.5, 1],
          });
        }
        const lunging = time < e.lungeUntil;
        let dir = e.dir || 1;
        if (lunging) dir = e.lungeDir || dir;
        else if (near) dir = Math.sign(dx) || dir;
        if (s.x <= e.minX) dir = 1;
        else if (s.x >= e.maxX) dir = -1;
        if (s.body.blocked.left) dir = 1;
        if (s.body.blocked.right) dir = -1;
        e.dir = dir;
        s.body.setVelocityX(dir * e.speed * (lunging ? 2.1 : near ? 1.35 : 0.9));
        s.flipX = e.dir < 0;
        if (e.type === 'spiky') s.angle += dt * 75 * dir;
        else s.angle = Math.sin(t * 7 + e.phase) * (lunging ? 9 : 4.2);
      }

      if (time < e.attackFlashUntil) {
        s.setTint(0xffd2c2);
      } else if (e.type !== 'grinch') {
        s.clearTint();
      }
      if (e.shadow) {
        e.shadow.x = s.x;
        if (e.type !== 'grinch') e.shadow.y = (e.groundY ?? s.y) + 1;
      }
      if (e.marker) {
        e.marker.x = s.x;
        e.marker.y = s.y - 39 + Math.sin(t * 3 + e.phase) * 1.2;
      }
    }
  }

  checkSprings(time, onGround) {
    const feet = this.player.y + 22;
    const vy = this.player.body.velocity.y;
    if (vy < -20) return;
    for (const sp of this.springs) {
      if (time < sp.cooldownUntil) continue;
      // Чуть более щедрое окно срабатывания, чтобы на медленном кадре не проскочить пружину.
      if (Math.abs(this.player.x - sp.x) > 18) continue;
      if (feet < sp.y - 8 || feet > sp.y + 5) continue;
      if (!onGround && vy <= 0 && Math.abs(feet - sp.y) > 3) continue;
      sp.cooldownUntil = time + 260;
      this.player.body.setGravityY(0);
      this.player.body.setVelocityY(sp.power);
      this.jumpActive = false;
      this.lastGroundedAt = -1e9;
      this.jumpBufferUntil = 0;
      this.wasOnGround = false;
      this.tweens.killTweensOf(sp.img);
      this.tweens.add({
        targets: sp.img, scaleY: 0.62, duration: 80, yoyo: true, ease: 'Quad.easeOut',
        onComplete: () => sp.img.setScale(1, 1),
      });
      audio.sfx('spring');
      this.fx.burst(sp.x, sp.y - 4, {
        texture: 'snow_big', colors: [0xffffff, 0xbfe8ff], count: 10,
        speed: [25, 80], angle: [-Math.PI, 0], gravity: 90, life: [280, 600], scale: [0.8, 1.6],
      });
      break;
    }
  }

  collectPickups(time) {
    const feet = this.player.y + 22;
    const px = this.player.x;
    for (const h of this.heartPickups) {
      if (h.taken) continue;
      if (Math.abs(px - h.x) > 13 || h.y < feet - 50 || h.y > feet + 5) continue;
      h.taken = true;
      h.img.destroy();
      const healed = healHeart(1);
      this.hudDirty = true;
      audio.sfx('heart');
      this.fx.burst(h.x, h.y, {
        texture: 'star_small', colors: [0xffe6a3, 0xffb8c8, 0xffffff], count: 6,
        speed: [15, 55], angle: [-Math.PI, 0], gravity: -25, life: [300, 580], scale: [0.55, 1.1], additive: true,
      });
      this.showFloatingHeart(h.x, h.y - 2, healed > 0 ? '+1' : '♥');
    }
    for (const s of this.secretPickups) {
      if (s.taken) continue;
      if (Math.abs(px - s.x) > 14 || s.y < feet - 54 || s.y > feet + 6) continue;
      s.taken = true;
      s.img.destroy();
      s.halo.destroy();
      addSecret(s.zone);
      healHeart(1);
      this.hudDirty = true;
      audio.sfx('secret');
      this.fx.burst(s.x, s.y, {
        texture: 'star', colors: [0xffe7a0, 0xfff4d2, 0xbdeaff], count: 14,
        speed: [20, 90], angle: [0, Math.PI * 2], gravity: 30, life: [450, 900], scale: [0.5, 1.2], additive: true,
      });
      this.showToast(`Секрет найден! ${s.name} ♥`, 1900);
    }
  }

  showFloatingHeart(x, y, label) {
    const heart = this.add.image(x, y, 'ui/heart').setDisplaySize(10, 10).setDepth(38);
    const t = pixelText(this, x, y - 13, label, { size: 8, color: '#ffe6a1', strokeThickness: 2 }).setDepth(38);
    this.tweens.add({
      targets: [heart, t], y: '-=22', alpha: 0, duration: 650, ease: 'Quad.easeOut',
      onComplete: () => { heart.destroy(); t.destroy(); },
    });
  }

  checkEnemyHits(time) {
    const px = this.player.x;
    const feet = this.player.y + 22;
    const vy = this.player.body.velocity.y;
    for (const e of this.enemies) {
      if (e.dead || time < e.cooldownUntil) continue;
      const s = e.sprite;
      if (Math.abs(px - s.x) > e.hitW / 2 + 7) continue;
      const top = s.y - e.hitH;
      if (feet < top || feet - 44 > s.y) continue;

      const fromAbove = vy > 20 && ((feet - top) <= 18 || this.prevFeetY <= top + 8);
      if (fromAbove) {
        if (e.type === 'spiky' && this.season !== 'spring') {
          // Колючка зимой неуязвима: мягко отскакиваем и подсказываем.
          this.player.body.setVelocityY(-190);
          this.player.body.setGravityY(0);
          this.jumpActive = false;
          this.lastGroundedAt = -1e9;
          this.jumpBufferUntil = 0;
          e.cooldownUntil = time + 450;
          audio.sfx('stomp');
          this.cameras.main.shake(80, 0.003);
          this.fx.burst(s.x, top + 6, {
            texture: 'snow_big', colors: [0xbfeaff, 0xffffff, 0x8ed3ff], count: 7,
            speed: [20, 65], angle: [-Math.PI, 0], gravity: 90, life: [260, 520], scale: [0.7, 1.3],
          });
          if (time - (this._lastSpikyHintAt ?? -1e9) > 1400) {
            this._lastSpikyHintAt = time;
            this.showToast('Колючка зимой не уязвима. Смени сезон на весну!', 1900);
            audio.sfx('gate');
          }
          continue;
        }
        this.defeatEnemy(e, time);
      } else if (time >= this.invincibleUntil && !this.respawning) {
        this.hurtPlayer(e, time);
      }
    }
  }

  defeatEnemy(e, time) {
    e.dead = true;
    e.cooldownUntil = time + 300;
    const s = e.sprite;
    if (s.body) {
      s.body.enable = false;
      s.body.setVelocity(0, 0);
    }
    if (e.marker) e.marker.setVisible(false);
    if (e.shadow) e.shadow.setVisible(false);

    this.combo += 1;
    if (this.combo > this.maxCombo) this.maxCombo = this.combo;
    if (this.maxCombo > gameState.maxCombo) gameState.maxCombo = this.maxCombo;

    // Отскок: чем длиннее комбо, тем выше.
    const bounce = PHYS.stompBounce - Math.min(24, Math.max(0, this.combo - 1) * 5);
    this.player.body.setVelocityY(bounce);
    this.player.body.setGravityY(0);
    this.jumpActive = false;
    this.lastGroundedAt = -1e9;
    this.jumpBufferUntil = 0;

    const top = s.y - e.hitH;
    audio.sfx('stomp');
    if (this.combo >= 2) {
      audio.sfx('combo', { combo: this.combo });
      this.showCombo(this.combo);
    }

    this.fx.burst(s.x, top + 12, {
      texture: 'snow_big', colors: [0xffffff, 0xd5efff, 0xa9d9ff], count: 13,
      speed: [28, 105], angle: [-Math.PI * 1.05, Math.PI * 0.05], gravity: 180, life: [330, 760], scale: [0.75, 1.8],
    });
    this.fx.burst(s.x, top + 10, {
      texture: 'star_small', colors: [0xffe6a3, 0xffb6c9, 0xbfeaff], count: 6,
      speed: [25, 80], angle: [0, Math.PI * 2], gravity: 60, life: [320, 620], scale: [0.5, 1.1], additive: true,
    });

    // «Сердечко» за победу: подлечивает на 1 (если не полное) и красиво улетает.
    const healed = healHeart(1);
    const reward = this.add.image(s.x, top - 2, 'ui/heart').setDisplaySize(11, 11).setDepth(38).setScale(0.5);
    this.tweens.add({
      targets: reward, y: top - 30, scale: 1, alpha: 0, duration: 720, ease: 'Quad.easeOut',
      onComplete: () => reward.destroy(),
    });
    if (healed > 0) this.hudDirty = true;

    // Сплющивание и исчезновение.
    this.tweens.add({
      targets: s,
      scaleY: 0.18, scaleX: 1.32, angle: e.dir < 0 ? -10 : 10, alpha: 0,
      y: s.y + 5, duration: 230, ease: 'Quad.easeOut',
      onComplete: () => s.destroy(),
    });

    const zs = this.zoneStates[e.zone];
    if (zs) {
      zs.defeated = Math.min(zs.total, zs.defeated + 1);
      this.hudDirty = true;
      if (!zs.ready && zs.defeated >= zs.total) {
        zs.ready = true;
        this.time.delayedCall(320, () => {
          if (this.finaleStarted) return;
          this.showToast('Все монстрики побеждены! Полароид ждёт у фонаря ♥', 2400);
          audio.sfx('gate');
        });
      }
    }
    if (this.hudDirty) this.updateHud();
  }

  hurtPlayer(e, time) {
    if (time < this.invincibleUntil || this.respawning) return;
    const dir = this.player.x < e.sprite.x ? -1 : 1;
    damageHeart(1);
    this.hudDirty = true;
    this.combo = 0;
    this.hideCombo();
    this.invincibleUntil = time + PHYS.invincibleMs;
    this.hurtStunUntil = time + 220;
    this.jumpActive = false;
    this.jumpBufferUntil = 0;
    this.lastGroundedAt = -1e9;
    const b = this.player.body;
    b.setGravityY(0);
    b.setVelocity(dir * PHYS.knockbackX, PHYS.knockbackY);
    audio.sfx('hurt');
    this.cameras.main.shake(150, 0.006);
    this.fx.burst(this.player.x, this.player.y - 6, {
      texture: 'star_small', colors: [0xffd4de, 0xffffff, 0xff9caf], count: 9,
      speed: [25, 80], angle: [0, Math.PI * 2], gravity: 120, life: [300, 600], scale: [0.6, 1.2],
    });
    this.showFloatingHeart(this.player.x, this.player.y - 32, '-1');
    if (gameState.hearts <= 0) {
      this.pendingRespawnAt = time + 360;
    }
    this.updateHud();
  }

  updateMemoryCards(time) {
    for (let i = 0; i < this.memoryLamps.length; i++) {
      const lamp = this.memoryLamps[i];
      if (!lamp?.card) continue;
      const zs = this.zoneStates[i];
      if (zs.memoryTaken) {
        lamp.card.setVisible(false);
        continue;
      }
      if (zs.ready) {
        lamp.card.angle = -4 + Math.sin(time * 0.022) * 7;
        lamp.card.y = -70 + Math.sin(time * 0.014) * 1.5;
      } else {
        lamp.card.angle = -4;
        lamp.card.y = -70;
      }
    }
  }

  // ─────────────────────────── ФОНАРИ, ПОЛАРОИД, БАРЬЕРЫ ───────────────────────────

  activateCheckpoint(lamp, silent = false) {
    const { data } = lamp;
    const firstTime = !lamp.lit;
    lamp.lit = true;
    lamp.data.active = true;
    this.checkpoint = { x: data.spawnX, y: data.spawnY };
    if (!silent && firstTime) {
      this.tweens.add({ targets: lamp.glow, alpha: 0.98, duration: 140, yoyo: true, ease: 'Sine.easeOut' });
      this.fx.burst(data.x, data.y - 46, {
        texture: 'star_small', colors: [0xffe5a0, 0xcfeeff, 0xffffff], count: 9,
        speed: [15, 55], angle: [-Math.PI, 0], gravity: -10, life: [320, 680], scale: [0.55, 1.1], additive: true,
      });
      audio.sfx('checkpoint');
      this.showToast('Фонарь зажжён — здесь ты очнёшься ♥', 1400);
    }
  }

  updateLampsAndMemory(time, onGround) {
    // Чекпоинты у фонарей.
    for (const lamp of this.lampObjects) {
      const dx = Math.abs(this.player.x - lamp.data.x);
      if (dx > 15 || Math.abs((this.player.y + 22) - lamp.data.y) > 24) continue;
      if (!lamp.lit) {
        const zs = this.zoneStates[lamp.data.zone];
        const silent = lamp.data.kind === 'memory' && zs.ready;
        this.activateCheckpoint(lamp, silent);
      }
    }

    const zi = this.currentZone;
    const zs = this.zoneStates[zi];
    const lamp = this.memoryLamps[zi];
    if (!lamp || zs.memoryTaken || this.respawning) return;
    const dx = Math.abs(this.player.x - lamp.data.x);

    if (zs.ready) {
      if (dx <= 26 && onGround && !this.inAlbum) {
        this.startMemory(zi);
      }
    } else if (dx <= 48) {
      if (time - this.lastMemoryHintAt > 2600) {
        this.lastMemoryHintAt = time;
        this.showToast(`Полароид ещё спрятан. Осталось монстриков: ${zs.total - zs.defeated}`, 1900);
      }
    }

    // Если игрок упёрся в сияющую завесу — объясняем, почему она не пускает.
    const barrier = this.barriers[zi];
    if (barrier && !barrier.open && this.player.x > barrier.x - 30 && time - this.lastBarrierHintAt > 3000) {
      this.lastBarrierHintAt = time;
      this.showToast('Сначала освободи воспоминание у фонаря ♥', 1700);
    }
  }

  startMemory(zoneIndex) {
    if (this.inAlbum) return;
    const zs = this.zoneStates[zoneIndex];
    if (!zs || zs.memoryTaken || zs.inAlbum || !zs.ready) return;
    zs.inAlbum = true;
    this.inAlbum = true;
    this.controlsLocked = true;
    this.player.body.setVelocityX(0);
    this.player.body.setGravityY(0);
    this.jumpActive = false;
    const lamp = this.memoryLamps[zoneIndex];
    this.activateCheckpoint(lamp, true);
    if (lamp?.card) lamp.card.setVisible(false);
    this.clearTransientUi();
    this.setUiVisible(false);

    const from = {
      x: lamp.data.x - this.cam.scrollX,
      y: lamp.data.y - 70,
    };
    this.scene.launch('Album', { zoneIndex, from });
    this.scene.pause();
  }

  onAlbumClosed(zoneIndex) {
    this.inAlbum = false;
    this.controlsLocked = false;
    const zs = this.zoneStates[zoneIndex];
    if (zs) {
      zs.inAlbum = false;
      zs.memoryTaken = true;
      zs.ready = true;
    }
    gameState.memories[zoneIndex] = true;
    const lamp = this.memoryLamps[zoneIndex];
    if (lamp) {
      lamp.lit = true;
      lamp.data.active = true;
      if (lamp.card) lamp.card.setVisible(false);
      this.checkpoint = { x: lamp.data.spawnX, y: lamp.data.spawnY };
    }
    this.setUiVisible(true);
    this.openBarrier(zoneIndex);
    this.hudDirty = true;
    this.updateHud();
    this.playJoy();
    this.showToast('Воспоминание сохранено ♥', 1900);
    audio.sfx('heart');

    if (zoneIndex >= this.zoneStates.length - 1) {
      this.controlsLocked = true;
      this.time.delayedCall(750, () => this.startFinaleWalk());
    }
  }

  openBarrier(zoneIndex) {
    const b = this.barriers[zoneIndex];
    if (!b || b.open) return;
    b.open = true;
    if (b.rect?.body) {
      b.rect.body.enable = false;
    }
    try { this.solids.remove(b.rect, true, true); } catch { /* уже удалён */ }
    this.fx.burst(b.x, b.y - 52, {
      texture: 'star_small', colors: [0xffe7a1, 0xfff3cb, 0xbdeaff], count: 20,
      speed: [25, 98], angle: [0, Math.PI * 2], gravity: 30, life: [420, 900], scale: [0.55, 1.3], additive: true,
    });
    this.tweens.add({
      targets: b.container, alpha: 0, scaleY: 1.25, duration: 380, ease: 'Quad.easeIn',
      onComplete: () => b.container.destroy(),
    });
    audio.sfx('gate');
  }

  startFinaleWalk() {
    if (this.finaleStarted) return;
    this.finaleStarted = true;
    this.controlsLocked = true;
    this.clearTransientUi();
    this.setUiVisible(false);
    this.hudDirty = true;
    this.cinematicWalk = {
      targetX: this.level.zones[5].base + 934,
      done: false,
      cb: () => {
        this.player.body.setVelocityX(0);
        this.fx.burst(this.player.x, this.player.y, {
          texture: 'star_small', colors: [0xffe6a3, 0xffc5d5, 0xffffff], count: 12,
          speed: [15, 60], angle: [-Math.PI, 0], gravity: 20, life: [500, 1000], scale: [0.6, 1.2], additive: true,
        });
        this.cameras.main.fadeOut(560, 5, 8, 22);
        this.cameras.main.once('camerafadeoutcomplete', () => {
          this.scene.start('Finale');
        });
      },
    };
    audio.sfx('whoosh');
  }

  playJoy() {
    const t = this.time.now;
    this.now = t;
    this.joyStart = t;
    this.joyUntil = t + 760;
    this.fx.burst(this.player.x, this.player.y - 18, {
      texture: 'ui/heart', colors: [0xffb3c2, 0xffe6a3, 0xffffff], count: 7,
      speed: [22, 58], angle: [-Math.PI * 1.05, Math.PI * 0.05], gravity: -34, life: [520, 950], scale: [0.35, 0.72],
      depthOffset: 2,
    });
    this.fx.burst(this.player.x, this.player.y - 24, {
      texture: 'star_small', colors: [0xffe6a3, 0xffffff], count: 8,
      speed: [20, 65], angle: [0, Math.PI * 2], gravity: 20, life: [420, 820], scale: [0.5, 1.05], additive: true,
    });
  }

  // ─────────────────────────── ВОЗВРАЩЕНИЕ К ФОНАРЮ ───────────────────────────

  respawn(reason = 'fall') {
    if (this.respawning) return;
    this.respawning = true;
    this.pendingRespawnAt = 0;
    this.controlsLocked = true;
    this.cinematicWalk = null;
    this.combo = 0;
    this.hideCombo();
    if (this.toastObj) { this.toastObj.destroy(); this.toastObj = null; }
    this.player.body.setVelocity(0, 0);
    this.player.body.setGravityY(0);
    this.player.body.enable = false;
    this.cameras.main.fadeOut(150, 5, 8, 22);
    this.cameras.main.once('camerafadeoutcomplete', () => {
      const cp = this.checkpoint || { x: 42, y: BASE_GROUND_Y };
      this.player.setPosition(cp.x, cp.y - 22);
      this.player.body.reset(cp.x, cp.y - 22);
      this.player.body.enable = true;
      this.player.body.setGravityY(0);
      this.player.body.setVelocity(0, 0);
      gameState.hearts = gameState.maxHearts;
      this.hudDirty = true;
      this.jumpActive = false;
      this.jumpBufferUntil = 0;
      this.lastGroundedAt = -1e9;
      this.invincibleUntil = this.now + 1200;
      this.hurtStunUntil = 0;
      this.prevFeetY = cp.y;
      this.prevVy = 0;
      this.wasOnGround = false;
      this.shadowY = cp.y;
      this.cam.scrollX = clamp(cp.x - 150, 0, WORLD_W - VIEW_W);
      this.background.update(this.cam.scrollX, 0);
      this.updateHud();
      this.cameras.main.fadeIn(260, 5, 9, 22);
      this.respawning = false;
      this.controlsLocked = false;
      this.prevJumpHeld = true;
      this.prevSeasonHeld = true;
      this.showToast(
        reason === 'fall' ? 'Осторожно! Фонарь вернул тебя на путь.' : 'Фонарь согрел тебя ♥ Попробуем ещё раз!',
        1900,
      );
    });
  }

  // ─────────────────────────── АНИМАЦИЯ ГЕРОИНИ ───────────────────────────

  updatePlayerVisual(time, dt, onGround, c, locked) {
    const feet = this.player.y + 22;
    const b = this.player.body;
    const vx = b.velocity.x;
    const vy = b.velocity.y;
    let yOff = 0;
    let sx = 1;
    let sy = 1;
    let angle = 0;
    let textureKey = 'char/girl';

    if (this.joyUntil > time && this.joyStart > 0) {
      // Радость: 4 процедурных фазы (кадров радости в исходниках нет).
      const phase = Math.min(3, Math.max(0, Math.floor(((time - this.joyStart) / 760) * 4)));
      const frames = [
        { y: -4, a: -5, sx: 0.96, sy: 1.06 },
        { y: 0, a: 0, sx: 1, sy: 1 },
        { y: -5, a: 5, sx: 0.95, sy: 1.07 },
        { y: 0, a: 0, sx: 1, sy: 1 },
      ];
      yOff = frames[phase].y;
      angle = frames[phase].a;
      sx = frames[phase].sx;
      sy = frames[phase].sy;
      this.walkCycle = 0;
    } else if (!onGround) {
      // Прыжок: 2 фазы — взлёт (вытягивание) и падение (сплюскивание).
      if (vy < 0) {
        sx = 0.93;
        sy = 1.08;
        angle = this.facing * 4;
      } else {
        sx = 1.05;
        sy = 0.94;
        angle = this.facing * 2;
      }
      angle += clamp(vx / PHYS.maxSpeed, -1, 1) * 3;
      this.walkCycle = 0;
    } else if (Math.abs(vx) > 16) {
      if (this.textures.exists('char/girl_walk_0')) {
        // Настоящий 8-кадровый цикл ходьбы (PixelLab); скорость шага зависит от разгона.
        this.runPhase = 0;
        this.walkCycle += dt * (8.5 + Math.abs(vx) * 0.035);
        textureKey = `char/girl_walk_${Math.floor(this.walkCycle) % 8}`;
        angle = this.facing * 1.2;
      } else {
        // Запасной вариант: 6 процедурных фаз покачивания/наклона.
        this.runPhase += dt * (8.5 + Math.abs(vx) * 0.04);
        const p = Math.floor(((this.runPhase % (Math.PI * 2)) / (Math.PI * 2)) * 6);
        const bob = [0, -1.7, -2.4, -1.1, 0, -1.5];
        const tilt = [2.4, 3.5, 3.0, 2.0, 2.6, 3.4];
        const stretch = [1.005, 1.03, 1.0, 0.99, 1.015, 1.04];
        yOff = bob[p];
        angle = this.facing * tilt[p];
        sy = stretch[p];
        sx = 1 - (stretch[p] - 1) * 0.6;
      }
      if (time - this.lastDustAt > PHYS.runDustMs) {
        this.lastDustAt = time;
        this.fx.burst(this.player.x - this.facing * 6, feet - 1, {
          texture: 'dust', colors: [0xe8f4ff, 0xc9e5ff], count: 2,
          speed: [8, 26], angle: [Math.PI * 0.65, Math.PI * 1.15], gravity: 25, life: [200, 380], scale: [0.5, 0.95],
        });
      }
    } else {
      // Покой: 2 фазы лёгкого дыхания.
      this.runPhase = 0;
      this.walkCycle = 0;
      const p = Math.floor(time / 650) % 2;
      yOff = p ? -1 : 0;
      sy = p ? 1.012 : 1;
    }

    if (this.hurtStunUntil > time) angle += this.facing * -6;
    if (locked && this.respawning) sx = sy = 1;

    if (this.girl.texture.key !== textureKey) this.girl.setTexture(textureKey);
    this.girl.setFlipX(this.facing < 0);
    this.girl.setPosition(Math.round(this.player.x), Math.round(feet + yOff));
    this.girl.setAngle(angle);
    this.girl.setScale(sx, sy);

    let alpha = 1;
    if (time < this.invincibleUntil && !this.respawning) {
      alpha = Math.floor(time / 75) % 2 === 0 ? 0.32 : 1;
    }
    this.girl.setAlpha(alpha);

    // Тень: на земле — под ногами; в воздухе — на последней опоре.
    if (onGround) this.shadowY = feet;
    this.girlShadow.x = Math.round(this.player.x);
    this.girlShadow.y = Math.round((onGround ? feet : this.shadowY) + 1);
    this.girlShadow.setAlpha(onGround ? 0.34 : 0.16);
    this.girlShadow.setDisplaySize(onGround ? 20 : 15, onGround ? 6 : 5);
    void c;
  }

  // ─────────────────────────── ОТЛАДКА / ТЕСТЫ ───────────────────────────

  debugTeleport(x, feetY = BASE_GROUND_Y, snapCamera = true) {
    const b = this.player.body;
    this.player.setPosition(x, feetY - 22);
    b.reset(x, feetY - 22);
    b.setVelocity(0, 0);
    b.setGravityY(0);
    if (snapCamera) {
      this.cam.scrollX = clamp(x - 150, 0, WORLD_W - VIEW_W);
      this.background.update(this.cam.scrollX, 0);
    }
    this.wasOnGround = false;
    this.jumpActive = false;
    this.jumpBufferUntil = 0;
    this.lastGroundedAt = -1e9;
    this.prevFeetY = feetY;
    this.prevVy = 0;
    this.shadowY = feetY;
    this.currentZone = this.level.zoneAt(x);
    this.background.setZone(this.currentZone, true);
    this.hudDirty = true;
    this.updateHud();
  }

  debugFinishEnemies(zoneIndex) {
    for (const e of this.enemies) {
      if (e.zone === zoneIndex && !e.dead) this.defeatEnemy(e, this.now || 0);
    }
  }
}
