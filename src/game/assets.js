// Единый список путей к обработанному арту (assets/ = publicDir для Vite).
// Все пути относительные: это важно для GitHub Pages в подкаталоге.

export const BASE_IMAGES = {
  'char/girl': 'characters/girl.png',
  'char/boy': 'characters/boy.png',
  'char/boy_offer': 'characters/boy_offer.png',
  'char/boy_flowers': 'characters/boy_flowers.png',
  'char/couple_hands': 'characters/couple_hands.png',

  'enemy/snowball': 'enemies/snowball.png',
  'enemy/icicle': 'enemies/icicle.png',
  'enemy/grinch': 'enemies/grinch.png',
  'enemy/spiky': 'enemies/spiky.png',

  'tile/ground_top': 'tiles/ground_top.png',
  'tile/ground_fill': 'tiles/ground_fill.png',
  'tile/brick_top': 'tiles/brick_top.png',
  'tile/brick_left': 'tiles/brick_left.png',
  'tile/brick_right': 'tiles/brick_right.png',
  'tile/brick_fill': 'tiles/brick_fill.png',
  'tile/ice_bridge': 'tiles/ice_bridge.png',
  'tile/vine_bridge': 'tiles/vine_bridge.png',
  'tile/spring': 'tiles/spring.png',
  'prop/lamp': 'props/lamp.png',
  'prop/lamp_glow': 'props/lamp_glow.png',

  'ui/btn_left': 'ui/btn_left.png',
  'ui/btn_right': 'ui/btn_right.png',
  'ui/btn_jump': 'ui/btn_jump.png',
  'ui/btn_season': 'ui/btn_season.png',
  'ui/btn_pause': 'ui/btn_pause.png',
  'ui/hud_bar': 'ui/hud_bar.png',
  'ui/heart': 'ui/heart.png',
  'ui/bubble': 'ui/bubble.png',
  'ui/longbar': 'ui/longbar.png',
  'ui/note': 'ui/note.png',
  'ui/portal_0': 'ui/portal_0.png',
  'ui/portal_1': 'ui/portal_1.png',
  'ui/portal_2': 'ui/portal_2.png',
  'ui/portal_3': 'ui/portal_3.png',
  'ui/portal_4': 'ui/portal_4.png',
  'ui/portal_5': 'ui/portal_5.png',

  'bg/title': 'bg/title.png',
  'bg/finale': 'bg/finale.png',
  'bg/ending_panorama': 'bg/ending_panorama.png',
  'bg/sky_winter': 'bg/sky_winter.png',
  'bg/sky_spring': 'bg/sky_spring.png',
  'bg/far_houses': 'bg/far_houses.png',
  'bg/far_windows_lit': 'bg/far_windows_lit.png',
  'bg/landmarks': 'bg/landmarks.png',
  'bg/foreground': 'bg/foreground.png',
  'bg/location_1': 'bg/location_1.png',
  'bg/location_2': 'bg/location_2.png',
  'bg/location_3': 'bg/location_3.png',
  'bg/location_4': 'bg/location_4.png',
  'bg/location_5': 'bg/location_5.png',
  'bg/location_6': 'bg/location_6.png',
};

for (let i = 1; i <= 4; i++) {
  for (let f = 0; f < 4; f++) {
    BASE_IMAGES[`album${i}_${f}`] = `album/${ALBUM_FOLDER(i)}/${f}.png`;
  }
}

// Настоящий цикл ходьбы героини (8 кадров, PixelLab → 48×64).
for (let i = 0; i < 8; i++) {
  BASE_IMAGES[`char/girl_walk_${i}`] = `characters/girl_walk_${i}.png`;
}

function ALBUM_FOLDER(i) {
  return ({ 1: '1_meet', 2: '2_walk', 3: '3_flowers', 4: '4_home' })[i] ?? '';
}

export const OPTIONAL_ALBUM_SHEETS = {
  5: 'album/5_hugs_sheet.png',
  6: 'album/6_treats_sheet.png',
};

/**
 * Сцены альбома. Первые четыре — готовые; 5 и 6 — слоты, которые оживают,
 * когда в assets/album/ появляются листы 5_hugs_sheet.png / 6_treats_sheet.png
 * (4 равных кадра в ряд).
 */
export const ALBUM_SCENES = [
  {
    id: 'meet',
    index: 1,
    lines: ['Март.', 'Наша первая встреча'],
    title: 'Первая встреча',
    prefix: 'album1',
    frameW: 127,
    frameH: 127,
    interval: 700,
    sway: false,
    confetti: false,
  },
  {
    id: 'walk',
    index: 2,
    lines: ['Весна.', 'Наши прогулки'],
    title: 'Прогулки',
    prefix: 'album2',
    frameW: 248,
    frameH: 127,
    interval: 250,
    sway: true,
    confetti: false,
  },
  {
    id: 'flowers',
    index: 3,
    lines: ['16 июня.', 'Ты сказала да'],
    title: 'Ты сказала да',
    prefix: 'album3',
    frameW: 248,
    frameH: 127,
    interval: 700,
    sway: false,
    confetti: false,
  },
  {
    id: 'home',
    index: 4,
    lines: ['5 июля.', 'Теперь наш дом'],
    title: 'Теперь наш дом',
    prefix: 'album4',
    frameW: 248,
    frameH: 127,
    interval: 700,
    sway: false,
    confetti: true,
  },
  {
    id: 'hugs',
    index: 5,
    lines: ['Объятия'],
    title: 'Объятия',
    prefix: 'album5',
    optional: 5,
    frameW: 100,
    frameH: 127,
    interval: 700,
    sway: false,
    confetti: false,
  },
  {
    id: 'treats',
    index: 6,
    lines: ['Вкусности'],
    title: 'Вкусности',
    prefix: 'album6',
    optional: 6,
    frameW: 124,
    frameH: 127,
    interval: 700,
    sway: false,
    confetti: false,
  },
];

export const ALBUM_OPEN_LINES = {
  5: ['Объятия', 'скоро...'],
  6: ['Вкусности', 'скоро...'],
};
