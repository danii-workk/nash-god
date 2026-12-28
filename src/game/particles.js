// Лёгкая система частиц из настоящих пиксельных спрайтов (без градиентов и блюра).
// Используется для снежных брызг, искр, сердечек, лепестков, фейерверка и конфетти.
export class PixelParticles {
  constructor(scene, { depth = 36 } = {}) {
    this.scene = scene;
    this.depth = depth;
    this.items = [];
  }

  /**
   * @param {number} x
   * @param {number} y
   * @param {object} o
   *  texture, colors[], count, speed:[min,max], angle:[min,max] (радианы),
   *  gravity, life:[min,max] (мс), scale:[min,max], fade (bool), drag,
   *  additive (bool), vx, vy (доп. смещение), rotate:[min,max] (рад/с)
   */
  burst(x, y, o = {}) {
    const s = this.scene;
    const count = o.count ?? 8;
    const colors = o.colors ?? [0xffffff];
    const texture = o.texture ?? 'px_white';
    const [a0, a1] = o.angle ?? [0, Math.PI * 2];
    const [sp0, sp1] = o.speed ?? [20, 70];
    const [li0, li1] = o.life ?? [300, 650];
    const [sc0, sc1] = o.scale ?? [0.8, 1.8];
    const [ro0, ro1] = o.rotate ?? [-3, 3];
    for (let i = 0; i < count; i++) {
      const img = s.add
        .image(x, y, texture)
        .setDepth(this.depth + ((o.depthOffset ?? 0)))
        .setTint(colors[Math.floor(Math.random() * colors.length)]);
      if (o.additive) img.setBlendMode('ADD');
      const ang = a0 + Math.random() * (a1 - a0);
      const sp = sp0 + Math.random() * (sp1 - sp0);
      const scale = sc0 + Math.random() * (sc1 - sc0);
      img.setScale(scale);
      const life = li0 + Math.random() * (li1 - li0);
      this.items.push({
        img,
        vx: Math.cos(ang) * sp + (o.vx ?? 0),
        vy: Math.sin(ang) * sp + (o.vy ?? 0),
        gravity: o.gravity ?? 0,
        drag: o.drag ?? 0,
        life,
        maxLife: life,
        fade: o.fade ?? true,
        rotate: ro0 + Math.random() * (ro1 - ro0),
        baseAlpha: o.alpha ?? 1,
      });
    }
  }

  /** Одиночная частица с собственными параметрами. */
  add(x, y, opts = {}) {
    const s = this.scene;
    const img = s.add
      .image(x, y, opts.texture ?? 'px_white')
      .setDepth(this.depth + (opts.depthOffset ?? 0));
    if (opts.tint !== undefined) img.setTint(opts.tint);
    if (opts.additive) img.setBlendMode('ADD');
    img.setScale(opts.scale ?? 1);
    if (opts.alpha !== undefined) img.setAlpha(opts.alpha);
    const life = opts.life ?? 600;
    this.items.push({
      img,
      vx: opts.vx ?? 0,
      vy: opts.vy ?? 0,
      gravity: opts.gravity ?? 0,
      drag: opts.drag ?? 0,
      life,
      maxLife: life,
      fade: opts.fade ?? true,
      rotate: opts.rotate ?? 0,
      baseAlpha: opts.alpha ?? 1,
    });
    return img;
  }

  update(dt) {
    for (let i = this.items.length - 1; i >= 0; i--) {
      const p = this.items[i];
      p.life -= dt * 1000;
      if (p.life <= 0) {
        p.img.destroy();
        this.items.splice(i, 1);
        continue;
      }
      p.vy += p.gravity * dt;
      if (p.drag) {
        const k = Math.max(0, 1 - p.drag * dt);
        p.vx *= k;
        p.vy *= k;
      }
      p.img.x += p.vx * dt;
      p.img.y += p.vy * dt;
      p.img.rotation += p.rotate * dt;
      if (p.fade) {
        const k = Math.min(1, p.life / Math.min(260, p.maxLife));
        p.img.setAlpha(p.baseAlpha * k);
      }
    }
  }

  clear() {
    for (const p of this.items) p.img.destroy();
    this.items = [];
  }
}
