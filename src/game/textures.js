// Крошечные текстуры, которые рисуются в рантайме (частицы, звёзды, облака, тени).
// Персонажей и основной арт игра не рисует кодом — только эти служебные пиксели.
import { VIEW_W } from './constants.js';

function textureFromMap(scene, key, rows, palette) {
  if (scene.textures.exists(key)) return;
  const h = rows.length;
  const w = rows[0].length;
  const g = scene.make.graphics({ x: 0, y: 0, add: false });
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const ch = rows[y][x];
      const color = palette[ch];
      if (color !== undefined) {
        g.fillStyle(color, 1);
        g.fillRect(x, y, 1, 1);
      }
    }
  }
  g.generateTexture(key, w, h);
  g.destroy();
}

function solidTexture(scene, key, w, h, color) {
  if (scene.textures.exists(key)) return;
  const g = scene.make.graphics({ x: 0, y: 0, add: false });
  g.fillStyle(color, 1);
  g.fillRect(0, 0, w, h);
  g.generateTexture(key, w, h);
  g.destroy();
}

export function createRuntimeTextures(scene) {
  // Белый пиксель — база для конфетти, снега, искр (тонтируется в рантайме).
  solidTexture(scene, 'px_white', 2, 2, 0xffffff);
  solidTexture(scene, 'px_big', 3, 3, 0xffffff);
  solidTexture(scene, 'px_tall', 2, 4, 0xffffff);

  textureFromMap(scene, 'patch_white', [
    '..##..',
    '.####.',
    '######',
    '######',
    '.####.',
    '..##..',
  ], { '#': 0xffffff });

  textureFromMap(scene, 'star', [
    '....#....',
    '....#....',
    '...###...',
    '#########',
    '#########',
    '...###...',
    '....#....',
    '....#....',
    '.........',
  ], { '#': 0xfff0b8 });

  textureFromMap(scene, 'star_small', [
    '..#..',
    '.###.',
    '#####',
    '.###.',
    '..#..',
  ], { '#': 0xffe399 });

  textureFromMap(scene, 'snow_big', [
    '.#.',
    '###',
    '.#.',
  ], { '#': 0xeaf6ff });

  textureFromMap(scene, 'petal', [
    '.##.',
    '####',
    '.##.',
  ], { '#': 0xffc3d6 });

  textureFromMap(scene, 'petal_gold', [
    '.#.',
    '###',
    '.#.',
  ], { '#': 0xffe29c });

  textureFromMap(scene, 'spark', [
    '.#.',
    '###',
    '.#.',
  ], { '#': 0xffefb0 });

  textureFromMap(scene, 'dust', [
    '.##.',
    '####',
    '.##.',
  ], { '#': 0xdfefff });

  textureFromMap(scene, 'lock', [
    '..###..',
    '.#...#.',
    '.#...#.',
    '#######',
    '##.#.##',
    '##.#.##',
    '#######',
    '..###..',
  ], { '#': 0xffe08e, '.': undefined });

  // Тень под героиней/врагами: ступенчатый овал без сглаживания.
  if (!scene.textures.exists('shadow')) {
    const g = scene.make.graphics({ x: 0, y: 0, add: false });
    g.fillStyle(0x030716, 1);
    g.fillRect(5, 0, 10, 1);
    g.fillRect(2, 1, 16, 1);
    g.fillRect(0, 2, 20, 2);
    g.fillRect(2, 4, 16, 1);
    g.fillRect(5, 5, 10, 1);
    g.generateTexture('shadow', 20, 6);
    g.destroy();
  }

  // Пиксельное облако: несколько прямоугольных «подушек», без градиента.
  if (!scene.textures.exists('cloud')) {
    const g = scene.make.graphics({ x: 0, y: 0, add: false });
    const base = 0x293564;
    const light = 0x3b4a7d;
    // нижняя дымка
    g.fillStyle(base, 1);
    g.fillRect(8, 14, 58, 4);
    g.fillRect(4, 12, 66, 3);
    // тело
    g.fillStyle(base, 1);
    g.fillRect(12, 8, 54, 6);
    g.fillRect(8, 10, 62, 4);
    // верхушки
    g.fillStyle(base, 1);
    g.fillRect(18, 4, 16, 6);
    g.fillRect(26, 2, 18, 8);
    g.fillRect(38, 5, 18, 6);
    g.fillRect(48, 8, 12, 4);
    // подсветка сверху
    g.fillStyle(light, 1);
    g.fillRect(28, 3, 12, 2);
    g.fillRect(20, 5, 12, 2);
    g.fillRect(40, 6, 12, 2);
    g.fillRect(14, 9, 8, 2);
    g.generateTexture('cloud', 74, 20);
    g.destroy();
  }

  // Пиксельная снежинка для подсказок/маркера колючки.
  textureFromMap(scene, 'snowflake_icon', [
    '...#...',
    '#..#..#',
    '.#.#.#.',
    '..###..',
    '#######',
    '..###..',
    '.#.#.#.',
    '#..#..#',
    '...#...',
  ], { '#': 0xbdeeff });

  textureFromMap(scene, 'leaf_icon', [
    '....##.',
    '..####.',
    '.##.##.',
    '##.##..',
    '####...',
    '.##....',
    '#......',
  ], { '#': 0x9dde72 });

  // Стрелочки-подсказки над героиней/объектами.
  textureFromMap(scene, 'arrow_down', [
    '#######',
    '.#####.',
    '..###..',
    '...#...',
  ], { '#': 0xffecad });

  // Простая пиксельная «нота»/сердечко для мелких акцентов не нужны —
  // сердечки берутся из обработанного UI-кита.
  void VIEW_W;
}

/** Создать CanvasTexture-кадры из необязательного листа (4 равных кадра в ряд). */
export function sliceOptionalSheet(scene, which) {
  const rawKey = `opt_album${which}`;
  if (!scene.textures.exists(rawKey)) return false;
  const src = scene.textures.get(rawKey).getSourceImage();
  const source = src;
  const width = source?.width ?? 0;
  const height = source?.height ?? 0;
  if (!width || !height) return false;
  const targetW = 248;
  const targetH = 127;
  const srcW = width / 4;
  const srcH = height;
  const scale = Math.max(targetW / srcW, targetH / srcH);
  const cropW = targetW / scale;
  const cropH = targetH / scale;
  const sx0 = (srcW - cropW) / 2;
  const sy0 = (srcH - cropH) / 2;
  for (let i = 0; i < 4; i++) {
    const key = `album${which}_${i}`;
    if (scene.textures.exists(key)) scene.textures.remove(key);
    const canvasTex = scene.textures.createCanvas(key, targetW, targetH);
    const ctx = canvasTex.context;
    ctx.imageSmoothingEnabled = false;
    ctx.clearRect(0, 0, targetW, targetH);
    ctx.drawImage(
      source,
      i * srcW + sx0, sy0, cropW, cropH,
      0, 0, targetW, targetH,
    );
    canvasTex.refresh();
  }
  return true;
}
