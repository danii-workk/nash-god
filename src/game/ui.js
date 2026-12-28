// Общие пиксельные элементы интерфейса: текст, кнопки-«капсулы», тосты.
import { audio } from '../audio.js';

export const FONT = '"Press Start 2P", monospace';

export function pixelText(scene, x, y, content, opts = {}) {
  const size = opts.size ?? 8;
  const color = opts.color ?? '#fff1d0';
  const t = scene.add.text(x, y, content, {
    fontFamily: FONT,
    fontSize: `${size}px`,
    color,
    align: opts.align ?? 'center',
    lineSpacing: opts.lineSpacing ?? 4,
    stroke: opts.stroke ?? '#0a1024',
    strokeThickness: opts.strokeThickness ?? 2,
    wordWrap: opts.wrapWidth ? { width: opts.wrapWidth, useAdvancedWrap: false } : undefined,
    padding: { left: 2, right: 2, top: 2, bottom: 2 },
  });
  t.setOrigin(opts.originX ?? 0.5, opts.originY ?? 0.5);
  if (opts.shadow !== false) {
    t.setShadow(0, 1, '#050916', opts.shadowAlpha ?? 0.9, true, true);
  }
  t.setResolution(1);
  return t;
}

/**
 * Кнопка в стиле длинной плашки из ui_kit (186×43). Возвращает объект с методами.
 * onPress получает событие; звук клика проигрывается автоматически.
 */
export function addPillButton(scene, {
  x,
  y,
  label,
  onPress,
  depth = 1200,
  scale = 1,
  textOffsetX = 12,
  textColor = '#fff2cf',
  textSize = 8,
  silent = false,
} = {}) {
  const container = scene.add.container(x, y).setDepth(depth);
  const bg = scene.add.image(0, 0, 'ui/longbar').setOrigin(0.5, 0.5);
  bg.setDisplaySize(186 * scale, 43 * scale);
  bg.setInteractive({ useHandCursor: true });
  const labelText = pixelText(scene, textOffsetX * scale, 1, label, {
    size: textSize,
    color: textColor,
    strokeThickness: 2,
    shadow: true,
  });
  container.add([bg, labelText]);

  let pressedAt = 0;
  let enabled = true;
  const press = (pointer, lx, ly, event) => {
    if (!enabled) return;
    const now = performance.now();
    if (now - pressedAt < 180) return;
    pressedAt = now;
    if (!silent) audio.sfx('click');
    scene.tweens.add({ targets: container, scale: 0.96, duration: 70, yoyo: true, ease: 'Quad.easeOut' });
    onPress?.(event, pointer);
  };
  bg.on('pointerdown', press);
  bg.on('pointerover', () => {
    if (enabled) container.setScale(1.02);
  });
  bg.on('pointerout', () => container.setScale(1));

  return {
    container,
    bg,
    labelText,
    setEnabled(v) {
      enabled = !!v;
      bg.setAlpha(enabled ? 1 : 0.45);
      labelText.setAlpha(enabled ? 1 : 0.5);
    },
    setLabel(text) {
      labelText.setText(text);
    },
    show() {
      container.setVisible(true);
      bg.setInteractive({ useHandCursor: true });
    },
    hide() {
      container.setVisible(false);
      bg.disableInteractive();
    },
    destroy() {
      bg.destroy();
      labelText.destroy();
      container.destroy();
    },
  };
}

/** Пиксельная тёмная плашка-тост. */
export function addToast(scene, {
  x = 233,
  y = 96,
  text,
  depth = 1180,
  maxWidth = 420,
  size = 8,
  duration = 1800,
} = {}) {
  const container = scene.add.container(x, y).setDepth(depth).setAlpha(0).setScrollFactor(0);
  const txt = pixelText(scene, 0, 0, text, { size, color: '#fff2d5', strokeThickness: 2, wrapWidth: maxWidth - 22 });
  const w = Math.min(maxWidth, Math.ceil(txt.width + 24));
  const h = Math.ceil(txt.height + 12);
  const bg = scene.add.graphics();
  bg.fillStyle(0x0a1230, 0.9);
  bg.fillRect(-w / 2, -h / 2, w, h);
  bg.lineStyle(1, 0xffdd99, 0.9);
  bg.strokeRect(-w / 2 + 1, -h / 2 + 1, w - 2, h - 2);
  bg.fillStyle(0x0a1230, 1);
  container.add([bg, txt]);
  let hideTimer = null;
  let tween = null;
  const api = {
    container,
    show(dur = duration) {
      if (hideTimer) hideTimer.remove(false);
      if (tween) tween.stop();
      container.setAlpha(0);
      container.setVisible(true);
      tween = scene.tweens.add({ targets: container, alpha: 1, duration: 150, ease: 'Quad.easeOut' });
      hideTimer = scene.time.delayedCall(dur, () => {
        tween = scene.tweens.add({
          targets: container,
          alpha: 0,
          duration: 300,
          ease: 'Quad.easeIn',
          onComplete: () => container.setVisible(false),
        });
      });
      return api;
    },
    destroy() {
      if (hideTimer) hideTimer.remove(false);
      if (tween) tween.stop();
      container.destroy();
    },
  };
  return api;
}

/** Маленькое сердечко-пиксель (из UI-кита) для декора. */
export function addHeart(scene, x, y, size = 12, opts = {}) {
  const heart = scene.add.image(x, y, 'ui/heart').setDisplaySize(size, size);
  if (opts.tint) heart.setTint(opts.tint);
  if (opts.depth !== undefined) heart.setDepth(opts.depth);
  if (opts.alpha !== undefined) heart.setAlpha(opts.alpha);
  return heart;
}

/** Затемняющая шторка для оверлеев (плоская, без градиентов). */
export function addDim(scene, alpha = 0.72, depth = 0, color = 0x050817) {
  return scene.add.rectangle(0, 0, scene.scale.width, scene.scale.height, color, alpha).setOrigin(0, 0).setDepth(depth);
}
