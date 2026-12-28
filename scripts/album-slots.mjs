// Обновляет assets/album/slots.json по фактическому наличию листов 5/6.
// Запускается перед dev/build и из process_art.py; так игра не делает 404-проб.
import { existsSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export function writeAlbumSlots() {
  const dir = path.join(root, 'assets', 'album');
  const slots = {
    5: existsSync(path.join(dir, '5_hugs_sheet.png')),
    6: existsSync(path.join(dir, '6_treats_sheet.png')),
  };
  writeFileSync(path.join(dir, 'slots.json'), JSON.stringify(slots, null, 2) + '\n');
  return slots;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  console.log('album slots:', writeAlbumSlots());
}
