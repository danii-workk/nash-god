import '@fontsource/press-start-2p/index.css';
import './style.css';
import Phaser from 'phaser';
import { VIEW_W, VIEW_H, PHYS } from './game/constants.js';
import { audio } from './audio.js';
import { gameState } from './game/state.js';
import BootScene from './game/scenes/BootScene.js';
import TitleScene from './game/scenes/TitleScene.js';
import GameScene from './game/scenes/GameScene.js';
import PauseScene from './game/scenes/PauseScene.js';
import AlbumScene from './game/scenes/AlbumScene.js';
import FinaleScene from './game/scenes/FinaleScene.js';

const config = {
  type: Phaser.AUTO,
  parent: 'game',
  width: VIEW_W,
  height: VIEW_H,
  backgroundColor: '#080d20',
  pixelArt: true,
  roundPixels: true,
  antialias: false,
  disableContextMenu: true,
  banner: false,
  scale: {
    mode: Phaser.Scale.FIT,
    autoCenter: Phaser.Scale.CENTER_BOTH,
    width: VIEW_W,
    height: VIEW_H,
    expandParent: false,
  },
  physics: {
    default: 'arcade',
    arcade: {
      gravity: { y: PHYS.gravity, x: 0 },
      debug: false,
      tileBias: 16,
      fixedStep: true,
    },
  },
  input: {
    activePointers: 5,
    touch: { capture: true },
    mouse: { preventDefaultWheel: true },
    keyboard: { target: window },
  },
  render: {
    antialias: false,
    antialiasGL: false,
    pixelArt: true,
    roundPixels: true,
    powerPreference: 'high-performance',
  },
  audio: { noAudio: true },
  scene: [BootScene, TitleScene, GameScene, PauseScene, AlbumScene, FinaleScene],
};

async function assetExists(url) {
  try {
    const res = await fetch(url, { cache: 'no-store' });
    if (!res.ok) return false;
    const ct = res.headers.get('content-type') || '';
    return ct.toLowerCase().startsWith('image/');
  } catch {
    return false;
  }
}

async function waitForFonts() {
  try {
    if (!document.fonts) return;
    await Promise.all([
      document.fonts.load('8px "Press Start 2P"', 'Наш год ♥ ← → ↑ · 2027 «» —'),
      document.fonts.load('32px "Press Start 2P"', 'НАШ ГОД'),
    ]);
    await document.fonts.ready;
  } catch { /* шрифт подхватится браузером и без этого */ }
}

async function boot() {
  await waitForFonts();

  // Необязательные листы альбома: слоты 5_hugs / 6_treats включаются,
  // если файл реально существует. Проверяем content-type, чтобы dev-сервер
  // с SPA-fallback не принял index.html за картинку.
  const optional = {
    5: await assetExists('album/5_hugs_sheet.png'),
    6: await assetExists('album/6_treats_sheet.png'),
  };
  window.__NASH_OPTIONAL_ALBUM__ = optional;

  const game = new Phaser.Game(config);

  // Небольшой публичный мостик для Playwright-проверок (не влияет на игру).
  window.__nashGod = {
    game,
    state: gameState,
    audio,
    config,
    getScene(key) {
      return game.scene.getScene(key);
    },
    activeScenes() {
      return ['Boot', 'Title', 'Game', 'Pause', 'Album', 'Finale']
        .map((k) => game.scene.getScene(k))
        .filter((s) => s && s.scene.isActive())
        .map((s) => s.scene.key);
    },
    pausedScenes() {
      return ['Game', 'Album', 'Finale']
        .map((k) => game.scene.getScene(k))
        .filter((s) => s && s.scene.isPaused())
        .map((s) => s.scene.key);
    },
    optional,
  };
}

boot().catch((err) => {
  // Если что-то пошло совсем не так, покажем это на странице, а не только в консоли.
  // eslint-disable-next-line no-console
  console.error('[Наш год] boot failed', err);
  const el = document.getElementById('game');
  if (el) {
    el.innerHTML = '<div style="color:#ffe8b0;font-family:monospace;padding:24px;font-size:14px">Не удалось запустить игру :( Обнови страницу.</div>';
  }
});

// На iOS долгий тап по канвасу не должен открывать меню/выделение.
document.addEventListener('contextmenu', (e) => e.preventDefault());
document.addEventListener('gesturestart', (e) => e.preventDefault());
