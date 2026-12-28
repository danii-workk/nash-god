// Фон игры: пять слоёв параллакса + пиксельные облака, звёзды и окна.
//   1) небо, луна, звёзды            — 0
//   2) дальние дома с окнами         — 0.15
//   3) Байтерек / Хан Шатыр / Акорда — 0.3
//   4) снежные деревья, гирлянды, зоны (полосы локаций) — 0.6
//   5) ближние перила и сугробы      — 1.15
import { VIEW_W, VIEW_H, ZONE_W, ZONE_COUNT } from './constants.js';

const ZONE_SCALE = 1.3;
const ZONE_Y = 55;
const ZONE_X = -24;
const FAR_Y = 86; // 96 px высоты → низ на 182
const LANDMARK_Y = 52; // 130 px высоты → низ на 182
const FOREGROUND_Y = VIEW_H - 29;

export class Background {
  constructor(scene, level) {
    this.scene = scene;
    this.level = level;
    this.spring = false;
    this.currentZone = -1;
    this.zoneImgs = [];
    this.clouds = [];
    this.stars = [];
    this._tweens = [];
    this._build();
  }

  _build() {
    const s = this.scene;

    // 1. Небо: два сезонных варианта, плавно перетекающих друг в друга.
    this.skyWinter = s.add.image(0, 0, 'bg/sky_winter').setOrigin(0, 0).setScrollFactor(0).setDepth(-100);
    this.skySpring = s.add.image(0, 0, 'bg/sky_spring').setOrigin(0, 0).setScrollFactor(0).setDepth(-100).setAlpha(0);

    // Мерцающие звёзды (поверх неба, под домами).
    let seed = 20261231;
    const rnd = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed / 4294967296;
    };
    for (let i = 0; i < 26; i++) {
      const star = s.add
        .image(8 + Math.floor(rnd() * (VIEW_W - 16)), 4 + Math.floor(rnd() * 86), rnd() < 0.35 ? 'star_small' : 'px_white')
        .setScrollFactor(0)
        .setDepth(-99)
        .setAlpha(0.25 + rnd() * 0.5);
      if (rnd() < 0.3) star.setTint(0xffe9b0);
      s.tweens.add({
        targets: star,
        alpha: { from: 0.12, to: 0.95 },
        duration: 900 + rnd() * 2200,
        delay: rnd() * 1600,
        yoyo: true,
        repeat: -1,
        ease: 'Sine.easeInOut',
      });
      this.stars.push(star);
    }

    // Медленные пиксельные облака (плывут сами, вне зависимости от камеры).
    for (let i = 0; i < 4; i++) {
      const cloud = s.add
        .image(-70 + i * 128 + rnd() * 42, 12 + rnd() * 44, 'cloud')
        .setScrollFactor(0)
        .setDepth(-98)
        .setAlpha(0.34 + rnd() * 0.25);
      cloud._drift = 2.2 + rnd() * 3.4;
      this.clouds.push(cloud);
    }

    // 2. Дальние дома + слой «мигающих» окон.
    this.far = s.add
      .tileSprite(0, FAR_Y, VIEW_W, 96, 'bg/far_houses')
      .setOrigin(0, 0)
      .setScrollFactor(0)
      .setDepth(-90);
    this.farWindows = s.add
      .tileSprite(0, FAR_Y, VIEW_W, 96, 'bg/far_windows_lit')
      .setOrigin(0, 0)
      .setScrollFactor(0)
      .setDepth(-89)
      .setAlpha(0.55);
    s.tweens.add({
      targets: this.farWindows,
      alpha: { from: 0.18, to: 1 },
      duration: 1100,
      yoyo: true,
      repeat: -1,
      ease: 'Sine.easeInOut',
    });

    // 3. Байтерек, Хан Шатыр, Акорда — дальний силуэт.
    this.landmarks = s.add
      .tileSprite(0, LANDMARK_Y, VIEW_W, 130, 'bg/landmarks')
      .setOrigin(0, 0)
      .setScrollFactor(0)
      .setDepth(-86);

    // Тёмные провалы под разрывами земли (мирские координаты).
    this.pits = [];
    for (const z of this.level.zones) {
      const gs = z.ground;
      for (let i = 0; i < gs.length - 1; i++) {
        const x0 = z.base + gs[i][1];
        const x1 = z.base + gs[i + 1][0];
        if (x1 > x0) {
          const top = Math.min(gs[i][2], gs[i + 1][2]);
          const pit = s.add
            .rectangle(x0, top, x1 - x0, 215 - top, 0x050a1b, 0.93)
            .setOrigin(0, 0)
            .setDepth(-45);
          this.pits.push(pit);
        }
      }
    }

    // 4. Полосы локаций (деревья, гирлянды, здания зоны).
    // 5. Ближние сугробы и перила — поверх мира, но ниже героини/HUD.
    this.foreground = s.add
      .tileSprite(0, FOREGROUND_Y, VIEW_W, 29, 'bg/foreground')
      .setOrigin(0, 0)
      .setScrollFactor(0)
      .setDepth(40);
  }

  setZone(index, instant = false) {
    const z = Math.max(0, Math.min(ZONE_COUNT - 1, index));
    if (this.currentZone === z && this.zoneImgs.some((o) => o.index === z)) return;
    this.currentZone = z;
    const s = this.scene;
    const img = s.add
      .image(ZONE_X, ZONE_Y, `bg/location_${z + 1}`)
      .setOrigin(0, 0)
      .setScrollFactor(0)
      .setScale(ZONE_SCALE)
      .setDepth(-80 + this.zoneImgs.length)
      .setAlpha(instant ? 1 : 0);
    if (this.spring) img.setTint(0xd7eec9);
    const entry = { index: z, img };
    this.zoneImgs.push(entry);
    if (instant) {
      for (const old of this.zoneImgs) {
        if (old !== entry) {
          old.img.destroy();
        }
      }
      this.zoneImgs = [entry];
    } else {
      s.tweens.add({ targets: img, alpha: 1, duration: 420, ease: 'Sine.easeOut' });
      for (const old of this.zoneImgs) {
        if (old === entry) continue;
        old.dying = true;
        s.tweens.add({
          targets: old.img,
          alpha: 0,
          duration: 420,
          ease: 'Sine.easeOut',
          onComplete: () => {
            old.img.destroy();
            this.zoneImgs = this.zoneImgs.filter((o) => o !== old);
          },
        });
      }
    }
    this._layoutZones(this.scene.__camScroll ?? 0);
  }

  _layoutZones(camScroll) {
    for (const z of this.zoneImgs) {
      if (!z.img || !z.img.active) continue;
      const zoneStart = z.index * ZONE_W;
      z.img.x = ZONE_X - (camScroll - zoneStart) * 0.6;
    }
  }

  setSeason(season) {
    const spring = season === 'spring';
    if (this.spring === spring) return;
    this.spring = spring;
    const s = this.scene;
    if (this._skyTween) this._skyTween.stop();
    this._skyTween = s.tweens.add({
      targets: this.skySpring,
      alpha: spring ? 1 : 0,
      duration: 520,
      ease: 'Sine.easeInOut',
    });
    for (const z of this.zoneImgs) {
      if (spring) z.img.setTint(0xd7eec9);
      else z.img.clearTint();
    }
    for (const c of this.clouds) {
      if (spring) c.setTint(0xe9ccd9);
      else c.clearTint();
    }
    if (spring) {
      this.far.setTint(0xe7f5d9);
      this.landmarks.setTint(0xfff2dc);
    } else {
      this.far.clearTint();
      this.landmarks.clearTint();
    }
  }

  update(camScroll, dt) {
    this.scene.__camScroll = camScroll;
    // 2. Дальние дома — 0.15.
    this.far.tilePositionX = camScroll * 0.15;
    this.farWindows.tilePositionX = camScroll * 0.15;
    // 3. Ориентиры — 0.3.
    this.landmarks.tilePositionX = camScroll * 0.3;
    // 4. Зоны — 0.6 (ручное позиционирование с кроссфейдом).
    this._layoutZones(camScroll);
    // 5. Ближний план — 1.15.
    this.foreground.tilePositionX = camScroll * 1.15;

    // Облака дрейфуют сами.
    for (const c of this.clouds) {
      c.x += c._drift * dt;
      if (c.x > VIEW_W + 78) c.x = -82;
    }
  }
}
