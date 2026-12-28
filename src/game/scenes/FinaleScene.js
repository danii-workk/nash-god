import Phaser from 'phaser';
import { VIEW_W, VIEW_H, clamp } from '../constants.js';
import { audio } from '../../audio.js';
import { addPillButton, pixelText } from '../ui.js';
import { PixelParticles } from '../particles.js';
import { Weather } from '../weather.js';
import { gameState } from '../state.js';

const FEET_Y = 197;
const BOY_X = 128;
const GIRL_STAND_X = 168;
const COUPLE_X = 148;
const PORTAL_X = 390;
const PORTAL_Y = 123;

const FIREWORK_COLORS = [
  [0xffe6a0, 0xfff5d2, 0xffc76a],
  [0xffb3c8, 0xffe6ef, 0xff7f9f],
  [0xbfe8ff, 0xffffff, 0x8ed3ff],
  [0xcdeca8, 0xfff2b3, 0xa8e07a],
  [0xd8c4ff, 0xffe6ff, 0xb79cff],
];

/**
 * Финал у Байтерека.
 * Автоходьба → печатающееся облачко → «Взять за руки» → портал 2027 →
 * уход вдвоём → фейерверк и «Пройти ещё раз».
 */
export default class FinaleScene extends Phaser.Scene {
  constructor() {
    super('Finale');
  }

  create() {
    this.phase = 'enter';
    this.heroX = -26;
    this.walkT = 0;
    this.walkFrameT = 0;
    this.typed = 0;
    this.lastTypeTick = 0;
    this.fullDialogue = 'Спасибо за этот год. Я люблю тебя ♥';
    this.line1 = 'Спасибо за этот год.';
    this.line2 = 'Я люблю тебя ♥';
    this.nextTypeAt = 0;
    this.portalFrameT = 0;
    this.portalFrame = 0;
    this.nextPortalSpark = 0;
    this.nextFireworkAt = 0;
    this.canPress = false;
    this.finaleDone = false;
    this.replayShown = false;

    this.cameras.main.setBackgroundColor('#050916');
    this.cameras.main.fadeIn(600, 5, 9, 22);

    // Задник: Байтерек, огни, зима.
    this.bg = this.add.image(0, 0, 'bg/finale').setOrigin(0, 0).setDepth(0);

    // Снежная площадка, на которой стоят герои.
    const snowTop = this.add.tileSprite(0, FEET_Y, VIEW_W, 16, 'tile/ground_top').setOrigin(0, 0).setDepth(4);
    const snowFill = this.add.tileSprite(0, FEET_Y + 16, VIEW_W, 10, 'tile/ground_fill').setOrigin(0, 0).setDepth(4);
    void snowTop; void snowFill;
    // Мягкий тёмный край снизу, чтобы площадка не спорила с HUD/кнопкой.
    this.add.rectangle(0, FEET_Y - 1, VIEW_W, 1, 0xbcd9f2, 0.35).setOrigin(0, 0).setDepth(5);
    this.add.tileSprite(0, 203, VIEW_W, 12, 'bg/foreground').setOrigin(0, 0).setDepth(6).setAlpha(0.95);

    this.weather = new Weather(this, { mode: 'winter', depth: 900, wind: -8 });
    this.fx = new PixelParticles(this, { depth: 35 });
    this.fxEnd = new PixelParticles(this, { depth: 930 });

    // Тени.
    this.shadowCouple = this.add.image(COUPLE_X, FEET_Y + 2, 'shadow').setDisplaySize(32, 6).setDepth(18).setAlpha(0.34).setVisible(false);
    this.shadowBoy = this.add.image(BOY_X, FEET_Y + 2, 'shadow').setDisplaySize(19, 6).setDepth(18).setAlpha(0.34);
    this.shadowGirl = this.add.image(this.heroX, FEET_Y + 2, 'shadow').setDisplaySize(19, 6).setDepth(18).setAlpha(0.34);

    // Герой ждёт (boy.png смотрит влево, поэтому отражаем — он смотрит на неё).
    this.boy = this.add.sprite(BOY_X, FEET_Y, 'char/boy').setOrigin(0.5, 1).setDepth(22).setFlipX(true);
    this.girl = this.add.sprite(this.heroX, FEET_Y, 'char/girl').setOrigin(0.5, 1).setDepth(23);
    this.couple = this.add.sprite(COUPLE_X, FEET_Y, 'char/couple_hands').setOrigin(0.5, 1).setDepth(23).setVisible(false);

    // Облачко с признанием (появляется после автоходьбы).
    this.bubble = this.add.image(225, 56, 'ui/bubble').setDisplaySize(240, 109).setDepth(950).setAlpha(0);
    this.dialogLine1 = pixelText(this, 225, 42, '', {
      size: 8, color: '#243654', strokeThickness: 0, shadow: false,
    }).setDepth(960).setAlpha(0);
    this.dialogLine2 = pixelText(this, 225, 62, '', {
      size: 8, color: '#243654', strokeThickness: 0, shadow: false,
    }).setDepth(960).setAlpha(0);

    // Кнопка «Взять за руки» — появится после печати.
    this.handsButton = addPillButton(this, {
      x: 354, y: 176, label: 'ВЗЯТЬ ЗА РУКИ', depth: 1000, textSize: 8,
      onPress: () => this.takeHands(),
    });
    this.handsButton.container.setAlpha(0).setVisible(false);
    this.handsButton.bg.disableInteractive();

    // Портал (создаётся при взятии за руки).
    this.portal = null;
    this.portalSwirl = null;
    this.portalText = null;
    this.endingRoot = null;
    this.replayButton = null;

    this.input.keyboard.on('keydown-ENTER', () => this.onKeyAdvance());
    this.input.keyboard.on('keydown-SPACE', () => this.onKeyAdvance());

    this._onVisibility = () => {
      if (document.hidden) audio.setPaused(true);
      else audio.setPaused(false);
    };
    document.addEventListener('visibilitychange', this._onVisibility);
    this.events.once(Phaser.Scenes.Events.SHUTDOWN, () => {
      document.removeEventListener('visibilitychange', this._onVisibility);
      this.weather?.destroy();
      this.fx?.clear();
      this.fxEnd?.clear();
    });

    audio.startMusic('finale');
    audio.sfx('whoosh');

    // Небольшая пауза после затемнения — и автоходьба.
    this.time.delayedCall(650, () => {
      if (this.phase === 'enter') this.phase = 'walkin';
    });
  }

  onKeyAdvance() {
    if (this.phase === 'ready') this.takeHands();
    else if (this.phase === 'ending') this.replay();
  }

  // ─────────────────────────── АВТОХОДЬБА И ДИАЛОГ ───────────────────────────

  beginDialogue() {
    this.phase = 'greet';
    this.heroX = GIRL_STAND_X;
    this.girl.setTexture('char/girl');
    this.girl.x = GIRL_STAND_X;
    this.girl.y = FEET_Y;
    this.girl.setAngle(0);
    this.girl.setScale(1, 1);
    // Она подходит и поворачивается к нему — в этот момент они смотрят друг на друга.
    this.girl.setFlipX(true);
    // Он ждёт её с протянутой рукой.
    this.boy.setTexture('char/boy_offer').setFlipX(false);
    this.tweens.add({ targets: this.bubble, alpha: 1, duration: 350, ease: 'Sine.easeOut' });
    this.tweens.add({ targets: [this.dialogLine1, this.dialogLine2], alpha: 1, duration: 250, ease: 'Sine.easeOut' });
    this.time.delayedCall(420, () => {
      this.phase = 'typing';
      this.typed = 0;
      this.nextTypeAt = this.time.now + 200;
    });
  }

  updateTyping(time) {
    if (time < this.nextTypeAt) return;
    const len = this.fullDialogue.length;
    if (this.typed >= len) {
      this.phase = 'ready';
      this.showHandsButton();
      return;
    }
    const prev = this.typed;
    this.typed += 1;
    const p = this.typed;
    // Пробел между строками не печатается — он остаётся только в полной строке.
    const l1 = p <= this.line1.length ? this.fullDialogue.slice(0, p) : this.line1;
    const l2 = p > this.line1.length + 1 ? this.fullDialogue.slice(this.line1.length + 1, p) : '';
    this.dialogLine1.setText(l1);
    this.dialogLine2.setText(l2);
    if (p - this.lastTypeTick >= 2 || p === len) {
      this.lastTypeTick = p;
      audio.sfx('type');
    }
    // Маленькая пауза после точки, как в живой речи.
    const pauseAfterPeriod = p === this.line1.length;
    this.nextTypeAt = time + (pauseAfterPeriod ? 240 : 44);
    if (p >= len) {
      this.phase = 'ready';
      this.time.delayedCall(160, () => this.showHandsButton());
    }
    void prev;
  }

  showHandsButton() {
    if (this.canPress || this.phase === 'hands' || this.phase === 'portal' || this.phase === 'ending') return;
    this.canPress = true;
    this.handsButton.container.setVisible(true).setScale(0.7).setAlpha(0);
    this.handsButton.bg.setInteractive({ useHandCursor: true });
    this.tweens.add({ targets: this.handsButton.container, alpha: 1, scale: 1, duration: 260, ease: 'Back.easeOut' });
    audio.sfx('heart');
  }

  // ─────────────────────────── ВЗЯТЬ ЗА РУКИ → ПОРТАЛ ───────────────────────────

  takeHands() {
    if (!this.canPress || this.phase !== 'ready') return;
    this.canPress = false;
    this.phase = 'hands';
    this.handsButton.bg.disableInteractive();
    this.tweens.add({ targets: this.handsButton.container, alpha: 0, duration: 200, ease: 'Quad.easeIn' });
    this.tweens.add({ targets: [this.bubble, this.dialogLine1, this.dialogLine2], alpha: 0, duration: 300, ease: 'Quad.easeIn' });
    audio.sfx('heart');
    this.fx.burst(150, FEET_Y - 55, {
      texture: 'ui/heart', colors: [0xffb3c2, 0xffe6a3, 0xffffff], count: 10,
      speed: [24, 62], angle: [-Math.PI * 1.05, Math.PI * 0.05], gravity: -36, life: [550, 1000], scale: [0.35, 0.78],
    });
    this.fx.burst(150, FEET_Y - 52, {
      texture: 'star_small', colors: [0xffe6a3, 0xffffff], count: 8,
      speed: [20, 70], angle: [0, Math.PI * 2], gravity: 20, life: [400, 800], scale: [0.5, 1.05], additive: true,
    });

    this.time.delayedCall(280, () => {
      if (this.phase !== 'hands') return;
      this.phase = 'holding';
      this.boy.setVisible(false);
      this.girl.setVisible(false);
      this.shadowBoy.setVisible(false);
      this.shadowGirl.setVisible(false);
      this.couple.setVisible(true).setAlpha(0).setPosition(148, FEET_Y);
      this.shadowCouple.setVisible(true);
      this.tweens.add({ targets: this.couple, alpha: 1, duration: 160 });
      this.openPortal();
    });
  }

  openPortal() {
    audio.sfx('portal');
    this.portal = this.add.container(PORTAL_X, PORTAL_Y).setDepth(15).setAlpha(0).setScale(0.2);
    this.portalSwirl = this.add.image(0, 0, 'ui/portal_0').setDisplaySize(112, 112);
    this.portalText = pixelText(this, 0, 1, '2027', {
      size: 16, color: '#fff0b8', stroke: '#2c1a43', strokeThickness: 5,
    });
    this.portalText.setShadow(1, 2, '#080b1e', 1, true, true);
    this.portal.add([this.portalSwirl, this.portalText]);
    this.tweens.add({ targets: this.portal, alpha: 1, scale: 1, duration: 420, ease: 'Back.easeOut' });
    this.cameras.main.shake(180, 0.0025);
    this.fx.burst(PORTAL_X, PORTAL_Y, {
      texture: 'star_small', colors: [0xffe7b0, 0xffc7d9, 0xc8e9ff, 0xffffff], count: 22,
      speed: [30, 105], angle: [0, Math.PI * 2], gravity: 0, life: [500, 1000], scale: [0.55, 1.3], additive: true,
    });

    // Идут вдвоём к порталу и растворяются в нём.
    this.time.delayedCall(520, () => {
      if (this.phase !== 'holding') return;
      this.phase = 'portal';
      this.tweens.add({
        targets: this.couple,
        x: PORTAL_X - 8,
        duration: 2100,
        ease: 'Sine.easeInOut',
        onUpdate: () => {
          this.shadowCouple.x = this.couple.x;
        },
      });
      this.tweens.add({
        targets: [this.couple, this.shadowCouple],
        alpha: 0,
        duration: 360,
        delay: 1820,
        ease: 'Quad.easeIn',
      });
      this.time.delayedCall(2220, () => {
        if (this.phase !== 'portal') return;
        this.fx.burst(PORTAL_X, PORTAL_Y, {
          texture: 'star', colors: [0xffe7b0, 0xffc7d9, 0xc8e9ff, 0xffffff], count: 30,
          speed: [30, 130], angle: [0, Math.PI * 2], gravity: 10, life: [550, 1150], scale: [0.5, 1.4], additive: true,
        });
        audio.sfx('firework');
        this.cameras.main.flash(260, 255, 238, 194);
        this.time.delayedCall(320, () => this.showEnding());
      });
    });
  }

  // ─────────────────────────── ФИНАЛЬНЫЙ ЭКРАН 2027 ───────────────────────────

  showEnding() {
    if (this.phase === 'ending') return;
    this.phase = 'ending';
    this.replayShown = false;
    audio.startMusic('ending');
    audio.sfx('firework');

    // Панорама с «2027» из ui_kit — медленно плывёт.
    const root = this.add.container(0, 0).setDepth(500).setAlpha(0);
    this.endingRoot = root;
    // Уменьшаем панораму чуть сильнее, чтобы «2027» целиком помещалось над кнопкой.
    const bg = this.add.image(-246, 0, 'bg/ending_panorama').setOrigin(0, 0);
    bg.setDisplaySize(930, 170);
    root.add(bg);
    root.add(this.add.rectangle(0, 170, VIEW_W, 45, 0x040816, 1).setOrigin(0, 0));
    root.add(this.add.rectangle(0, 164, VIEW_W, 51, 0x040816, 0.82).setOrigin(0, 0));
    root.add(this.add.rectangle(0, 163, VIEW_W, 1, 0xffdfa0, 0.45).setOrigin(0, 0));
    this.endingBg = bg;
    this.tweens.add({ targets: root, alpha: 1, duration: 480, ease: 'Sine.easeOut' });
    this.tweens.add({ targets: bg, x: -292, duration: 10000, ease: 'Sine.easeInOut', yoyo: true, repeat: -1 });

    this.replayButton = addPillButton(this, {
      x: VIEW_W / 2 + 6, y: 192, label: 'ПРОЙТИ ЕЩЁ РАЗ', depth: 1000, textSize: 8,
      onPress: () => this.replay(),
    });
    this.replayButton.container.setAlpha(0);
    this.tweens.add({ targets: this.replayButton.container, alpha: 1, duration: 400, delay: 520, ease: 'Sine.easeOut' });
    this.replayShown = true;
    this.nextFireworkAt = this.time.now + 140;
    this.spawnFirework();
  }

  spawnFirework() {
    if (this.phase !== 'ending') return;
    const palette = FIREWORK_COLORS[Math.floor(Math.random() * FIREWORK_COLORS.length)];
    const cx = 46 + Math.random() * 374;
    const cy = 28 + Math.random() * 86;
    this.fxEnd.burst(cx, cy, {
      texture: Math.random() < 0.35 ? 'star' : 'star_small',
      colors: palette,
      count: 18 + Math.floor(Math.random() * 14),
      speed: [34, 102],
      angle: [0, Math.PI * 2],
      gravity: 34,
      drag: 0.9,
      life: [650, 1300],
      scale: [0.45, 1.2],
      additive: true,
    });
    // Короткий сверкающий «хвост» в центре.
    this.fxEnd.burst(cx, cy, {
      texture: 'px_white', colors: [0xffffff, ...palette], count: 7,
      speed: [15, 55], angle: [0, Math.PI * 2], gravity: 20, drag: 0.6, life: [280, 650], scale: [0.7, 1.6], additive: true,
    });
    audio.sfx('firework');
  }

  replay() {
    if (this.phase !== 'ending' || this.finaleDone) return;
    this.finaleDone = true;
    audio.sfx('click');
    audio.startMusic('explore');
    audio.setPaused(false);
    gameState.reset();
    this.scene.start('Game');
  }

  // ─────────────────────────── ЦИКЛ ───────────────────────────

  update(time, delta) {
    const dt = Math.min(delta, 50) / 1000;
    this.weather.update(dt, time);

    if (this.phase === 'enter') {
      // ждём затемнение/вступление
    } else if (this.phase === 'walkin') {
      this.walkT += dt;
      this.walkFrameT += dt * 10.5;
      this.heroX += 82 * dt;
      if (this.heroX >= GIRL_STAND_X) {
        this.heroX = GIRL_STAND_X;
        this.beginDialogue();
        this.shadowGirl.x = this.heroX;
      } else {
        this.girl.x = this.heroX;
        this.girl.y = FEET_Y + Math.round(Math.sin(this.walkT * 11) * 1.5);
        const walkKey = `char/girl_walk_${Math.floor(this.walkFrameT) % 8}`;
        if (this.textures.exists(walkKey) && this.girl.texture.key !== walkKey) this.girl.setTexture(walkKey);
        this.girl.setAngle(1.5);
        this.girl.setScale(1, 1);
        this.shadowGirl.x = this.heroX;
      }
    } else if (this.phase === 'greet' || this.phase === 'typing' || this.phase === 'ready') {
      // Лёгкое дыхание героев, пока облачко печатает.
      const b1 = Math.sin(time * 0.0021);
      this.boy.y = FEET_Y + (b1 > 0 ? -1 : 0);
      this.girl.y = FEET_Y + (Math.sin(time * 0.0024 + 1) > 0 ? -1 : 0);
      this.girl.setAngle(0);
      this.girl.y = FEET_Y;
      this.girl.setScale(1, 1);
      if (this.phase === 'typing') this.updateTyping(time);
    } else if (this.phase === 'hands' || this.phase === 'holding' || this.phase === 'portal') {
      // Покачивание пары при ходьбе.
      if (this.couple.visible) {
        const moving = this.phase === 'portal';
        this.couple.y = FEET_Y + (moving ? Math.round(Math.sin(time * 0.018) * 1.4) : 0);
        this.couple.angle = moving ? Math.sin(time * 0.014) * 2.2 : 0;
      }
      if (this.boy.visible) this.boy.y = FEET_Y + (Math.sin(time * 0.004) > 0 ? -1 : 0);
    }

    // Портал: смена кадров-вихрей, вращение, искры.
    if (this.portal && this.portal.active) {
      this.portalFrameT += delta;
      if (this.portalFrameT >= 85) {
        this.portalFrameT = 0;
        this.portalFrame = (this.portalFrame + 1) % 6;
        this.portalSwirl.setTexture(`ui/portal_${this.portalFrame}`);
        this.portalSwirl.setDisplaySize(112, 112);
      }
      this.portalSwirl.angle += dt * 55;
      const pulse = 1 + Math.sin(time * 0.006) * 0.035;
      this.portalSwirl.setScale(pulse);
      if (time >= this.nextPortalSpark) {
        this.nextPortalSpark = time + 75;
        const a = Math.random() * Math.PI * 2;
        const r = 48 + Math.random() * 20;
        this.fx.burst(PORTAL_X + Math.cos(a) * r, PORTAL_Y + Math.sin(a) * r * 0.9, {
          texture: Math.random() < 0.4 ? 'star' : 'star_small',
          colors: [0xffe7b0, 0xffc7d9, 0xc8e9ff, 0xffffff], count: 1,
          speed: [6, 22], angle: [0, Math.PI * 2], gravity: -8, life: [300, 700], scale: [0.4, 0.95], additive: true,
        });
      }
    }

    // Фейерверк на финальном экране.
    if (this.phase === 'ending' && time >= this.nextFireworkAt) {
      this.nextFireworkAt = time + 360 + Math.random() * 420;
      this.spawnFirework();
      if (Math.random() < 0.42) this.time.delayedCall(170, () => { if (this.phase === 'ending') this.spawnFirework(); });
    }

    this.fx.update(dt);
    this.fxEnd.update(dt);
    if (this.endingRoot && this.phase === 'ending') {
      // Лёгкое мерцание панорамы не нужно — она просто плывёт.
    }
    void clamp;
  }
}
