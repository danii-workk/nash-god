// Уровень «Наш год»: один длинный путь слева направо, шесть зон.
// Координаты в описании зон локальные (0..900), buildLevel() превращает их в мировые.
import { ZONE_W, BASE_GROUND_Y, WORLD_W, clamp } from './constants.js';

/**
 * Зоны. В каждой:
 *  - свой декор/фон (location_1..6),
 *  - перепад высот (grounds: [x0, x1, topY]),
 *  - платформы, пружина, дуги сердечек, один секрет,
 *  - монстрики, охраняющие полароид у фонаря.
 *
 * Высоты кратны 16: 176 — базовая земля, 160 — бордюр, 144 — крыша/ступень,
 * 128/112/96/80 — парящие платформы. Прыжок героини — до 56 px,
 * пружина — до 93 px; все секреты достижимы.
 */
const ZONE_DEFS = [
  {
    id: 'yard',
    name: 'ДВОР',
    subtitle: 'Там, где всё началось',
    style: 'ground',
    ground: [[0, 240, 176], [286, 470, 176], [510, 706, 176], [752, 900, 176]],
    platforms: [
      { x: 548, y: 112, w: 48 },
      { x: 640, y: 96, w: 64 },
    ],
    bridges: [],
    springs: [{ x: 628, y: 176 }],
    enemies: [
      { type: 'snowball', x: 126, minX: 84, maxX: 184 },
      { type: 'snowball', x: 376, minX: 326, maxX: 444 },
      { type: 'icicle', x: 528 },
    ],
    arcs: [
      { xs: [236, 249, 262, 275, 289], ys: [134, 122, 112, 122, 134] },
    ],
    secret: { x: 672, y: 80, name: 'Секрет двора' },
    lampX: 20,
    memoryX: 854,
    barrierX: 888,
    spawnX: 42,
    hint: 'Прыгай на монстриков сверху и удерживай прыжок — он будет выше.',
  },
  {
    id: 'park',
    name: 'ПАРК',
    subtitle: 'Наши зимние прогулки',
    style: 'ground',
    ground: [[0, 150, 176], [210, 400, 176], [400, 560, 160], [620, 760, 160], [800, 900, 176]],
    platforms: [
      { x: 266, y: 96, w: 64 },
      { x: 340, y: 112, w: 48 },
      { x: 566, y: 144, w: 48 },
    ],
    bridges: [{ x0: 150, x1: 210, y: 176 }],
    springs: [{ x: 250, y: 176 }],
    enemies: [
      { type: 'snowball', x: 245, minX: 232, maxX: 320 },
      { type: 'icicle', x: 310 },
      { type: 'snowball', x: 462, minX: 420, maxX: 540 },
      { type: 'icicle', x: 678 },
    ],
    arcs: [
      { xs: [558, 573, 588, 603, 618], ys: [120, 108, 98, 108, 120] },
    ],
    secret: { x: 298, y: 80, name: 'Секрет парка' },
    lampX: 20,
    memoryX: 854,
    barrierX: 888,
    spawnX: 42,
    hint: 'Сезон меняет мостики: зимой — лёд, весной — лианы.',
  },
  {
    id: 'embankment',
    name: 'НАБЕРЕЖНАЯ',
    subtitle: 'Вдоль огней и моста',
    style: 'brick',
    ground: [[0, 130, 176], [220, 360, 176], [414, 520, 160], [580, 720, 176], [776, 900, 176]],
    platforms: [
      { x: 298, y: 96, w: 64 },
      { x: 526, y: 144, w: 48 },
    ],
    bridges: [{ x0: 130, x1: 220, y: 176 }],
    springs: [{ x: 280, y: 176 }],
    enemies: [
      { type: 'snowball', x: 242, minX: 230, maxX: 305 },
      { type: 'icicle', x: 324 },
      { type: 'grinch', x: 468, minX: 438, maxX: 500, anchorY: 142, amp: 8 },
      { type: 'grinch', x: 660, minX: 630, maxX: 690, anchorY: 158, amp: 8 },
      { type: 'snowball', x: 820, minX: 786, maxX: 872 },
    ],
    arcs: [
      { xs: [360, 373, 386, 399, 412], ys: [134, 122, 112, 122, 134] },
    ],
    secret: { x: 330, y: 80, name: 'Секрет набережной' },
    lampX: 20,
    memoryX: 854,
    barrierX: 888,
    spawnX: 42,
    hint: 'Летающие гринчи качаются в воздухе — лови момент для прыжка сверху.',
  },
  {
    id: 'arches',
    name: 'АРКИ',
    subtitle: 'Под гирляндами',
    style: 'brick',
    ground: [[0, 120, 176], [180, 340, 176], [340, 520, 160], [580, 720, 160], [770, 900, 176]],
    platforms: [
      { x: 226, y: 96, w: 64 },
      { x: 526, y: 144, w: 48 },
    ],
    bridges: [{ x0: 120, x1: 180, y: 176 }],
    springs: [{ x: 210, y: 176 }],
    enemies: [
      { type: 'snowball', x: 236, minX: 210, maxX: 270 },
      { type: 'spiky', x: 286, minX: 240, maxX: 326, speed: 17 },
      { type: 'grinch', x: 432, minX: 404, maxX: 468, anchorY: 142, amp: 8 },
      { type: 'spiky', x: 632, minX: 594, maxX: 694, speed: 17 },
      { type: 'grinch', x: 816, minX: 788, maxX: 852, anchorY: 158, amp: 8 },
    ],
    arcs: [
      { xs: [520, 534, 548, 562, 576], ys: [120, 108, 98, 108, 120] },
      { xs: [721, 733, 745, 757, 769], ys: [120, 108, 98, 108, 120] },
    ],
    secret: { x: 258, y: 80, name: 'Секрет арок' },
    lampX: 20,
    memoryX: 852,
    barrierX: 888,
    spawnX: 42,
    hint: 'Колючий шарик не победить зимой. Нажми смену сезона — весной он уязвим!',
  },
  {
    id: 'roofs',
    name: 'КРЫШИ',
    subtitle: 'Выше, к звёздам',
    style: 'brick',
    ground: [[0, 96, 176], [150, 280, 160], [330, 460, 144], [530, 650, 144], [696, 810, 160], [850, 900, 176]],
    platforms: [
      { x: 256, y: 80, w: 64 },
      { x: 350, y: 80, w: 48 },
      { x: 656, y: 128, w: 32 },
    ],
    bridges: [{ x0: 460, x1: 530, y: 144 }],
    springs: [{ x: 240, y: 160 }],
    enemies: [
      { type: 'snowball', x: 182, minX: 160, maxX: 224 },
      { type: 'spiky', x: 425, minX: 406, maxX: 455, speed: 16 },
      { type: 'grinch', x: 500, minX: 474, maxX: 530, anchorY: 126, amp: 8 },
      { type: 'icicle', x: 560 },
      { type: 'grinch', x: 750, minX: 722, maxX: 790, anchorY: 142, amp: 8 },
    ],
    arcs: [
      { xs: [97, 110, 123, 136, 149], ys: [134, 122, 112, 122, 134] },
      { xs: [651, 662, 673, 684, 695], ys: [104, 92, 84, 92, 104] },
    ],
    secret: { x: 288, y: 64, name: 'Секрет крыш' },
    lampX: 20,
    memoryX: 872,
    barrierX: 892,
    spawnX: 42,
    hint: 'Крыши высокие: пружина забросит туда, куда не допрыгнуть.',
  },
  {
    id: 'square',
    name: 'ПЛОЩАДЬ',
    subtitle: 'У Байтерека',
    style: 'brick',
    ground: [[0, 100, 176], [156, 300, 176], [355, 480, 160], [540, 700, 176], [758, 960, 176]],
    platforms: [
      { x: 434, y: 80, w: 64 },
      { x: 486, y: 144, w: 48 },
    ],
    bridges: [
      { x0: 300, x1: 355, y: 176 },
      { x0: 700, x1: 758, y: 176 },
    ],
    springs: [{ x: 418, y: 160 }],
    enemies: [
      { type: 'snowball', x: 570, minX: 552, maxX: 636 },
      { type: 'icicle', x: 220 },
      { type: 'spiky', x: 380, minX: 362, maxX: 400, speed: 15 },
      { type: 'grinch', x: 590, minX: 560, maxX: 630, anchorY: 158, amp: 8 },
      { type: 'spiky', x: 660, minX: 630, maxX: 690, speed: 16 },
      { type: 'snowball', x: 812, minX: 780, maxX: 846 },
    ],
    arcs: [
      { xs: [102, 114, 127, 140, 154], ys: [134, 122, 112, 122, 134] },
      { xs: [482, 496, 510, 524, 538], ys: [120, 108, 98, 108, 120] },
    ],
    secret: { x: 466, y: 64, name: 'Секрет площади' },
    lampX: 20,
    memoryX: 862,
    barrierX: 892,
    spawnX: 42,
    hint: 'Последнее воспоминание — у Байтерека. Осталось совсем немного ♥',
  },
];

export { ZONE_DEFS };

export function buildLevel() {
  const level = {
    worldWidth: WORLD_W,
    zones: [],
    grounds: [],
    platforms: [],
    bridges: [],
    springs: [],
    arcs: [],
    enemies: [],
    secrets: [],
    lamps: [],
    barriers: [],
  };

  ZONE_DEFS.forEach((def, zi) => {
    const base = zi * ZONE_W;
    const zone = {
      ...def,
      index: zi,
      base,
      startX: base,
      endX: base + ZONE_W,
      enemyTotal: def.enemies.length,
    };
    level.zones.push(zone);

    for (const [x0, x1, y] of def.ground) {
      level.grounds.push({ x0: base + x0, x1: base + x1, y, zone: zi, style: def.style });
    }
    for (const p of def.platforms) {
      level.platforms.push({ x: base + p.x, y: p.y, w: p.w, zone: zi });
    }
    for (const b of def.bridges) {
      level.bridges.push({ x0: base + b.x0, x1: base + b.x1, y: b.y, zone: zi });
    }
    for (const s of def.springs) {
      level.springs.push({ x: base + s.x, y: s.y, zone: zi, power: -410 });
    }
    for (const arc of def.arcs) {
      arc.xs.forEach((x, i) => {
        level.arcs.push({ x: base + x, y: arc.ys[i], zone: zi, order: i });
      });
    }
    for (const e of def.enemies) {
      const enemy = {
        ...e,
        zone: zi,
        x: base + e.x,
        minX: base + (e.minX ?? e.x - 20),
        maxX: base + (e.maxX ?? e.x + 20),
      };
      level.enemies.push(enemy);
    }
    level.secrets.push({ ...def.secret, x: base + def.secret.x, zone: zi, order: zi });
    level.lamps.push({
      kind: 'start',
      zone: zi,
      x: base + def.lampX,
      y: BASE_GROUND_Y,
      spawnX: base + def.spawnX,
      spawnY: BASE_GROUND_Y,
      active: zi === 0,
    });
    level.lamps.push({
      kind: 'memory',
      zone: zi,
      x: base + def.memoryX,
      y: BASE_GROUND_Y,
      spawnX: base + def.memoryX - 20,
      spawnY: BASE_GROUND_Y,
      active: false,
    });
    level.barriers.push({
      zone: zi,
      x: base + def.barrierX,
      y: BASE_GROUND_Y,
      open: false,
    });
  });

  level.zoneAt = (x) => clamp(Math.floor(x / ZONE_W), 0, ZONE_DEFS.length - 1);
  return level;
}

export function zoneByIndex(level, index) {
  return level.zones[clamp(index, 0, level.zones.length - 1)];
}
