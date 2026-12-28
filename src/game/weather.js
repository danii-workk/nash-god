// Погода: снег двух размеров зимой и летящие лепестки весной.
// Живёт в экранных координатах, поверх мира, но под HUD.
import { VIEW_W, VIEW_H } from './constants.js';

const rand = (a, b) => a + Math.random() * (b - a);

export class Weather {
  constructor(scene, { mode = 'winter', depth = 900, wind = -10 } = {}) {
    this.scene = scene;
    this.depth = depth;
    this.wind = wind;
    this.mode = mode;
    this.winter = [];
    this.spring = [];
    this._build();
    this.setMode(mode);
  }

  _build() {
    const s = this.scene;

    // Зима: мелкий снег (2×2) и крупные снежинки-крестики (3×3).
    for (let i = 0; i < 38; i++) {
      const big = i < 12;
      const flake = s.add
        .image(rand(-10, VIEW_W + 10), rand(-20, VIEW_H), big ? 'snow_big' : 'px_white')
        .setDepth(this.depth + (big ? 1 : 0))
        .setScrollFactor(0)
        .setAlpha(big ? rand(0.55, 0.9) : rand(0.35, 0.8));
      if (!big) flake.setTint(Math.random() < 0.3 ? 0xbfe2ff : 0xffffff);
      flake._fall = {
        vy: big ? rand(24, 46) : rand(13, 29),
        vx: rand(-4, 5),
        phase: rand(0, Math.PI * 2),
        sway: big ? rand(3, 9) : rand(1.5, 5),
        big,
      };
      this.winter.push(flake);
    }

    // Весна: лепестки двух оттенков; всё ещё «снегопад», но тёплый.
    for (let i = 0; i < 26; i++) {
      const gold = i % 4 === 0;
      const petal = s.add
        .image(rand(-10, VIEW_W + 10), rand(-20, VIEW_H), gold ? 'petal_gold' : 'petal')
        .setDepth(this.depth)
        .setScrollFactor(0)
        .setAlpha(rand(0.45, 0.85));
      petal._fall = {
        vy: rand(12, 28),
        vx: rand(-7, 6),
        phase: rand(0, Math.PI * 2),
        sway: rand(4, 12),
        big: false,
      };
      this.spring.push(petal);
    }
  }

  setMode(mode) {
    this.mode = mode === 'spring' ? 'spring' : 'winter';
    for (const f of this.winter) f.setVisible(this.mode === 'winter');
    for (const p of this.spring) p.setVisible(this.mode === 'spring');
  }

  setSeason(season) {
    this.setMode(season === 'spring' ? 'spring' : 'winter');
  }

  update(dt, time = 0) {
    const list = this.mode === 'spring' ? this.spring : this.winter;
    const t = time / 1000;
    for (const p of list) {
      const f = p._fall;
      p.y += f.vy * dt;
      p.x += (this.wind + f.vx + Math.sin(t * 0.9 + f.phase) * f.sway) * dt;
      if (p.y > VIEW_H + 6) {
        p.y = -6;
        p.x = rand(0, VIEW_W + 20);
      }
      if (p.x < -12) p.x = VIEW_W + 10;
      if (p.x > VIEW_W + 12) p.x = -10;
    }
  }

  destroy() {
    for (const p of [...this.winter, ...this.spring]) p.destroy();
    this.winter = [];
    this.spring = [];
  }
}
