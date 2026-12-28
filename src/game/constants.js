// «Наш год» — общие константы игры.
// Внутреннее разрешение и физика подобраны под iPhone 15 Pro Max (landscape).

export const VIEW_W = 466;
export const VIEW_H = 215;

export const ZONE_W = 900;
export const ZONE_COUNT = 6;
export const WORLD_W = ZONE_COUNT * ZONE_W + 60; // запас на автоходьбу к финалу

export const BASE_GROUND_Y = 176;
export const TILE = 16;

export const MAX_HEARTS = 5;
export const COYOTE_MS = 100;
export const JUMP_BUFFER_MS = 125;

// Физика героини. Полный прыжок с удержанием — около 56 px,
// короткое касание — около 13 px. Это позволяет запрыгивать на уступы 16/32 px
// и уверенно перепрыгивать разрывы до 60–70 px.
export const PHYS = {
  gravity: 900,
  maxSpeed: 156,
  groundAccel: 580,
  airAccel: 370,
  groundDrag: 900,
  airDrag: 160,
  jumpVelocity: -292,
  jumpHoldGravity: -140,
  jumpCutVelocity: -150,
  stompBounce: -248,
  springVelocity: -410,
  knockbackX: 205,
  knockbackY: -155,
  invincibleMs: 1000,
  runDustMs: 210,
};

export function clamp(v, min, max) {
  return Math.max(min, Math.min(max, v));
}

export function approach(value, target, maxDelta) {
  if (value < target) return Math.min(value + maxDelta, target);
  if (value > target) return Math.max(value - maxDelta, target);
  return value;
}

export function lerp(a, b, t) {
  return a + (b - a) * t;
}

export function pad2(n) {
  return String(n).padStart(2, '0');
}

export function zoneIndexAt(x) {
  return clamp(Math.floor(x / ZONE_W), 0, ZONE_COUNT - 1);
}
