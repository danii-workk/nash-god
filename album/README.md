# Альбом: сцены 1–6

Сцены 1–4 лежат как отдельные кадры: `assets/album/<сцена>/0.png … 3.png`.

Сцены 5 «Объятия» и 6 «Вкусности» собраны из настоящих фотографий:
`art_src/album/5_hugs_photo.png` и `art_src/album/6_treats_photo.png` → `python tools/make_album_photos.py`
→ `assets/album/5_hugs_sheet.png` (4×100×127) и `assets/album/6_treats_sheet.png` (4×124×127).
Каждый лист — 4 кадра с лёгким приближением/покачиванием; в игре поверх парят сердечки и искры.

Наличие листов хранит `assets/album/slots.json` (обновляется `python tools/process_art.py`,
`python tools/make_album_photos.py`, `node scripts/album-slots.mjs` и сборкой). Игра не делает
404-проб: если слот выключен, показывается карточка-заглушка «Скоро здесь появится наше воспоминание…».

Заменить фото или положить свои листы:

- для реальных фото — заменить `art_src/album/5_hugs_photo.png` / `6_treats_photo.png`
  (окно кадрирования — в `SCENES` в `tools/make_album_photos.py`) и запустить `python tools/make_album_photos.py`;
- для готовых спрайт-листов — положить 4 равных кадра в ряд в `art_src/album/5_*_sheet.png` / `6_*_sheet.png`
  и запустить `python tools/process_art.py`, либо сразу в `assets/album/5_hugs_sheet.png` / `6_treats_sheet.png`
  + `node scripts/album-slots.mjs`.

`BootScene` сам вписывает 4 кадра листа в размер слота (100×127 для «Объятий», 124×127 для «Вкусностей»),
поэтому подойдёт лист любого соотношения сторон. Подписи и порядок сцен — на стороне игры.
