import Phaser from 'phaser';
import { VIEW_W, VIEW_H } from '../constants.js';
import { audio } from '../../audio.js';
import { addPillButton, pixelText } from '../ui.js';
import { Weather } from '../weather.js';
import { gameState } from '../state.js';

export default class TitleScene extends Phaser.Scene {
  constructor() {
    super('Title');
  }

  create() {
    this.started = false;
    this.cameras.main.setBackgroundColor('#050916');
    this.cameras.main.fadeIn(450, 5, 9, 22);

    // Титульный фон — уютный зимний двор.
    this.add.image(0, 0, 'bg/title').setOrigin(0, 0).setDepth(0);

    // Плоские затемнения (без градиентов) для читаемости текста.
    this.add.rectangle(0, 0, VIEW_W, 110, 0x050a1c, 0.46).setOrigin(0, 0).setDepth(10);
    this.add.rectangle(0, 150, VIEW_W, 65, 0x050a1c, 0.58).setOrigin(0, 0).setDepth(10);

    // Тонкая пиксельная рамка-«открытка» вокруг заголовка.
    const frame = this.add.graphics().setDepth(11);
    frame.lineStyle(1, 0xffe3a3, 0.55);
    frame.strokeRect(26, 10, VIEW_W - 52, 96);
    frame.fillStyle(0xffe3a3, 0.8);
    for (const [hx, hy] of [[26, 10], [VIEW_W - 27, 10], [26, 105], [VIEW_W - 27, 105]]) {
      frame.fillRect(hx - 1, hy - 1, 4, 4);
    }

    const topLine = pixelText(this, VIEW_W / 2, 23, 'ИСТОРИЯ ОДНОГО ГОДА', {
      size: 8, color: '#cfdcff', strokeThickness: 2,
    }).setDepth(20);
    topLine.setAlpha(0.95);

    // Главный заголовок.
    const title = pixelText(this, VIEW_W / 2, 55, 'НАШ ГОД', {
      size: 32, color: '#ffe8a8', stroke: '#2a1b2f', strokeThickness: 8,
    }).setDepth(21);
    title.setShadow(3, 4, '#070a18', 1, true, true);
    title.setLetterSpacing(1);

    // Маленькие сердца по бокам заголовка.
    const heartL = this.add.image(54, 54, 'ui/heart').setDisplaySize(16, 16).setDepth(22);
    const heartR = this.add.image(VIEW_W - 54, 54, 'ui/heart').setDisplaySize(16, 16).setDepth(22);
    this.tweens.add({ targets: [heartL, heartR], y: 51, duration: 900, yoyo: true, repeat: -1, ease: 'Sine.easeInOut' });

    const sub = pixelText(this, VIEW_W / 2, 88, 'АСТАНА · 2026 → 2027', {
      size: 8, color: '#ffe3a3', strokeThickness: 2,
    }).setDepth(20);

    this.weather = new Weather(this, { mode: 'winter', depth: 700, wind: -8 });

    // Кнопка «Начать».
    this.startButton = addPillButton(this, {
      x: VIEW_W / 2 + 6,
      y: 132,
      label: 'НАЧАТЬ',
      depth: 1000,
      textSize: 10,
      onPress: () => this.startGame(),
    });

    const hint = pixelText(this, VIEW_W / 2, 165, 'КОСНИСЬ, ЧТОБЫ НАЧАТЬ', {
      size: 8, color: '#fff2d3', strokeThickness: 2,
    }).setDepth(1000);
    this.tweens.add({ targets: hint, alpha: { from: 1, to: 0.45 }, duration: 800, yoyo: true, repeat: -1, ease: 'Sine.easeInOut' });

    const soundHint = pixelText(this, VIEW_W / 2, 185, 'Звук включится после первого тапа', {
      size: 8, color: '#c3d2ee', strokeThickness: 2,
    }).setDepth(1000);
    soundHint.setAlpha(0.9);

    const footer = pixelText(this, VIEW_W / 2, 202, '← → бег  ·  ↑ прыжок  ·  сезон  ·  пауза', {
      size: 8, color: '#aebde0', strokeThickness: 2,
    }).setDepth(1000);
    footer.setAlpha(0.85);

    // Любой тап или Enter/Space запускает историю и открывает звук.
    this.input.on('pointerdown', () => this.startGame());
    this.input.keyboard.on('keydown-ENTER', () => this.startGame());
    this.input.keyboard.on('keydown-SPACE', () => this.startGame());

    // Звук: ставим тихую тему в очередь; зазвучит только после жеста (unlock).
    try {
      audio.setMuted(localStorage.getItem('nash-god-muted') === '1');
    } catch { /* localStorage может быть недоступен */ }
    audio.startMusic('title');

    this._onVisibility = () => {
      if (document.hidden) audio.setPaused(true);
      else if (this.scene.isActive()) audio.setPaused(false);
    };
    document.addEventListener('visibilitychange', this._onVisibility);
    this.events.once(Phaser.Scenes.Events.SHUTDOWN, () => {
      document.removeEventListener('visibilitychange', this._onVisibility);
      this.weather?.destroy();
    });
  }

  async startGame() {
    if (this.started) return;
    this.started = true;
    try {
      await audio.unlock();
    } catch { /* звук не критичен для запуска */ }
    audio.startMusic('explore');
    audio.sfx('start');
    gameState.reset();
    this.startButton?.setEnabled(false);
    this.cameras.main.fadeOut(340, 5, 9, 22);
    this.cameras.main.once('camerafadeoutcomplete', () => {
      this.scene.start('Game');
    });
  }

  update(time, delta) {
    this.weather?.update(Math.min(delta, 50) / 1000, time);
  }
}
