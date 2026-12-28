/* ============================================================================
 * «Наш год» — src/audio.js
 * ----------------------------------------------------------------------------
 * Полностью процедурный саундтрек и SFX для игры «Наш год» (WebAudio API).
 * Никаких аудиофайлов, зависимостей и сетевых запросов.
 *
 * Публичный API (именованный экспорт `audio` + default export):
 *   await audio.unlock()            — создать/разбудить AudioContext из жеста
 *   audio.isUnlocked()              — true, когда контекст реально звучит (running)
 *   audio.setMuted(bool) / isMuted()
 *   audio.startMusic(mood?)         — 'title' | 'explore' | 'finale' | 'ending'
 *   audio.stopMusic()
 *   audio.setPaused(bool)           — пауза ТОЛЬКО музыки (SFX продолжают работать)
 *   audio.sfx(name, opts?)          — короткий одноразовый звук
 *   audio.getState()                — { unlocked, muted, paused, mood }
 *   audio.destroy()                 — остановить всё и закрыть контекст
 *
 * Важно:
 *  - при импорте модуль НИЧЕГО не делает: ни window, ни AudioContext, ни localStorage;
 *  - AudioContext создаётся только внутри unlock() (вызывать из pointerdown/keydown);
 *  - все методы безопасны в Node/SSR, при отсутствии WebAudio и до разблокировки;
 *  - модуль не пишет в console и не оставляет необработанных Promise-рейекшенов.
 *
 * Устройство:
 *  - 4 оригинальные композиции описаны данными (SCORES) и компилируются в
 *    пошаговые события (compileMood) — 16-шаговая сетка, 16/24 такта;
 *  - один планировщик (setInterval 30 мс, lookahead 0.16 с) ведёт активный трек;
 *  - при смене настроения старый трек плавно уходит (350 мс), новый входит;
 *  - инструменты: мягкий square/triangle лид, triangle-бас, колокольчики/pluck,
 *    тёплые пэды, лёгкие шумовые барабаны (kick/snare/hat/shaker/clap);
 *  - граф: инструменты → musicBus → compressor → master → destination,
 *    SFX → sfxBus → compressor → master; master управляет mute;
 *  - SFX не зависят от музыки; при скрытой вкладке музыка встаёт на паузу сама
 *    (и продолжает с того же места), SFX остаются доступны.
 * ========================================================================== */

/* ----------------------------------------------------------------------------
 * 1. Константы
 * -------------------------------------------------------------------------- */

const STORAGE_KEY = 'nash-god-muted';
const LOOKAHEAD = 0.16; // сек: насколько вперёд планируем ноты
const TICK_MS = 30; // мс: период планировщика (25–50 по брифу)
const CROSSFADE = 0.35; // сек: кроссфейд при смене настроения
const STOP_FADE = 0.28; // сек: затухание stopMusic()
const PAUSE_DUCK = 0.045; // сек: приглушение musicBus при паузе
const SFX_RATE_MS = 30; // мс: антидребезг одинаковых SFX
const SFX_PENDING_TTL_MS = 500; // мс: сколько ждёт SFX, заказанный до resume()
const PENDING_SFX_MAX = 6;
const MASTER_VOLUME = 0.9; // общий уровень громкости (master gain)
const MUSIC_LEVEL = 0.7; // трим громкости музыки относительно SFX (только трек-гейн)
const SOFT_CLIP = 0.17; // мягкий лимитер (tanh) после master: потолок пиков ~0.17
const VALID_MOODS = ['title', 'explore', 'finale', 'ending'];
const DEFAULT_MOOD = 'explore';
const STEPS_PER_BAR = 16;

/* ----------------------------------------------------------------------------
 * 2. Музыкальная теория: ноты, аккорды, частоты
 * -------------------------------------------------------------------------- */

const NOTE_PC = {
  C: 0, 'C#': 1, Db: 1, D: 2, 'D#': 3, Eb: 3, E: 4, F: 5, 'F#': 6, Gb: 6,
  G: 7, 'G#': 8, Ab: 8, A: 9, 'A#': 10, Bb: 10, B: 11,
};

// Интервалы аккордов в полутонах от основы.
const CHORD_QUALITIES = {
  '': [0, 4, 7],
  maj: [0, 4, 7],
  maj7: [0, 4, 7, 11],
  maj9: [0, 4, 7, 11, 14],
  add9: [0, 4, 7, 14],
  '6': [0, 4, 7, 9],
  m: [0, 3, 7],
  m7: [0, 3, 7, 10],
  m9: [0, 3, 7, 10, 14],
  madd9: [0, 3, 7, 14],
  '7': [0, 4, 7, 10],
  sus2: [0, 2, 7],
  sus4: [0, 5, 7],
  '7sus4': [0, 5, 7, 10],
  dim: [0, 3, 6],
  m7b5: [0, 3, 6, 10],
};

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

function mtof(midi) {
  return 440 * Math.pow(2, (midi - 69) / 12);
}

/** 'C4' → 60, 'F#5' → 78, 'Bb4' → 70. Возвращает null для мусора. */
function noteToMidi(name) {
  if (typeof name !== 'string') return null;
  const m = /^([A-G][#b]?)(-?\d)$/.exec(name);
  if (!m) return null;
  const pc = NOTE_PC[m[1]];
  if (pc === undefined) return null;
  return pc + (Number(m[2]) + 1) * 12;
}

/** Наименьшая нота с данным классом высоты в диапазоне [low, low+12). */
function rootInRange(pc, low) {
  return low + (((pc - low) % 12) + 12) % 12;
}

/** 'Fmaj7' → { rootPc, bassPc, quality }. null — если символ не распознан. */
function parseChord(sym) {
  if (typeof sym !== 'string') return null;
  const m = /^([A-G][#b]?)([A-Za-z0-9]*)(?:\/([A-G][#b]?))?$/.exec(sym.trim());
  if (!m) return null;
  const rootPc = NOTE_PC[m[1]];
  const quality = CHORD_QUALITIES[m[2]];
  if (rootPc === undefined || !quality) return null;
  const bassPc = m[3] ? NOTE_PC[m[3]] : rootPc;
  if (bassPc === undefined) return null;
  return { rootPc, bassPc, quality };
}

/** Строка такта 'A5:4 C6:4 E6:8' → [[step, midi, durSteps], ...]. */
function parseMelodyBar(str, barIndex) {
  const tokens = String(str).trim().split(/\s+/).filter(Boolean);
  const out = [];
  let step = 0;
  for (const tok of tokens) {
    const parts = tok.split(':');
    const name = parts[0];
    const dur = Number(parts[1]);
    if (!Number.isFinite(dur) || dur <= 0 || Math.floor(dur) !== dur) {
      throw new Error('Некорректная длительность в мелодии, такт ' + (barIndex + 1) + ': ' + tok);
    }
    if (name !== 'r' && name !== '-') {
      const midi = noteToMidi(name);
      if (midi === null) {
        throw new Error('Некорректная нота в мелодии, такт ' + (barIndex + 1) + ': ' + name);
      }
      out.push([step, midi, dur]);
    }
    step += dur;
  }
  if (step !== STEPS_PER_BAR) {
    throw new Error('Мелодия, такт ' + (barIndex + 1) + ': сумма долей ' + step + ' вместо ' + STEPS_PER_BAR);
  }
  return out;
}

/* ----------------------------------------------------------------------------
 * 3. Оригинальные композиции (SCORES)
 * ----------------------------------------------------------------------------
 * Формат:
 *   bpm, bars              — темп и длина петли (16 шагов = 1 такт = 4 доли);
 *   chords[]               — по одному аккорду на такт ('Bb/D' — слэш-бас);
 *   melody[]               — 16 строк по 16 шагов: 'нота:длительность' / 'r:длительность';
 *   lead                   — голос мелодии (square с triangle-подмесом или bell);
 *   arp                    — 16-шаговая секвенция индексов аккордовых тонов (-1 = пауза);
 *   bass                   — такты [шаг, полутонов от основы, длительность в шагах];
 *   pad / padHigh          — тёплые аккорды (и воздушная верхняя подложка);
 *   drums                  — 16-символьные паттерны: x — удар, o — тихий, . — пауза;
 *   sparkle                — редкие высокие «снежинки» (колокольчики).
 *
 * Все мелодии и прогрессии сочинены для игры; узнаваемых чужих тем здесь нет.
 * -------------------------------------------------------------------------- */

/* Настроение «title» — «Первый снег».
 * Фа мажор с лидийской ноткой (B♮ в мелодии поверх Fmaj7), 90 BPM, 16 тактов.
 * Разреженная музыкальная шкатулка: колокольчики, тёплый пэд, мягкий бас,
 * арпеджио и редкие искры; во второй половине — лёгкий шейкер. */
const SCORE_TITLE = {
  bpm: 90,
  bars: 16,
  chords: [
    'Fmaj7', 'Cadd9/E', 'Dm7', 'Bbmaj7',
    'Fmaj7', 'Am7', 'Bbmaj7', 'Cadd9',
    'Dm7', 'Bbmaj7', 'Fmaj7', 'Cadd9/E',
    'Dm7', 'Bbmaj7', 'Gm7', 'Cadd9',
  ],
  melody: [
    'A5:4 C6:4 E6:2 D6:2 C6:4',
    'D6:4 E6:4 C6:8',
    'F6:4 E6:4 D6:4 A5:4',
    'Bb5:4 D6:4 C6:8',
    'A5:4 C6:4 E6:2 D6:2 C6:4',
    'E6:4 D6:4 C6:4 A5:4',
    'Bb5:4 D6:4 F6:2 E6:2 D6:4',
    'E6:4 D6:4 C6:8',
    'D6:4 F6:4 A6:4 F6:4',
    'G6:4 F6:4 D6:4 Bb5:4',
    'A5:4 C6:4 D6:2 C6:2 A5:4',
    'G5:4 C6:4 E6:4 D6:4',
    'F6:4 E6:4 D6:4 A5:4',
    'Bb5:4 D6:4 F6:4 D6:4',
    'G5:4 Bb5:4 D6:4 C6:4',
    'G6:4 E6:4 D6:4 C6:4',
  ],
  lead: { voice: 'bell', gain: 0.064, pan: 0.0 },
  arp: {
    from: 4, seq: [0, -1, 1, -1, 2, -1, 1, -1, 0, -1, 1, -1, 2, -1, 3, -1],
    low: 69, gain: 0.028, decay: 0.52, cutoff: 2400, pan: -0.15, voice: 'pluck',
  },
  bass: { pat: [[0, 0, 8], [8, 7, 8]], gain: 0.054, cutoff: 470 },
  pad: { low: 52, gain: 0.021, cutoff: 900, att: 0.6, rel: 0.95, notes: 4 },
  drums: {
    shaker: { pat: '..o...o...o...o.', gain: 0.018, from: 8, to: 16 },
  },
  sparkle: { pat: '....x.......o...', gain: 0.016, low: 76, notes: 3, decay: 0.75, from: 4, to: 16 },
};

/* Настроение «explore» — «Домой по снегу» (главная тема игры).
 * Ре мажор, 100 BPM, 24 такта: A (1–8) — тема, B (9–16) — развитие,
 * A' (17–24) — возвращение с каденцией в тонику. Мягкий square-лид,
 * пружинистый triangle-бас, pluck-арпеджио, пэд, лёгкие барабаны. */
const SCORE_EXPLORE = {
  bpm: 100,
  bars: 24,
  chords: [
    'D', 'A', 'Bm7', 'G', 'D/F#', 'Em7', 'G', 'A',
    'Bm7', 'G', 'D', 'A', 'Bm7', 'G', 'Em7', 'A',
    'D', 'A', 'Bm7', 'G', 'D/F#', 'Em7', 'A', 'D',
  ],
  melody: [
    'F#5:4 A5:4 D6:6 A5:2',
    'C#6:4 B5:2 A5:2 E5:4 r:4',
    'D6:4 B5:4 A5:2 B5:2 F#5:4',
    'G5:4 A5:2 B5:2 D6:4 B5:4',
    'F#5:4 A5:4 D6:4 E6:4',
    'E6:4 D6:2 B5:2 G5:4 B5:4',
    'B5:4 A5:2 B5:2 D6:4 E6:2 D6:2',
    'E6:4 C#6:4 B5:4 A5:4',
    'F#5:4 B5:4 D6:4 C#6:2 B5:2',
    'G5:4 B5:4 D6:6 B5:2',
    'A5:4 D6:4 F#6:2 E6:2 D6:4',
    'C#6:4 E6:4 D6:2 C#6:2 A5:4',
    'F#5:4 B5:4 D6:4 C#6:2 B5:2',
    'B5:4 D6:4 E6:4 D6:2 B5:2',
    'G5:4 B5:4 E6:4 D6:4',
    'C#6:4 B5:2 A5:2 B5:4 r:4',
    'F#5:4 A5:4 D6:6 A5:2',
    'C#6:4 B5:2 A5:2 E5:4 r:4',
    'D6:4 B5:4 A5:2 B5:2 F#5:4',
    'G5:4 A5:2 B5:2 D6:4 E6:4',
    'F#6:4 E6:4 D6:4 A5:4',
    'G5:4 B5:4 E6:4 D6:4',
    'C#6:4 E6:4 D6:2 B5:2 A5:4',
    'F#5:4 A5:4 D6:8',
  ],
  lead: {
    gain: 0.052, cutoff: 2000, tri: 0.42, q: 0.8,
    att: 0.012, rel: 0.15, sus: 0.6, pan: 0.02,
  },
  arp: {
    seq: [0, -1, 1, 2, -1, 2, 1, -1, 0, -1, 1, 2, -1, 3, 2, -1],
    low: 62, gain: 0.03, decay: 0.34, cutoff: 2600, pan: -0.2, voice: 'pluck',
  },
  bass: {
    pat: [[0, 0, 2], [2, 0, 2], [4, 0, 2], [6, 0, 2], [8, 7, 2], [10, 0, 2], [12, 0, 2], [14, 12, 2]],
    gain: 0.046, cutoff: 520,
  },
  pad: { low: 52, gain: 0.021, cutoff: 1000, att: 0.35, rel: 0.6, notes: 4 },
  padHigh: { low: 66, gain: 0.0075, cutoff: 2400, att: 0.5, rel: 0.8, notes: 3, from: 8, to: 24 },
  drums: {
    kick: { pat: 'x.......x.......', gain: 0.075 },
    snare: { pat: '....x.......x...', gain: 0.036 },
    hat: { pat: 'x.o.x.o.x.o.x.o.', gain: 0.023 },
    shaker: { pat: '.o.o.o.o.o.o.o.o', gain: 0.011, from: 8, to: 16 },
  },
  sparkle: { pat: '..x.......x.....', gain: 0.017, low: 76, notes: 3, decay: 0.65, from: 16, to: 24 },
};

/* Настроение «finale» — «Взять за руки» (площадь у Байтерека).
 * Ми-бемоль мажор, 90 BPM, 16 тактов. Тёплый певучий лид (square+triangle
 * с лёгким вибрато), колокольное удвоение, 16-е «арфовые» арпеджио,
 * насыщенный пэд, мягкая ритм-секция; вторая половина приподнята. */
const SCORE_FINALE = {
  bpm: 90,
  bars: 16,
  chords: [
    'Ebmaj7', 'Bb/D', 'Cm7', 'Abmaj7',
    'Eb/G', 'Fm7', 'Abmaj7', 'Bb',
    'Abmaj7', 'Bb', 'Gm7', 'Cm7',
    'Abmaj7', 'Bb', 'Eb', 'Bb',
  ],
  melody: [
    'Bb4:4 Eb5:4 G5:6 F5:2',
    'F5:4 D5:4 Bb4:8',
    'C5:4 Eb5:4 G5:6 Bb5:2',
    'Ab5:4 G5:4 Eb5:8',
    'G5:4 Bb5:4 Eb6:6 D6:2',
    'C6:4 Ab5:4 F5:4 Ab5:4',
    'Ab5:4 C6:4 Eb6:6 D6:2',
    'D6:4 C6:4 Bb5:4 F5:4',
    'Eb5:4 G5:4 C6:6 Bb5:2',
    'D6:4 C6:2 Bb5:2 F5:4 D5:4',
    'G5:4 Bb5:4 D6:4 Bb5:4',
    'Eb6:4 D6:4 C6:4 G5:4',
    'Ab5:4 C6:4 Eb6:6 D6:2',
    'F5:4 Bb5:4 D6:6 C6:2',
    'Eb6:4 D6:2 C6:2 Bb5:4 G5:4',
    'D6:4 C6:2 Bb5:2 F5:4 r:4',
  ],
  lead: {
    gain: 0.056, cutoff: 1550, tri: 0.55, q: 0.7,
    att: 0.028, rel: 0.26, sus: 0.7, vib: 6, vibRate: 5, vibDelay: 0.16, pan: 0,
    double: { semitones: 12, maxMidi: 82, gain: 0.022, pan: 0.18 },
  },
  arp: {
    seq: [0, 1, 2, 3, 4, 5, 4, 3, 2, 3, 4, 5, 4, 3, 2, 1],
    low: 58, gain: 0.026, decay: 0.42, cutoff: 2300, pan: -0.22, voice: 'pluck',
  },
  bass: {
    pat: [[0, 0, 6], [6, 7, 2], [8, 0, 4], [12, 7, 2], [14, 12, 2]],
    gain: 0.052, cutoff: 480,
  },
  pad: { low: 48, gain: 0.022, cutoff: 1000, att: 0.55, rel: 0.9, notes: 4 },
  padHigh: { low: 67, gain: 0.007, cutoff: 2300, att: 0.8, rel: 1.1, notes: 3 },
  drums: {
    kick: { pat: 'x.......x.......', gain: 0.07 },
    snare: { pat: '....x.......x...', gain: 0.032 },
    hat: { pat: 'o.o.o.o.o.o.o.o.', gain: 0.013 },
    shaker: { pat: '..o...o...o...o.', gain: 0.017 },
    clap: { pat: '....x.......x...', gain: 0.016, from: 8, to: 16 },
  },
  sparkle: { pat: '....x.......o...', gain: 0.016, low: 72, notes: 3, decay: 0.8, from: 8, to: 16 },
};

/* Настроение «ending» — «Наш год» (финальный праздник).
 * Ля мажор (доминанта главной темы — светлый подъём), 104 BPM, 24 такта:
 * A (1–8), B (9–16), A' (17–24) с разрешением в тонику. Ярче и бодрее:
 * square-лид с колокольчиком-удвоением, 16-е арпеджио, пружинистый бас,
 * kick/snare/clap/hat/shaker и «снежинки»-колокольчики. */
const SCORE_ENDING = {
  bpm: 104,
  bars: 24,
  chords: [
    'A', 'E', 'F#m7', 'D', 'A/C#', 'D', 'Bm7', 'E',
    'D', 'E', 'F#m7', 'A/C#', 'D', 'E', 'Bm7', 'E',
    'A', 'E', 'F#m7', 'D', 'A/C#', 'D', 'E', 'A',
  ],
  melody: [
    'E5:2 A5:2 C#6:4 B5:2 A5:2 E5:4',
    'B5:4 G#5:2 B5:2 E6:6 C#6:2',
    'C#6:2 F#6:2 E6:2 C#6:2 A5:2 C#6:2 E6:4',
    'D6:4 A5:4 F#5:4 A5:4',
    'A5:2 C#6:2 E6:4 C#6:2 A5:2 E5:4',
    'F#5:2 A5:2 D6:4 E6:2 D6:2 A5:4',
    'B5:2 D6:2 F#6:4 E6:2 D6:2 B5:4',
    'E6:4 D6:2 B5:2 G#5:4 B5:4',
    'A5:4 D6:4 F#6:4 E6:4',
    'E6:4 D6:4 B5:4 G#5:4',
    'C#6:4 F#6:4 E6:4 C#6:4',
    'E6:4 C#6:4 A5:4 C#6:4',
    'F#6:4 E6:4 D6:4 A5:4',
    'B5:4 E6:4 D6:2 B5:2 G#5:4',
    'B5:4 D6:4 F#6:4 E6:4',
    'E6:4 D6:2 B5:2 G#5:4 B5:4',
    'E5:2 A5:2 C#6:4 B5:2 A5:2 E5:4',
    'B5:4 G#5:2 B5:2 E6:6 C#6:2',
    'C#6:2 F#6:2 E6:2 C#6:2 A5:2 C#6:2 E6:4',
    'D6:4 F#6:4 E6:2 D6:2 A5:4',
    'A5:2 C#6:2 E6:4 C#6:2 A5:2 E5:4',
    'F#5:2 A5:2 D6:4 E6:2 D6:2 A5:4',
    'C#6:4 E6:4 D6:2 B5:2 G#5:4',
    'E6:4 D6:2 C#6:2 A5:8',
  ],
  lead: {
    gain: 0.052, cutoff: 2300, tri: 0.4, q: 0.8,
    att: 0.01, rel: 0.15, sus: 0.6, pan: 0,
    double: { semitones: 12, maxMidi: 81, gain: 0.02, pan: 0.2 },
  },
  arp: {
    seq: [0, 1, 2, 3, 4, 3, 2, 1, 0, 1, 2, 3, 4, 5, 4, 2],
    low: 62, gain: 0.027, decay: 0.3, cutoff: 2800, pan: -0.2, voice: 'pluck',
  },
  bass: {
    pat: [[0, 0, 2], [2, 0, 2], [4, 7, 2], [6, 12, 2], [8, 0, 2], [10, 0, 2], [12, 7, 2], [14, 12, 2]],
    gain: 0.048, cutoff: 520,
  },
  pad: { low: 52, gain: 0.02, cutoff: 1100, att: 0.3, rel: 0.55, notes: 4 },
  padHigh: { low: 66, gain: 0.007, cutoff: 2500, att: 0.45, rel: 0.75, notes: 3, from: 8, to: 24 },
  drums: {
    kick: { pat: 'x...o...x...o...', gain: 0.072 },
    snare: { pat: '....x.......x...', gain: 0.036 },
    clap: { pat: '....x.......x...', gain: 0.02, from: 8, to: 24 },
    hat: { pat: 'x.o.x.o.x.o.x.o.', gain: 0.022 },
    shaker: { pat: '..o...o...o...o.', gain: 0.015 },
  },
  sparkle: { pat: '..x...x...x...x.', gain: 0.016, low: 76, notes: 3, decay: 0.6, from: 8, to: 24 },
};

const SCORES = {
  title: SCORE_TITLE,
  explore: SCORE_EXPLORE,
  finale: SCORE_FINALE,
  ending: SCORE_ENDING,
};

/* ----------------------------------------------------------------------------
 * 4. Компиляция партитуры в пошаговые события
 * -------------------------------------------------------------------------- */

const compileCache = new Map();

/**
 * Превращает описание настроения в { bpm, stepDur, totalSteps, events }.
 * events[step] — массив событий, которые планировщик запускает в этот шаг.
 * Кидает Error только при ошибке в статических данных (ловится в beginTrack).
 */
function compileMood(moodName) {
  const cached = compileCache.get(moodName);
  if (cached) return cached;

  const cfg = SCORES[moodName];
  if (!cfg) throw new Error('Неизвестное настроение: ' + moodName);

  const bpm = cfg.bpm;
  const stepDur = 60 / bpm / 4;
  const bars = cfg.bars;
  const totalSteps = bars * STEPS_PER_BAR;
  const barDur = stepDur * STEPS_PER_BAR;
  const events = Array.from({ length: totalSteps }, () => []);
  const add = (absStep, ev) => {
    if (absStep >= 0 && absStep < totalSteps) events[absStep].push(ev);
  };

  if (cfg.chords.length !== bars || cfg.melody.length !== bars) {
    throw new Error('Несовпадение числа тактов в ' + moodName);
  }

  // --- Разбор аккордов и производных голосов --------------------------------
  const bassLow = 36;
  const chords = cfg.chords.map((sym, i) => {
    const c = parseChord(sym);
    if (!c) throw new Error('Неизвестный аккорд в ' + moodName + ', такт ' + (i + 1) + ': ' + sym);
    const rootBassMidi = rootInRange(c.rootPc, bassLow);
    const bassMidi = rootInRange(c.bassPc, bassLow);

    const info = { rootPc: c.rootPc, rootBassMidi, bassMidi };

    if (cfg.pad) {
      const root = rootInRange(c.rootPc, cfg.pad.low);
      info.padMidis = c.quality.slice(0, cfg.pad.notes || 4).map((iv) => root + iv);
    }
    if (cfg.padHigh) {
      const root = rootInRange(c.rootPc, cfg.padHigh.low);
      info.padHighMidis = c.quality.slice(0, cfg.padHigh.notes || 3).map((iv) => root + iv);
    }
    if (cfg.arp) {
      const root = rootInRange(c.rootPc, cfg.arp.low);
      const arr = [];
      for (const iv of c.quality) arr.push(root + iv);
      for (const iv of c.quality) arr.push(root + iv + 12);
      arr.sort((a, b) => a - b);
      info.arpNotes = arr.filter((v, i, a) => i === 0 || v !== a[i - 1]);
    }
    if (cfg.sparkle) {
      const root = rootInRange(c.rootPc, cfg.sparkle.low);
      info.sparkleMidis = c.quality.slice(0, cfg.sparkle.notes || 3).map((iv) => root + iv);
    }
    return info;
  });

  // --- Лид (мелодия) + опциональное колокольное удвоение --------------------
  const lead = cfg.lead;
  for (let b = 0; b < bars; b++) {
    const notes = parseMelodyBar(cfg.melody[b], b);
    for (const [s, midi, ds] of notes) {
      const durSec = ds * stepDur;
      if (lead.voice === 'bell') {
        add(b * STEPS_PER_BAR + s, {
          v: 'bell', f: mtof(midi), d: clamp(durSec * 1.5, 0.45, 1.9),
          g: lead.gain, pan: lead.pan || 0,
        });
      } else {
        add(b * STEPS_PER_BAR + s, {
          v: 'lead', f: mtof(midi), d: durSec, g: lead.gain, pan: lead.pan || 0,
          cutoff: lead.cutoff || 1900, tri: lead.tri === undefined ? 0.4 : lead.tri,
          q: lead.q || 0.7, att: lead.att === undefined ? 0.012 : lead.att,
          rel: lead.rel === undefined ? 0.16 : lead.rel,
          sus: lead.sus === undefined ? 0.62 : lead.sus,
          vib: lead.vib || 0, vibRate: lead.vibRate || 5, vibDelay: lead.vibDelay || 0.15,
        });
        if (lead.double && midi <= lead.double.maxMidi) {
          add(b * STEPS_PER_BAR + s, {
            v: 'bell', f: mtof(midi + (lead.double.semitones || 12)),
            d: clamp(durSec * 1.4, 0.4, 1.5),
            g: lead.double.gain, pan: lead.double.pan === undefined ? 0.15 : lead.double.pan,
          });
        }
      }
    }
  }

  // --- Арпеджио --------------------------------------------------------------
  if (cfg.arp) {
    const a = cfg.arp;
    const from = a.from === undefined ? 0 : a.from;
    const to = a.to === undefined ? bars : a.to;
    if (a.seq.length !== STEPS_PER_BAR) throw new Error('Арпеджио ' + moodName + ': нужно 16 шагов');
    for (let b = from; b < to; b++) {
      const notes = chords[b].arpNotes;
      for (let s = 0; s < STEPS_PER_BAR; s++) {
        const idx = a.seq[s];
        if (idx === null || idx === undefined || idx < 0 || idx >= notes.length) continue;
        const accent = s === 0 ? 1 : s % 4 === 0 ? 0.88 : s % 2 === 0 ? 0.76 : 0.66;
        add(b * STEPS_PER_BAR + s, {
          v: a.voice === 'bell' ? 'bell' : 'pluck', f: mtof(notes[idx]),
          d: a.decay === undefined ? 0.38 : a.decay,
          g: a.gain * accent, pan: a.pan || 0, cutoff: a.cutoff || 2600,
        });
      }
    }
  }

  // --- Бас -------------------------------------------------------------------
  if (cfg.bass) {
    const bs = cfg.bass;
    const from = bs.from === undefined ? 0 : bs.from;
    const to = bs.to === undefined ? bars : bs.to;
    for (let b = from; b < to; b++) {
      const c = chords[b];
      for (const hit of bs.pat) {
        const s = hit[0];
        const semi = hit[1];
        const ds = hit[2];
        let midi;
        if (semi === 0) {
          midi = c.bassMidi;
        } else {
          midi = c.rootBassMidi + semi;
          // Для слэш-аккордов подтягиваем скачок к басовому регистру, чтобы
          // квинта/октава не улетали слишком высоко (и оставались тонами аккорда).
          let guard = 0;
          while (midi > c.bassMidi + 14 && guard++ < 4) midi -= 12;
          while (midi < c.bassMidi - 9 && guard++ < 8) midi += 12;
        }
        add(b * STEPS_PER_BAR + s, {
          v: 'bass', f: mtof(midi), d: ds * stepDur,
          g: bs.gain * (s === 0 ? 1 : 0.9), cutoff: bs.cutoff || 520,
        });
      }
    }
  }

  // --- Пэды (основной и воздушный) ------------------------------------------
  for (const key of ['pad', 'padHigh']) {
    const p = cfg[key];
    if (!p) continue;
    const from = p.from === undefined ? 0 : p.from;
    const to = p.to === undefined ? bars : p.to;
    for (let b = from; b < to; b++) {
      const ms = key === 'pad' ? chords[b].padMidis : chords[b].padHighMidis;
      if (!ms || !ms.length) continue;
      add(b * STEPS_PER_BAR, {
        v: 'pad', ms, d: barDur, g: p.gain,
        cutoff: p.cutoff || 1000, att: p.att === undefined ? 0.4 : p.att,
        rel: p.rel === undefined ? 0.8 : p.rel, pan: p.pan || 0,
        detune: p.detune === undefined ? 5 : p.detune, soft: key === 'padHigh',
      });
    }
  }

  // --- Барабаны (шумовые, мягкие) -------------------------------------------
  if (cfg.drums) {
    const VEL = { x: 1, X: 1.15, o: 0.55, O: 0.72 };
    for (const name of ['kick', 'snare', 'hat', 'shaker', 'clap']) {
      const d = cfg.drums[name];
      if (!d) continue;
      const from = d.from === undefined ? 0 : d.from;
      const to = d.to === undefined ? bars : d.to;
      for (let b = from; b < to; b++) {
        const pat = Array.isArray(d.pat) ? d.pat[b % d.pat.length] || '' : d.pat;
        for (let s = 0; s < STEPS_PER_BAR; s++) {
          const vel = VEL[pat[s]];
          if (!vel) continue;
          add(b * STEPS_PER_BAR + s, { v: name, g: d.gain * vel, pan: d.pan || 0 });
        }
      }
    }
  }

  // --- «Снежинки»: редкие высокие колокольчики -----------------------------
  if (cfg.sparkle) {
    const sp = cfg.sparkle;
    const from = sp.from === undefined ? 0 : sp.from;
    const to = sp.to === undefined ? bars : sp.to;
    let hit = 0;
    for (let b = from; b < to; b++) {
      const notes = chords[b].sparkleMidis;
      for (let s = 0; s < STEPS_PER_BAR; s++) {
        const ch = sp.pat[s % sp.pat.length];
        if (ch !== 'x' && ch !== 'o') continue;
        const midi = notes[hit % notes.length];
        add(b * STEPS_PER_BAR + s, {
          v: 'bell', f: mtof(midi), d: sp.decay === undefined ? 0.7 : sp.decay,
          g: sp.gain * (ch === 'x' ? 1 : 0.65),
          pan: sp.pan === undefined ? (hit % 2 === 0 ? 0.24 : -0.24) : sp.pan,
        });
        hit++;
      }
    }
  }

  const compiled = { mood: moodName, bpm, stepDur, barDur, bars, totalSteps, events };
  compileCache.set(moodName, compiled);
  return compiled;
}

/* ----------------------------------------------------------------------------
 * 5. Голоса инструментов (WebAudio-синтез)
 * ----------------------------------------------------------------------------
 * Каждый голос создаёт одноразовые узлы, запускает их, а по onended отключает
 * свой выходной узел — после чего вся цепочка становится доступна GC.
 * -------------------------------------------------------------------------- */

/**
 * Выходной узел голоса: pan (StereoPanner, если есть) или обычный gain.
 * Всегда отдельный узел на голос — его безопасно отключить в onended.
 * Если передан panTo — панорама плавно едет от pan к panTo за dur секунд.
 */
function makeOut(c, dest, pan, panTo, t, dur) {
  if ((pan || panTo) && typeof c.createStereoPanner === 'function') {
    try {
      const n = c.createStereoPanner();
      const p0 = clamp(pan || 0, -1, 1);
      const p1 = panTo === undefined || panTo === null ? p0 : clamp(panTo, -1, 1);
      if (t !== undefined) n.pan.setValueAtTime(p0, t);
      else n.pan.value = p0;
      if (panTo !== undefined && panTo !== null && t !== undefined) {
        n.pan.linearRampToValueAtTime(p1, t + Math.max(0.01, dur || 0.2));
      }
      n.connect(dest);
      return n;
    } catch (_) {
      /*fallthrough to plain gain*/
    }
  }
  const n = c.createGain();
  n.gain.value = 1;
  n.connect(dest);
  return n;
}

/** Кусок белого шума из закэшированного буфера. */
function noiseSource(c, t, dur, offsetFrac) {
  if (!noiseBuf) return null;
  try {
    const s = c.createBufferSource();
    s.buffer = noiseBuf;
    const dd = Math.max(0.01, Math.min(dur, noiseBuf.duration - 0.05));
    const maxOff = Math.max(0, noiseBuf.duration - dd - 0.02);
    const off = maxOff * (offsetFrac === undefined ? Math.random() : clamp(offsetFrac, 0, 1));
    s.start(t, off, dd);
    return s;
  } catch (_) {
    return null;
  }
}

/** Колокольчик / музыкальная шкатулка: синусы с негармоническими обертонами. */
function voiceBell(c, dest, t, ev) {
  const f = ev.f;
  const g = ev.g;
  if (!(f > 0) || !(g > 0)) return;
  const decay = clamp(ev.d || 0.8, 0.07, 3.6);
  const out = makeOut(c, dest, ev.pan || 0);
  // [множитель частоты, доля амплитуды, доля длительности затухания]
  const partials = [[1, 1, 1], [2, 0.26, 0.62], [3, 0.085, 0.4], [4.1, 0.04, 0.26]];
  let fundamental = null;
  for (const [ratio, amp, dscale] of partials) {
    const pf = f * ratio;
    if (pf > 11500) continue;
    const pd = Math.max(0.055, decay * dscale);
    const o = c.createOscillator();
    o.type = 'sine';
    o.frequency.value = pf;
    const pg = c.createGain();
    const peak = g * amp;
    pg.gain.setValueAtTime(0, t);
    pg.gain.linearRampToValueAtTime(peak, t + 0.004);
    pg.gain.exponentialRampToValueAtTime(Math.max(0.00005, peak * 0.0025), t + pd);
    pg.gain.setValueAtTime(0, t + pd + 0.008);
    o.connect(pg);
    pg.connect(out);
    o.start(t);
    o.stop(t + pd + 0.035);
    if (ratio === 1) fundamental = o;
  }
  if (fundamental) {
    fundamental.onended = () => {
      try { out.disconnect(); } catch (_) { /* ignore */ }
    };
  }
}

/** Короткий щипок: triangle + тихий square через low-pass (арпеджио, combo). */
function voicePluck(c, dest, t, ev) {
  const f = ev.f;
  const g = ev.g;
  if (!(f > 0) || !(g > 0)) return;
  const decay = clamp(ev.d || 0.35, 0.06, 2.5);
  const cutoff = ev.cutoff || 2500;
  const out = makeOut(c, dest, ev.pan || 0);
  const lp = c.createBiquadFilter();
  lp.type = 'lowpass';
  lp.frequency.value = cutoff;
  lp.Q.value = 0.6;
  const env = c.createGain();
  env.gain.setValueAtTime(0, t);
  env.gain.linearRampToValueAtTime(g, t + 0.007);
  env.gain.exponentialRampToValueAtTime(Math.max(0.00005, g * 0.0015), t + decay);
  env.gain.setValueAtTime(0, t + decay + 0.012);
  lp.connect(env);
  env.connect(out);

  const o1 = c.createOscillator();
  o1.type = 'triangle';
  o1.frequency.value = f;
  o1.connect(lp);

  const o2 = c.createOscillator();
  o2.type = 'square';
  o2.frequency.value = f;
  const g2 = c.createGain();
  g2.gain.value = 0.2;
  o2.connect(g2);
  g2.connect(lp);

  const end = t + decay + 0.045;
  o1.start(t);
  o2.start(t);
  o1.stop(end);
  o2.stop(end);
  o1.onended = () => {
    try { out.disconnect(); } catch (_) { /* ignore */ }
  };
}

/** Мягкий square-лид (с triangle-подмесом, low-pass и опциональным вибрато). */
function voiceLead(c, dest, t, ev) {
  const f = ev.f;
  const g = ev.g;
  if (!(f > 0) || !(g > 0)) return;
  const dur = Math.max(0.04, ev.d || 0.2);
  const att = Math.max(0.004, ev.att === undefined ? 0.012 : ev.att);
  const rel = Math.max(0.03, ev.rel === undefined ? 0.16 : ev.rel);
  const sus = clamp(ev.sus === undefined ? 0.62 : ev.sus, 0.05, 1);
  const dTime = 0.12;
  let holdEnd = t + dur;
  if (holdEnd < t + att + dTime + 0.02) holdEnd = t + att + dTime + 0.02;
  const end = holdEnd + rel + 0.035;

  const out = makeOut(c, dest, ev.pan || 0);
  const lp = c.createBiquadFilter();
  lp.type = 'lowpass';
  lp.Q.value = ev.q === undefined ? 0.7 : ev.q;
  const cutoff = Math.max(140, ev.cutoff || 1800);
  lp.frequency.setValueAtTime(Math.min(8000, cutoff * 1.35), t);
  lp.frequency.exponentialRampToValueAtTime(Math.max(140, cutoff * 0.85), t + Math.min(0.3, Math.max(0.06, dur)));

  const env = c.createGain();
  env.gain.setValueAtTime(0, t);
  env.gain.linearRampToValueAtTime(g, t + att);
  env.gain.linearRampToValueAtTime(g * sus, t + att + dTime);
  env.gain.setValueAtTime(g * sus, holdEnd);
  env.gain.linearRampToValueAtTime(0, holdEnd + rel);
  lp.connect(env);
  env.connect(out);

  const o1 = c.createOscillator();
  o1.type = 'square';
  o1.frequency.value = f;
  const g1 = c.createGain();
  g1.gain.value = 0.8;
  o1.connect(g1);
  g1.connect(lp);

  const o2 = c.createOscillator();
  o2.type = 'triangle';
  o2.frequency.value = f;
  const g2 = c.createGain();
  g2.gain.value = ev.tri === undefined ? 0.4 : ev.tri;
  o2.connect(g2);
  g2.connect(lp);

  let lfo = null;
  if (ev.vib > 0) {
    lfo = c.createOscillator();
    lfo.type = 'sine';
    lfo.frequency.value = ev.vibRate || 5;
    const lg = c.createGain();
    lg.gain.value = ev.vib;
    lfo.connect(lg);
    lg.connect(o1.detune);
    lg.connect(o2.detune);
    const lfoStart = Math.min(end - 0.06, t + (ev.vibDelay === undefined ? 0.15 : ev.vibDelay));
    lfo.start(Math.max(t, lfoStart));
    lfo.stop(end);
  }

  o1.start(t);
  o2.start(t);
  o1.stop(end);
  o2.stop(end);
  o1.onended = () => {
    try { out.disconnect(); } catch (_) { /* ignore */ }
  };
  void lfo;
}

/** Тёплый triangle-бас с тихим октавным и синусным подмесом. */
function voiceBass(c, dest, t, ev) {
  const f = ev.f;
  const g = ev.g;
  if (!(f > 0) || !(g > 0)) return;
  const dur = Math.max(0.05, ev.d || 0.25);
  const att = 0.01;
  const dTime = 0.07;
  const sus = 0.72;
  const rel = 0.1;
  let holdEnd = t + dur;
  if (holdEnd < t + att + dTime + 0.015) holdEnd = t + att + dTime + 0.015;
  const end = holdEnd + rel + 0.03;

  const out = makeOut(c, dest, 0);
  const lp = c.createBiquadFilter();
  lp.type = 'lowpass';
  lp.frequency.value = ev.cutoff || 500;
  lp.Q.value = 0.8;
  const env = c.createGain();
  env.gain.setValueAtTime(0, t);
  env.gain.linearRampToValueAtTime(g, t + att);
  env.gain.linearRampToValueAtTime(g * sus, t + att + dTime);
  env.gain.setValueAtTime(g * sus, holdEnd);
  env.gain.linearRampToValueAtTime(0, holdEnd + rel);
  lp.connect(env);
  env.connect(out);

  const o1 = c.createOscillator();
  o1.type = 'triangle';
  o1.frequency.value = f;
  o1.connect(lp);

  const o2 = c.createOscillator();
  o2.type = 'triangle';
  o2.frequency.value = f * 2;
  const g2 = c.createGain();
  g2.gain.value = 0.16;
  o2.connect(g2);
  g2.connect(lp);

  const o3 = c.createOscillator();
  o3.type = 'sine';
  o3.frequency.value = f;
  const g3 = c.createGain();
  g3.gain.value = 0.3;
  o3.connect(g3);
  g3.connect(lp);

  o1.start(t);
  o2.start(t);
  o3.start(t);
  o1.stop(end);
  o2.stop(end);
  o3.stop(end);
  o1.onended = () => {
    try { out.disconnect(); } catch (_) { /* ignore */ }
  };
}

/** Тёплый пэд: расстроенные saw + triangle через low-pass (или soft: triangle+sine). */
function voicePad(c, dest, t, ev) {
  const ms = ev.ms || [];
  const g = ev.g;
  if (!ms.length || !(g > 0)) return;
  const hold = Math.max(0.1, ev.d || 1);
  const att = Math.max(0.03, ev.att === undefined ? 0.4 : ev.att);
  const rel = Math.max(0.05, ev.rel === undefined ? 0.8 : ev.rel);
  const out = makeOut(c, dest, ev.pan || 0);

  const lp = c.createBiquadFilter();
  lp.type = 'lowpass';
  lp.Q.value = 0.45;
  const cut = ev.cutoff || 1000;
  lp.frequency.setValueAtTime(Math.max(100, cut * 0.7), t);
  lp.frequency.linearRampToValueAtTime(cut, t + att);

  const env = c.createGain();
  env.gain.setValueAtTime(0, t);
  env.gain.linearRampToValueAtTime(g, t + att);
  env.gain.setValueAtTime(g, t + hold);
  env.gain.linearRampToValueAtTime(0, t + hold + rel);
  lp.connect(env);
  env.connect(out);

  const end = t + hold + rel + 0.05;
  let first = null;
  const det = ev.detune === undefined ? 5 : ev.detune;

  for (const m of ms) {
    const f = mtof(m);
    if (ev.soft) {
      const a = c.createOscillator();
      a.type = 'triangle';
      a.frequency.value = f;
      const ag = c.createGain();
      ag.gain.value = 0.7;
      a.connect(ag);
      ag.connect(lp);

      const b = c.createOscillator();
      b.type = 'sine';
      b.frequency.value = f;
      b.detune.value = m % 2 ? 3 : -3;
      const bg = c.createGain();
      bg.gain.value = 0.45;
      b.connect(bg);
      bg.connect(lp);

      a.start(t);
      b.start(t);
      a.stop(end);
      b.stop(end);
      if (!first) first = a;
    } else {
      for (const sign of [-1, 1]) {
        const o = c.createOscillator();
        o.type = 'sawtooth';
        o.frequency.value = f;
        o.detune.value = sign * det;
        const og = c.createGain();
        og.gain.value = 0.35;
        o.connect(og);
        og.connect(lp);
        o.start(t);
        o.stop(end);
        if (!first) first = o;
      }
      const tr = c.createOscillator();
      tr.type = 'triangle';
      tr.frequency.value = f;
      const tg = c.createGain();
      tg.gain.value = 0.5;
      tr.connect(tg);
      tg.connect(lp);
      tr.start(t);
      tr.stop(end);
    }
  }
  if (first) {
    first.onended = () => {
      try { out.disconnect(); } catch (_) { /* ignore */ }
    };
  }
}

/** Мягкий кик: синус с падением высоты + короткий шумовой «щелчок». */
function voiceKick(c, dest, t, ev) {
  const g = ev.g;
  if (!(g > 0)) return;
  const out = makeOut(c, dest, 0);
  const o = c.createOscillator();
  o.type = 'sine';
  o.frequency.setValueAtTime(145, t);
  o.frequency.exponentialRampToValueAtTime(52, t + 0.1);
  const e = c.createGain();
  e.gain.setValueAtTime(0, t);
  e.gain.linearRampToValueAtTime(g, t + 0.006);
  e.gain.exponentialRampToValueAtTime(Math.max(0.0001, g * 0.002), t + 0.21);
  e.gain.setValueAtTime(0, t + 0.23);
  o.connect(e);
  e.connect(out);
  o.start(t);
  o.stop(t + 0.26);
  o.onended = () => {
    try { out.disconnect(); } catch (_) { /* ignore */ }
  };

  const n = noiseSource(c, t, 0.04, 0.35);
  if (n) {
    const f = c.createBiquadFilter();
    f.type = 'lowpass';
    f.frequency.value = 700;
    const ng = c.createGain();
    ng.gain.setValueAtTime(g * 0.3, t);
    ng.gain.exponentialRampToValueAtTime(0.0001, t + 0.035);
    n.connect(f);
    f.connect(ng);
    ng.connect(out);
    n.onended = () => {
      try { ng.disconnect(); } catch (_) { /* ignore */ }
    };
  }
}

/** Мягкий «щеточный» снейр: полосовой шум + короткое triangle-тело. */
function voiceSnare(c, dest, t, ev) {
  const g = ev.g;
  if (!(g > 0)) return;
  const out = makeOut(c, dest, ev.pan || 0);
  const src = noiseSource(c, t, 0.17, 0.5);
  if (src) {
    const hp = c.createBiquadFilter();
    hp.type = 'highpass';
    hp.frequency.value = 450;
    const bp = c.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.value = 1900;
    bp.Q.value = 0.8;
    const e = c.createGain();
    e.gain.setValueAtTime(0, t);
    e.gain.linearRampToValueAtTime(g * 1.6, t + 0.004);
    e.gain.exponentialRampToValueAtTime(Math.max(0.00005, g * 0.01), t + 0.13);
    e.gain.setValueAtTime(0, t + 0.15);
    src.connect(hp);
    hp.connect(bp);
    bp.connect(e);
    e.connect(out);
  }
  const o = c.createOscillator();
  o.type = 'triangle';
  o.frequency.setValueAtTime(205, t);
  o.frequency.exponentialRampToValueAtTime(150, t + 0.06);
  const og = c.createGain();
  og.gain.setValueAtTime(g * 0.5, t);
  og.gain.exponentialRampToValueAtTime(0.0001, t + 0.07);
  o.connect(og);
  og.connect(out);
  o.start(t);
  o.stop(t + 0.09);
  const cleanup = src || o;
  cleanup.onended = () => {
    try { out.disconnect(); } catch (_) { /* ignore */ }
  };
}

/** Закрытый хэт: короткий high-pass шум. */
function voiceHat(c, dest, t, ev) {
  const g = ev.g;
  if (!(g > 0)) return;
  const out = makeOut(c, dest, ev.pan || 0);
  const src = noiseSource(c, t, 0.085, 0.3);
  if (!src) return;
  const hp = c.createBiquadFilter();
  hp.type = 'highpass';
  hp.frequency.value = 6500;
  hp.Q.value = 0.7;
  const e = c.createGain();
  e.gain.setValueAtTime(0, t);
  e.gain.linearRampToValueAtTime(g, t + 0.003);
  e.gain.exponentialRampToValueAtTime(Math.max(0.00005, g * 0.002), t + 0.055);
  e.gain.setValueAtTime(0, t + 0.065);
  src.connect(hp);
  hp.connect(e);
  e.connect(out);
  src.onended = () => {
    try { out.disconnect(); } catch (_) { /* ignore */ }
  };
}

/** Шейкер: чуть более «телесный» band-pass шум с мягкой атакой. */
function voiceShaker(c, dest, t, ev) {
  const g = ev.g;
  if (!(g > 0)) return;
  const out = makeOut(c, dest, ev.pan || 0);
  const src = noiseSource(c, t, 0.095, 0.4);
  if (!src) return;
  const bp = c.createBiquadFilter();
  bp.type = 'bandpass';
  bp.frequency.value = 6200;
  bp.Q.value = 1.1;
  const e = c.createGain();
  e.gain.setValueAtTime(0, t);
  e.gain.linearRampToValueAtTime(g * 1.6, t + 0.012);
  e.gain.exponentialRampToValueAtTime(Math.max(0.00005, g * 0.003), t + 0.075);
  e.gain.setValueAtTime(0, t + 0.088);
  src.connect(bp);
  bp.connect(e);
  e.connect(out);
  src.onended = () => {
    try { out.disconnect(); } catch (_) { /* ignore */ }
  };
}

/** Мягкий клэп: три коротких шумовых всплеска. */
function voiceClap(c, dest, t, ev) {
  const g = ev.g;
  if (!(g > 0)) return;
  const out = makeOut(c, dest, ev.pan || 0);
  const src = noiseSource(c, t, 0.2, 0.55);
  if (!src) return;
  const hp = c.createBiquadFilter();
  hp.type = 'highpass';
  hp.frequency.value = 600;
  const bp = c.createBiquadFilter();
  bp.type = 'bandpass';
  bp.frequency.value = 1350;
  bp.Q.value = 1.3;
  const e = c.createGain();
  e.gain.setValueAtTime(0, t);
  e.gain.linearRampToValueAtTime(g * 3.2, t + 0.004);
  e.gain.exponentialRampToValueAtTime(g * 0.6, t + 0.018);
  e.gain.linearRampToValueAtTime(g * 3.6, t + 0.026);
  e.gain.exponentialRampToValueAtTime(g * 0.4, t + 0.05);
  e.gain.linearRampToValueAtTime(g * 2.4, t + 0.06);
  e.gain.exponentialRampToValueAtTime(0.0001, t + 0.17);
  e.gain.setValueAtTime(0, t + 0.185);
  src.connect(hp);
  hp.connect(bp);
  bp.connect(e);
  e.connect(out);
  src.onended = () => {
    try { out.disconnect(); } catch (_) { /* ignore */ }
  };
}

/** Диспетчер события музыки. */
function playEvent(ev, when, dest) {
  const c = ctx;
  if (!c) return;
  switch (ev.v) {
    case 'bell': voiceBell(c, dest, when, ev); break;
    case 'pluck': voicePluck(c, dest, when, ev); break;
    case 'lead': voiceLead(c, dest, when, ev); break;
    case 'bass': voiceBass(c, dest, when, ev); break;
    case 'pad': voicePad(c, dest, when, ev); break;
    case 'kick': voiceKick(c, dest, when, ev); break;
    case 'snare': voiceSnare(c, dest, when, ev); break;
    case 'hat': voiceHat(c, dest, when, ev); break;
    case 'shaker': voiceShaker(c, dest, when, ev); break;
    case 'clap': voiceClap(c, dest, when, ev); break;
    default: break;
  }
}

/* ----------------------------------------------------------------------------
 * 6. SFX-примитивы
 * -------------------------------------------------------------------------- */

/** Однотональный свип с перкуссивной/свелловой огибающей. */
function sfxSweep(t, o) {
  const c = ctx;
  if (!c || !sfxBus) return;
  const f0 = Math.max(20, o.f0 || 440);
  const f1 = Math.max(20, o.f1 === undefined ? f0 : o.f1);
  const dur = Math.max(0.03, o.dur || 0.2);
  const a = Math.min(o.a === undefined ? 0.005 : o.a, dur * 0.6);
  const hold = o.hold === undefined ? 0 : Math.min(o.hold, dur * 0.9);
  const g = o.g || 0.1;

  const osc = c.createOscillator();
  osc.type = o.type || 'sine';
  osc.frequency.setValueAtTime(f0, t);
  if (f1 !== f0) {
    const sd = Math.max(0.01, Math.min(o.sweepDur === undefined ? dur : o.sweepDur, dur + 0.2));
    osc.frequency.exponentialRampToValueAtTime(f1, t + sd);
  }
  const out = makeOut(c, sfxBus, o.pan || 0, o.panTo, t, dur);
  let head = osc;
  if (o.cutoff) {
    try {
      const lp = c.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.value = o.cutoff;
      lp.Q.value = o.q === undefined ? 0.7 : o.q;
      osc.connect(lp);
      head = lp;
    } catch (_) { head = osc; }
  }
  const e = c.createGain();
  e.gain.setValueAtTime(0, t);
  e.gain.linearRampToValueAtTime(g, t + a);
  if (hold > a) e.gain.setValueAtTime(g, t + hold);
  e.gain.exponentialRampToValueAtTime(Math.max(0.00005, g * 0.001), t + dur);
  e.gain.setValueAtTime(0, t + dur + 0.006);
  head.connect(e);
  e.connect(out);
  osc.start(t);
  osc.stop(t + dur + 0.03);
  osc.onended = () => {
    try { out.disconnect(); } catch (_) { /* ignore */ }
  };
}

/** Шумовой свип: bandpass/highpass/lowpass с плавной огибающей. */
function sfxNoise(t, o) {
  const c = ctx;
  if (!c || !sfxBus) return;
  const dur = Math.max(0.025, o.dur || 0.2);
  const a = Math.min(o.a === undefined ? 0.005 : o.a, dur * 0.6);
  const hold = o.hold === undefined ? 0 : Math.min(o.hold, dur * 0.9);
  const g = o.g || 0.05;
  const src = noiseSource(c, t, dur + 0.04, o.offset === undefined ? 0.5 : o.offset);
  if (!src) return;

  const f = c.createBiquadFilter();
  f.type = o.type || 'bandpass';
  f.Q.value = o.q === undefined ? 0.8 : o.q;
  const f0 = Math.max(20, o.f0 === undefined ? 1000 : o.f0);
  const f1 = Math.max(20, o.f1 === undefined ? f0 : o.f1);
  f.frequency.setValueAtTime(f0, t);
  if (f1 !== f0) {
    const sd = Math.max(0.01, o.sweepDur === undefined ? dur : o.sweepDur);
    f.frequency.exponentialRampToValueAtTime(f1, t + sd);
  }
  const out = makeOut(c, sfxBus, o.pan || 0, o.panTo, t, dur);
  const e = c.createGain();
  e.gain.setValueAtTime(0, t);
  e.gain.linearRampToValueAtTime(g, t + a);
  if (hold > a) e.gain.setValueAtTime(g, t + hold);
  e.gain.exponentialRampToValueAtTime(Math.max(0.00005, g * 0.001), t + dur);
  e.gain.setValueAtTime(0, t + dur + 0.01);
  src.connect(f);
  f.connect(e);
  e.connect(out);
  src.onended = () => {
    try { out.disconnect(); } catch (_) { /* ignore */ }
  };
}

/** Колокольчик для SFX (через общий голос voiceBell в sfxBus). */
function sfxBell(t, midi, g, decay, pan) {
  if (!ctx || !sfxBus) return;
  voiceBell(ctx, sfxBus, t, {
    f: mtof(midi), d: decay === undefined ? 0.6 : decay, g, pan: pan || 0,
  });
}

/* ----------------------------------------------------------------------------
 * 7. SFX-рецепты (18 штук)
 * ----------------------------------------------------------------------------
 * Все звуки короткие, тихие и различимые; пики — примерно 0.06–0.22 на выходе.
 * -------------------------------------------------------------------------- */

function sfxJump(t) {
  // воздушный «боинг»: triangle вверх + тихий синус-обертон + шумовой выдох
  sfxSweep(t, { type: 'triangle', f0: 270, f1: 590, dur: 0.24, sweepDur: 0.13, g: 0.115, a: 0.008 });
  sfxSweep(t, { type: 'sine', f0: 540, f1: 1180, dur: 0.17, sweepDur: 0.11, g: 0.028, a: 0.008 });
  sfxNoise(t, { dur: 0.15, g: 0.035, a: 0.012, hold: 0.03, type: 'highpass', f0: 1800, f1: 2600, sweepDur: 0.1, q: 0.6 });
}

function sfxStomp(t) {
  // мягкий снежный удар + две искорки колокольчика
  sfxSweep(t, { type: 'sine', f0: 165, f1: 52, dur: 0.2, sweepDur: 0.1, g: 0.18, a: 0.004 });
  sfxNoise(t, { dur: 0.095, g: 0.095, a: 0.003, type: 'bandpass', f0: 1500, f1: 700, sweepDur: 0.08, q: 0.9 });
  sfxNoise(t, { dur: 0.055, g: 0.04, a: 0.002, type: 'highpass', f0: 4200, q: 0.7 });
  sfxBell(t + 0.04, 86, 0.036, 0.24, 0.18);
  sfxBell(t + 0.095, 93, 0.028, 0.28, -0.18);
}

function sfxCombo(t, opts) {
  // восходящее арпеджио E–G#–B–E; с каждым комбо выше до +12 полутонов
  const raw = opts && typeof opts === 'object' ? opts.combo : opts;
  const n = Math.max(1, Math.min(12, Math.floor(Number(raw) || 1)));
  const shift = Math.min(12, (n - 1) * 2);
  const notes = [76, 80, 83, 88];
  for (let i = 0; i < notes.length; i++) {
    voicePluck(ctx, sfxBus, t + i * 0.058, {
      f: mtof(notes[i] + shift), d: 0.32, g: 0.078, pan: -0.2 + i * 0.13, cutoff: 3200,
    });
  }
  sfxBell(t + 0.19, 88 + shift, 0.032, 0.42, 0.12);
}

function sfxHurt(t) {
  // низкий мягкий «ух» без резкости
  sfxSweep(t, { type: 'sine', f0: 200, f1: 64, dur: 0.3, sweepDur: 0.16, g: 0.19, a: 0.005 });
  sfxSweep(t, { type: 'triangle', f0: 300, f1: 150, dur: 0.16, sweepDur: 0.14, g: 0.05, a: 0.004 });
  sfxNoise(t, { dur: 0.075, g: 0.045, a: 0.003, type: 'lowpass', f0: 600, f1: 280, sweepDur: 0.06, q: 0.6 });
}

function sfxSpring(t) {
  // пружинистый подскок: восходящий свип, небольшой «отскок» вниз и дзынь
  sfxSweep(t, { type: 'triangle', f0: 220, f1: 760, dur: 0.34, sweepDur: 0.18, g: 0.115, a: 0.008 });
  sfxSweep(t, { type: 'sine', f0: 440, f1: 1520, dur: 0.3, sweepDur: 0.18, g: 0.03, a: 0.008 });
  sfxSweep(t + 0.19, { type: 'triangle', f0: 760, f1: 560, dur: 0.14, sweepDur: 0.1, g: 0.035, a: 0.006 });
  sfxBell(t + 0.17, 88, 0.028, 0.3, 0.15);
}

function sfxHeart(t) {
  // тёплый аккордовый перезвон E–B–E
  sfxBell(t, 76, 0.064, 0.55, -0.15);
  sfxBell(t + 0.075, 83, 0.06, 0.55, 0.1);
  sfxBell(t + 0.15, 88, 0.053, 0.6, 0.15);
}

function sfxSecret(t) {
  // искрящееся восходящее арпеджио в ре мажоре
  const seq = [86, 88, 90, 93, 95, 98];
  for (let i = 0; i < seq.length; i++) {
    sfxBell(t + i * 0.07, seq[i], i === seq.length - 1 ? 0.05 : 0.038, 0.55, i % 2 ? 0.25 : -0.25);
  }
  sfxNoise(t + 0.05, { dur: 0.5, g: 0.02, a: 0.15, hold: 0.2, type: 'highpass', f0: 5200, q: 0.7 });
}

function sfxSeason(t) {
  // магия смены сезона: шумовой вихрь + перезвон + мягкий свелл
  sfxNoise(t, {
    dur: 0.85, g: 0.1, a: 0.28, hold: 0.38, type: 'bandpass', f0: 350, f1: 2800,
    sweepDur: 0.45, q: 1.1, pan: -0.45, panTo: 0.45,
  });
  sfxNoise(t, { dur: 0.7, g: 0.025, a: 0.2, hold: 0.3, type: 'highpass', f0: 5000, q: 0.6, panTo: 0.3 });
  const arp = [81, 85, 88, 90, 93];
  for (let i = 0; i < arp.length; i++) {
    sfxBell(t + 0.14 + i * 0.075, arp[i], 0.035, 0.6, i % 2 ? 0.3 : -0.3);
  }
  sfxSweep(t, { type: 'sine', f0: 220, f1: 330, dur: 0.7, sweepDur: 0.5, g: 0.028, a: 0.2, hold: 0.35, pan: -0.1, panTo: 0.15 });
}

function sfxCheckpoint(t) {
  // тёплый фонарный колокольчик: G–D–G
  sfxBell(t, 79, 0.072, 0.85, -0.1);
  sfxBell(t + 0.13, 86, 0.056, 0.95, 0.12);
  sfxBell(t + 0.13, 91, 0.02, 0.7, 0.2);
  sfxNoise(t + 0.08, { dur: 0.5, g: 0.016, a: 0.12, hold: 0.15, type: 'highpass', f0: 5500, q: 0.7 });
}

function sfxMemory(t) {
  // ностальгическое музыкальное арпеджио A–C#–E–F#–E–C# + шумовой «вздох»
  sfxNoise(t, { dur: 1.0, g: 0.038, a: 0.25, hold: 0.45, type: 'bandpass', f0: 800, f1: 1500, sweepDur: 0.5, q: 0.7 });
  const arp = [81, 85, 88, 90, 88, 85];
  for (let i = 0; i < arp.length; i++) {
    sfxBell(t + i * 0.09, arp[i], i < 3 ? 0.052 : 0.038, 0.75, i % 2 ? 0.22 : -0.22);
  }
  sfxSweep(t, { type: 'sine', f0: 220, f1: 220, dur: 0.9, g: 0.032, a: 0.2, hold: 0.45 });
  sfxSweep(t, { type: 'sine', f0: 330, f1: 330, dur: 0.9, g: 0.022, a: 0.2, hold: 0.45 });
}

function sfxWhoosh(t) {
  // лёгкий пролёт: полосовой шум с движением панорамы
  sfxNoise(t, {
    dur: 0.42, g: 0.115, a: 0.14, hold: 0.2, type: 'bandpass', f0: 450, f1: 2600,
    sweepDur: 0.24, q: 0.9, pan: -0.45, panTo: 0.45,
  });
  sfxNoise(t, { dur: 0.3, g: 0.022, a: 0.1, hold: 0.12, type: 'highpass', f0: 4200, q: 0.6, pan: 0.3, panTo: -0.25 });
}

function sfxType(t) {
  // очень короткий мягкий тик с лёгкой вариацией высоты
  const j = 0.94 + Math.random() * 0.14;
  sfxSweep(t, { type: 'triangle', f0: 1150 * j, f1: 880 * j, dur: 0.055, sweepDur: 0.03, g: 0.057, a: 0.003 });
  sfxNoise(t, { dur: 0.028, g: 0.022, a: 0.002, type: 'highpass', f0: 3800, q: 0.6 });
}

function sfxClick(t) {
  // чёткий, но мягкий клик
  sfxSweep(t, { type: 'triangle', f0: 760, f1: 500, dur: 0.085, sweepDur: 0.03, g: 0.11, a: 0.003 });
  sfxNoise(t, { dur: 0.035, g: 0.032, a: 0.002, type: 'highpass', f0: 2800, q: 0.6 });
}

function sfxPortal(t) {
  // восходящий вихрь портала 2027 + перезвон в конце
  sfxSweep(t, { type: 'sine', f0: 150, f1: 920, dur: 0.9, sweepDur: 0.7, g: 0.08, a: 0.12, hold: 0.45, pan: -0.4, panTo: 0.4 });
  sfxSweep(t, { type: 'triangle', f0: 225, f1: 1380, dur: 0.85, sweepDur: 0.65, g: 0.036, a: 0.15, hold: 0.4, pan: 0.3, panTo: -0.3 });
  sfxNoise(t, {
    dur: 0.9, g: 0.058, a: 0.25, hold: 0.5, type: 'bandpass', f0: 280, f1: 3400,
    sweepDur: 0.65, q: 1.2, pan: -0.35, panTo: 0.35,
  });
  const arp = [88, 93, 97, 100];
  for (let i = 0; i < arp.length; i++) {
    sfxBell(t + 0.52 + i * 0.06, arp[i], 0.032, 0.6, i % 2 ? 0.3 : -0.3);
  }
}

function sfxFirework(t) {
  // «бум» + низкий шумовой разлёт + потрескивание + искры
  sfxSweep(t, { type: 'sine', f0: 118, f1: 40, dur: 0.5, sweepDur: 0.24, g: 0.2, a: 0.004 });
  sfxNoise(t, { dur: 0.38, g: 0.1, a: 0.004, type: 'lowpass', f0: 1600, f1: 220, sweepDur: 0.3, q: 0.7 });

  let seed = (Date.now() & 0xffff) + 17;
  const rnd = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  let ct = 0.18;
  for (let i = 0; i < 12; i++) {
    ct += 0.02 + rnd() * 0.055;
    if (ct > 0.82) break;
    sfxNoise(t + ct, {
      dur: 0.025 + rnd() * 0.04, g: 0.028 + rnd() * 0.032, a: 0.002,
      type: 'highpass', f0: 3200 + rnd() * 2600, q: 0.8, pan: -0.5 + rnd(),
    });
  }
  for (let i = 0; i < 4; i++) {
    sfxBell(t + 0.28 + i * 0.1 + rnd() * 0.04, 88 + Math.floor(rnd() * 3) * 2, 0.022, 0.35, -0.3 + rnd() * 0.6);
  }
}

function sfxGate(t) {
  // мерцание «ворот»: колокольный D-аккорд + высокий шум-шиммер
  const chord = [86, 90, 93, 98];
  for (let i = 0; i < chord.length; i++) {
    sfxBell(t + i * 0.055, chord[i], 0.044, 0.7, i % 2 ? 0.35 : -0.35);
  }
  sfxNoise(t, { dur: 0.55, g: 0.03, a: 0.12, hold: 0.25, type: 'highpass', f0: 6000, q: 0.7 });
  sfxSweep(t, { type: 'sine', f0: 220, f1: 220, dur: 0.7, g: 0.03, a: 0.1, hold: 0.3 });
  sfxSweep(t, { type: 'sine', f0: 330, f1: 330, dur: 0.7, g: 0.022, a: 0.1, hold: 0.3 });
}

function sfxStart(t) {
  // тёплый стартовый аккорд Dadd9 + восходящее арпеджио колокольчиков
  const pad = [62, 69, 74, 78, 81]; // D4 A4 D5 F#5 A5
  for (const m of pad) {
    sfxSweep(t, { type: 'triangle', f0: mtof(m), f1: mtof(m), dur: 1.1, g: 0.034, a: 0.06, hold: 0.38 });
  }
  const arp = [74, 78, 81, 86]; // D5 F#5 A5 D6
  for (let i = 0; i < arp.length; i++) {
    sfxBell(t + i * 0.055, arp[i], i === 3 ? 0.046 : 0.05, 0.8 - i * 0.05, i % 2 ? 0.2 : -0.2);
  }
}

function sfxUi(t) {
  // мягкий низкий «тук» для UI
  sfxSweep(t, { type: 'sine', f0: 520, f1: 680, dur: 0.085, sweepDur: 0.04, g: 0.075, a: 0.004 });
  sfxSweep(t, { type: 'triangle', f0: 1040, f1: 1360, dur: 0.055, sweepDur: 0.03, g: 0.018, a: 0.004 });
}

const SFX_PLAYERS = {
  jump: sfxJump,
  stomp: sfxStomp,
  combo: sfxCombo,
  hurt: sfxHurt,
  spring: sfxSpring,
  heart: sfxHeart,
  secret: sfxSecret,
  season: sfxSeason,
  checkpoint: sfxCheckpoint,
  memory: sfxMemory,
  whoosh: sfxWhoosh,
  type: sfxType,
  click: sfxClick,
  portal: sfxPortal,
  firework: sfxFirework,
  gate: sfxGate,
  start: sfxStart,
  ui: sfxUi,
};

/* ----------------------------------------------------------------------------
 * 8. Состояние движка
 * -------------------------------------------------------------------------- */

let ctx = null; // AudioContext | null
let master = null; // GainNode — общий выход, управляет mute
let shaper = null; // WaveShaperNode — мягкий tanh-лимитер после master
let comp = null; // DynamicsCompressorNode — мягкий предохранитель
let musicBus = null; // GainNode — шина музыки (duck при паузе)
let sfxBus = null; // GainNode — шина SFX (не зависит от паузы музыки)
let noiseBuf = null; // AudioBuffer — кэш белого шума
let graphReady = false;

let mutedPref = null; // boolean | null — ленивое чтение localStorage
let pausedByUser = false; // явная пауза из setPaused
let hiddenPause = false; // автоматическая пауза при document.hidden
let currentMood = null; // 'title' | 'explore' | 'finale' | 'ending' | null
let track = null; // активный трек { mood, gain, cfg, step, nextTime, cleanupTimer }
let schedulerId = null; // id setInterval планировщика (всегда один)
let musicDucked = false; // musicBus сейчас приглушён паузой
let lifecycleBound = false; // слушатели visibility/pagehide добавлены

const fadingTracks = new Set(); // треки в процессе затухания (кроссфейд/stop)
let lastSfx = Object.create(null); // имя → performance.now() последнего запуска
const pendingSfx = []; // короткая очередь SFX, заказанных во время resume()

/* ----------------------------------------------------------------------------
 * 9. Настройки mute (localStorage, лениво, безопасно)
 * -------------------------------------------------------------------------- */

function readMuted() {
  if (mutedPref !== null) return mutedPref;
  let v = false;
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      const s = window.localStorage.getItem(STORAGE_KEY);
      v = s === '1' || s === 'true';
    }
  } catch (_) {
    v = false;
  }
  mutedPref = v;
  return mutedPref;
}

function writeMuted(v) {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      window.localStorage.setItem(STORAGE_KEY, v ? '1' : '0');
    }
  } catch (_) {
    /* localStorage может быть недоступен (private mode / file://) — просто помним в памяти */
  }
}

/* ----------------------------------------------------------------------------
 * 10. Создание графа и жизненный цикл
 * -------------------------------------------------------------------------- */

function bindLifecycle() {
  if (lifecycleBound || typeof window === 'undefined') return;
  try {
    if (typeof document !== 'undefined' && document.addEventListener) {
      document.addEventListener('visibilitychange', onVisibilityChange);
    }
    if (window.addEventListener) {
      window.addEventListener('pagehide', onPageHide);
      window.addEventListener('pageshow', onPageShow);
    }
    lifecycleBound = true;
  } catch (_) {
    lifecycleBound = false;
  }
}

function unbindLifecycle() {
  if (!lifecycleBound || typeof window === 'undefined') {
    lifecycleBound = false;
    return;
  }
  try {
    if (typeof document !== 'undefined' && document.removeEventListener) {
      document.removeEventListener('visibilitychange', onVisibilityChange);
    }
    if (window.removeEventListener) {
      window.removeEventListener('pagehide', onPageHide);
      window.removeEventListener('pageshow', onPageShow);
    }
  } catch (_) { /* ignore */ }
  lifecycleBound = false;
}

function onVisibilityChange() {
  let hidden = false;
  try { hidden = !!(typeof document !== 'undefined' && document.hidden); } catch (_) { hidden = false; }
  setHiddenPause(hidden);
}

function onPageHide() {
  setHiddenPause(true);
}

function onPageShow() {
  let hidden = false;
  try { hidden = !!(typeof document !== 'undefined' && document.hidden); } catch (_) { hidden = false; }
  setHiddenPause(hidden);
}

/** Вкладка скрыта → музыка на паузе (с сохранением позиции); видна → продолжаем. */
function setHiddenPause(hidden) {
  if (!ctx || !graphReady) return;
  const next = !!hidden;
  if (next === hiddenPause) return;
  hiddenPause = next;
  if (hiddenPause) {
    syncMusic();
    return;
  }
  // Вернулись на вкладку. Браузер мог сам усыпить контекст — будим без жеста
  // (best-effort; если не вышло — следующий unlock() разбудит).
  if (ctx.state !== 'running') {
    resumeAndCheck().catch(() => {});
  } else {
    syncMusic();
  }
}

/** Создаёт AudioContext и граф. Синхронно; вызывается только из unlock(). */
function ensureContext() {
  if (ctx && graphReady) return true;
  if (typeof window === 'undefined') return false;

  let AC = null;
  try { AC = window.AudioContext || window.webkitAudioContext; } catch (_) { AC = null; }
  if (typeof AC !== 'function') return false;

  let c = null;
  try {
    c = new AC({ latencyHint: 'interactive' });
  } catch (_) {
    try { c = new AC(); } catch (_) { c = null; }
  }
  if (!c) return false;
  ctx = c;

  try {
    // 1) Буфер белого шума (один раз на контекст).
    const len = Math.max(1024, Math.floor(c.sampleRate * 1.5));
    const buf = c.createBuffer(1, len, c.sampleRate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;
    noiseBuf = buf;

    // 2) Шина: musicBus + sfxBus → compressor → master → destination.
    comp = c.createDynamicsCompressor();
    try {
      comp.threshold.value = -18;
      comp.knee.value = 12;
      comp.ratio.value = 4.5;
      comp.attack.value = 0.004;
      comp.release.value = 0.18;
    } catch (_) { /* значения по умолчанию тоже ок */ }

    master = c.createGain();
    master.gain.value = readMuted() ? 0 : MASTER_VOLUME;

    musicBus = c.createGain();
    musicBus.gain.value = 1;
    sfxBus = c.createGain();
    sfxBus.gain.value = 1;

    // 3) Мягкий лимитер (tanh) после master: страхует от редких совпадений пиков
    //    и не даёт выходу превысить ~SOFT_CLIP (0.17). Ниже ~0.08 — почти линейно.
    const N = 4097;
    const curve = new Float32Array(N);
    for (let i = 0; i < N; i++) {
      const x = (i / (N - 1)) * 2 - 1;
      curve[i] = SOFT_CLIP * Math.tanh(x / SOFT_CLIP);
    }
    shaper = c.createWaveShaper();
    shaper.curve = curve;
    shaper.oversample = 'none'; // без oversampling: нет ringing-выбросов, выход строго ≤ ~0.17

    musicBus.connect(comp);
    sfxBus.connect(comp);
    comp.connect(master);
    master.connect(shaper);
    shaper.connect(c.destination);

    graphReady = true;
  } catch (_) {
    // Что-то пошло не так при сборке графа (крайне маловероятно) — аккуратно убираем.
    graphReady = false;
    try { if (c.close) c.close().catch(function () {}); } catch (_e) { /* ignore */ }
    ctx = null;
    comp = null; master = null; shaper = null; musicBus = null; sfxBus = null; noiseBuf = null;
    return false;
  }

  bindLifecycle();
  try { hiddenPause = !!(typeof document !== 'undefined' && document.hidden); } catch (_) { hiddenPause = false; }
  return true;
}

/** Пробуем resume() и сообщаем, запущен ли контекст. Никогда не рейктит. */
async function resumeAndCheck() {
  if (!ctx) return false;
  try {
    const p = ctx.resume();
    if (p && typeof p.then === 'function') await p;
  } catch (_) { /* отказ resume — не ошибка, вернём false */ }
  if (ctx && ctx.state !== 'running') {
    // старые реализации могли переключить state чуть позже
    await new Promise((r) => setTimeout(r, 30));
  }
  const ok = !!ctx && ctx.state === 'running';
  if (ok) onRunning();
  return ok;
}

/** Вызывается, когда контекст стал running (после resume). */
function onRunning() {
  flushPendingSfx();
  syncMusic();
}

/** Достаём отложенные SFX (заказаны в момент, когда контекст ещё просыпался). */
function flushPendingSfx() {
  if (!pendingSfx.length) return;
  const now = nowMs();
  const items = pendingSfx.splice(0, pendingSfx.length);
  if (!ctx || ctx.state !== 'running' || readMuted()) return;
  for (const it of items) {
    if (now - it.at > SFX_PENDING_TTL_MS) continue;
    try {
      const fn = SFX_PLAYERS[it.name];
      if (fn) fn(ctx.currentTime + 0.006, it.opts);
    } catch (_) { /* ignore */ }
  }
}

function nowMs() {
  try {
    if (typeof performance !== 'undefined' && performance && typeof performance.now === 'function') {
      return performance.now();
    }
  } catch (_) { /* ignore */ }
  return Date.now();
}

/* ----------------------------------------------------------------------------
 * 11. Музыкальный планировщик и управление треками
 * -------------------------------------------------------------------------- */

/** Плавно переводит AudioParam к target, по возможности без щелчка. */
function rampParam(param, target, now, dur) {
  let held = false;
  if (typeof param.cancelAndHoldAtTime === 'function') {
    try {
      param.cancelAndHoldAtTime(now);
      held = true;
    } catch (_) { held = false; }
  }
  if (!held) {
    let cur = 0;
    try { cur = param.value; } catch (_) { cur = target; }
    try { param.cancelScheduledValues(now); } catch (_) { /* ignore */ }
    try { param.setValueAtTime(cur, now); } catch (_) { /* ignore */ }
  }
  try { param.linearRampToValueAtTime(target, now + Math.max(0.002, dur)); } catch (_) { /* ignore */ }
}

function stopScheduler() {
  if (schedulerId !== null) {
    try { clearInterval(schedulerId); } catch (_) { /* ignore */ }
    schedulerId = null;
  }
}

function startScheduler() {
  if (schedulerId !== null) return;
  if (!ctx || !track) return;
  const now = ctx.currentTime;
  // Если планировщик догоняет после паузы/сна — не устраиваем залп, а
  // продолжаем с текущего шага и небольшой задержкой.
  if (track.nextTime < now + 0.012) track.nextTime = now + 0.06;
  schedulerId = setInterval(schedulerTick, TICK_MS);
  schedulerTick();
}

function schedulerTick() {
  if (!ctx || !track || !graphReady) return;
  if (ctx.state !== 'running') return;
  if (pausedByUser || hiddenPause) return;

  // Страховка на случай пропущенного visibilitychange (некоторые WebView):
  if (typeof document !== 'undefined' && document.hidden) {
    hiddenPause = true;
    syncMusic();
    return;
  }

  const now = ctx.currentTime;
  const horizon = now + LOOKAHEAD;
  if (track.nextTime < now - 0.01) {
    // Таймер отстал (троттлинг, лаг): перескакиваем, но сохраняем шаг/фазу.
    track.nextTime = now + 0.045;
  }
  let guard = 0;
  while (track.nextTime < horizon && guard < 8) {
    const when = Math.max(track.nextTime, now + 0.004);
    const evs = track.cfg.events[track.step];
    if (evs && evs.length) {
      for (let i = 0; i < evs.length; i++) {
        try { playEvent(evs[i], when, track.gain); } catch (_) { /* один голос не должен ломать планировщик */ }
      }
    }
    track.step = (track.step + 1) % track.cfg.totalSteps;
    track.nextTime += track.cfg.stepDur;
    guard++;
  }
}

/** Отправляет старый трек в плавное затухание и отключает его через fade+запас. */
function retireTrack(tr, fade) {
  if (!tr) return;
  try { rampParam(tr.gain.gain, 0, ctx.currentTime, fade); } catch (_) { /* ignore */ }
  fadingTracks.add(tr);
  if (tr.cleanupTimer) { try { clearTimeout(tr.cleanupTimer); } catch (_) { /* ignore */ } }
  tr.cleanupTimer = setTimeout(() => {
    fadingTracks.delete(tr);
    tr.cleanupTimer = null;
    try { tr.gain.disconnect(); } catch (_) { /* ignore */ }
  }, Math.ceil(fade * 1000) + 140);
}

/** Создаёт новый трек (с кроссфейдом от предыдущего) и запускает его. */
function beginTrack(moodName) {
  if (!ctx || !musicBus) return;
  let cfg = null;
  try { cfg = compileMood(moodName); } catch (_) { return; }
  const now = ctx.currentTime;

  if (track) {
    retireTrack(track, CROSSFADE);
    track = null;
  }

  let gain = null;
  try {
    gain = ctx.createGain();
    gain.gain.setValueAtTime(0, now);
    gain.gain.linearRampToValueAtTime(MUSIC_LEVEL, now + CROSSFADE);
    gain.connect(musicBus);
  } catch (_) {
    return;
  }

  track = { mood: moodName, gain, cfg, step: 0, nextTime: now + 0.08, cleanupTimer: null };
}

/**
 * Единственная точка согласования состояния музыки.
 * Решает: играть/не играть, какой трек активен, включён ли планировщик.
 */
function syncMusic() {
  if (!ctx || !graphReady) return;
  const running = ctx.state === 'running';
  const isPaused = pausedByUser || hiddenPause;
  const shouldPlay = running && !isPaused && currentMood !== null;

  if (!shouldPlay) {
    stopScheduler();
    if (isPaused) {
      if (!musicDucked) {
        rampParam(musicBus.gain, 0, ctx.currentTime, PAUSE_DUCK);
        musicDucked = true;
      }
    }
    return;
  }

  if (!track || track.mood !== currentMood) {
    beginTrack(currentMood);
    if (!track) return;
  }
  if (musicDucked) {
    rampParam(musicBus.gain, 1, ctx.currentTime, 0.06);
    musicDucked = false;
  }
  startScheduler();
}

/* ----------------------------------------------------------------------------
 * 12. Публичные методы
 * -------------------------------------------------------------------------- */

/**
 * Создать/разбудить AudioContext. Вызывать из первого пользовательского жеста
 * (pointerdown/keydown/touchstart). Безопасно вызывать сколько угодно раз,
 * в том числе до старта музыки и в Node/SSR.
 * @returns {Promise<boolean>} true, если контекст в состоянии 'running'.
 */
function unlock() {
  if (typeof window === 'undefined') return Promise.resolve(false);
  if (!ensureContext()) return Promise.resolve(false);

  if (ctx.state === 'running') {
    onRunning();
    return Promise.resolve(true);
  }
  // resume() вызывается синхронно внутри resumeAndCheck (до первого await) —
  // это важно для iOS Safari, где resume должен попасть в пользовательский жест.
  return resumeAndCheck();
}

/** true, если контекст создан и реально звучит (state === 'running'). */
function isUnlocked() {
  return !!(ctx && ctx.state === 'running');
}

/**
 * Включить/выключить общий mute (плавно, 60–100 мс). Запоминает выбор в
 * localStorage ('nash-god-muted'), безопасно, если хранилище недоступно.
 */
function setMuted(next) {
  const v = !!next;
  mutedPref = v;
  writeMuted(v);
  if (!ctx || !graphReady || !master) return;
  try {
    const now = ctx.currentTime;
    const cur = master.gain.value;
    if (typeof master.gain.cancelAndHoldAtTime === 'function') {
      try { master.gain.cancelAndHoldAtTime(now); } catch (_) { /* ignore */ }
    } else {
      master.gain.cancelScheduledValues(now);
      master.gain.setValueAtTime(cur, now);
    }
    master.gain.linearRampToValueAtTime(v ? 0 : MASTER_VOLUME, now + (v ? 0.06 : 0.1));
  } catch (_) { /* ignore */ }
}

function isMuted() {
  return readMuted();
}

/**
 * Запустить/сменить настроение музыки. Допустимые значения:
 * 'title' | 'explore' | 'finale' | 'ending' (по умолчанию 'explore').
 * До unlock() настроение запоминается и стартует сразу после разблокировки.
 * Повторный вызов с тем же настроением — no-op. Смена — кроссфейд ~350 мс.
 */
function startMusic(next) {
  let m = next;
  if (m === undefined || m === null || m === '') m = DEFAULT_MOOD;
  if (typeof m !== 'string' || VALID_MOODS.indexOf(m) === -1) return;

  if (currentMood === m) {
    // Уже запрошено это настроение. Если трек реально играет — полный no-op.
    if (track && track.mood === m && ctx && graphReady && ctx.state === 'running' && !pausedByUser && !hiddenPause) {
      return;
    }
    // Иначе просто доводим состояние до нужного (например, трек ещё не создан).
    if (!ctx || !graphReady) return; // до unlock — уже запомнили
    if (ctx.state !== 'running' || pausedByUser || hiddenPause) return; // заведём при resume/unpause
    syncMusic();
    return;
  }

  currentMood = m;
  if (!ctx || !graphReady) return; // запомнили до unlock()

  if (ctx.state !== 'running') {
    // Контекст уже создавался (жест был), но уснул — best-effort будим.
    if (!pausedByUser && !hiddenPause) resumeAndCheck().catch(() => {});
    return;
  }
  syncMusic();
}

/** Плавно погасить музыку и остановить планировщик; SFX продолжат работать. */
function stopMusic() {
  currentMood = null;
  stopScheduler();
  if (track) {
    if (ctx) retireTrack(track, STOP_FADE);
    else { try { track.gain.disconnect(); } catch (_) { /* ignore */ } }
    track = null;
  }
}

/**
 * Пауза/возобновление ТОЛЬКО музыки (игровая пауза). Позиция в треке,
 * настроение и громкость сохраняются; SFX в паузе доступны.
 * Вкладку/сворачивание приложение обрабатывает само (document.hidden).
 */
function setPaused(paused) {
  const next = !!paused;
  pausedByUser = next;
  if (!next && ctx && graphReady && ctx.state !== 'running' && !hiddenPause && currentMood !== null) {
    resumeAndCheck().catch(() => {});
    return;
  }
  syncMusic();
}

/**
 * Сыграть короткий одноразовый звук. Неизвестные имена и мусор игнорируются.
 * @param {string} name
 * @param {{combo?: number}|number} [opts]
 */
function sfx(name, opts) {
  if (typeof name !== 'string' || !Object.prototype.hasOwnProperty.call(SFX_PLAYERS, name)) return;
  const now = nowMs();
  const last = lastSfx[name];
  if (last !== undefined && now - last < SFX_RATE_MS) return; // антидребезг ~30 мс
  lastSfx[name] = now;
  if (readMuted()) return;

  // До первого жеста контекста нет — звук не играем и не копим (никакого
  // звука до первого тапа). После unlock() контекст уже существует.
  if (!ctx || !graphReady) return;

  let o = opts;
  if (typeof opts === 'number') o = { combo: opts };
  else if (!opts || typeof opts !== 'object') o = {};

  if (ctx.state !== 'running') {
    // Контекст создан в жесте, но resume() ещё не завершился: придержим звук
    // ненадолго и сыграем, как только контекст проснётся (flushPendingSfx).
    pendingSfx.push({ name, opts: o, at: now });
    if (pendingSfx.length > PENDING_SFX_MAX) pendingSfx.shift();
    return;
  }

  try {
    SFX_PLAYERS[name](ctx.currentTime + 0.006, o);
  } catch (_) { /* SFX никогда не должны ронять игру */ }
}

/** Снимок состояния для отладки/тестов. */
function getState() {
  return {
    unlocked: isUnlocked(),
    muted: readMuted(),
    paused: pausedByUser || hiddenPause,
    mood: currentMood,
  };
}

/** Полная остановка, отключение узлов и закрытие контекста. Модуль можно использовать снова. */
function destroy() {
  stopScheduler();
  unbindLifecycle();

  for (const tr of fadingTracks) {
    if (tr.cleanupTimer) { try { clearTimeout(tr.cleanupTimer); } catch (_) { /* ignore */ } }
    try { tr.gain.disconnect(); } catch (_) { /* ignore */ }
  }
  fadingTracks.clear();

  if (track) {
    if (track.cleanupTimer) { try { clearTimeout(track.cleanupTimer); } catch (_) { /* ignore */ } }
    try { track.gain.disconnect(); } catch (_) { /* ignore */ }
    track = null;
  }

  try { if (musicBus) musicBus.disconnect(); } catch (_) { /* ignore */ }
  try { if (sfxBus) sfxBus.disconnect(); } catch (_) { /* ignore */ }
  try { if (comp) comp.disconnect(); } catch (_) { /* ignore */ }
  try { if (master) master.disconnect(); } catch (_) { /* ignore */ }
  try { if (shaper) shaper.disconnect(); } catch (_) { /* ignore */ }

  const old = ctx;
  ctx = null;
  master = null;
  shaper = null;
  comp = null;
  musicBus = null;
  sfxBus = null;
  noiseBuf = null;
  graphReady = false;

  if (old) {
    try {
      const p = old.close();
      if (p && typeof p.catch === 'function') p.catch(() => {});
    } catch (_) { /* ignore */ }
  }

  currentMood = null;
  pausedByUser = false;
  hiddenPause = false;
  musicDucked = false;
  pendingSfx.length = 0;
  lastSfx = Object.create(null);
}

/* ----------------------------------------------------------------------------
 * 13. Экспорт
 * -------------------------------------------------------------------------- */

const audio = {
  unlock,
  isUnlocked,
  setMuted,
  isMuted,
  startMusic,
  stopMusic,
  setPaused,
  sfx,
  getState,
  destroy,
};

export { audio };
export default audio;
