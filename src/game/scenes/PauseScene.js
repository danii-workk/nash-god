import Phaser from 'phaser';
import { VIEW_W, VIEW_H, pad2 } from '../constants.js';
import { audio } from '../../audio.js';
import { addDim, addPillButton, pixelText } from '../ui.js';
import { gameState } from '../state.js';
import { ZONE_DEFS } from '../level.js';

/** Пауза: оверлей поверх замороженной игры. */
export default class PauseScene extends Phaser.Scene {
  constructor() {
    super('Pause');
  }

  init(data) {
    this.zoneIndex = data?.zoneIndex ?? 0;
  }

  create() {
    this.closing = false;
    audio.setPaused(true);

    addDim(this, 0.8, 0, 0x040714);
    const panel = this.add.graphics().setDepth(5);
    panel.fillStyle(0x0b1431, 0.96);
    panel.fillRect(131, 3, 204, 208);
    panel.fillStyle(0x132047, 0.9);
    panel.fillRect(134, 6, 198, 202);
    panel.lineStyle(1, 0xffdfa0, 0.9);
    panel.strokeRect(133, 5, 200, 204);
    panel.fillStyle(0xffdfa0, 0.9);
    for (const [x, y] of [[131, 3], [335, 3], [131, 211], [335, 211]]) panel.fillRect(x - 1, y - 1, 4, 4);

    pixelText(this, VIEW_W / 2, 21, 'ПАУЗА', { size: 20, color: '#ffe8aa', strokeThickness: 4 }).setDepth(10);
    const zone = ZONE_DEFS[this.zoneIndex] || ZONE_DEFS[0];
    pixelText(this, VIEW_W / 2, 42, `${pad2(this.zoneIndex + 1)} · ${zone.name}`, { size: 8, color: '#cfdcff', strokeThickness: 2 }).setDepth(10);
    pixelText(this, VIEW_W / 2, 55, `СЕКРЕТЫ: ${gameState.secrets.length} / 6`, { size: 8, color: '#ffe3a3', strokeThickness: 2 }).setDepth(10);

    this.resumeButton = addPillButton(this, {
      x: VIEW_W / 2, y: 82, label: 'ПРОДОЛЖИТЬ', depth: 20, onPress: () => this.resumeGame(),
    });
    this.soundButton = addPillButton(this, {
      x: VIEW_W / 2, y: 126, label: audio.isMuted() ? 'ЗВУК: ВЫКЛ' : 'ЗВУК: ВКЛ', depth: 20,
      onPress: () => this.toggleSound(),
    });
    this.restartButton = addPillButton(this, {
      x: VIEW_W / 2, y: 170, label: 'НАЧАТЬ ЗАНОВО', depth: 20, onPress: () => this.restartGame(),
    });

    pixelText(this, VIEW_W / 2, 200, 'P / Esc — продолжить', { size: 8, color: '#9eb0d2', strokeThickness: 2 }).setDepth(10);

    this.input.keyboard.on('keydown-P', () => this.resumeGame());
    this.input.keyboard.on('keydown-ESC', () => this.resumeGame());
    this.input.keyboard.on('keydown-ENTER', () => this.resumeGame());

    this._onVisibility = () => {
      if (document.hidden) audio.setPaused(true);
    };
    document.addEventListener('visibilitychange', this._onVisibility);
    this.events.once(Phaser.Scenes.Events.SHUTDOWN, () => {
      document.removeEventListener('visibilitychange', this._onVisibility);
    });
  }

  toggleSound() {
    const muted = !audio.isMuted();
    audio.setMuted(muted);
    this.soundButton?.setLabel(muted ? 'ЗВУК: ВЫКЛ' : 'ЗВУК: ВКЛ');
  }

  resumeGame() {
    if (this.closing) return;
    this.closing = true;
    audio.setPaused(false);
    audio.sfx('ui');
    this.scene.stop();
    this.scene.resume('Game');
  }

  restartGame() {
    if (this.closing) return;
    this.closing = true;
    audio.setPaused(false);
    audio.startMusic('explore');
    gameState.reset();
    this.scene.stop('Game');
    this.scene.start('Game');
  }
}
