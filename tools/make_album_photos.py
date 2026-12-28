#!/usr/bin/env python3
"""Собирает слоты 5 «Объятия» и 6 «Вкусности» из настоящих фотографий.

Для каждой фотографии делает 4 квадратных кадра 127×127 с лёгким плавным
приближением/покачиванием (оживляет полароид), и склеивает их в лист 508×127.
Игра сама нарезает лист через Boot → sliceOptionalSheet и включает слоты по
assets/album/slots.json.

Запуск: python tools/make_album_photos.py
"""
from __future__ import annotations

import json
from pathlib import Path

from PIL import Image

ROOT = Path(__file__).resolve().parent.parent
SRC = ROOT / "art_src" / "album"
OUT = ROOT / "assets" / "album"

# (исходник, лист, размер кадра, вертикальное окно кадрирования в долях высоты)
SCENES = [
    # Объятия: оба лица + руки; исходник 846×1280, вертикальный кадр 100×127
    ("5_hugs_photo.png", "5_hugs_sheet.png", (100, 127), (0.005, 0.975)),
    # Вкусности: селфи; исходник 1266×1280, почти квадратный кадр 124×127
    ("6_treats_photo.png", "6_treats_sheet.png", (124, 127), (0.0, 1.0)),
]

# 4 фазы «дыхания» полароида: лёгкий зум туда-обратно и покачивание.
ZOOM = [1.0, 1.035, 1.07, 1.035]
PAN_X = [0.0, -5.0, 5.0, 2.0]
PAN_Y = [0.0, 5.0, -4.0, 2.0]


def make_frames(photo: Image.Image, size: tuple[int, int], y_range: tuple[float, float]) -> list[Image.Image]:
    w, h = photo.size
    out_w, out_h = size
    aspect = out_w / out_h
    top = int(h * y_range[0])
    bottom = int(h * y_range[1])
    # базовое окно под пропорции кадра: вписываем по ширине (или высоте, если фото уже)
    if w / (bottom - top) > aspect:
        cw, ch = (bottom - top) * aspect, float(bottom - top)
    else:
        cw, ch = float(w), w / aspect
    cx, cy = w / 2.0, (top + bottom) / 2.0
    frames = []
    for i in range(4):
        z = ZOOM[i]
        sw, sh = cw / z, ch / z
        left = cx - sw / 2.0 + PAN_X[i]
        upper = cy - sh / 2.0 + PAN_Y[i]
        # не вылезаем за границы исходника
        left = max(0.0, min(left, w - sw))
        upper = max(0.0, min(upper, h - sh))
        box = (int(round(left)), int(round(upper)), int(round(left + sw)), int(round(upper + sh)))
        crop = photo.crop(box).convert("RGB")
        crop = crop.resize((out_w, out_h), Image.Resampling.LANCZOS)
        frames.append(crop)
    return frames


def main() -> None:
    OUT.mkdir(parents=True, exist_ok=True)
    for src_name, out_name, size, y_range in SCENES:
        src = SRC / src_name
        if not src.exists():
            print(f"skip {src_name}: нет исходника")
            continue
        photo = Image.open(src).convert("RGB")
        frames = make_frames(photo, size, y_range)
        sheet = Image.new("RGB", (size[0] * 4, size[1]), (13, 18, 36))
        for i, fr in enumerate(frames):
            sheet.paste(fr, (i * size[0], 0))
        out = OUT / out_name
        sheet.save(out, optimize=True)
        print(f"{src_name} {photo.size} -> {out_name} {sheet.size}")
    # slots.json — чтобы игра включила слоты без 404-проб
    slots = {
        "5": (OUT / "5_hugs_sheet.png").exists(),
        "6": (OUT / "6_treats_sheet.png").exists(),
    }
    (OUT / "slots.json").write_text(json.dumps(slots, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print("slots:", slots)


if __name__ == "__main__":
    main()
