import Phaser from 'phaser';
import { BASE_IMAGES, OPTIONAL_ALBUM_SHEETS, ALBUM_SCENES } from '../assets.js';
import { createRuntimeTextures, sliceOptionalSheet } from '../textures.js';
import { pixelText } from '../ui.js';
import { VIEW_W, VIEW_H } from '../constants.js';

/**
 * Boot: грузит весь обработанный арт, собирает служебные текстуры и
 * проверяет необязательные листы альбома (5_hugs / 6_treats).
 */
export default class BootScene extends Phaser.Scene {
  constructor() {
    super('Boot');
    this.optional = { 5: false, 6: false };
  }

  preload() {
    const w = this.scale.width || VIEW_W;
    const h = this.scale.height || VIEW_H;

    this.cameras.main.setBackgroundColor('#080d20');
    this.add.rectangle(0, 0, w, h, 0x080d20, 1).setOrigin(0, 0);
    const title = pixelText(this, w / 2, h / 2 - 22, 'НАШ ГОД', { size: 16, color: '#ffe6a6' });
    title.setDepth(10);
    const loading = pixelText(this, w / 2, h / 2 + 16, 'загрузка...', { size: 8, color: '#cfd9ef' });
    loading.setDepth(10);
    const barW = 180;
    const barBg = this.add.rectangle(w / 2 - barW / 2, h / 2 + 38, barW, 6, 0x1a2747).setOrigin(0, 0);
    barBg.setDepth(10);
    const bar = this.add.rectangle(w / 2 - barW / 2, h / 2 + 38, 0, 6, 0xffd88a).setOrigin(0, 0);
    bar.setDepth(11);
    this.load.on('progress', (p) => {
      bar.width = Math.round(barW * p);
    });

    for (const [key, url] of Object.entries(BASE_IMAGES)) {
      this.load.image(key, url);
    }
    this.load.json('hudMetrics', 'ui/hud_metrics.json');

    const opt = window.__NASH_OPTIONAL_ALBUM__ || {};
    for (const which of [5, 6]) {
      if (opt[which]) {
        this.load.image(`opt_album${which}`, OPTIONAL_ALBUM_SHEETS[which]);
        this.optional[which] = true;
      }
    }
  }

  create() {
    createRuntimeTextures(this);

    let has5 = false;
    let has6 = false;
    if (this.optional[5] && this.textures.exists('opt_album5')) {
      const m = ALBUM_SCENES.find((s) => s.optional === 5);
      has5 = sliceOptionalSheet(this, 5, m.frameW, m.frameH);
    }
    if (this.optional[6] && this.textures.exists('opt_album6')) {
      const m = ALBUM_SCENES.find((s) => s.optional === 6);
      has6 = sliceOptionalSheet(this, 6, m.frameW, m.frameH);
    }
    this.registry.set('optionalAlbum', { 5: has5, 6: has6 });

    this.scene.start('Title');
  }
}
