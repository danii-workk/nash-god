import Phaser from 'phaser';
import { VIEW_W, VIEW_H } from '../constants.js';
import { ALBUM_SCENES } from '../assets.js';
import { audio } from '../../audio.js';
import { pixelText } from '../ui.js';

const CARD_W = 280;
const CARD_H = 180;
const CARD_CY = 101;

const CONFETTI_COLORS = [0xffb8cd, 0xffe39c, 0xbfe8ff, 0xffffff, 0xb9e0a5, 0xd8c4ff];

/**
 * Альбом: полароид отклеивается от фонаря, летит к центру экрана,
 * проигрывает 4 кадра и ждёт тапа. Управление игрой на паузе.
 */
export default class AlbumScene extends Phaser.Scene {
  constructor() {
    super('Album');
  }

  init(data) {
    this.zoneIndex = data?.zoneIndex ?? 0;
    this.from = data?.from ?? { x: VIEW_W / 2, y: 100 };
    this.meta = ALBUM_SCENES[this.zoneIndex];
    this.hasFrames = !!this.meta && this.textures.exists(`${this.meta.prefix}_0`);
    this.phase = 'enter';
    this.canAdvance = false;
    this.closed = false;
    this.frame = 0;
    this.timers = [];
    this.frameLog = [];
    this.confetti = [];
    this.floaters = [];
    this.hintShown = false;
  }

  create() {
    this.audioPausedByVisibility = false;
    this._onVisibility = () => {
      if (document.hidden) {
        audio.setPaused(true);
        this.audioPausedByVisibility = true;
      } else if (this.audioPausedByVisibility) {
        this.audioPausedByVisibility = false;
        audio.setPaused(false);
      }
    };
    document.addEventListener('visibilitychange', this._onVisibility);
    this.events.once(Phaser.Scenes.Events.SHUTDOWN, () => {
      document.removeEventListener('visibilitychange', this._onVisibility);
      for (const t of this.timers) t?.remove?.(false);
      this.timers = [];
    });

    this.overlay = this.add.rectangle(0, 0, VIEW_W, VIEW_H, 0x040715, 0).setOrigin(0, 0).setDepth(0);
    this.tweens.add({ targets: this.overlay, fillAlpha: 0.82, duration: 300, ease: 'Sine.easeOut' });

    // Рассыпанные звёздочки за карточкой.
    for (let i = 0; i < 14; i++) {
      const x = 16 + ((i * 97) % (VIEW_W - 32));
      const y = 12 + ((i * 53) % 184);
      const star = this.add
        .image(x, y, i % 3 === 0 ? 'star_small' : 'px_white')
        .setDepth(2)
        .setAlpha(0.15 + ((i * 17) % 30) / 100)
        .setTint(i % 4 === 0 ? 0xffe6a3 : 0xd7e8ff);
      this.tweens.add({
        targets: star, alpha: { from: 0.08, to: 0.55 }, duration: 900 + i * 130,
        yoyo: true, repeat: -1, delay: i * 90, ease: 'Sine.easeInOut',
      });
    }

    this.hint = pixelText(this, VIEW_W / 2, 202, 'Коснись, чтобы продолжить', {
      size: 8, color: '#fff2d0', strokeThickness: 2,
    }).setDepth(50).setAlpha(0).setVisible(false);

    this.buildCard();

    // Вход: тряска на месте (уголок отклеивается), затем полёт к центру.
    this.card.setPosition(this.from.x, this.from.y).setScale(0.3).setAngle(-12).setAlpha(1);
    this.phase = 'peel';
    audio.sfx('whoosh');
    this.tweens.add({
      targets: this.card,
      x: this.from.x + 2.5,
      angle: -6,
      duration: 65,
      yoyo: true,
      repeat: 3,
      ease: 'Sine.easeInOut',
      onComplete: () => this.flyToCenter(),
    });

    this.input.on('pointerdown', this.tryAdvance, this);
    this.input.keyboard.on('keydown-SPACE', this.tryAdvance, this);
    this.input.keyboard.on('keydown-ENTER', this.tryAdvance, this);
  }

  buildCard() {
    const meta = this.meta;
    const placeholder = !this.hasFrames;
    const card = this.add.container(VIEW_W / 2, CARD_CY).setDepth(10);
    this.card = card;

    // Тень, тёмный контур, бумага полароида.
    card.add(this.add.rectangle(6, 8, CARD_W, CARD_H, 0x02040b, 0.45));
    card.add(this.add.rectangle(0, 0, CARD_W, CARD_H, 0x3a2a2c, 1));
    card.add(this.add.rectangle(0, 0, CARD_W - 4, CARD_H - 4, 0xf8e8c6, 1));
    card.add(this.add.rectangle(0, CARD_H / 2 - 8, CARD_W - 16, 3, 0xd6c096, 0.6));
    card.add(this.add.rectangle(-CARD_W / 2 + 5, 0, 2, CARD_H - 12, 0xfff3d5, 0.55));

    // Загнутый нижний правый уголок.
    const fold = this.add.graphics();
    fold.fillStyle(0xcbb48a, 1);
    fold.fillTriangle(CARD_W / 2 - 20, CARD_H / 2 - 3, CARD_W / 2 - 3, CARD_H / 2 - 20, CARD_W / 2 - 3, CARD_H / 2 - 3);
    fold.fillStyle(0xf3dfb8, 1);
    fold.fillTriangle(CARD_W / 2 - 20, CARD_H / 2 - 6, CARD_W / 2 - 6, CARD_H / 2 - 20, CARD_W / 2 - 20, CARD_H / 2 - 20);
    fold.lineStyle(1, 0x7a6546, 0.8);
    fold.lineBetween(CARD_W / 2 - 20, CARD_H / 2 - 4, CARD_W / 2 - 4, CARD_H / 2 - 20);
    card.add(fold);

    const isSquare = meta.frameW === meta.frameH;
    const pw = meta.frameW;
    const ph = meta.frameH;
    const photoCY = -18;

    if (placeholder) {
      // Слот для сцен 5/6, пока нет файла: тёмное окошко с сердцем.
      card.add(this.add.rectangle(0, photoCY, 248, ph, 0x131e3a, 1).setStrokeStyle(2, 0x7a684e, 0.9));
      const bigHeart = this.add.image(0, photoCY - 18, 'ui/heart').setDisplaySize(26, 26);
      card.add(bigHeart);
      card.add(pixelText(this, 0, photoCY + 10, 'СЛОТ ДЛЯ ФОТО', {
        size: 8, color: '#e5d4ae', strokeThickness: 0, shadow: false,
      }));
      card.add(pixelText(this, 0, photoCY + 28, '♥ появится позже ♥', {
        size: 8, color: '#9eafcf', strokeThickness: 0, shadow: false,
      }));
    } else {
      // Тёмная рамка и сама фотография.
      card.add(this.add.rectangle(0, photoCY, pw + 6, ph + 6, 0x2d2027, 1));
      card.add(this.add.rectangle(0, photoCY, pw + 2, ph + 2, 0xe5d1ab, 1));
      this.photo = this.add.image(0, photoCY, `${meta.prefix}_0`).setOrigin(0.5, 0.5);
      this.photo.setDisplaySize(pw, ph);
      card.add(this.photo);
    }

    // Для квадратной первой сцены — маленькие сердечки на полях.
    if (pw < 200 && !placeholder) {
      const spots = [
        [-84, -33, 11, -8], [-97, -17, 8, 7], [-82, 2, 9, -5],
        [84, -33, 11, 8], [97, -17, 8, -7], [82, 2, 9, 5],
      ];
      for (const [hx, hy, hs, ha] of spots) {
        const h = this.add.image(hx, photoCY + hy + 18, 'ui/heart').setDisplaySize(hs, hs).setAngle(ha).setAlpha(0.9);
        card.add(h);
      }
    }

    // Клейкая лента сверху.
    card.add(this.add.rectangle(-2, -CARD_H / 2 + 1, 58, 10, 0xe7d3aa, 0.88).setAngle(-2));
    card.add(this.add.rectangle(-2, -CARD_H / 2 + 1, 58, 3, 0xfaf0d6, 0.5).setAngle(-2));

    // Подпись рисует игра (Press Start 2P), а не картинка.
    let lines;
    if (placeholder) {
      lines = [meta.title, 'Скоро здесь появится', 'наше воспоминание...'];
    } else {
      lines = meta.lines;
    }
    this.captionText = pixelText(this, 0, 0, lines.join('\n'), {
      size: 8,
      color: '#3b2b2e',
      strokeThickness: 0,
      shadow: false,
      lineSpacing: 5,
      align: 'center',
    }).setOrigin(0.5, 0);
    this.captionText.y = lines.length >= 3 ? 42 : lines.length === 2 ? 53 : 62;
    card.add(this.captionText);

    // Точки-индикаторы кадров.
    this.dots = [];
    if (!placeholder) {
      for (let i = 0; i < 4; i++) {
        const dot = this.add.image(-18 + i * 12, 82, 'px_white').setDisplaySize(4, 4).setTint(0xd2bf99).setAlpha(0.55);
        card.add(dot);
        this.dots.push(dot);
      }
    }
  }

  flyToCenter() {
    if (this.closed) return;
    this.phase = 'fly';
    this.tweens.add({
      targets: this.card,
      x: VIEW_W / 2,
      y: CARD_CY,
      scaleX: 1,
      scaleY: 1,
      angle: -1.6,
      duration: 680,
      ease: 'Cubic.easeOut',
      onComplete: () => this.beginPlayback(),
    });
    audio.sfx('whoosh');
  }

  beginPlayback() {
    if (this.closed) return;
    this.phase = 'play';
    audio.sfx('memory');
    this.setFrame(0, true);

    if (!this.hasFrames) {
      // Слот-заглушка: сразу пауза и тап = дальше.
      this.phase = 'hold';
      this.timers.push(this.time.delayedCall(260, () => this.armAdvance()));
      return;
    }

    const interval = this.meta.interval;
    for (let i = 1; i < 4; i++) {
      this.timers.push(this.time.delayedCall(interval * i, () => {
        if (!this.closed && this.phase === 'play') {
          this.setFrame(i, false);
          if (i === 3) {
            this.phase = 'hold';
            // Небольшая пауза после последнего кадра — и только потом тап.
            this.timers.push(this.time.delayedCall(360, () => this.armAdvance()));
          }
        }
      }));
    }

    if (this.meta.confetti) {
      this.startConfetti();
      audio.sfx('heart');
    }
    // Сцены 5/6 — настоящие фото: добавляем тёплые парящие сердечки/искры.
    if (this.hasFrames && this.zoneIndex >= 4) {
      this.startFloaters();
    }
  }

  setFrame(i, initial = false) {
    if (!this.hasFrames) return;
    this.frame = i;
    const key = `${this.meta.prefix}_${i}`;
    if (this.photo && this.textures.exists(key)) this.photo.setTexture(key);
    if (this.photo) this.photo.setDisplaySize(this.meta.frameW, this.meta.frameH);
    for (let j = 0; j < this.dots.length; j++) {
      const active = j === i;
      const done = j < i;
      this.dots[j].setTint(active ? 0xffc35c : done ? 0xd8a85c : 0xd2bf99);
      this.dots[j].setAlpha(active ? 1 : done ? 0.85 : 0.45);
      this.dots[j].setDisplaySize(active ? 5 : 4, active ? 5 : 4);
    }
    if (initial) this.frameLog = [{ frame: i, at: this.time.now, phase: this.phase }];
    else this.frameLog.push({ frame: i, at: this.time.now, phase: this.phase });
    if (i === 3 && this.meta.confetti) audio.sfx('heart');
  }

  armAdvance() {
    if (this.closed || this.canAdvance) return;
    this.canAdvance = true;
    this.phase = 'wait';
    if (!this.hintShown) {
      this.hintShown = true;
      this.hint.setVisible(true).setAlpha(0);
      this.tweens.add({
        targets: this.hint,
        alpha: { from: 0.35, to: 1 },
        duration: 800,
        yoyo: true,
        repeat: -1,
        ease: 'Sine.easeInOut',
      });
    }
  }

  tryAdvance() {
    if (this.closed || !this.canAdvance) return;
    this.closeAlbum();
  }

  closeAlbum() {
    if (this.closed) return;
    this.closed = true;
    this.canAdvance = false;
    audio.sfx('ui');
    this.tweens.add({ targets: this.card, y: this.card.y - 8, alpha: 0, scaleX: 0.94, scaleY: 0.94, duration: 180, ease: 'Quad.easeIn' });
    this.tweens.add({ targets: this.overlay, fillAlpha: 0, duration: 190, ease: 'Quad.easeIn' });
    this.tweens.add({ targets: this.hint, alpha: 0, duration: 120 });
    this.time.delayedCall(195, () => {
      const game = this.scene.get('Game');
      this.scene.stop();
      this.scene.resume('Game');
      game?.onAlbumClosed?.(this.zoneIndex);
    });
  }

  startConfetti() {
    for (let i = 0; i < 42; i++) {
      const img = this.add
        .image(Math.random() * VIEW_W, -10 - Math.random() * 160, i % 3 === 0 ? 'px_tall' : 'px_white')
        .setDepth(25)
        .setTint(CONFETTI_COLORS[i % CONFETTI_COLORS.length])
        .setScale(1.2 + Math.random() * 1.2)
        .setAlpha(0.88);
      this.confetti.push({
        img,
        vy: 34 + Math.random() * 46,
        vx: -16 + Math.random() * 32,
        phase: Math.random() * Math.PI * 2,
        sway: 8 + Math.random() * 16,
        spin: -3 + Math.random() * 6,
      });
    }
  }

  startFloaters() {
    for (let i = 0; i < 12; i++) {
      const isHeart = i % 3 !== 0;
      const img = this.add
        .image(24 + Math.random() * (VIEW_W - 48), 20 + Math.random() * 190, isHeart ? 'ui/heart' : 'star_small')
        .setDepth(24)
        .setAlpha(0.35 + Math.random() * 0.35)
        .setScale((isHeart ? 0.45 : 0.9) + Math.random() * 0.25)
        .setAngle(-14 + Math.random() * 28);
      this.floaters.push({
        img,
        vy: -(8 + Math.random() * 12),
        drift: 5 + Math.random() * 9,
        phase: Math.random() * Math.PI * 2,
      });
    }
  }

  update(time, delta) {
    const dt = Math.min(delta, 50) / 1000;

    // Покачивание полароида для сцены 2_walk (и мягкое после полёта).
    if (this.card && (this.phase === 'hold' || this.phase === 'wait' || (this.phase === 'play' && this.hasFrames))) {
      if (this.meta.sway) {
        this.card.x = VIEW_W / 2 + Math.sin(time * 0.0115) * 2.2;
        this.card.y = CARD_CY + Math.sin(time * 0.014) * 2.0;
        this.card.angle = -1.6 + Math.sin(time * 0.0105) * 3.2;
      }
    }

    if (this.meta.confetti && this.confetti.length && (this.phase === 'play' || this.phase === 'hold' || this.phase === 'wait')) {
      for (const c of this.confetti) {
        c.img.y += c.vy * dt;
        c.img.x += (c.vx + Math.sin(time * 0.002 + c.phase) * c.sway) * dt;
        c.img.rotation += c.spin * dt;
        if (c.img.y > VIEW_H + 8) {
          c.img.y = -8 - Math.random() * 24;
          c.img.x = Math.random() * VIEW_W;
        }
      }
    }

    if (this.floaters.length && (this.phase === 'play' || this.phase === 'hold' || this.phase === 'wait')) {
      for (const f of this.floaters) {
        f.img.y += f.vy * dt;
        f.img.x += Math.sin(time * 0.0012 + f.phase) * f.drift * dt;
        if (f.img.y < -10) {
          f.img.y = VIEW_H + 8;
          f.img.x = 24 + Math.random() * (VIEW_W - 48);
        }
      }
    }
  }
}
