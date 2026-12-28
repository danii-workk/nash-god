// Обёртка над `vite build`.
// На некоторых Windows-машинах (в т.ч. в этой среде) системный TEMP запрещает
// esbuild удалять временные файлы → "Access is denied". Свой каталог в проекте решает проблему
// и не влияет на Linux/CI (GitHub Actions собирает обычным vite build через этот же скрипт).
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tmp = path.join(root, '.tmp-build');
mkdirSync(tmp, { recursive: true });
process.env.TEMP = tmp;
process.env.TMP = tmp;
process.env.TMPDIR = tmp;

process.chdir(root);
const { build } = await import('vite');
const { writeAlbumSlots } = await import('./album-slots.mjs');
console.log('album slots:', writeAlbumSlots());
await build();
