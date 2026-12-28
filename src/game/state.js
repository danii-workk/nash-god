// Небольшое глобальное состояние одного прохождения.
// Сохраняется между сценами (игра → альбом → финал), сбрасывается при новом забеге.
import { MAX_HEARTS } from './constants.js';

export const gameState = {
  hearts: MAX_HEARTS,
  maxHearts: MAX_HEARTS,
  season: 'winter',
  memories: [false, false, false, false, false, false],
  secrets: [],
  maxCombo: 0,
  finished: false,

  reset() {
    this.hearts = this.maxHearts;
    this.season = 'winter';
    this.memories = [false, false, false, false, false, false];
    this.secrets = [];
    this.maxCombo = 0;
    this.finished = false;
  },
};

export function setSeason(season) {
  gameState.season = season === 'spring' ? 'spring' : 'winter';
  return gameState.season;
}

export function addSecret(zoneIndex) {
  if (!gameState.secrets.includes(zoneIndex)) {
    gameState.secrets.push(zoneIndex);
    gameState.secrets.sort((a, b) => a - b);
  }
}

export function healHeart(amount = 1) {
  const before = gameState.hearts;
  gameState.hearts = Math.min(gameState.maxHearts, gameState.hearts + amount);
  return gameState.hearts - before;
}

export function damageHeart(amount = 1) {
  gameState.hearts = Math.max(0, gameState.hearts - amount);
  return gameState.hearts;
}
