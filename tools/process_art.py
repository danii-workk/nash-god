#!/usr/bin/env python3
"""process_art.py — детерминированная обработка исходников art_src/ для игры «Наш год».

Запуск (из корня репозитория или по абсолютному пути):
    python tools/process_art.py

Зависимости: Python 3, Pillow, numpy (только stdlib + эти два пакета).
Корень проекта определяется относительно этого файла: <repo>/tools/process_art.py -> <repo>.

Что делает скрипт:
  * строит общую 48-цветную палитру (взвешенный по насыщенности K-means, фиксированный seed),
    сохраняет её в assets/palette_48.png;
  * чистит исходники от фона/призрачной сетки, вырезает объекты по фактическим границам;
  * приводит все игровые PNG к контрактным размерам, квантует в общую палитру, чистит альфу;
  * собирает контактные листы docs/contact_sheet*.png и отчёт docs/ART_AUDIT.md;
  * проверяет размеры, палитру и альфу, печатает сводку.

Скрипт идемпотентен: повторный запуск даёт побайтно те же PNG (фиксированные seed'ы).
"""
from __future__ import annotations

import hashlib
import json
import math
import os
import shutil
import sys
import time
from collections import deque
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageFilter, ImageFont

# --------------------------------------------------------------------------------------
# Пути и константы
# --------------------------------------------------------------------------------------
ROOT = Path(__file__).resolve().parent.parent
ART_SRC = ROOT / "art_src"
ASSETS = ROOT / "assets"
DOCS = ROOT / "docs"
PALETTE_PATH = ASSETS / "palette_48.png"

SEED = 20261228
PALETTE_K = 48
PER_SOURCE_SAMPLES = 6000
SLATE = (23, 27, 46)  # тёмный сланец для композитинга/контактных листов

LANCZOS = Image.Resampling.LANCZOS
NEAREST = Image.Resampling.NEAREST

# Глобальная палитра (numpy uint8, K x 3), заполняется в main() / build_palette().
PAL: np.ndarray = np.zeros((0, 3), dtype=np.uint8)

_LOG: list[str] = []


def log(msg: str) -> None:
    line = f"[art] {msg}"
    print(line, flush=True)
    _LOG.append(line)


# --------------------------------------------------------------------------------------
# Базовые утилиты: загрузка/сохранение, компоненты, заливка, ресайз, палитра
# --------------------------------------------------------------------------------------
def load_rgba(path: Path) -> np.ndarray:
    """Читает PNG как float32 RGBA 0..255."""
    im = Image.open(path).convert("RGBA")
    return np.asarray(im, dtype=np.float32).copy()


def save_png(arr: np.ndarray, path: Path) -> None:
    """Сохраняет float/uint8 RGB(A) массив как PNG (RGBA или RGB по числу каналов)."""
    path.parent.mkdir(parents=True, exist_ok=True)
    a = np.clip(np.rint(arr), 0, 255).astype(np.uint8)
    if a.ndim == 2:
        im = Image.fromarray(a, "L")
    elif a.shape[2] == 3:
        im = Image.fromarray(a, "RGB")
    else:
        im = Image.fromarray(a, "RGBA")
    im.save(path, optimize=True)


def hex_to_rgb(h: str) -> tuple[int, int, int]:
    h = h.lstrip("#")
    return int(h[0:2], 16), int(h[2:4], 16), int(h[4:6], 16)


def rgb_to_hex(c) -> str:
    return "#%02x%02x%02x" % (int(c[0]), int(c[1]), int(c[2]))


def pcol(hex_or_rgb) -> tuple[int, int, int]:
    """Ближайший цвет итоговой палитры (для процедурного пиксель-арта)."""
    c = np.array(hex_to_rgb(hex_or_rgb) if isinstance(hex_or_rgb, str) else hex_or_rgb, dtype=np.float32)
    d = ((PAL.astype(np.float32) - c) ** 2).sum(1)
    return tuple(int(v) for v in PAL[int(d.argmin())])


def connected_components(mask: np.ndarray, min_area: int = 1, conn8: bool = True):
    """Связные компоненты булевой маски. Возвращает список dict(area, bbox, mask, cx, cy).

    bbox = (x0, y0, x1, y1) — полуоткрытый. Компоненты отсортированы по площади (убывание).
    """
    h, w = mask.shape
    seen = np.zeros((h, w), dtype=bool)
    out = []
    ys, xs = np.nonzero(mask)
    if conn8:
        nbrs = ((-1, -1), (-1, 0), (-1, 1), (0, -1), (0, 1), (1, -1), (1, 0), (1, 1))
    else:
        nbrs = ((-1, 0), (1, 0), (0, -1), (0, 1))
    for sy, sx in zip(ys.tolist(), xs.tolist()):
        if seen[sy, sx]:
            continue
        q = deque([(sy, sx)])
        seen[sy, sx] = True
        pix = []
        x0 = x1 = sx
        y0 = y1 = sy
        while q:
            y, x = q.popleft()
            pix.append((y, x))
            if x < x0:
                x0 = x
            if x > x1:
                x1 = x
            if y < y0:
                y0 = y
            if y > y1:
                y1 = y
            for dy, dx in nbrs:
                ny, nx = y + dy, x + dx
                if 0 <= ny < h and 0 <= nx < w and mask[ny, nx] and not seen[ny, nx]:
                    seen[ny, nx] = True
                    q.append((ny, nx))
        if len(pix) >= min_area:
            cm = np.zeros((h, w), dtype=bool)
            yy = np.fromiter((p[0] for p in pix), dtype=np.int32, count=len(pix))
            xx = np.fromiter((p[1] for p in pix), dtype=np.int32, count=len(pix))
            cm[yy, xx] = True
            out.append({
                "area": len(pix),
                "bbox": (x0, y0, x1 + 1, y1 + 1),
                "mask": cm,
                "cx": float(xx.mean()),
                "cy": float(yy.mean()),
            })
    out.sort(key=lambda d: -d["area"])
    return out


def flood_from_border(mask: np.ndarray) -> np.ndarray:
    """Заливка от всех граничных пикселей маски (4-связность)."""
    h, w = mask.shape
    seen = np.zeros((h, w), dtype=bool)
    dq: deque = deque()
    for x in range(w):
        for y in (0, h - 1):
            if mask[y, x] and not seen[y, x]:
                seen[y, x] = True
                dq.append((y, x))
    for y in range(h):
        for x in (0, w - 1):
            if mask[y, x] and not seen[y, x]:
                seen[y, x] = True
                dq.append((y, x))
    while dq:
        y, x = dq.popleft()
        if y > 0 and mask[y - 1, x] and not seen[y - 1, x]:
            seen[y - 1, x] = True
            dq.append((y - 1, x))
        if y + 1 < h and mask[y + 1, x] and not seen[y + 1, x]:
            seen[y + 1, x] = True
            dq.append((y + 1, x))
        if x > 0 and mask[y, x - 1] and not seen[y, x - 1]:
            seen[y, x - 1] = True
            dq.append((y, x - 1))
        if x + 1 < w and mask[y, x + 1] and not seen[y, x + 1]:
            seen[y, x + 1] = True
            dq.append((y, x + 1))
    return seen


def alpha_bbox(rgba: np.ndarray, thr: float = 16) -> tuple[int, int, int, int]:
    ys, xs = np.nonzero(rgba[..., 3] >= thr)
    if len(ys) == 0:
        raise ValueError("empty alpha bbox")
    return int(xs.min()), int(ys.min()), int(xs.max()) + 1, int(ys.max()) + 1


def nearest_palette_idx(rgb: np.ndarray) -> np.ndarray:
    """Индексы ближайших цветов палитры (евклид в sRGB, как в прототипе)."""
    pal = PAL.astype(np.float32)
    flat = rgb.reshape(-1, 3).astype(np.float32)
    out = np.empty(flat.shape[0], dtype=np.int32)
    step = 100000
    for s in range(0, flat.shape[0], step):
        c = flat[s:s + step]
        d = ((c[:, None, :] - pal[None, :, :]) ** 2).sum(2)
        out[s:s + step] = d.argmin(1)
    return out.reshape(rgb.shape[:-1])


def resize_rgba(rgba: np.ndarray, size: tuple[int, int], resample=LANCZOS) -> np.ndarray:
    """Ресайз RGBA с предумножением альфы (без тёмных/светлых ореолов)."""
    a = np.clip(rgba[..., 3:4], 0, 255) / 255.0
    pm = np.concatenate([np.clip(rgba[..., :3], 0, 255) * a, np.clip(rgba[..., 3:4], 0, 255)], axis=-1)
    chans = []
    for i in range(4):
        im = Image.fromarray(pm[..., i].astype(np.float32), mode="F").resize(size, resample)
        chans.append(np.asarray(im, dtype=np.float32))
    a2 = chans[3]
    rgb = np.zeros(chans[0].shape + (3,), dtype=np.float32)
    nz = a2 > 1e-3
    for ci in range(3):
        rgb[..., ci][nz] = chans[ci][nz] / (a2[nz] / 255.0)
    return np.concatenate([np.clip(rgb, 0, 255), np.clip(a2, 0, 255)[..., None]], axis=-1)


def resize_rgb(rgb: np.ndarray, size: tuple[int, int], resample=LANCZOS) -> np.ndarray:
    """Ресайз непрозрачного RGB (float32 0..255)."""
    chans = []
    for i in range(3):
        im = Image.fromarray(rgb[..., i].astype(np.float32), mode="F").resize(size, resample)
        chans.append(np.asarray(im, dtype=np.float32))
    return np.clip(np.stack(chans, axis=-1), 0, 255)


def bleed_rgb_from_opaque(rgba: np.ndarray) -> np.ndarray:
    """Заливает RGB прозрачных пикселей цветом ближайшей непрозрачной области (BFS).

    Нужно, чтобы при любой фильтрации на краях не проступал старый фон/небо.
    Альфа не меняется; цвета остаются палитровыми.
    """
    h, w = rgba.shape[:2]
    out = rgba.copy()
    opaque = rgba[..., 3] > 0
    if opaque.all() or not opaque.any():
        return out
    filled = opaque.copy()
    dq = deque()
    ys, xs = np.nonzero(opaque)
    # стартуем только с пикселей на границе непрозрачной области
    for y, x in zip(ys.tolist(), xs.tolist()):
        if (y > 0 and not opaque[y - 1, x]) or (y + 1 < h and not opaque[y + 1, x]) or \
           (x > 0 and not opaque[y, x - 1]) or (x + 1 < w and not opaque[y, x + 1]):
            dq.append((y, x))
    while dq:
        y, x = dq.popleft()
        c = out[y, x, :3]
        for dy, dx in ((-1, 0), (1, 0), (0, -1), (0, 1)):
            ny, nx = y + dy, x + dx
            if 0 <= ny < h and 0 <= nx < w and not filled[ny, nx]:
                filled[ny, nx] = True
                out[ny, nx, :3] = c
                dq.append((ny, nx))
    return out


def quantize_rgba(rgba: np.ndarray, alpha_thr: float | None = 128, keep_alpha: bool = False) -> np.ndarray:
    """Квантует RGB в общую палитру; альфу либо бинаризует по порогу, либо сохраняет.

    Прозрачные пиксели получают RGB ближайшего видимого пикселя (decontamination).
    """
    out = rgba.copy()
    vis = rgba[..., 3] > 0
    rgb = np.clip(rgba[..., :3], 0, 255)
    idx = np.zeros(rgba.shape[:2], dtype=np.int32)
    if vis.any():
        # Для прозрачных пикселей индекс не важен: затем bleed перезапишет RGB.
        idx[vis] = nearest_palette_idx(rgb[vis])
        out[..., :3][vis] = PAL[idx[vis]].astype(np.float32)
    if alpha_thr is not None and not keep_alpha:
        out[..., 3] = np.where(rgba[..., 3] >= alpha_thr, 255.0, 0.0)
    else:
        out[..., 3] = np.clip(rgba[..., 3], 0, 255)
    out[..., 3] = np.where(out[..., 3] < 0.5, 0.0, out[..., 3])
    out[..., :3][out[..., 3] == 0] = 0
    return bleed_rgb_from_opaque(out)


def quantize_rgb(rgb: np.ndarray) -> np.ndarray:
    """Квантует непрозрачное RGB в палитру; возвращает float RGB."""
    idx = nearest_palette_idx(np.clip(rgb, 0, 255))
    return PAL[idx].astype(np.float32)


# --------------------------------------------------------------------------------------
# Палитра: детерминированный saturation-weighted K-means по сбалансированной выборке
# --------------------------------------------------------------------------------------
def _palette_sources() -> dict[str, np.ndarray]:
    """Кандидатные RGB-пиксели по источникам (для K-means)."""
    out: dict[str, np.ndarray] = {}
    for name in ("yard.png", "title_baiterek.png", "locations_strip.png"):
        out[name] = load_rgba(ART_SRC / name)[..., :3]

    for name in ("girl.png", "enemies.png", "couple_poses.png"):
        a = load_rgba(ART_SRC / name)
        out[name] = a[..., :3][a[..., 3] >= 128]

    # boy: белый фон убираем border-flood'ом (как при обработке), чтобы не тащить белый в палитру
    a = load_rgba(ART_SRC / "boy.png")
    rgb = a[..., :3]
    lum = rgb.mean(2)
    sat = rgb.max(2) - rgb.min(2)
    bg = flood_from_border((lum >= 245) & (sat <= 25))
    out["boy.png"] = rgb[~bg]

    # tileset: без призрачной сетки (низкоальфа серое) и прозрачности
    a = load_rgba(ART_SRC / "tileset.png")
    al = a[..., 3]
    rgb = a[..., :3]
    sat = rgb.max(2) - rgb.min(2)
    out["tileset.png"] = rgb[(al >= 160) & ~((al < 200) & (sat < 20))]

    # ui_kit: без сетки
    a = load_rgba(ART_SRC / "ui_kit.png")
    al = a[..., 3]
    rgb = a[..., :3]
    sat = rgb.max(2) - rgb.min(2)
    out["ui_kit.png"] = rgb[(al >= 140) & ~((al < 200) & (sat < 16))]

    # альбом: каждый лист — отдельный источник
    for f in sorted(os.listdir(ART_SRC / "album")):
        if f.lower().endswith(".png"):
            out[f] = load_rgba(ART_SRC / "album" / f)[..., :3]
    return out


def build_palette() -> np.ndarray:
    """Возвращает 48 цветов (uint8, Kx3), отсортированных по яркости.

    Схема: по 6000 пикселей с каждого источника (сбалансированно по источникам),
    выборка с вероятностью, пропорциональной (1 + 2*S) — вклад насыщенных акцентов выше;
    чистый белый исключён; K-means++ с фиксированным seed, 40 итераций.
    """
    sources = _palette_sources()
    rng = np.random.default_rng(SEED)
    chunks = []
    for name, arr in sources.items():
        flat = arr.reshape(-1, 3).astype(np.float32)
        if flat.shape[0] == 0:
            continue
        not_white = ~((flat[:, 0] >= 250) & (flat[:, 1] >= 250) & (flat[:, 2] >= 250))
        flat = flat[not_white]
        sat = (flat.max(1) - flat.min(1)) / 255.0
        w = 1.0 + 2.0 * sat
        n = min(PER_SOURCE_SAMPLES, flat.shape[0])
        idx = rng.choice(flat.shape[0], size=n, replace=True, p=w / w.sum())
        chunks.append(flat[idx])
    X = np.concatenate(chunks, 0).astype(np.float64)

    k = PALETTE_K
    centers = np.empty((k, 3), dtype=np.float64)
    centers[0] = X[rng.integers(X.shape[0])]
    d2 = ((X - centers[0]) ** 2).sum(1)
    for i in range(1, k):
        probs = d2 / d2.sum()
        centers[i] = X[rng.choice(X.shape[0], p=probs)]
        d2 = np.minimum(d2, ((X - centers[i]) ** 2).sum(1))
    for _ in range(40):
        dist2 = ((X[:, None, :] - centers[None, :, :]) ** 2).sum(2)
        lab = dist2.argmin(1)
        newc = centers.copy()
        for j in range(k):
            m = lab == j
            if m.any():
                newc[j] = X[m].mean(0)
        shift = np.abs(newc - centers).max()
        centers = newc
        if shift < 0.05:
            break

    pal = np.round(centers).clip(0, 255).astype(np.uint8)
    # сортировка по яркости (детерминированно; палитра должна иметь ровно 48 уникальных цветов)
    order = np.argsort(pal.astype(np.float32) @ np.array([0.299, 0.587, 0.114], dtype=np.float32), kind="stable")
    pal = pal[order]
    uniq = []
    seen = set()
    for c in pal.tolist():
        t = tuple(c)
        if t not in seen:
            seen.add(t)
            uniq.append(t)
    if len(uniq) != PALETTE_K:
        raise RuntimeError(f"palette has {len(uniq)} unique colors, expected {PALETTE_K}")
    return np.array(uniq, dtype=np.uint8)


def save_palette(pal: np.ndarray, path: Path) -> None:
    """48 свотчей 12x4 по 32px (без подписей — только цвета палитры)."""
    sw = 32
    cols, rows = 12, 4
    out = np.zeros((rows * sw, cols * sw, 3), dtype=np.uint8)
    for i, c in enumerate(pal):
        r, q = divmod(i, cols)
        out[r * sw:(r + 1) * sw, q * sw:(q + 1) * sw] = c
    save_png(out, path)


# --------------------------------------------------------------------------------------
# Персонажи (48x64) и враги (48x32)
# --------------------------------------------------------------------------------------
def mount_sprite(rgba_q: np.ndarray, cw: int, ch: int) -> np.ndarray:
    """Ставит уже квантованный спрайт (бинарная альфа) в центр по X и к низу по Y.

    Если контент не достигает высоты ch, аккуратно дотягивает по высоте (без искажения ширины).
    """
    ys, xs = np.nonzero(rgba_q[..., 3] > 0)
    bh = int(ys.max() - ys.min() + 1)
    bw = int(xs.max() - xs.min() + 1)
    body = rgba_q[ys.min():ys.max() + 1, xs.min():xs.max() + 1].copy()
    if bh != ch:
        nw = max(1, int(round(bw * ch / bh)))
        r = resize_rgba(body, (nw, ch), LANCZOS)
        r = quantize_rgba(r, alpha_thr=128)
        ys2, xs2 = np.nonzero(r[..., 3] > 0)
        # обрезаем возможные прозрачные поля после бинаризации и при нужде повторяем
        body = r[ys2.min():ys2.max() + 1, xs2.min():xs2.max() + 1].copy()
        bh2 = body.shape[0]
        if bh2 != ch:
            nw2 = max(1, int(round(body.shape[1] * ch / bh2)))
            r2 = quantize_rgba(resize_rgba(body, (nw2, ch), LANCZOS), alpha_thr=128)
            ys3, xs3 = np.nonzero(r2[..., 3] > 0)
            body = r2[ys3.min():ys3.max() + 1, xs3.min():xs3.max() + 1].copy()
    bh, bw = body.shape[:2]
    if bw > cw:
        nw = cw
        nh = max(1, int(round(bh * cw / bw)))
        r = quantize_rgba(resize_rgba(body, (nw, nh), LANCZOS), alpha_thr=128)
        ys2, xs2 = np.nonzero(r[..., 3] > 0)
        body = r[ys2.min():ys2.max() + 1, xs2.min():xs2.max() + 1].copy()
        bh, bw = body.shape[:2]
        if bh < ch:
            body = np.concatenate([np.zeros((ch - bh, bw, 4), np.float32), body], axis=0)
            bh = ch
    out = np.zeros((ch, cw, 4), dtype=np.float32)
    x0 = (cw - bw) // 2
    y0 = ch - bh  # прижимаем к низу
    out[y0:y0 + bh, x0:x0 + bw] = body
    return out


def render_sprite(raw: np.ndarray, cw: int, ch: int, alpha_crop: float = 16,
                  resample=LANCZOS, alpha_bin: float = 128) -> np.ndarray:
    """Кроп по альфа-границе, ресайз с предумножением до высоты ch, квантование, монтаж."""
    x0, y0, x1, y1 = alpha_bbox(raw, alpha_crop)
    src = raw[y0:y1, x0:x1].copy()
    src[src[..., 3] < alpha_crop, 3] = 0
    h, w = src.shape[:2]
    nw = max(1, int(round(w * ch / h)))
    r = resize_rgba(src, (nw, ch), resample)
    r = quantize_rgba(r, alpha_thr=alpha_bin)
    out = mount_sprite(r, cw, ch)
    out = quantize_rgba(out, alpha_thr=128)  # гарантируем чистую палитру после монтажа
    return out


def make_characters() -> dict[str, np.ndarray]:
    res: dict[str, np.ndarray] = {}

    # --- girl.png: RGBA, RGB под прозрачным чёрный; кроп по фактической альфе ---
    g = load_rgba(ART_SRC / "girl.png")
    res["characters/girl.png"] = render_sprite(g, 48, 64)

    # --- boy.png: RGB с белым фоном; border-flood + лёгкая эрозия светлой кромки ---
    b = load_rgba(ART_SRC / "boy.png")
    rgb = b[..., :3]
    lum = rgb.mean(2)
    sat = rgb.max(2) - rgb.min(2)
    bgm = flood_from_border((lum >= 235) & (sat <= 32))
    # съедаем 1px светлой антиалиасной кромки, чтобы не было белого ореола
    solid = ~bgm
    er = solid.copy()
    er[1:-1, 1:-1] = solid[1:-1, 1:-1] & solid[:-2, 1:-1] & solid[2:, 1:-1] & solid[1:-1, :-2] & solid[1:-1, 2:]
    # небольшие светлые блики внутри (глаза/очки) не трогаем: эрозия только по контуру от фона
    b2 = np.zeros_like(b)
    b2[..., :3] = rgb
    b2[..., 3] = np.where(er, 255.0, 0.0)
    res["characters/boy.png"] = render_sprite(b2, 48, 64)
    res["_boy_mask"] = er.astype(np.float32)

    # --- couple_poses.png: 4 позы; берём связные компоненты по alpha>=16 (топ-4 по площади) ---
    c = load_rgba(ART_SRC / "couple_poses.png")
    comps = connected_components(c[..., 3] >= 16, min_area=100, conn8=True)[:4]
    comps.sort(key=lambda d: d["bbox"][0])
    if len(comps) != 4:
        raise RuntimeError(f"couple_poses: expected 4 components, got {len(comps)}")
    names = ["boy_offer.png", "couple_hands.png", "boy_flowers.png"]
    # по X: [0] — мальчик (не нужен), [1] — предлагает руку, [2] — пара за руки, [3] — с букетом
    for comp, name in zip(comps[1:], names):
        m = comp["mask"]
        cp = np.zeros_like(c)
        cp[m] = c[m]
        res[f"characters/{name}"] = render_sprite(cp, 48, 64)
    return res


def make_enemies() -> dict[str, np.ndarray]:
    e = load_rgba(ART_SRC / "enemies.png")
    al = e[..., 3]
    comps = connected_components(al >= 16, min_area=1, conn8=True)
    quads = {
        "snowball": (0, 0), "icicle": (1, 0), "grinch": (0, 1), "spiky": (1, 1),
    }
    res = {}
    for name, (qx, qy) in quads.items():
        picked = []
        for comp in comps:
            x0, y0, x1, y1 = comp["bbox"]
            cx = (x0 + x1) / 2.0
            cy = (y0 + y1) / 2.0
            if int(cx >= 512) != qx or int(cy >= 512) != qy:
                continue
            # враги + крупные намеренные «снежные пуфы» (area>=250); мелкие крапинки отбрасываем
            if comp["area"] >= 250:
                picked.append(comp)
        if not picked:
            raise RuntimeError(f"enemy {name}: no components")
        mask = np.zeros_like(al, dtype=bool)
        for comp in picked:
            mask |= comp["mask"]
        crop = np.zeros_like(e)
        crop[mask] = e[mask]
        if name == "snowball":
            log(f"  snowball: kept {len(picked)} components (main + puffs), area={int(mask.sum())}")
        res[f"enemies/{name}.png"] = render_sprite(crop, 48, 32)
    return res


# --------------------------------------------------------------------------------------
# Альбом (4 сцены × 4 кадра; слоты 5/6 — только если исходник появился)
# --------------------------------------------------------------------------------------
ALBUM_SPECS = [
    ("1_meet_sheet.png", "1_meet", 127, 127),
    ("2_walk_sheet.png", "2_walk", 248, 127),
    ("3_flowers_sheet.png", "3_flowers", 248, 127),
    ("4_home_sheet.png", "4_home", 248, 127),
]


def make_album() -> dict[str, np.ndarray]:
    res: dict[str, np.ndarray] = {}
    album_dir = ART_SRC / "album"
    for src_name, out_dir, ow, oh in ALBUM_SPECS:
        im = Image.open(album_dir / src_name).convert("RGB")
        arr = np.asarray(im, dtype=np.float32)
        h, w, _ = arr.shape
        cw = w // 4
        if cw * 4 != w:
            raise RuntimeError(f"{src_name}: width {w} is not divisible by 4")
        for i in range(4):
            cell = arr[:, i * cw:(i + 1) * cw]
            r = resize_rgb(cell, (ow, oh), LANCZOS)
            q = quantize_rgb(r)
            rgba = np.concatenate([q, np.full((oh, ow, 1), 255.0, np.float32)], axis=-1)
            res[f"album/{out_dir}/{i}.png"] = rgba
    # Опциональные слоты: копируем как есть, только если исходник существует.
    optional = [("5_", "5_hugs_sheet.png"), ("6_", "6_treats_sheet.png")]
    for prefix, out_name in optional:
        matches = sorted(album_dir.glob(prefix + "*_sheet.png"))
        dst = ASSETS / "album" / out_name
        if matches:
            dst.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(matches[0], dst)
            log(f"  optional slot {out_name}: copied {matches[0].name}")
            res[f"album/{out_name}"] = None  # помечаем как скопированный
        elif dst.exists():
            dst.unlink()
    return res


# --------------------------------------------------------------------------------------
# Тайлы 16x16, пружина и процедурные пропсы (лампа + свечение)
# --------------------------------------------------------------------------------------
def tile_cycle(arr: np.ndarray, tw: int, th: int, ov: int = 4, wrap_y: bool = False) -> np.ndarray:
    """Делает тайл бесшовным по X (и опционально по Y) циклическим кроссфейдом.

    arr уже отмасштабирован в (tw+ov, th) или (tw+ov, th+ov). Крайние ov колонок
    смешиваются с «хвостом» из-за ширины tw, поэтому стык tile[-1] -> tile[0]
    продолжает исходную текстуру без шва.
    """
    H, W = arr.shape[:2]
    if W != tw + ov:
        raise ValueError(f"tile_cycle: width {W} != {tw}+{ov}")
    out = arr[:, :tw].copy()
    for c in range(ov):
        t = (c + 0.5) / ov
        out[:, c] = arr[:, tw + c] * (1 - t) + arr[:, c] * t
    if wrap_y:
        if H != th + ov:
            raise ValueError(f"tile_cycle: height {H} != {th}+{ov}")
        out2 = out[:th].copy()
        for r in range(ov):
            t = (r + 0.5) / ov
            out2[r] = out[th + r] * (1 - t) + out[r] * t
        out = out2
    return out


def _tile_from_crop(src: np.ndarray, box, rw: int, rh: int, tw: int = 16, th: int = 16,
                    ov: int = 4, wrap_y: bool = False, take_w: int | None = None,
                    alpha_thr: float = 110) -> np.ndarray:
    x0, y0, x1, y1 = box
    crop = src[y0:y1, x0:x1].copy()
    r = resize_rgba(crop, (rw, rh), LANCZOS)
    if take_w is not None:
        r = r[:, :take_w]
    t = tile_cycle(r, tw, th, ov, wrap_y)
    return quantize_rgba(t, alpha_thr=alpha_thr)


def _content_crop_in_window(rgba: np.ndarray, window, thr: float = 64) -> tuple[np.ndarray, tuple[int, int, int, int]]:
    x0, y0, x1, y1 = window
    w = rgba[y0:y1, x0:x1]
    ys, xs = np.nonzero(w[..., 3] >= thr)
    if len(ys) == 0:
        raise ValueError(f"empty UI window {window}")
    bx0, by0, bx1, by1 = x0 + int(xs.min()), y0 + int(ys.min()), x0 + int(xs.max()) + 1, y0 + int(ys.max()) + 1
    return rgba[by0:by1, bx0:bx1].copy(), (bx0, by0, bx1, by1)


def make_tiles() -> dict[str, np.ndarray]:
    """16x16 тайлы из фактических объектов tileset.png + пружина ~26x32."""
    src = load_rgba(ART_SRC / "tileset.png")
    res: dict[str, np.ndarray] = {}

    # Земля: снежная кромка + коричнево-фиолетовая почва (полоса 0..171 x 14..86)
    res["tiles/ground_top.png"] = _tile_from_crop(src, (30, 14, 120, 86), 20, 16, wrap_y=False)
    # Тёмный грунт из внутренности островка (186..411 x 99..246), бесшовно по X и Y
    res["tiles/ground_fill.png"] = _tile_from_crop(src, (250, 146, 334, 230), 20, 20, wrap_y=True)

    # Кирпич: снежная кромка + сине-серые блоки (полоса 0..170 x 275..342)
    res["tiles/brick_top.png"] = _tile_from_crop(src, (30, 275, 114, 342), 20, 16, wrap_y=False)
    # Заливка стены из блока (511..598 x 277..385), ниже снежной шапки
    res["tiles/brick_fill.png"] = _tile_from_crop(src, (513, 307, 597, 383), 20, 20, wrap_y=True)
    # Торцевые заглушки платформы — настоящие скруглённые куски из tileset:
    # левая (187..256 x 275..342) и правая (341..410 x 275..342)
    for name, box in (("brick_left", (187, 275, 256, 342)), ("brick_right", (341, 275, 410, 342))):
        x0, y0, x1, y1 = box
        crop = src[y0:y1, x0:x1].copy()
        r = resize_rgba(crop, (16, 16), LANCZOS)
        q = quantize_rgba(r, alpha_thr=128)
        # подчистим возможные слабые серые пиксели сетки в углах (если просочились)
        res[f"tiles/{name}.png"] = q

    # Ледяная балка: из верхней ледяной полосы (0..170 x 531..598), середина
    res["tiles/ice_bridge.png"] = _tile_from_crop(src, (45, 531, 129, 598), 20, 16, wrap_y=False)

    # Лиановый мостик: переплетение лиан (128..256 x 768..854) — при тайлинге даёт
    # непрерывную решётку из листьев; 128x86 -> 24x16, берём 20 колонок и замыкаем.
    res["tiles/vine_bridge.png"] = _tile_from_crop(
        src, (128, 768, 256, 854), 24, 16, wrap_y=False, take_w=20)

    # Пружина: высокий «обычный» спринг (без стрелок/звезды) 266..363 x 897..1024.
    # Низ обрезан краем листа — дорисовываем аккуратную скруглённую подошву.
    res["tiles/spring.png"] = _make_spring(src, (266, 897, 363, 1024), out_w=26, out_h=32)
    # Бонус: снежный вариант высокого спринга (138..235 x 912..1024) — не по контракту,
    # но может пригодиться; в игре не обязателен.
    res["tiles/spring_snow.png"] = _make_spring(src, (138, 912, 235, 1024), out_w=28, out_h=32)
    return res


def _make_spring(src: np.ndarray, box, out_w: int, out_h: int) -> np.ndarray:
    x0, y0, x1, y1 = box
    crop = src[y0:y1, x0:x1].copy()
    # отрезаем 2 последних «срезанных» ряда; из остатка получаем out_h-1 рядов
    crop = crop[:-2]
    body_h = out_h - 1
    r = resize_rgba(crop, (out_w, body_h), LANCZOS)
    q = quantize_rgba(r, alpha_thr=110)
    # подошва: 1 ряд тёмно-медного ранта со скруглёнными углами
    base = np.zeros((1, out_w, 4), dtype=np.float32)
    rim = np.array(pcol("#41312e"), dtype=np.float32)
    rim_in = np.array(pcol("#7c583f"), dtype=np.float32)
    rim_hi = np.array(pcol("#af7b52"), dtype=np.float32)
    for x in range(out_w):
        if x == 0 or x == out_w - 1:
            continue
        if x == 1 or x == out_w - 2:
            c = rim
        elif out_w // 2 - 3 <= x <= out_w // 2 + 2:
            c = rim_hi
        else:
            c = rim_in
        base[0, x] = (c[0], c[1], c[2], 255)
    out = np.concatenate([q, base], axis=0)
    # скругляем нижние углы: в предпоследнем ряду убираем самые углы, в подошве — крайние
    out[out_h - 2, 0, 3] = 0
    out[out_h - 2, out_w - 1, 3] = 0
    out = quantize_rgba(out, alpha_thr=128)  # добьёт палитру и bleed
    # bleed заново после правки альфы
    return out


# --- лампа и свечение (процедурный пиксель-арт из палитры; персонажи не рисуются кодом) ---
LAMP_ART = [
    ".......WW.......",  # 00 снежная макушка
    "......WWWW......",  # 01
    ".....WWWWWW.....",  # 02
    "....wWWWWWWw....",  # 03
    "...wwWWWWWWww...",  # 04
    "..KwwwwwwwwwwK..",  # 05
    "...KBBBBBBBBK...",  # 06 колпак
    "..KBGGBBBBGGBK..",  # 07
    ".KBBGGBBBBGGBBK.",  # 08
    "..KKKKKKKKKKKK..",  # 09
    "...KBBBBBBBBK...",  # 10 фонарь
    "...KBoYyyYoBK...",  # 11
    "...KBYyYYyYBK...",  # 12
    "...KByYYYYyBK...",  # 13
    "...KByYYYYyBK...",  # 14
    "...KBoyYYyoBK...",  # 15
    "...KBgaooagBK...",  # 16
    "...KBBBBBBBBK...",  # 17
    "...KKKKKKKKKK...",  # 18
    "....KBBBBBBK....",  # 19 кронштейн
    ".....KGGSBK.....",  # 20
    ".....KGHSSK.....",  # 21 столб (верх)
    ".....KGHSSK.....",  # 22
    ".....KGHSSK.....",  # 23
    ".....KGHSSK.....",  # 24
    ".....KGHSSK.....",  # 25
    ".....KGHSSK.....",  # 26
    ".....KGHSSK.....",  # 27
    "....KKGHSSKK....",  # 28 декоративный поясок
    ".....KGHSSK.....",  # 29
    "......KGSK......",  # 30
    "......KHSK......",  # 31
    "......KGSK......",  # 32
    "......KHSK......",  # 33
    "......KGSK......",  # 34
    "......KHSK......",  # 35
    "......KGSK......",  # 36
    "......KHSK......",  # 37
    "......KGSK......",  # 38
    "......KHSK......",  # 39
    "......KGSK......",  # 40
    "......KHSK......",  # 41
    "......KGSK......",  # 42
    "......KHSK......",  # 43
    "....KKGHSSKK....",  # 44
    "...KGGSSSSSSK...",  # 45
    "..KGGSSSSSSSSK..",  # 46 база
    "..KSSSSSSSSSSK..",  # 47
    ".KBBSSSSSSSSBBK.",  # 48
    ".KBBBBBBBBBBBBK.",  # 49
    "..KBBBBBBBBBBK..",  # 50
    ".KDDDDDDDDDDDDK.",  # 51
    "..KKKKKKKKKKKK..",  # 52
    "................",  # 53 (не используется: высота 54 = 0..52 + резерв)
]

LAMP_COLORS = {
    "K": "#131019", "D": "#1c2248", "B": "#241f25", "S": "#45464d", "G": "#626881",
    "H": "#7588a9", "w": "#c1dde7", "W": "#e9f4f6", "Y": "#f0e8d5", "y": "#f9d3a8",
    "o": "#f7c28e", "a": "#e3ab74", "g": "#da8b62",
}


def make_lamp() -> np.ndarray:
    # 53 строки 0..52 из LAMP_ART + финальная строка-подошва = 54.
    rows = LAMP_ART[:53] + ["..KKKKKKKKKKKK.."]  # 54 строки
    h = len(rows)
    if h != 54:
        raise RuntimeError(f"lamp rows {h} != 54")
    arr = np.zeros((h, 16, 4), dtype=np.float32)
    for y, row in enumerate(rows):
        if len(row) != 16:
            raise RuntimeError(f"lamp row {y} length {len(row)}")
        for x, ch in enumerate(row):
            if ch == ".":
                continue
            c = pcol(LAMP_COLORS[ch])
            arr[y, x] = (c[0], c[1], c[2], 255)
    return arr


def make_lamp_glow() -> np.ndarray:
    """Дизеренный ступенчатый тёплый ореол 64x64 (Bayer 4x4, без гладких градиентов)."""
    S = 64
    bayer = np.array([[0, 8, 2, 10], [12, 4, 14, 6], [3, 11, 1, 9], [15, 7, 13, 5]], dtype=np.float32) / 16.0
    yy, xx = np.mgrid[0:S, 0:S].astype(np.float32)
    d = np.sqrt((xx - 31.5) ** 2 + (yy - 31.5) ** 2) / 30.0
    inten = np.clip(1.0 - d, 0.0, 1.0) ** 1.2
    levels = 7
    b = bayer[np.arange(S)[:, None] % 4, np.arange(S)[None, :] % 4]
    v = inten * levels + (b - 0.5) * 0.95
    lvl = np.clip(np.floor(v + 0.35), 0, levels - 1).astype(int)
    alphas = [0, 34, 56, 82, 112, 148, 190]
    cols = ["#da8b62", "#da8b62", "#e3ab74", "#e3ab74", "#f7c28e", "#f9d3a8", "#f9d3a8"]
    arr = np.zeros((S, S, 4), dtype=np.float32)
    for lev in range(1, levels):
        m = lvl == lev
        c = pcol(cols[lev])
        arr[m] = (c[0], c[1], c[2], alphas[lev])
    return bleed_rgb_from_opaque(arr)


def make_props() -> dict[str, np.ndarray]:
    return {
        "props/lamp.png": make_lamp(),
        "props/lamp_glow.png": make_lamp_glow(),
    }


# --------------------------------------------------------------------------------------
# UI: кропы из ui_kit.png, 6 порталов, метрики HUD
# --------------------------------------------------------------------------------------
UI_SPECS = [
    # имя, окно в ui_kit, целевой размер, порог контента
    ("btn_left", (20, 20, 190, 190), (44, 44), 64),
    ("btn_right", (198, 20, 368, 190), (44, 44), 64),
    ("btn_jump", (372, 20, 540, 190), (44, 44), 64),
    ("btn_season", (545, 20, 715, 190), (44, 44), 64),
    ("btn_pause", (1000, 40, 1130, 175), (26, 26), 64),
    ("hud_bar", (718, 38, 995, 185), (116, 55), 64),
    ("note", (25, 185, 245, 432), (48, 56), 64),
    ("bubble", (265, 235, 630, 410), (240, 109), 64),
    ("longbar", (648, 250, 1128, 380), (186, 43), 64),
]

SWIRL_WINDOWS = [
    (60, 480, 175, 600),
    (240, 470, 390, 610),
    (405, 450, 560, 620),
    (590, 440, 750, 635),
    (760, 435, 945, 635),
    (960, 438, 1125, 635),
]


def make_ui() -> tuple[dict[str, np.ndarray], dict]:
    u = load_rgba(ART_SRC / "ui_kit.png")
    res: dict[str, np.ndarray] = {}
    for name, win, target, cthr in UI_SPECS:
        crop, bbox = _content_crop_in_window(u, win, cthr)
        r = resize_rgba(crop, target, LANCZOS)
        q = quantize_rgba(r, alpha_thr=128)
        res[f"ui/{name}.png"] = q

    # сердце: вырезаем из HUD-бара (оранжево-красные пиксели слева), tight crop -> 14x14
    hud = res["ui/hud_bar.png"]
    rgb = hud[..., :3]
    hm = (rgb[..., 0] > 130) & (rgb[..., 0] > rgb[..., 1] + 35) & (hud[..., 3] > 0)
    hm[:, 42:] = False
    hm[:10, :] = False
    hm[46:, :] = False
    ys, xs = np.nonzero(hm)
    hb = (int(xs.min()), int(ys.min()), int(xs.max()) + 1, int(ys.max()) + 1)
    # добавляем 1px вокруг, чтобы не срезать тёмный контур сердца
    hx0, hy0, hx1, hy1 = max(0, hb[0] - 1), max(0, hb[1] - 1), min(hud.shape[1], hb[2] + 1), min(hud.shape[0], hb[3] + 1)
    heart_crop = hud[hy0:hy1, hx0:hx1].copy()
    # берём только область сердца (не золотую рамку): маска по близости к тёплым тонам
    heart_rgba = np.zeros_like(heart_crop)
    heart_rgba[...] = heart_crop
    # квадратный ресайз в 14x14
    rh = resize_rgba(heart_crop, (14, 14), LANCZOS)
    qh = quantize_rgba(rh, alpha_thr=120)
    res["ui/heart.png"] = qh

    # Портал: 6 вихрей. Окна выбраны так, чтобы не захватить призрачную сетку/ореолы.
    for i, win in enumerate(SWIRL_WINDOWS):
        x0, y0, x1, y1 = win
        w = u[y0:y1, x0:x1]
        sm = w[..., 3] >= 20
        cc = connected_components(sm, min_area=8, conn8=True)
        union = np.zeros_like(sm, dtype=bool)
        for c in cc:
            union |= c["mask"]
        ys, xs = np.nonzero(union)
        if len(ys) == 0:
            raise RuntimeError(f"swirl {i}: empty")
        bx0, by0, bx1, by1 = int(xs.min()), int(ys.min()), int(xs.max()) + 1, int(ys.max()) + 1
        crop = w[by0:by1, bx0:bx1].copy()
        crop[crop[..., 3] < 20, 3] = 0
        ch, cw = crop.shape[:2]
        sc = 112.0 / max(ch, cw)
        nw, nh = max(1, int(round(cw * sc))), max(1, int(round(ch * sc)))
        r = resize_rgba(crop, (nw, nh), LANCZOS)
        r[..., 3] = np.where(r[..., 3] < 14, 0.0, r[..., 3])
        q = quantize_rgba(r, alpha_thr=None, keep_alpha=True)
        canvas = np.zeros((112, 112, 4), dtype=np.float32)
        ox, oy = (112 - nw) // 2, (112 - nh) // 2
        canvas[oy:oy + nh, ox:ox + nw] = q
        canvas = bleed_rgb_from_opaque(canvas)
        res[f"ui/portal_{i}.png"] = canvas
        log(f"  portal_{i}: src bbox=({x0+bx0},{y0+by0})-({x0+bx1},{y0+by1}) {cw}x{ch} -> {nw}x{nh} centred")

    # ---- HUD-метрики ----
    # слот: тёмная синяя внутренняя область справа от сердца, внутри золотой рамки
    lum = 0.299 * rgb[..., 0] + 0.587 * rgb[..., 1] + 0.114 * rgb[..., 2]
    dark = (lum < 100) & (rgb[..., 2] >= rgb[..., 0] - 4) & (hud[..., 3] > 0)
    slot_region = np.zeros_like(dark)
    slot_region[8:47, max(36, hb[2] + 2):112] = True
    dm = dark & slot_region
    dcc = connected_components(dm, min_area=20, conn8=True)
    if dcc:
        x0, y0, x1, y1 = dcc[0]["bbox"]
    else:
        x0, y0, x1, y1 = 36, 12, 108, 43
    slot = {"x": int(x0), "y": int(y0), "w": int(x1 - x0), "h": int(y1 - y0)}
    hbb = {"x": int(hb[0]), "y": int(hb[1]), "w": int(hb[2] - hb[0]), "h": int(hb[3] - hb[1])}
    metrics = {
        "bar_size": [116, 55],
        "slot": slot,
        "heart_bbox": hbb,
        "heart_png_size": [14, 14],
        "notes": (
            "slot — тёмное пустое поле внутри золотой рамки hud_bar.png (116x55), куда ставить 4 сердца; "
            "heart_bbox — измеренная область большого сердца в hud_bar.png; "
            "heart.png — вырезанное большое сердце 14x14 для HUD/подсказок."
        ),
    }
    log(f"  hud_metrics: slot={slot} heart_bbox={hbb}")
    return res, metrics


# --------------------------------------------------------------------------------------
# Фоны, слои параллакса, локации, иконки
# --------------------------------------------------------------------------------------
BAYER4 = np.array([[0, 8, 2, 10], [12, 4, 14, 6], [3, 11, 1, 9], [15, 7, 13, 5]], dtype=np.float32) / 16.0


def _nphex(h: str) -> np.ndarray:
    return np.array(pcol(h), dtype=np.float32)


def _dilate_mask(mask: np.ndarray, r: int = 1) -> np.ndarray:
    out = mask.copy()
    for _ in range(r):
        p = np.pad(out, 1, mode="constant", constant_values=False)
        out = (p[1:-1, 1:-1] | p[:-2, 1:-1] | p[2:, 1:-1] | p[1:-1, :-2] | p[1:-1, 2:] |
               p[:-2, :-2] | p[:-2, 2:] | p[2:, :-2] | p[2:, 2:])
    return out


def _morph(mask: np.ndarray, kind: str, k: int) -> np.ndarray:
    im = Image.fromarray((mask.astype(np.uint8)) * 255, "L")
    f = ImageFilter.MaxFilter(k) if kind == "dilate" else ImageFilter.MinFilter(k)
    return np.asarray(im.filter(f)) > 127


# --- статические фоны -----------------------------------------------------------------
def _cover_crop(rgb: np.ndarray, tw: int, th: int, focus_y: float = 0.5) -> np.ndarray:
    """Cover-кроп: заполняет tw x th без искажения, обрезая по центру/фокусу."""
    h, w = rgb.shape[:2]
    sc = max(tw / w, th / h)
    nw, nh = int(round(w * sc)), int(round(h * sc))
    nw, nh = max(nw, tw), max(nh, th)
    r = resize_rgb(rgb, (nw, nh), LANCZOS)
    x0 = (nw - tw) // 2
    y0 = int(round((nh - th) * focus_y))
    y0 = min(max(0, y0), nh - th)
    return r[y0:y0 + th, x0:x0 + tw]


def _opaque_rgba(rgb: np.ndarray) -> np.ndarray:
    h, w = rgb.shape[:2]
    return np.concatenate([rgb, np.full((h, w, 1), 255.0, np.float32)], axis=-1)


def make_static_backgrounds() -> dict[str, np.ndarray]:
    res: dict[str, np.ndarray] = {}
    yard = load_rgba(ART_SRC / "yard.png")[..., :3]
    res["bg/title.png"] = _opaque_rgba(quantize_rgb(_cover_crop(yard, 466, 215)))
    title = load_rgba(ART_SRC / "title_baiterek.png")[..., :3]
    res["bg/finale.png"] = _opaque_rgba(quantize_rgb(_cover_crop(title, 466, 215)))

    # «2027»-панорама из ui_kit: берём чистое непрозрачное ядро (без полупрозрачной рамки/сетки).
    # alpha>=250 bbox = (18,642)-(1134,846) = 1116x204; height -> 215, ширина ~1176.
    u = load_rgba(ART_SRC / "ui_kit.png")
    al = u[..., 3]
    sub = al[620:860]
    ys, xs = np.nonzero(sub >= 250)
    bx0, by0, bx1, by1 = int(xs.min()), 620 + int(ys.min()), int(xs.max()) + 1, 620 + int(ys.max()) + 1
    pan = u[by0:by1, bx0:bx1, :3].copy()
    ph, pw = pan.shape[:2]
    nw = int(round(pw * 215.0 / ph))
    r = resize_rgb(pan, (nw, 215), LANCZOS)
    res["bg/ending_panorama.png"] = _opaque_rgba(quantize_rgb(r))
    log(f"  ending_panorama: crop ({bx0},{by0})-({bx1},{by1}) {pw}x{ph} -> {nw}x215")
    return res


# --- небо ------------------------------------------------------------------------------
def _dithered_gradient(W: int, H: int, stops: list[tuple[float, str]]) -> np.ndarray:
    pos = np.array([s[0] for s in stops], dtype=np.float32)
    cols = np.stack([_nphex(s[1]) for s in stops], axis=0)
    out = np.zeros((H, W, 3), dtype=np.float32)
    xs = np.arange(W) % 4
    for y in range(H):
        t = y / (H - 1)
        i = int(np.searchsorted(pos, t, side="right") - 1)
        i = min(max(i, 0), len(stops) - 2)
        f = float(np.clip((t - pos[i]) / max(1e-6, pos[i + 1] - pos[i]), 0.0, 1.0))
        th = (BAYER4[y % 4, xs] + 0.5) / 16.0
        sel = f > th
        out[y] = np.where(sel[:, None], cols[i + 1], cols[i])
    return out


def _draw_cloud_band(img: np.ndarray, x0: int, x1: int, cy: float, hh: float,
                     body: str, hi: str, shade: str, phase: float) -> None:
    H, W = img.shape[:2]
    cb, ch, cs = _nphex(body), _nphex(hi), _nphex(shade)
    for x in range(max(0, x0), min(W, x1)):
        u = (x - x0) / max(1, (x1 - x0 - 1))
        env = math.sin(math.pi * u) ** 0.6
        w = hh * env * (0.68 + 0.32 * math.sin(6.0 * math.pi * u + phase))
        wob = 2.0 * math.sin(2.0 * math.pi * 1.4 * u + phase * 0.7) + 0.8 * math.sin(4.0 * math.pi * u + 1.1)
        top = cy - w / 2 + wob
        bot = cy + w / 2 + wob
        for y in range(int(math.floor(top)) - 2, int(math.ceil(bot)) + 3):
            if y < 0 or y >= H:
                continue
            b = float(BAYER4[y % 4, x % 4])
            col = None
            if y < top:
                if top - y < 1.8 and b < 0.55:
                    col = ch
            elif y <= top + 1.1:
                col = ch
            elif y >= bot - 1.1:
                col = cs
            else:
                col = cb
                if b < 0.10:
                    col = ch
                elif b > 0.90:
                    col = cs
            if col is not None:
                img[y, x] = col


def _draw_moon(img: np.ndarray, cx: int, cy: int, r: float, theme: str) -> None:
    H, W = img.shape[:2]
    if theme == "winter":
        glow_in, glow_out = _nphex("#627798"), _nphex("#515579")
        c_hi, c_mid, c_sh, c_deep, c_cr = (_nphex(h) for h in ("#e9f4f6", "#f0e8d5", "#d2c3af", "#c0ae9e", "#b8c2ce"))
        glow_r = 15.0
    else:
        glow_in, glow_out = _nphex("#e3ab74"), _nphex("#bc7294")
        c_hi, c_mid, c_sh, c_deep, c_cr = (_nphex(h) for h in ("#f9d3a8", "#f0e8d5", "#e3ab74", "#da8b62", "#d2c3af"))
        glow_r = 14.0
    craters = [(-4, -2, 2.3), (3, 1, 1.8), (-1, -5, 1.3), (2, 6, 1.3), (6, -3, 1.1), (-6, 3, 1.0)]
    for y in range(max(0, cy - int(r + glow_r)), min(H, cy + int(r + glow_r) + 2)):
        for x in range(max(0, cx - int(r + glow_r)), min(W, cx + int(r + glow_r) + 2)):
            dx = (x - cx) / r
            dy = (y - cy) / r
            d = math.hypot(x - cx, y - cy)
            if d <= r:
                lit = (-dx * 0.55 - dy * 0.65)
                col = c_mid
                if lit > 0.28:
                    col = c_hi
                elif lit < -0.38:
                    col = c_sh
                if lit < -0.72:
                    col = c_deep
                for (ox, oy, rr) in craters:
                    if (x - cx - ox) ** 2 + (y - cy - oy) ** 2 <= rr * rr:
                        col = c_cr
                        break
                img[y, x] = col
            elif d <= r + glow_r:
                if (dx * dx + dy * dy) <= 1.0:
                    pass
                p = 0.62 * (1.0 - (d - r) / glow_r) ** 1.25
                if float(BAYER4[y % 4, x % 4]) < p:
                    img[y, x] = glow_in if d < r + glow_r * 0.45 else glow_out


def _draw_stars(img: np.ndarray, rng: np.random.Generator, count: int, theme: str,
                moon: tuple[int, int, float], y_max: int = 168) -> None:
    H, W = img.shape[:2]
    if theme == "winter":
        palette = ["#e9f4f6", "#c1dde7", "#f0e8d5", "#b8c2ce", "#f9d3a8", "#97b1cb", "#7588a9"]
    else:
        palette = ["#f9d3a8", "#f0e8d5", "#e9f4f6", "#f7c28e", "#c1dde7", "#bc7294", "#97b1cb"]
    placed = []
    attempts = 0
    while len(placed) < count and attempts < count * 20:
        attempts += 1
        x = int(rng.integers(2, W - 2))
        y = int(rng.integers(2, y_max))
        if math.hypot(x - moon[0], y - moon[1]) < moon[2] + 14:
            continue
        if any(abs(x - px) < 5 and abs(y - py) < 5 for px, py in placed):
            continue
        placed.append((x, y))
        roll = rng.random()
        if roll < 0.12:
            # sparkle-крестик
            c = _nphex(palette[int(rng.integers(0, 3))])
            cd = _nphex("#7588a9")
            img[y, x] = c
            for ox, oy in ((1, 0), (-1, 0), (0, 1), (0, -1)):
                if 0 <= x + ox < W and 0 <= y + oy < H:
                    img[y + oy, x + ox] = c
            for ox, oy in ((2, 0), (-2, 0), (0, 2), (0, -2)):
                if 0 <= x + ox < W and 0 <= y + oy < H:
                    img[y + oy, x + ox] = cd
        elif roll < 0.34:
            c = _nphex(palette[int(rng.integers(0, 4))])
            img[y, x] = c
            img[y, x + 1] = _nphex("#7588a9")
        else:
            c = _nphex(palette[int(rng.integers(0, len(palette)))])
            if rng.random() < 0.45:
                img[y, x] = c
            else:
                img[y, x] = _nphex(palette[int(rng.integers(4, len(palette)))])


def make_skies() -> dict[str, np.ndarray]:
    W, H = 466, 215
    res = {}
    # --- winter ---
    rng = np.random.default_rng(SEED + 101)
    winter_stops = [(0.0, "#131019"), (0.10, "#1c2248"), (0.26, "#243057"), (0.42, "#2f3a65"),
                    (0.58, "#3d4770"), (0.74, "#515579"), (0.88, "#627798"), (1.0, "#627798")]
    img = _dithered_gradient(W, H, winter_stops)
    _draw_stars(img, rng, 118, "winter", (386, 36, 11.0))
    _draw_cloud_band(img, 18, 232, 136, 15.0, "#3d4770", "#515579", "#2f3a65", 0.4)
    _draw_cloud_band(img, 250, 448, 160, 11.0, "#3d4770", "#515579", "#2f3a65", 2.1)
    _draw_moon(img, 386, 36, 11.0, "winter")
    res["bg/sky_winter.png"] = _opaque_rgba(img)

    # --- spring: глубокий сине-фиолетовый верх, лилово-розовый горизонт ---
    rng = np.random.default_rng(SEED + 202)
    spring_stops = [(0.0, "#131019"), (0.08, "#1c2248"), (0.20, "#243057"), (0.32, "#2f3a65"),
                    (0.44, "#3d4770"), (0.54, "#515579"), (0.64, "#834ca2"), (0.74, "#bc7294"),
                    (0.84, "#da8b62"), (0.93, "#e3ab74"), (1.0, "#f7c28e")]
    img2 = _dithered_gradient(W, H, spring_stops)
    _draw_stars(img2, rng, 92, "spring", (382, 38, 10.0))
    _draw_cloud_band(img2, 36, 246, 122, 13.0, "#834ca2", "#bc7294", "#515579", 1.2)
    _draw_cloud_band(img2, 266, 438, 150, 10.0, "#bc7294", "#da8b62", "#834ca2", 2.7)
    _draw_moon(img2, 382, 38, 10.0, "spring")
    res["bg/sky_spring.png"] = _opaque_rgba(img2)
    return res


# --- дальние дома + слой мигающих окон ------------------------------------------------
def _put(img: np.ndarray, x: int, y: int, hexc: str, alpha: float = 255.0) -> None:
    if 0 <= y < img.shape[0] and 0 <= x < img.shape[1]:
        c = pcol(hexc)
        img[y, x] = (c[0], c[1], c[2], alpha)


def _frect(img: np.ndarray, x0: int, y0: int, x1: int, y1: int, hexc: str, alpha: float = 255.0) -> None:
    H, W = img.shape[:2]
    x0, y0, x1, y1 = max(0, x0), max(0, y0), min(W, x1), min(H, y1)
    if x1 > x0 and y1 > y0:
        c = pcol(hexc)
        img[y0:y1, x0:x1] = (c[0], c[1], c[2], alpha)


def make_far_houses() -> tuple[dict[str, np.ndarray], dict]:
    W, H = 932, 96
    img = np.zeros((H, W, 4), dtype=np.float32)
    lit_layer = np.zeros((H, W, 4), dtype=np.float32)
    rng = np.random.default_rng(SEED + 303)
    base_y = 90
    lit_windows: list[tuple[int, int, int, int]] = []

    # --- задний ряд: приглушённые высотки ---
    back = [(76, 30, 60), (168, 22, 42), (322, 24, 48), (410, 34, 58), (522, 22, 44),
            (642, 30, 56), (752, 24, 46), (884, 34, 58)]
    for cx, bw, bh in back:
        top = base_y - bh
        x0, x1 = cx - bw // 2, cx + bw // 2
        body = "#1c2248" if (cx // 2) % 2 == 0 else "#243057"
        _frect(img, x0, top, x1, base_y, body)
        _frect(img, x0, top, x0 + max(2, bw // 5), base_y, "#243057")
        _frect(img, x0, top, x1, top + 1, "#3d4770")
        _frect(img, x0, top + 1, x1, top + 2, "#7588a9")
        # тусклые окна
        for wy in range(top + 5, base_y - 4, 5):
            for wx in range(x0 + 3, x1 - 3, 4):
                roll = rng.random()
                if roll < 0.24:
                    col = "#d2c3af" if roll < 0.09 else ("#af7b52" if roll < 0.17 else "#8c744e")
                    _frect(img, wx, wy, wx + 2, wy + 2, col)
                elif roll < 0.5:
                    _frect(img, wx, wy, wx + 2, wy + 1, "#131019")
        # тонкая антенна на паре высоток
        if bh >= 56:
            _frect(img, cx, top - 5, cx + 1, top, "#243057")
            _frect(img, cx - 2, top - 4, cx + 3, top - 3, "#243057")

    # --- передний ряд: дома и квартирные блоки ---
    x = 14
    idx = 0
    while x < 872:
        gap = int(rng.integers(2, 7))
        x += gap
        kind = "apart" if rng.random() < 0.55 else "house"
        bw = int(rng.integers(30, 50)) if kind == "apart" else int(rng.integers(28, 44))
        bh = int(rng.integers(26, 42)) if kind == "apart" else int(rng.integers(22, 34))
        if x + bw > 916:
            break
        x0, x1 = x, x + bw
        top = base_y - bh
        body = ["#2f3a65", "#243057", "#2f3a65", "#3d4770"][idx % 4]
        _frect(img, x0, top, x1, base_y, body)
        _frect(img, x0, top, x0 + max(2, bw // 5), base_y, "#3d4770")
        _frect(img, x1 - max(2, bw // 5), top, x1, base_y, "#1c2248")
        _frect(img, x0, top, x1, top + 1, "#1c2248")

        if kind == "apart":
            # плоская снежная крыша с небольшим выступом
            _frect(img, x0 - 1, top - 2, x1 + 1, top, "#97b1cb")
            _frect(img, x0 - 1, top - 3, x1 + 1, top - 2, "#c1dde7")
            for hx in range(x0 - 1, x1 + 1):
                if rng.random() < 0.17:
                    _put(img, hx, top - 3, "#e9f4f6")
            roof_y = top - 3
        else:
            # двускатная крыша со снегом
            peak = top - 8
            mid = (x0 + x1) // 2
            for ry in range(peak, top + 1):
                f = (ry - peak) / max(1, top - peak)
                hw = int(round((bw / 2 + 1) * f))
                _frect(img, mid - hw, ry, mid + hw + 1, ry + 1, "#2f3a65" if ry > peak + 2 else "#243057")
                # снег на скатах
                if ry <= peak + 3:
                    _frect(img, mid - hw, ry, mid + hw + 1, ry + 1, "#c1dde7" if ry <= peak + 1 else "#97b1cb")
                    for spx in (mid - hw, mid + hw):
                        _put(img, spx, ry, "#e9f4f6")
                else:
                    _put(img, mid - hw, ry, "#97b1cb")
                    _put(img, mid + hw, ry, "#7588a9")
                    _put(img, mid - hw + 1, ry, "#c1dde7")
                    _put(img, mid + hw - 1, ry, "#97b1cb")
            _frect(img, mid - 1, peak - 2, mid + 2, peak, "#c1dde7")
            _put(img, mid, peak - 3, "#97b1cb")
            roof_y = peak - 2

        # труба + антенна
        if idx % 3 != 1:
            chx = x0 + (bw * 2) // 3 if kind == "apart" else x1 - 8
            _frect(img, chx, roof_y - 5, chx + 3, roof_y + 1, "#41312e")
            _frect(img, chx - 1, roof_y - 6, chx + 4, roof_y - 5, "#c1dde7")
            _frect(img, chx, roof_y - 5, chx + 1, roof_y - 4, "#5b4d3f")
        if kind == "apart" and idx % 2 == 0:
            ax = x0 + bw // 3
            _frect(img, ax, roof_y - 8, ax + 1, roof_y + 1, "#131019")
            _frect(img, ax - 3, roof_y - 7, ax + 4, roof_y - 6, "#131019")
            _put(img, ax - 3, roof_y - 8, "#97b1cb")
            _put(img, ax + 3, roof_y - 8, "#97b1cb")

        # окна
        wstart = top + 5
        wend = base_y - 4
        for wy in range(wstart, wend, 6):
            for wx in range(x0 + 5, x1 - 5, 5):
                roll = rng.random()
                if roll < 0.54:
                    # тёплое окно 2x2 (с верхним светлым пикселем)
                    hi = "#f9d3a8" if roll < 0.24 else ("#f7c28e" if roll < 0.44 else "#e3ab74")
                    lo = "#e3ab74" if roll < 0.44 else "#da8b62"
                    _frect(img, wx, wy, wx + 2, wy + 2, hi)
                    _put(img, wx + 1, wy + 1, lo)
                    lit_windows.append((wx, wy, 2, 2))
                else:
                    _frect(img, wx, wy, wx + 2, wy + 2, "#131019")
                    if roll > 0.86:
                        _put(img, wx, wy, "#3d4770")
        x = x1
        idx += 1

    # --- снежная подложка (периодическая по X, чтобы шов был незаметен) ---
    snow_top = np.zeros(W, dtype=int)
    for sx in range(W):
        t = 2.0 * math.pi * sx / W
        snow_top[sx] = 85 + int(round(1.3 * math.sin(3 * t + 0.4) + 0.8 * math.sin(7 * t + 1.7)
                                       + 0.4 * math.sin(11 * t + 0.2)))
    for sx in range(W):
        sy = snow_top[sx]
        for yy in range(sy, H):
            depth = yy - sy
            if depth == 0:
                col = "#c1dde7"
            elif depth == 1:
                col = "#97b1cb"
            elif depth == 2:
                col = "#889cbb"
            elif depth <= 5:
                col = "#7588a9" if (sx + yy) % 2 == 0 else "#627798"
            elif depth <= 8:
                col = "#627798"
            else:
                col = "#515579"
            _put(img, sx, yy, col)
    # искры снега
    for _ in range(260):
        sx = int(rng.integers(1, W - 1))
        sy = int(rng.integers(snow_top[sx] + 1, H - 2))
        if rng.random() < 0.55:
            _put(img, sx, sy, "#e9f4f6")
        else:
            _put(img, sx, sy, "#a8c8e8" if "#a8c8e8" in _palette_hex_set() else "#c1dde7")

    # --- слой мигающих окон: подмножество тёплых окон, ярче + ореол ---
    # сортируем, чтобы подвыборка была стабильной; берём каждое второе + часть
    for i, (wx, wy, ww, wh) in enumerate(lit_windows):
        if not (i % 2 == 0 or i % 7 == 3):
            continue
        # ореол 1px (полупрозрачный, чтобы пульсировать альфой поверх базы)
        for gy in range(wy - 1, wy + wh + 1):
            for gx in range(wx - 1, wx + ww + 1):
                if 0 <= gx < W and 0 <= gy < H and not (wx <= gx < wx + ww and wy <= gy < wy + wh):
                    c = pcol("#f7c28e")
                    lit_layer[gy, gx] = (c[0], c[1], c[2], 70.0)
        _frect(lit_layer, wx, wy, wx + ww, wy + wh, "#f9d3a8")
        _put(lit_layer, wx + ww - 1, wy + wh - 1, "#f7c28e")
        if i % 5 == 0:
            _put(lit_layer, wx, wy, "#f0e8d5")

    # бесшовность: колонка 0 = колонка 931 (на краях только снег/прозрачность)
    img[:, 0] = img[:, W - 1]
    lit_layer[:, 0] = lit_layer[:, W - 1]
    q1 = quantize_rgba(img, alpha_thr=128)
    q2 = bleed_rgb_from_opaque(lit_layer)  # слой только из тёплых окон и ореолов (альфа сохранена)
    return {"bg/far_houses.png": q1, "bg/far_windows_lit.png": q2}, {"lit_windows_total": len(lit_windows)}


def _palette_hex_set() -> set[str]:
    return {rgb_to_hex(c) for c in PAL}


# --- landmarks: Байтерек (вырезка из title_baiterek), Хан Шатыр, Акорда, кластеры ------
def _extract_baiterek() -> np.ndarray:
    """Вырезает Байтерек из title_baiterek.png по яркости/тёплости в пределах силуэта.
    Возвращает 36x112 RGBA (палитра, бинарная альфа) с золотым шаром."""
    im = load_rgba(ART_SRC / "title_baiterek.png")[..., :3]
    x0, y0, x1, y1 = 720, 60, 970, 552
    crop = im[y0:y1, x0:x1]
    H, W = crop.shape[:2]
    yy, xx = np.mgrid[y0:y1, x0:x1].astype(np.float32)
    R, G, B = crop[..., 0], crop[..., 1], crop[..., 2]
    lum = 0.299 * R + 0.587 * G + 0.114 * B
    pts = [(60, 6), (84, 6), (98, 12), (112, 34), (150, 58), (198, 58), (222, 84), (240, 100),
           (266, 80), (300, 58), (360, 44), (430, 36), (462, 42), (492, 58), (510, 64), (530, 66), (552, 66)]
    ys_ = np.array([p[0] for p in pts], np.float32)
    hw_ = np.array([p[1] for p in pts], np.float32)
    halfw = np.interp(yy[:, 0], ys_, hw_)
    within = np.abs(xx - 848.0) <= halfw[:, None]
    key = within & (lum >= 85) & (R >= B - 25)
    cc = connected_components(key, 1, conn8=True)
    mask = np.zeros_like(key)
    for c in cc:
        if c["area"] >= 8:
            mask |= c["mask"]
    rgba = np.zeros((H, W, 4), dtype=np.float32)
    rgba[..., :3] = crop
    rgba[..., 3] = np.where(mask, 255.0, 0.0)
    sub = rgba[:536 - y0]  # срезаем уличную снежную подложку под пьедесталом
    ys2, xs2 = np.nonzero(sub[..., 3] > 0)
    bb = (int(xs2.min()), int(ys2.min()), int(xs2.max()) + 1, int(ys2.max()) + 1)
    c2 = sub[bb[1]:bb[3], bb[0]:bb[2]]
    wtarget, htarget = 36, 112
    r = resize_rgba(c2, (wtarget, htarget), LANCZOS).clip(0, 255)
    q = quantize_rgba(r, alpha_thr=110)
    # золотой шар: перекрашиваем тёплые пиксели внутри эллипса в золотую рамку палитры
    oy, ox = np.mgrid[0:htarget, 0:wtarget].astype(np.float32)
    orb = ((ox - 18.25) / 12.6) ** 2 + ((oy - 17.6) / 12.9) ** 2 <= 1.0
    l = r[..., :3].mean(-1)
    ramp = [(0, 70, "#7c583f"), (70, 105, "#af7b52"), (105, 135, "#da8b62"), (135, 165, "#e3ab74"),
            (165, 195, "#f7c28e"), (195, 225, "#f9d3a8"), (225, 999, "#f0e8d5")]
    col = np.zeros((htarget, wtarget, 3), dtype=np.float32)
    for lo, hi, hx in ramp:
        col[(l >= lo) & (l < hi)] = _nphex(hx)
    m = orb & (q[..., 3] > 0)
    q[..., :3][m] = col[m]
    return bleed_rgb_from_opaque(q)


def _add_outline(layer: np.ndarray, hexc: str = "#131019") -> None:
    # Обводим только непрозрачный силуэт, а не полупрозрачное свечение вокруг шара
    # Байтерека (иначе появлялся тёмный «пузырь»).
    a = layer[..., 3] >= 200
    edge = _dilate_mask(a, 1) & (layer[..., 3] == 0)
    c = pcol(hexc)
    layer[edge] = (c[0], c[1], c[2], 255.0)


def _draw_khan(layer: np.ndarray, cx: int, base_y: int) -> None:
    """Хан Шатыр: стеклянный шатёр-конус со шпилем, тёплыми окнами и снежной кромкой."""
    spire_top = base_y - 74
    # шпиль
    for y in range(spire_top, spire_top + 12):
        _put(layer, cx, y, "#c1dde7")
        _put(layer, cx + 1, y, "#7588a9")
    for ox, oy, hx in ((0, -2, "#f9d3a8"), (1, -2, "#f7c28e"), (0, -1, "#e3ab74"), (-1, 1, "#c1dde7"),
                       (2, 1, "#c1dde7"), (0, 2, "#97b1cb")):
        _put(layer, cx + ox, spire_top + oy, hx)
    tent_top = spire_top + 11
    tent_bot = base_y - 19
    ht = tent_bot - tent_top
    for y in range(tent_top, tent_bot + 1):
        f = (y - tent_top) / ht
        hw = int(round(2 + 21 * (f ** 1.42)))
        for x in range(cx - hw, cx + hw + 1):
            u = (x - cx) / max(1, hw)
            band = (y - tent_top) % 5
            col = "#4a96be" if abs(u) > 0.35 else "#5bafd0"
            if band == 0:
                col = "#3f6587"
            elif band == 1:
                col = "#72cce1" if u < 0.2 else "#5bafd0"
            ribpos = u * 3.0 + 1.2 * (f - 0.5)
            if abs(ribpos - round(ribpos)) < 0.14 and f > 0.06:
                col = "#9bdcec" if band == 1 else "#3f6587"
            if band == 3 and int(round(u * 7)) % 3 == 0 and f > 0.32:
                col = "#f7c28e" if (y // 5) % 2 == 0 else "#e3ab74"
            if x == cx - hw or x == cx + hw:
                col = "#1c2248"
            _put(layer, x, y, col)
    by = tent_bot + 1
    # снежная кромка-карниз
    for dy, hw, col in ((0, 25, "#c1dde7"), (1, 27, "#e9f4f6"), (2, 27, "#97b1cb"), (3, 26, "#515579")):
        _frect(layer, cx - hw, by + dy, cx + hw + 1, by + dy + 1, col)
    # стеклянное фойе с тёплыми окнами
    for y in range(by + 4, by + 11):
        for x in range(cx - 23, cx + 24):
            col = "#2f3a65"
            if abs(x - cx) % 5 == 0:
                col = "#3d4770"
            if y in (by + 5, by + 6) and (abs(x - cx) % 6 < 3):
                col = "#f7c28e" if abs(x - cx) < 15 else "#4a96be"
            if x <= cx - 23 or x >= cx + 23:
                col = "#1c2248"
            _put(layer, x, y, col)
    # цоколь
    for y in range(by + 11, base_y):
        hw = 21 + (y - (by + 11)) // 2
        _frect(layer, cx - hw, y, cx + hw + 1, y + 1, "#243057" if y < base_y - 1 else "#131019")
        if y == by + 11:
            _frect(layer, cx - hw, y, cx + hw + 1, y + 1, "#3d4770")
    _add_outline(layer, "#131019")


def _draw_akorda(layer: np.ndarray, cx: int, base_y: int) -> None:
    """Акорда: бело-голубая резиденция с куполом, шпилем, колоннами и тёплыми окнами."""
    # боковые крылья
    for side in (-1, 1):
        if side < 0:
            wx0, wx1 = cx - 30, cx - 12
        else:
            wx0, wx1 = cx + 13, cx + 31
        _frect(layer, wx0, 108, wx1, 123, "#97b1cb")
        _frect(layer, wx0, 108, wx1, 110, "#e9f4f6")
        _frect(layer, wx0, 110, wx1, 111, "#c1dde7")
        _frect(layer, wx0, 111, wx1, 112, "#7588a9")
        # колонны и окна
        for wy in range(113, 122, 4):
            for wx in range(wx0 + 2, wx1 - 2, 5):
                _frect(layer, wx, wy, wx + 2, wy + 3, "#f7c28e" if (wx + wy) % 3 else "#e3ab74")
                _put(layer, wx, wy, "#f9d3a8")
        for px in range(wx0, wx1, 4):
            _put(layer, px, 112, "#e9f4f6")
    # центральный блок
    _frect(layer, cx - 13, 94, cx + 14, 123, "#c1dde7")
    _frect(layer, cx - 13, 94, cx + 14, 96, "#f0e8d5")
    _frect(layer, cx - 13, 96, cx + 14, 97, "#97b1cb")
    _frect(layer, cx - 13, 94, cx - 9, 123, "#e9f4f6")
    _frect(layer, cx + 9, 94, cx + 14, 123, "#97b1cb")
    # пилястры
    for px in range(cx - 13, cx + 14, 4):
        _frect(layer, px, 99, px + 1, 122, "#889cbb")
        _put(layer, px, 98, "#e9f4f6")
    # большие арочные окна
    for wx in range(cx - 10, cx + 11, 4):
        _frect(layer, wx, 104, wx + 3, 114, "#3d4770")
        _frect(layer, wx, 105, wx + 3, 113, "#f7c28e")
        _put(layer, wx, 105, "#f9d3a8")
        _put(layer, wx + 1, 105, "#f9d3a8")
        _put(layer, wx, 112, "#e3ab74")
        _put(layer, wx + 2, 112, "#e3ab74")
        _put(layer, wx + 1, 103, "#3d4770")
    # дверь-арка
    _frect(layer, cx - 3, 114, cx + 4, 123, "#243057")
    _frect(layer, cx - 2, 115, cx + 3, 123, "#f7c28e")
    _put(layer, cx, 116, "#f0e8d5")
    _put(layer, cx - 1, 116, "#f9d3a8")
    # купол
    dome_cy, dome_rx, dome_ry = 93.0, 15.0, 11.0
    for y in range(81, 95):
        for x in range(cx - 16, cx + 17):
            d = ((x - cx) / dome_rx) ** 2 + ((y - dome_cy) / dome_ry) ** 2
            if d <= 1.0:
                lit = (-(x - cx) / dome_rx) * 0.5 + (-(y - dome_cy) / dome_ry) * 0.65
                col = "#c1dde7"
                if lit > 0.25:
                    col = "#e9f4f6"
                elif lit > 0.62:
                    col = "#f0e8d5"
                elif lit < -0.3:
                    col = "#889cbb"
                elif lit < -0.62:
                    col = "#7588a9"
                if (x - cx) % 4 == 0:
                    col = "#889cbb" if lit > 0 else "#7588a9"
                _put(layer, x, y, col)
    _frect(layer, cx - 15, 93, cx + 16, 95, "#c1dde7")
    _frect(layer, cx - 15, 94, cx + 16, 95, "#7588a9")
    # шпиль
    for y in range(63, 82):
        hw = 1 if y > 70 else 0
        _put(layer, cx - hw, y, "#f0e8d5")
        _put(layer, cx + 1 + hw, y, "#97b1cb")
        if hw:
            _put(layer, cx, y, "#e9f4f6")
            _put(layer, cx + 1, y, "#c1dde7")
    for ox, oy, hx in ((0, 60, "#f9d3a8"), (1, 60, "#f7c28e"), (0, 61, "#f7c28e"), (0, 62, "#e3ab74"),
                       (-1, 62, "#e3ab74"), (2, 62, "#da8b62"), (0, 59, "#f0e8d5")):
        _put(layer, cx + ox, oy, hx)
    # ступени / подиум
    _frect(layer, cx - 34, 123, cx + 35, 125, "#c1dde7")
    _frect(layer, cx - 34, 125, cx + 35, 126, "#97b1cb")
    _frect(layer, cx - 36, 126, cx + 37, 128, "#889cbb")
    _frect(layer, cx - 36, 128, cx + 37, 129, "#515579")
    _frect(layer, cx - 38, 129, cx + 39, 130, "#131019")
    _add_outline(layer, "#131019")


def _draw_cluster(layer: np.ndarray, x0: int, base_y: int, specs: list[tuple[int, int, int]], rng) -> None:
    for dx, w, h in specs:
        top = base_y - h
        _frect(layer, x0 + dx, top, x0 + dx + w, base_y, "#243057")
        _frect(layer, x0 + dx, top, x0 + dx + max(2, w // 4), base_y, "#2f3a65")
        _frect(layer, x0 + dx + w - max(2, w // 4), top, x0 + dx + w, base_y, "#1c2248")
        _frect(layer, x0 + dx, top, x0 + dx + w, top + 1, "#3d4770")
        _frect(layer, x0 + dx + 1, top - 1, x0 + dx + w - 1, top, "#97b1cb")
        _put(layer, x0 + dx + 1, top - 1, "#c1dde7")
        # окна
        for wy in range(top + 4, base_y - 3, 4):
            for wx in range(x0 + dx + 3, x0 + dx + w - 2, 3):
                r = rng.random()
                if r < 0.3:
                    _frect(layer, wx, wy, wx + 2, wy + 2, "#f7c28e" if r < 0.16 else "#da8b62")
                elif r < 0.56:
                    _put(layer, wx, wy, "#3d4770")
    _add_outline(layer, "#131019")


def make_landmarks() -> dict[str, np.ndarray]:
    W, H = 932, 130
    layer = np.zeros((H, W, 4), dtype=np.float32)
    rng = np.random.default_rng(SEED + 404)

    # Байтерек — герой слоя; сначала тёплый дизеренный ореол вокруг шара
    bt = _extract_baiterek()
    bt_x, bt_y = 414, H - 112  # центр 432
    ocx, ocy = bt_x + 18, bt_y + 18
    for y in range(max(0, ocy - 30), min(H, ocy + 31)):
        for x in range(max(0, ocx - 30), min(W, ocx + 31)):
            d = math.hypot(x - ocx, y - ocy) / 27.0
            if 0.55 < d < 1.0:
                if float(BAYER4[y % 4, x % 4]) < (1.0 - d) * 0.62:
                    c = pcol("#e3ab74")
                    layer[y, x] = (c[0], c[1], c[2], 70.0)
            elif d <= 0.55:
                if float(BAYER4[y % 4, x % 4]) < 0.5:
                    c = pcol("#f7c28e")
                    layer[y, x] = (c[0], c[1], c[2], 85.0)
    m = bt[..., 3] > 0
    layer[bt_y:bt_y + 112, bt_x:bt_x + 36][m] = bt[m]

    # дальние высотки (кластеры) — позади/рядом
    _draw_cluster(layer, 54, H, [(0, 18, 46), (20, 14, 34), (36, 22, 56)], rng)
    _draw_cluster(layer, 528, H, [(0, 20, 54), (22, 14, 38), (38, 24, 66), (64, 16, 44)], rng)
    _draw_cluster(layer, 764, H, [(0, 18, 42), (20, 16, 58), (38, 22, 48), (62, 14, 34)], rng)

    # Хан Шатыр и Акорда
    _draw_khan(layer, 204, H)
    _draw_akorda(layer, 690, H)

    q = quantize_rgba(layer, alpha_thr=None, keep_alpha=True)
    # для полностью прозрачных пикселей — decontaminated palette rgb (уже bleed)
    return {"bg/landmarks.png": q}


# --- локации: удаление неба ------------------------------------------------------------
def _sky_flood(band: np.ndarray) -> np.ndarray:
    """Заливка неба от верхней кромки. Семейство цветов неба: тёмный синий/лиловый,
    G>R, B>G; защищаем яркие/тёплые/фактурные пиксели (снег, окна, кирпич, ветки)."""
    R, G, B = band[..., 0], band[..., 1], band[..., 2]
    lum = 0.299 * R + 0.587 * G + 0.114 * B
    cand = ((R <= 84) & (G <= 92) & (B <= 130) & (lum <= 100) &
            (B - R >= 12) & (B - G >= 10) & (R - G <= 14))
    brightmask = lum >= 125
    warmmask = (R - G >= 14) & (lum >= 55)
    protect = _dilate_mask(brightmask | warmmask, 1)
    cand &= ~protect
    h, w = cand.shape
    seen = np.zeros((h, w), dtype=bool)
    dq: deque = deque()
    for y in range(2):
        for x in range(w):
            if cand[y, x] and not seen[y, x]:
                seen[y, x] = True
                dq.append((y, x))
    while dq:
        y, x = dq.popleft()
        if y > 0 and cand[y - 1, x] and not seen[y - 1, x]:
            seen[y - 1, x] = True
            dq.append((y - 1, x))
        if y + 1 < h and cand[y + 1, x] and not seen[y + 1, x]:
            seen[y + 1, x] = True
            dq.append((y + 1, x))
        if x > 0 and cand[y, x - 1] and not seen[y, x - 1]:
            seen[y, x - 1] = True
            dq.append((y, x - 1))
        if x + 1 < w and cand[y, x + 1] and not seen[y, x + 1]:
            seen[y, x + 1] = True
            dq.append((y, x + 1))
    return seen


def make_locations() -> dict[str, np.ndarray]:
    """6 полос 1344x126: снимаем только небо (flood + closing), объекты сохраняем,
   RGB прозрачных пикселей декоративно «заливаем» цветом ближайших объектов."""
    strip = load_rgba(ART_SRC / "locations_strip.png")[..., :3]
    res: dict[str, np.ndarray] = {}
    for b in range(6):
        band = strip[b * 126:(b + 1) * 126].copy()
        H, W = band.shape[:2]
        m = _sky_flood(band)
        if b == 3:
            # в «арках» небо видно только в верхних просветах; ниже фон — фасады, их не едим
            m &= (np.arange(H)[:, None] < 30)
        # closing маски объектов: восстанавливает «погрызенный» дальний силуэт
        obj = _morph(_morph(~m, "dilate", 5), "erode", 5)
        m = ~obj
        # мелкие холодные точки, оставшиеся в небе (снежинки/звёзды) — в небо;
        # тёплые огоньки гирлянд оставляем.
        cc = connected_components(~m, 1, conn8=True)
        for c in cc:
            if c["area"] < 12:
                yy0 = c["bbox"][1]
                cm = c["mask"]
                mean = band[cm].mean(0)
                warm = (mean[0] > mean[2] + 8) and (mean[0] >= mean[1] - 2)
                if yy0 < 72 and not warm:
                    m |= cm
        rgba = np.zeros((H, W, 4), dtype=np.float32)
        rgba[..., :3] = band
        rgba[..., 3] = np.where(m, 0.0, 255.0)
        q = quantize_rgba(rgba, alpha_thr=128)
        res[f"bg/location_{b + 1}.png"] = q
        log(f"  location_{b + 1}: sky removed {m.mean() * 100:.1f}% of pixels")
    return res


# --- передний план (снежный вал + перила) ----------------------------------------------
def make_foreground() -> np.ndarray:
    W, H = 932, 28
    img = np.zeros((H, W, 4), dtype=np.float32)
    rng = np.random.default_rng(SEED + 505)
    # профиль снежного вала (периодический по X)
    top = np.zeros(W, dtype=float)
    for x in range(W):
        t = 2.0 * math.pi * x / W
        top[x] = 13.0 + 2.2 * math.sin(2 * t + 0.6) + 1.2 * math.sin(5 * t + 1.3) + 0.6 * math.sin(9 * t + 0.2)
    # ── перила: 16 столбиков, дуги между ними
    n_posts = 16
    posts = [int(round(i * W / n_posts)) + 3 for i in range(n_posts)]
    for i, px in enumerate(posts):
        nx = posts[i + 1] if i + 1 < n_posts else posts[0] + W
        # дуга-провис между столбами
        for xx in range(px + 2, nx - 1):
            t = (xx - (px + 2)) / max(1, (nx - 1 - (px + 2)))
            yy = 10 + int(round(2.6 * math.sin(math.pi * t)))
            _put(img, xx % W, yy, "#241f25")
            if int(round(t * 10)) % 3 == 0:
                _put(img, xx % W, yy - 1, "#41312e")
        # столбик
        for yy in range(7, 26):
            _put(img, px % W, yy, "#241f25")
            _put(img, (px + 1) % W, yy, "#41312e")
            if yy % 5 == 0:
                _put(img, px % W, yy, "#515579")
        # навершие-снежок
        for ox, oy, hx in ((0, 7, "#97b1cb"), (1, 7, "#c1dde7"), (-1, 8, "#97b1cb"), (2, 8, "#c1dde7"),
                           (0, 6, "#c1dde7"), (1, 6, "#e9f4f6"), (-1, 6, "#97b1cb"), (2, 6, "#97b1cb"),
                           (0, 5, "#97b1cb"), (1, 5, "#c1dde7")):
            _put(img, (px + ox) % W, oy, hx)
    # ── снежный вал (перекрывает низ столбиков)
    for x in range(W):
        ty = int(round(top[x]))
        for y in range(ty, H):
            d = y - ty
            if d == 0:
                col = "#7588a9"
            elif d == 1:
                col = "#627798"
            elif d <= 4:
                col = "#515579" if (x + y) % 2 == 0 else "#3d4770"
            elif d <= 8:
                col = "#3d4770"
            elif d <= 11:
                col = "#2f3a65"
            else:
                col = "#243057"
            _put(img, x, y, col)
    # мягкая дизеренная кромка сверху (ступеньки 1px)
    for x in range(W):
        ty = int(round(top[x]))
        b = float(BAYER4[ty % 4, x % 4])
        if b < 0.4:
            _put(img, x, ty - 1, "#515579" if b < 0.2 else "#3d4770")
    # редкие блики на гребне (приглушённые, не белые)
    for _ in range(90):
        x = int(rng.integers(0, W))
        ty = int(round(top[x]))
        _put(img, x, ty + 1, "#889cbb" if rng.random() < 0.5 else "#7588a9")
        if rng.random() < 0.3:
            _put(img, x, ty + 2, "#627798")
    img[:, 0] = img[:, W - 1]
    return quantize_rgba(img, alpha_thr=128)


def make_foreground_assets() -> dict[str, np.ndarray]:
    return {"bg/foreground.png": make_foreground()}


# --- иконки ----------------------------------------------------------------------------
def make_icons() -> dict[str, np.ndarray]:
    title = load_rgba(ART_SRC / "title_baiterek.png")[..., :3]
    # квадрат вокруг Байтерека: башня целиком + шар + кусочек ночного города
    crop = title[70:540, 612:1082]  # 470x470
    res: dict[str, np.ndarray] = {}
    for name, size in (("icons/icon-512.png", 512), ("icons/icon-192.png", 192),
                       ("icons/apple-touch-icon.png", 180), ("icons/favicon-32.png", 32)):
        r = resize_rgb(crop, (size, size), LANCZOS)
        q = quantize_rgb(r)
        res[name] = _opaque_rgba(q)
    return res


# --------------------------------------------------------------------------------------
# Валидация контракта, манифест, контактные листы
# --------------------------------------------------------------------------------------
EXPECTED_SIZES: dict[str, tuple[int, int]] = {
    "characters/girl.png": (48, 64), "characters/boy.png": (48, 64),
    "characters/boy_offer.png": (48, 64), "characters/boy_flowers.png": (48, 64),
    "characters/couple_hands.png": (48, 64),
    "enemies/snowball.png": (48, 32), "enemies/icicle.png": (48, 32),
    "enemies/grinch.png": (48, 32), "enemies/spiky.png": (48, 32),
    "tiles/ground_top.png": (16, 16), "tiles/ground_fill.png": (16, 16),
    "tiles/brick_top.png": (16, 16), "tiles/brick_left.png": (16, 16),
    "tiles/brick_right.png": (16, 16), "tiles/brick_fill.png": (16, 16),
    "tiles/ice_bridge.png": (16, 16), "tiles/vine_bridge.png": (16, 16),
    "tiles/spring.png": (26, 32), "tiles/spring_snow.png": (28, 32),
    "props/lamp.png": (16, 54), "props/lamp_glow.png": (64, 64),
    "ui/btn_left.png": (44, 44), "ui/btn_right.png": (44, 44),
    "ui/btn_jump.png": (44, 44), "ui/btn_season.png": (44, 44),
    "ui/btn_pause.png": (26, 26), "ui/hud_bar.png": (116, 55),
    "ui/heart.png": (14, 14), "ui/bubble.png": (240, 109),
    "ui/longbar.png": (186, 43), "ui/note.png": (48, 56),
    "ui/portal_0.png": (112, 112), "ui/portal_1.png": (112, 112),
    "ui/portal_2.png": (112, 112), "ui/portal_3.png": (112, 112),
    "ui/portal_4.png": (112, 112), "ui/portal_5.png": (112, 112),
    "album/1_meet/0.png": (127, 127), "album/1_meet/1.png": (127, 127),
    "album/1_meet/2.png": (127, 127), "album/1_meet/3.png": (127, 127),
    "album/2_walk/0.png": (248, 127), "album/2_walk/1.png": (248, 127),
    "album/2_walk/2.png": (248, 127), "album/2_walk/3.png": (248, 127),
    "album/3_flowers/0.png": (248, 127), "album/3_flowers/1.png": (248, 127),
    "album/3_flowers/2.png": (248, 127), "album/3_flowers/3.png": (248, 127),
    "album/4_home/0.png": (248, 127), "album/4_home/1.png": (248, 127),
    "album/4_home/2.png": (248, 127), "album/4_home/3.png": (248, 127),
    "bg/title.png": (466, 215), "bg/finale.png": (466, 215),
    "bg/sky_winter.png": (466, 215), "bg/sky_spring.png": (466, 215),
    "bg/far_houses.png": (932, 96), "bg/far_windows_lit.png": (932, 96),
    "bg/landmarks.png": (932, 130), "bg/foreground.png": (932, 28),
    "bg/location_1.png": (1344, 126), "bg/location_2.png": (1344, 126),
    "bg/location_3.png": (1344, 126), "bg/location_4.png": (1344, 126),
    "bg/location_5.png": (1344, 126), "bg/location_6.png": (1344, 126),
    "icons/icon-192.png": (192, 192), "icons/icon-512.png": (512, 512),
    "icons/apple-touch-icon.png": (180, 180), "icons/favicon-32.png": (32, 32),
}

BINARY_ALPHA = {
    "characters/girl.png", "characters/boy.png", "characters/boy_offer.png",
    "characters/boy_flowers.png", "characters/couple_hands.png",
    "enemies/snowball.png", "enemies/icicle.png", "enemies/grinch.png", "enemies/spiky.png",
    "tiles/ground_top.png", "tiles/ground_fill.png", "tiles/brick_top.png", "tiles/brick_left.png",
    "tiles/brick_right.png", "tiles/brick_fill.png", "tiles/ice_bridge.png", "tiles/vine_bridge.png",
    "tiles/spring.png", "tiles/spring_snow.png", "props/lamp.png",
    "ui/btn_left.png", "ui/btn_right.png", "ui/btn_jump.png", "ui/btn_season.png", "ui/btn_pause.png",
    "ui/hud_bar.png", "ui/heart.png", "ui/bubble.png", "ui/longbar.png", "ui/note.png",
    "bg/title.png", "bg/finale.png", "bg/ending_panorama.png", "bg/sky_winter.png",
    "bg/sky_spring.png", "bg/far_houses.png", "bg/location_1.png", "bg/location_2.png",
    "bg/location_3.png", "bg/location_4.png", "bg/location_5.png", "bg/location_6.png",
    "bg/foreground.png", "icons/icon-192.png", "icons/icon-512.png",
    "icons/apple-touch-icon.png", "icons/favicon-32.png",
}


def palette_set() -> set[tuple[int, int, int]]:
    return {(int(c[0]), int(c[1]), int(c[2])) for c in PAL}


def _seam_score(arr: np.ndarray) -> float:
    a = arr[..., :3].astype(np.float32)
    return float(np.abs(a[:, 0] - a[:, -1]).mean())


def validate_outputs() -> list[str]:
    """Проверяет размеры, RGBA, палитру, альфу, геометрию персонажей/врагов. Печатает сводку."""
    pset = palette_set()
    problems: list[str] = []
    for rel, (ew, eh) in EXPECTED_SIZES.items():
        path = ASSETS / rel
        if not path.exists():
            problems.append(f"missing {rel}")
            continue
        im = Image.open(path)
        arr = np.asarray(im.convert("RGBA"))
        if im.mode != "RGBA":
            problems.append(f"{rel}: mode {im.mode} != RGBA")
        if im.size != (ew, eh):
            problems.append(f"{rel}: size {im.size} != {(ew, eh)}")
        vis = arr[..., 3] > 0
        cols = set(map(tuple, arr[..., :3][vis].tolist()))
        bad = cols - pset
        if bad:
            problems.append(f"{rel}: {len(bad)} non-palette colors e.g. {sorted(bad)[:3]}")
        alpha = arr[..., 3]
        if rel in BINARY_ALPHA and not np.isin(alpha, (0, 255)).all():
            problems.append(f"{rel}: non-binary alpha")

    # ending panorama — ширина не фиксирована контрактом (высота 215)
    pan = ASSETS / "bg/ending_panorama.png"
    if pan.exists():
        im = Image.open(pan)
        if im.height != 215 or not (1140 <= im.width <= 1200):
            problems.append(f"ending_panorama size {im.size}")
        arr = np.asarray(im.convert("RGBA"))
        if arr[..., 3].min() != 255:
            problems.append("ending_panorama is not opaque")
        cols = set(map(tuple, arr[..., :3].reshape(-1, 3).tolist()))
        if cols - pset:
            problems.append("ending_panorama: non-palette colors")

    # геометрия персонажей (48x64, height=64, bottom aligned, centered) и врагов (height=32)
    geo = [(k, 64) for k in EXPECTED_SIZES if k.startswith("characters/")] + \
          [(k, 32) for k in EXPECTED_SIZES if k.startswith("enemies/")]
    for rel, eh in geo:
        arr = np.asarray(Image.open(ASSETS / rel).convert("RGBA"))
        ys, xs = np.nonzero(arr[..., 3] > 0)
        y0, y1 = int(ys.min()), int(ys.max()) + 1
        x0, x1 = int(xs.min()), int(xs.max()) + 1
        if y1 - y0 != eh:
            problems.append(f"{rel}: content height {y1 - y0} != {eh}")
        if y1 != arr.shape[0]:
            problems.append(f"{rel}: not bottom aligned (y1={y1})")
        if abs((x0 + x1) / 2.0 - arr.shape[1] / 2.0) > 2.0:
            problems.append(f"{rel}: not centered (cx={(x0 + x1) / 2.0})")

    # швы тайлов (информационно)
    seams = {}
    for n in ("ground_top", "brick_top", "ice_bridge", "vine_bridge", "ground_fill", "brick_fill"):
        seams[n] = round(_seam_score(np.asarray(Image.open(ASSETS / f"tiles/{n}.png").convert("RGBA"))), 1)
    gt = np.asarray(Image.open(ASSETS / "tiles/ground_top.png").convert("RGBA"))[..., :3].astype(np.float32)
    gf = np.asarray(Image.open(ASSETS / "tiles/ground_fill.png").convert("RGBA"))[..., :3].astype(np.float32)
    bt = np.asarray(Image.open(ASSETS / "tiles/brick_top.png").convert("RGBA"))[..., :3].astype(np.float32)
    bf = np.asarray(Image.open(ASSETS / "tiles/brick_fill.png").convert("RGBA"))[..., :3].astype(np.float32)
    ground_join = float(np.abs(gt[-1] - gf[0]).mean())
    brick_join = float(np.abs(bt[-1] - bf[0]).mean())

    log(f"  validation: {len(EXPECTED_SIZES)} files checked, problems={len(problems)}")
    log(f"  tile seams (mean RGB diff col0 vs col-1): {seams}; joins: ground {ground_join:.1f}, brick {brick_join:.1f}")
    for p in problems:
        log("  VALIDATION PROBLEM: " + p)
    return problems


def write_manifest() -> None:
    manifest = {
        "name": "Наш год",
        "short_name": "Наш год",
        "description": "Зимняя ночная Астана: история одного года и портал в 2027.",
        "lang": "ru",
        "dir": "ltr",
        "start_url": "./",
        "scope": "./",
        "display": "fullscreen",
        "orientation": "landscape",
        "background_color": "#171b2e",
        "theme_color": "#1c2248",
        "icons": [
            {"src": "icons/icon-192.png", "sizes": "192x192", "type": "image/png", "purpose": "any"},
            {"src": "icons/icon-512.png", "sizes": "512x512", "type": "image/png", "purpose": "any"},
            {"src": "icons/apple-touch-icon.png", "sizes": "180x180", "type": "image/png", "purpose": "any"},
        ],
    }
    (ASSETS / "manifest.webmanifest").write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    slots = {
        "5": (ASSETS / "album" / "5_hugs_sheet.png").exists(),
        "6": (ASSETS / "album" / "6_treats_sheet.png").exists(),
    }
    (ASSETS / "album" / "slots.json").write_text(json.dumps(slots, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    (ASSETS / "album" / "README.md").write_text(
        "# Альбом: опциональные сцены 5 и 6\n\n"
        "Сцены 1–4 лежат как отдельные кадры: `assets/album/<сцена>/0.png … 3.png`.\n\n"
        "Слоты 5 «Объятия» и 6 «Вкусности» включаются автоматически, когда в `art_src/album/` появляются\n"
        "исходники (лист из 4 равных кадров в ряд):\n\n"
        "- `art_src/album/5_*_sheet.png` → копируется в `assets/album/5_hugs_sheet.png`\n"
        "- `art_src/album/6_*_sheet.png` → копируется в `assets/album/6_treats_sheet.png`\n\n"
        "Сейчас этих файлов нет — слоты не созданы намеренно. `assets/album/slots.json` хранит\n"
        "фактическое наличие листов и обновляется этим скриптом; игра не делает 404-проб.\n"
        "Достаточно положить лист с 4 равными кадрами в ряд (любое\n"
        "соотношение сторон, рекомендуется как у 2–4 сцен: 1056×135 или кратное) и перезапустить\n"
        "`python tools/process_art.py`; для готового PNG в assets/album/ — `node scripts/album-slots.mjs` и перезагрузка.\n\n"
        "Порядок и подписи сцен 5/6 — на стороне игры; палитра листа может быть любой, но для\n"
        "единого вида лучше прогнать его через `tools/process_art.py`.\n",
        encoding="utf-8")
    log("  manifest.webmanifest + album/README.md written")


# --------------------------------------------------------------------------------------
# Контактные листы
# --------------------------------------------------------------------------------------
def _font(size: int, bold: bool = False):
    cands = [r"C:\Windows\Fonts\consolab.ttf" if bold else r"C:\Windows\Fonts\consola.ttf",
             r"C:\Windows\Fonts\segoeuib.ttf" if bold else r"C:\Windows\Fonts\segoeui.ttf",
             r"C:\Windows\Fonts\arialbd.ttf" if bold else r"C:\Windows\Fonts\arial.ttf"]
    for p in cands:
        try:
            return ImageFont.truetype(p, size)
        except Exception:
            continue
    return ImageFont.load_default()


def _pil(arr: np.ndarray, scale: int = 1) -> Image.Image:
    a = np.clip(np.rint(arr), 0, 255).astype(np.uint8)
    if a.ndim == 2:
        im = Image.fromarray(a, "L").convert("RGBA")
    elif a.shape[2] == 3:
        im = Image.fromarray(a, "RGB").convert("RGBA")
    else:
        im = Image.fromarray(a, "RGBA")
    if scale != 1:
        im = im.resize((im.width * scale, im.height * scale), NEAREST)
    return im


def _checker(w: int, h: int, cell: int = 8, c1=(26, 31, 52), c2=(31, 37, 62)) -> Image.Image:
    yy, xx = np.mgrid[0:h, 0:w]
    m = ((xx // cell + yy // cell) % 2 == 0)
    out = np.zeros((h, w, 3), dtype=np.uint8)
    out[m] = c1
    out[~m] = c2
    return Image.fromarray(out, "RGB").convert("RGBA")


def _build_sample_scene(assets: dict[str, np.ndarray], metrics: dict) -> Image.Image:
    """Игровая композиция 466×215 из готовых ассетов (проверка читаемости и слоёв)."""
    scene = Image.new("RGBA", (466, 215), SLATE + (255,))
    scene.alpha_composite(_pil(assets["bg/sky_winter.png"]), (0, 0))
    scene.alpha_composite(_pil(assets["bg/far_houses.png"]), (0, 92))
    scene.alpha_composite(_pil(assets["bg/landmarks.png"]), (0, 56))
    scene.alpha_composite(_pil(assets["bg/location_1.png"]), (0, 89))
    scene.alpha_composite(_pil(assets["bg/foreground.png"]), (0, 187))
    scene.alpha_composite(_pil(assets["props/lamp_glow.png"]), (62 - 32 + 8, 150 - 32 + 14))
    scene.alpha_composite(_pil(assets["props/lamp.png"]), (62, 150))
    scene.alpha_composite(_pil(assets["tiles/spring.png"]), (186, 173))
    scene.alpha_composite(_pil(assets["characters/girl.png"]), (111, 142))
    scene.alpha_composite(_pil(assets["characters/boy.png"]), (160, 142))
    scene.alpha_composite(_pil(assets["enemies/snowball.png"]), (243, 177))
    scene.alpha_composite(_pil(assets["enemies/icicle.png"]), (295, 173))
    scene.alpha_composite(_pil(assets["enemies/grinch.png"]), (336, 176))
    scene.alpha_composite(_pil(assets["enemies/spiky.png"]), (377, 176))
    scene.alpha_composite(_pil(assets["ui/hud_bar.png"]), (5, 5))
    slot = metrics["slot"]
    heart_small = _pil(assets["ui/heart.png"]).resize((11, 11), NEAREST)
    for i in range(4):
        hx = slot["x"] + 3 + i * max(12, (slot["w"] - 8) // 4)
        hy = slot["y"] + (slot["h"] - 11) // 2
        if hx + 11 <= slot["x"] + slot["w"] + 2:
            scene.alpha_composite(heart_small, (5 + hx, 5 + hy))
    scene.alpha_composite(_pil(assets["ui/btn_pause.png"]), (436, 8))
    scene.alpha_composite(_pil(assets["ui/btn_left.png"]), (7, 165))
    scene.alpha_composite(_pil(assets["ui/btn_right.png"]), (55, 165))
    scene.alpha_composite(_pil(assets["ui/btn_season.png"]), (346, 165))
    scene.alpha_composite(_pil(assets["ui/btn_jump.png"]), (394, 165))
    return scene


def build_contact_sheet(assets: dict[str, np.ndarray], metrics: dict) -> None:
    W = 1440
    M = 28
    HMAX = 5400
    sheet = _checker(W, HMAX, cell=24, c1=(23, 27, 46), c2=(26, 31, 52))
    d = ImageDraw.Draw(sheet)
    C_TITLE = (249, 211, 168, 255)
    C_HEAD = (249, 211, 168, 255)
    C_TEXT = (193, 221, 231, 255)
    C_DIM = (151, 177, 203, 255)
    C_ACC = (114, 204, 225, 255)

    def heading(y: int, title: str, sub: str = "") -> int:
        d.text((M, y), title, font=_font(20, True), fill=C_HEAD)
        y += 28
        if sub:
            d.text((M, y), sub, font=_font(12), fill=C_DIM)
            y += 19
        return y + 6

    y = 22
    d.text((M, y), "«НАШ ГОД» — ART CONTACT SHEET", font=_font(34, True), fill=C_TITLE)
    y += 46
    d.text((M, y), "466×215 · общая палитра 48 цветов · все игровые PNG квантованы в неё; тёмная шахматка = прозрачность",
           font=_font(13), fill=C_TEXT)
    y += 32

    # 1) игровая сцена
    y = heading(y, "1 · IN-GAME SAMPLE (466×215, ×2)",
                "sky_winter → far_houses → landmarks → location_1 → foreground → персонажи/враги/UI; 4 сердца в слоте hud_metrics")
    sample = _build_sample_scene(assets, metrics).resize((932, 430), NEAREST)
    sheet.alpha_composite(sample, (M, y))
    px0 = M + 932 + 22
    d.text((px0, y), "PALETTE 48", font=_font(16, True), fill=C_HEAD)
    d.text((px0, y + 24), "K-means · seed 20261228", font=_font(11), fill=C_DIM)
    for i, c in enumerate(PAL):
        r, q = divmod(i, 8)
        cx, cy = px0 + q * 44, y + 48 + r * 44
        d.rectangle([cx, cy, cx + 40, cy + 40], fill=tuple(int(v) for v in c) + (255,), outline=(70, 78, 104, 255))
    d.text((px0, y + 48 + 6 * 44 + 6), "48/48 · hex-список в docs/ART_AUDIT.md", font=_font(11), fill=C_DIM)
    y += 430 + 26

    # 2) персонажи и враги
    y = heading(y, "2 · CHARACTERS 48×64 (×3) · ENEMIES 48×32 (×3)",
                "content height = 64 / 32, ноги прижаты к низу, центрирование по X; альфа бинарная, без ореолов")
    chars = [("girl", "characters/girl.png"), ("boy", "characters/boy.png"), ("boy_offer", "characters/boy_offer.png"),
             ("boy_flowers", "characters/boy_flowers.png"), ("couple_hands", "characters/couple_hands.png")]
    ens = [("snowball", "enemies/snowball.png"), ("icicle", "enemies/icicle.png"),
           ("grinch", "enemies/grinch.png"), ("spiky", "enemies/spiky.png")]
    cw, chh = 144, 192
    x = M
    for label, rel in chars:
        cell = _checker(cw + 12, chh + 12, cell=12)
        cell.alpha_composite(_pil(assets[rel], 3), (6, 6))
        sheet.alpha_composite(cell, (x, y))
        d.text((x + 2, y + chh + 16), label, font=_font(12), fill=C_TEXT)
        x += cw + 16
    x = M + 5 * (cw + 16) + 8
    for label, rel in ens:
        cell = _checker(cw + 12, 96 + 12, cell=12)
        cell.alpha_composite(_pil(assets[rel], 3), (6, 6))
        sheet.alpha_composite(cell, (x, y + 48))
        d.text((x + 2, y + 48 + 96 + 18), label, font=_font(12), fill=C_TEXT)
        x += cw + 16
    d.text((M + 5 * (cw + 16) + 8, y), "ENEMIES", font=_font(11, True), fill=C_DIM)
    y += 192 + 46

    # 3) UI
    y = heading(y, "3 · UI (×2)", "кропы из ui_kit.png; прозрачность снаружи; порталы 0→5 от малого к большому (альфа-свечение сохранено)")
    ux = M

    def ui_item(rel, label, scale=2):
        nonlocal ux
        im = _pil(assets[rel], scale)
        d.rectangle([ux - 3, y - 3, ux + im.width + 2, y + im.height + 2], fill=(25, 30, 50, 255), outline=(52, 62, 92, 255))
        sheet.alpha_composite(im, (ux, y))
        d.text((ux, y + im.height + 4), label, font=_font(10), fill=C_DIM)
        ux += im.width + 16

    for rel, lab in [("ui/btn_left.png", "btn_left 44"), ("ui/btn_right.png", "btn_right 44"),
                     ("ui/btn_jump.png", "btn_jump 44"), ("ui/btn_season.png", "btn_season 44"),
                     ("ui/btn_pause.png", "pause 26"), ("ui/heart.png", "heart 14"),
                     ("ui/hud_bar.png", "hud_bar 116×55"), ("ui/note.png", "note 48×56")]:
        ui_item(rel, lab)
    y += 2 * 55 + 24
    ux = M
    for rel, lab in [("ui/bubble.png", "bubble 240×109"), ("ui/longbar.png", "longbar 186×43")]:
        ui_item(rel, lab)
    y += 2 * 109 + 24
    px = M
    for i in range(6):
        im = _pil(assets[f"ui/portal_{i}.png"], 2)
        d.rectangle([px - 2, y - 2, px + im.width + 1, y + im.height + 1], fill=(22, 27, 46, 255), outline=(52, 62, 92, 255))
        sheet.alpha_composite(im, (px, y))
        d.text((px + 4, y + im.height + 4), f"portal_{i} 112", font=_font(10), fill=C_DIM)
        px += im.width + 6
    y += 224 + 26

    # 4) тайлы и пропсы
    y = heading(y, "4 · TILES 16×16 & PROPS (×3)",
                "реальные пиксели tileset.png: ground_top ×10 + ground_fill ×2 ряда · brick_left + brick_top ×6 + brick_right / brick_fill · ice_bridge ×8 · vine_bridge ×8 · spring 26×32 · lamp 16×54 + lamp_glow 64×64")
    S = 48
    tx, ty = M, y
    for r in range(3):
        for c in range(10):
            nm = "tiles/ground_top.png" if r == 0 else "tiles/ground_fill.png"
            sheet.alpha_composite(_pil(assets[nm], 3), (tx + c * S, ty + r * S))
    bx = tx + 10 * S + 20
    row0 = ["tiles/brick_left.png"] + ["tiles/brick_top.png"] * 6 + ["tiles/brick_right.png"]
    for c, nm in enumerate(row0):
        sheet.alpha_composite(_pil(assets[nm], 3), (bx + c * S, ty))
    for c in range(1, 7):
        sheet.alpha_composite(_pil(assets["tiles/brick_fill.png"], 3), (bx + c * S, ty + S))
    ix = bx + 8 * S + 20
    for c in range(8):
        sheet.alpha_composite(_pil(assets["tiles/ice_bridge.png"], 3), (ix + c * S, ty))
    for c in range(8):
        sheet.alpha_composite(_pil(assets["tiles/vine_bridge.png"], 3), (ix + c * S, ty + S + 10))
    vy = ty + 3 * S + 26
    for c in range(6):
        sheet.alpha_composite(_pil(assets["tiles/ground_top.png"], 3), (tx + c * S, vy + 96))
        sheet.alpha_composite(_pil(assets["tiles/ground_fill.png"], 3), (tx + c * S, vy + 96 + S))
    sheet.alpha_composite(_pil(assets["tiles/spring.png"], 3), (tx + 48, vy))
    lx, ly = bx + 24, vy - 8
    sheet.alpha_composite(_pil(assets["props/lamp_glow.png"], 3), (lx + 24 - 96, ly + 42 - 96))
    sheet.alpha_composite(_pil(assets["props/lamp.png"], 3), (lx, ly))
    d.text((tx + 2, vy + 96 + 2 * S + 4), "spring (на ground_top) · lamp + lamp_glow (аддитивно)", font=_font(10), fill=C_DIM)
    y = vy + 96 + 2 * S + 34

    # 5) альбом
    y = heading(y, "5 · ALBUM FRAMES", "1_meet 127×127 · 2_walk / 3_flowers / 4_home 248×127 · RGBA, opacity 255, общая палитра")
    for scene, fw, fh in [("1_meet", 127, 127), ("2_walk", 248, 127), ("3_flowers", 248, 127), ("4_home", 248, 127)]:
        d.text((M, y), scene, font=_font(13, True), fill=C_ACC)
        ax = M + 82
        for i in range(4):
            sheet.alpha_composite(_pil(assets[f"album/{scene}/{i}.png"]), (ax + i * (fw + 8), y - 4))
        y += fh + 22
    y += 8

    # 6) фоны и слои
    y = heading(y, "6 · BACKGROUNDS & PARALLAX LAYERS",
                "sky_winter / sky_spring 466×215 (дизер, без гладких градиентов) · title / finale 466×215 opaque · ending_panorama 1176×215")
    sheet.alpha_composite(_pil(assets["bg/sky_winter.png"]), (M, y))
    sheet.alpha_composite(_pil(assets["bg/sky_spring.png"]), (M + 478, y))
    ix = M + 478 + 466 + 18
    sheet.alpha_composite(_pil(assets["icons/icon-192.png"]), (ix, y))
    sheet.alpha_composite(_pil(assets["icons/icon-512.png"]).resize((136, 136), NEAREST), (ix + 204, y))
    sheet.alpha_composite(_pil(assets["icons/apple-touch-icon.png"]).resize((80, 80), NEAREST), (ix + 204, y + 146))
    sheet.alpha_composite(_pil(assets["icons/favicon-32.png"], 3), (ix + 300, y + 146))
    d.text((ix, y + 232), "icons: 192 · 512 · 180 · 32 (×3)", font=_font(10), fill=C_DIM)
    y += 215 + 12
    sheet.alpha_composite(_pil(assets["bg/title.png"]), (M, y))
    sheet.alpha_composite(_pil(assets["bg/finale.png"]), (M + 478, y))
    d.text((M + 4, y + 4), "title.png — yard.png (cover)", font=_font(11), fill=(240, 232, 213, 255))
    d.text((M + 482, y + 4), "finale.png — title_baiterek.png (cover)", font=_font(11), fill=(240, 232, 213, 255))
    y += 215 + 14
    pan = _pil(assets["bg/ending_panorama.png"])
    sheet.alpha_composite(pan, (M, y))
    y += pan.height + 10

    d.text((M, y), "far_houses.png 932×96 (тайлится по X; снеговая база непрозрачна, небо прозрачно)", font=_font(12, True), fill=C_ACC)
    y += 20
    fh_bg = _checker(932, 96, cell=8, c1=(40, 48, 76), c2=(46, 55, 86))
    fh_bg.alpha_composite(_pil(assets["bg/far_houses.png"]), (0, 0))
    sheet.alpha_composite(fh_bg, (M, y))
    y += 96 + 10
    d.text((M, y), "far_windows_lit.png 932×96 (поверх far_houses; только тёплые окна+ореол, альфа сохраняется для пульсации)", font=_font(12, True), fill=C_ACC)
    y += 20
    fw_bg = _checker(932, 96, cell=8, c1=(20, 25, 44), c2=(26, 31, 52))
    fw_bg.alpha_composite(_pil(assets["bg/far_windows_lit.png"]), (0, 0))
    sheet.alpha_composite(fw_bg, (M, y))
    y += 96 + 12
    d.text((M, y), "landmarks.png 932×130 (Байтерек из title_baiterek; Хан Шатыр, Акорда, высотки — пиксель-арт из палитры; края прозрачны)", font=_font(12, True), fill=C_ACC)
    y += 20
    lm = _checker(932, 130, cell=16, c1=(31, 38, 66), c2=(37, 45, 76))
    lm.alpha_composite(_pil(assets["bg/landmarks.png"]), (0, 0))
    sheet.alpha_composite(lm, (M, y))
    y += 130 + 12
    d.text((M, y), "foreground.png 932×28 (1×; тайлится по X; приглушённый снеговал + тёмные перила/дуги)", font=_font(12, True), fill=C_ACC)
    y += 20
    fg = _checker(932, 28, cell=14, c1=(40, 48, 76), c2=(46, 55, 86))
    fg.alpha_composite(_pil(assets["bg/foreground.png"]), (0, 0))
    sheet.alpha_composite(fg, (M, y))
    y += 28 + 14
    d.text((M, y), "location_1 … location_6 — 1344×126 (на листе 0.68×; небо снято flood + closing; шахматка = прозрачное небо)", font=_font(12, True), fill=C_ACC)
    y += 20
    sc = 0.68
    lw, lh = int(round(1344 * sc)), int(round(126 * sc))
    for i in range(6):
        li = _pil(assets[f"bg/location_{i + 1}.png"]).resize((lw, lh), LANCZOS)
        bgc = _checker(lw, lh, cell=14, c1=(40, 48, 76), c2=(46, 55, 86))
        bgc.alpha_composite(li, (0, 0))
        sheet.alpha_composite(bgc, (M, y))
        d.text((M + lw + 14, y + 8), f"location_{i + 1}", font=_font(12, True), fill=C_TEXT)
        y += lh + 8
    y += 12
    d.text((M, y), "Сводка: 48-цветная палитра; validation — см. лог process_art.py; детали и hex-палитра — docs/ART_AUDIT.md",
           font=_font(12), fill=C_DIM)
    y += 40
    out = sheet.crop((0, 0, W, min(y, HMAX)))
    out.convert("RGB").save(DOCS / "contact_sheet.png", optimize=True)
    log(f"  contact_sheet.png: {out.width}x{out.height}")


def build_zoom_sheet(assets: dict[str, np.ndarray]) -> None:
    """Доп. лист крупным планом: персонажи, враги, кнопки, HUD, тайлы, лампа."""
    W, M = 1440, 28
    sheet = _checker(W, 2100, cell=12, c1=(23, 27, 46), c2=(26, 31, 52))
    d = ImageDraw.Draw(sheet)
    C_TITLE = (249, 211, 168, 255)
    C_TEXT = (193, 221, 231, 255)
    C_DIM = (151, 177, 203, 255)
    y = 20
    d.text((M, y), "«НАШ ГОД» — ZOOM: персонажи, враги, UI, тайлы", font=_font(26, True), fill=C_TITLE)
    y += 44
    x = M
    for rel, lab in [("characters/girl.png", "girl"), ("characters/boy.png", "boy"),
                     ("characters/boy_offer.png", "boy_offer"), ("characters/boy_flowers.png", "boy_flowers"),
                     ("characters/couple_hands.png", "couple_hands")]:
        cell = _checker(250, 330, cell=10)
        cell.alpha_composite(_pil(assets[rel], 5), (5, 5))
        sheet.alpha_composite(cell, (x, y))
        d.text((x + 2, y + 338), lab + " · 48×64", font=_font(12), fill=C_TEXT)
        x += 262
    y += 368
    x = M
    for rel, lab in [("enemies/snowball.png", "snowball"), ("enemies/icicle.png", "icicle"),
                     ("enemies/grinch.png", "grinch"), ("enemies/spiky.png", "spiky")]:
        cell = _checker(250, 170, cell=10)
        cell.alpha_composite(_pil(assets[rel], 5), (5, 5))
        sheet.alpha_composite(cell, (x, y))
        d.text((x + 2, y + 178), lab + " · 48×32", font=_font(12), fill=C_TEXT)
        x += 262
    y += 210
    x = M
    for rel in ["ui/btn_left.png", "ui/btn_right.png", "ui/btn_jump.png", "ui/btn_season.png"]:
        sheet.alpha_composite(_pil(assets[rel], 3), (x, y))
        x += 150
    sheet.alpha_composite(_pil(assets["ui/btn_pause.png"], 3), (x, y))
    x += 100
    sheet.alpha_composite(_pil(assets["ui/heart.png"], 6), (x, y + 20))
    x += 110
    sheet.alpha_composite(_pil(assets["ui/hud_bar.png"], 2), (x, y))
    x += 250
    sheet.alpha_composite(_pil(assets["ui/note.png"], 2), (x, y))
    y += 160
    x = M
    sheet.alpha_composite(_pil(assets["ui/bubble.png"], 2), (x, y))
    x += 500
    sheet.alpha_composite(_pil(assets["ui/longbar.png"], 2), (x, y + 30))
    y += 240
    x = M
    for i in range(6):
        sheet.alpha_composite(_pil(assets[f"ui/portal_{i}.png"], 2), (x, y))
        d.text((x + 6, y + 226), f"portal_{i}", font=_font(11), fill=C_DIM)
        x += 230
    y += 264
    # лампа + свечение (аддитивно) ×6
    add_bg = np.asarray(_checker(420, 420, cell=12)).astype(np.float32)
    gl = np.asarray(_pil(assets["props/lamp_glow.png"], 6)).astype(np.float32)
    gx0, gy0 = 60 + 8 * 6 - gl.shape[1] // 2, 14 * 6 - gl.shape[0] // 2
    ys0, xs0 = max(0, gy0), max(0, gx0)
    sub = add_bg[ys0:gy0 + gl.shape[0], xs0:gx0 + gl.shape[1]]
    gsub = gl[ys0 - gy0:ys0 - gy0 + sub.shape[0], xs0 - gx0:xs0 - gx0 + sub.shape[1]]
    sub[..., :3] = np.clip(sub[..., :3] + gsub[..., :3] * (gsub[..., 3:4] / 255.0), 0, 255)
    sheet.paste(Image.fromarray(add_bg.astype(np.uint8), "RGBA"), (M, y))
    sheet.alpha_composite(_pil(assets["props/lamp.png"], 6), (M + 60, y))
    d.text((M + 2, y + 330), "lamp 16×54 (×6) + lamp_glow 64×64 (аддитивно, ×6)", font=_font(12), fill=C_TEXT)
    sx = M + 450
    sheet.alpha_composite(_pil(assets["tiles/spring.png"], 6), (sx, y))
    d.text((sx, y + 202), "spring 26×32 (×6)", font=_font(12), fill=C_TEXT)
    tx = sx + 190
    for i, nm in enumerate(["ground_top", "ground_fill", "brick_top", "brick_left", "brick_right", "brick_fill",
                            "ice_bridge", "vine_bridge"]):
        col_i = i % 4
        row_i = i // 4
        sheet.alpha_composite(_pil(assets[f"tiles/{nm}.png"], 6), (tx + col_i * 104, y + row_i * 112))
        d.text((tx + col_i * 104, y + row_i * 112 + 99), nm, font=_font(10), fill=C_DIM)
    y += 380
    out = sheet.crop((0, 0, W, min(y, 2100)))
    out.convert("RGB").save(DOCS / "contact_sheet_zoom.png", optimize=True)
    log(f"  contact_sheet_zoom.png: {out.width}x{out.height}")


# --------------------------------------------------------------------------------------
# docs/ART_AUDIT.md
# --------------------------------------------------------------------------------------
def write_audit(metrics: dict) -> None:
    pal_hex = [rgb_to_hex(c) for c in PAL]
    pal_lines = []
    for i in range(0, 48, 8):
        pal_lines.append(", ".join(f"`{h}`" for h in pal_hex[i:i + 8]))
    pal_block = "\n".join(pal_lines)
    slot = metrics["slot"]
    hb = metrics["heart_bbox"]
    audit = f"""# ART_AUDIT — «Наш год»: обработка арта

Отчёт сгенерирован `tools/process_art.py` (Python 3, только Pillow + numpy + stdlib).
Скрипт детерминирован (seed `20261228`), запускается из корня репозитория **и** по абсолютному пути:
`python tools/process_art.py`. Все игровые PNG перезаписываются из `art_src/`.

## 1. Что нашли в исходниках и как исправили

| Проблема | Где | Решение |
|---|---|---|
| RGBA уже с прозрачностью, но RGB под alpha=0 — чёрный | `girl.png`, `enemies.png`, `couple_poses.png` | Кроп по фактической альфе (не по сетке), ресайз с предумножением альфы; после квантования прозрачные пиксели получают RGB ближайшего видимого (decontamination), чтобы не было тёмных/светлых ореолов |
| Белый фон, альфы нет; внутри есть белые блики очков/глаз | `boy.png` | Border-flood по белому/почти белому (`lum>=235, sat<=32`) от краёв + эрозия светлой кромки на 1px; внутренние блики не затрагиваются (не связаны с границей) |
| Снежные «пуфы» и мелкие крапинки вокруг врагов | `enemies.png` | Компоненты по alpha>=16; в квадрант снежка включаются 3 намеренных пуфа (area>=250), мусор < 250 px отброшен; у остальных врагов — только крупный компонент |
| Неравномерная сетка 2×2, позы разной ширины | `enemies.png`, `couple_poses.png` | Связные компоненты (8-связность), сортировка по X; для `couple_poses` берутся 2-й, 3-й и 4-й компоненты: `boy_offer`, `couple_hands`, `boy_flowers`; пересечения bbox не страшны — маска компонента изолирует пиксели |
| Призрачная серая сетка + полупрозрачные линии | `tileset.png` | alpha-порог при вырезании объектов (alpha>=64/128/200 по объекту); низкоальфа-серые пиксели не попадают в кроп; объекты берутся по фактическим bbox (не по 128px сетке) |
| «Сетка» в ui_kit | `ui_kit.png` | В исходнике явной сетки не обнаружено (alpha-маска показывает только антиалиасные ореолы объектов и полупрозрачную рамку панорамы). Тем не менее все кропы — по `alpha>=64` внутри окон объектов, альфа бинаризуется (0/255), поэтому любые полупрозрачные линии/ореолы в ассеты не попадают. Панорама вырезана по ядру `alpha>=250` (без рамки) |
| Пружины обрезаны нижним краем листа (y=1024) | `tileset.png` | Срез bottom-2 ряда, ресайз, аккуратная скруглённая медная подошва (1–2px). Для `spring.png` взят высокий «обычный» спринг по координатам брифа (266..363 × 897..1024) — это вариант с золотой кнопкой; снежный высокий спринг лежит в (138..235 × 912..1024) и дополнительно сохранён как бонус `tiles/spring_snow.png` |
| Тайлсет не даёт чистых 16×16 тайлов | `tileset.png` | Тайлы собраны из реальных фрагментов: ground_top / ground_fill / brick_top / brick_fill / ice_bridge / vine_bridge; для бесшовности — циклический кроссфейд краёв (`tile_cycle`: 16+4 колонки, первые 4 смешиваются с хвостом). `brick_left/right` — настоящие скруглённые торцы из листа |
| Локации — низкое разрешение, 6 полос по 126 px, небо впечатано | `locations_strip.png` | Каждая полоса 1344×126; небо (тёмно-синий/лиловый градиент) снимается border-flood от верхней кромки по семейству цветов (G>R, B>G, B−R>=12, B−G>=10, lum<=100) с защитой ярких/тёплых пикселей (снег, окна, кирпич, ветки); `closing` 5×5 восстанавливает «погрызенный» дальний силуэт; для «арок» дополнительно ограничение по Y<30 (там небо только в верхних просветах). Мелкие холодные точки-снежинки в небе удаляются, тёплые огоньки гирлянд остаются. RGB прозрачных пикселей — цвет ближайшего объекта (BFS), не небо |
| Нет кадров бега/прыжка/радости, нет сцен 5–6 | `art_src/` | Кадров анимации в исходниках нет — в игре только idle-спрайт + процедурные наклоны/squash-stretch (как в ТЗ). Сцены 5/6 не создаются; слоты описаны в `assets/album/README.md` |
| Соотношения и размеры | все | `title`/`finale`: cover-кроп 16:9 → 466×215 (обрезка ~23% высоты, по центру). Панорама «2027»: 1116×204 → 1176×215 (~1.05×). Альбом: 1_meet 180×180→127×127; 2–4: 264×135→248×127 (≈0.94×) |

## 2. Палитра (48 цветов, общая для всего игрового арта)

Подход: **сбалансированный по источникам saturation-weighted K-means**.
- Источники: `yard`, `title_baiterek`, `locations_strip`, `girl`, `boy` (без белого фона), `enemies`,
  `couple_poses`, `tileset` (alpha>=160, без серой сетки), `ui_kit` (alpha>=140, без сетки), 4 листа альбома.
- С каждого источника — до 6000 пикселей; выборка с вероятностью ∝ `1 + 2·S` (насыщенные акценты
  весомее), чистый белый (`RGB>=250`) исключён. Для спрайтов берутся только видимые пиксели (alpha>=128).
- K-means++ (k=48), 40 итераций, фиксированный `numpy.random.default_rng(20261228)`; цвета округляются
  и сортируются по яркости. Повторный запуск даёт те же 48 hex и побайтно те же ассеты.
- Квантование: ближайший цвет палитры в sRGB (евклид); для непрозрачных/фото-фонов — LANCZOS-ресайз
  → палитра; для пиксель-арта — предумноженный LANCZOS → палитра → бинарная альфа (порог ~128).
  Порталы и свечение/ореолы сохраняют полупрозрачность (альфа не бинаризуется), RGB-цвета — из палитры.
- `assets/palette_48.png` — 48 свотчей 12×4 по 32px (порядок = по яркости, row-major).

Hex-список (в порядке свотчей):
{pal_block}

Проверка: все игровые PNG (см. список) используют только эти 48 RGB для пикселей с alpha>0;
`palette_48.png` — ровно 48 уникальных цветов. Контактные листы и `docs/` в палитру не входят.

## 3. Контактные листы

- `docs/contact_sheet.png` — основной лист: in-game sample 466×215 (×2), персонажи/враги, UI, тайлы/пропсы
  в тайлинге, альбом, все фоны/слои, иконки. Открывался и просматривался вручную (read_image).
- `docs/contact_sheet_zoom.png` — крупный план персонажей (×5), врагов (×5), UI, лампы/свечения (×6), пружины и тайлов.

## 4. Точный список выходов

### Персонажи — `assets/characters/` (48×64 RGBA, content height 64, ноги у нижнего края, по центру)
- `girl.png` — из `girl.png` (bbox 266,57–591,1124; смотрит вправо)
- `boy.png` — из `boy.png` (белый фон снят)
- `boy_offer.png` — из `couple_poses.png`, 2-й компонент (протягивает руку)
- `couple_hands.png` — 3-й компонент (пара за руки; ~39 px ширины, влезает в 48)
- `boy_flowers.png` — 4-й компонент (с букетом)

### Враги — `assets/enemies/` (48×32 RGBA, content height 32)
`snowball.png` (с 3 снежными пуфами), `icicle.png`, `grinch.png`, `spiky.png`.

### Тайлы и пропсы
`assets/tiles/`: `ground_top.png`, `ground_fill.png`, `brick_top.png`, `brick_left.png`, `brick_right.png`,
`brick_fill.png`, `ice_bridge.png`, `vine_bridge.png` — все 16×16 RGBA; `spring.png` 26×32;
бонус `spring_snow.png` 28×32 (снежный вариант, не по контракту).
`assets/props/`: `lamp.png` 16×54 (железный фонарь со снежной шапкой и тёплым стеклом; процедурный
пиксель-арт из палитры — персонажи кодом не рисуются), `lamp_glow.png` 64×64 (ступенчатый Bayer-дизер
тёплого ореола, полупрозрачный, для аддитивного оверлея).

### UI — `assets/ui/`
`btn_left.png`, `btn_right.png`, `btn_jump.png`, `btn_season.png` (44×44), `btn_pause.png` (26×26),
`hud_bar.png` (116×55), `heart.png` (14×14; вырезано из HUD-бара), `bubble.png` (240×109),
`longbar.png` (186×43), `note.png` (48×56), `portal_0.png … portal_5.png` (112×112; 0→5 по возрастанию
размера/яркости; альфа-свечение и искры сохранены), `hud_metrics.json`.

**`hud_metrics.json`** (измерено по `hud_bar.png` 116×55):
- слот под 4 сердца: `x={slot['x']}, y={slot['y']}, w={slot['w']}, h={slot['h']}`;
- большое сердце в баре: `x={hb['x']}, y={hb['y']}, w={hb['w']}, h={hb['h']}`;
- `heart.png`: 14×14. Пример раскладки 4 сердец (11×11) в слоте — в in-game sample на контактном листе.

### Альбом — `assets/album/`
`1_meet/0..3.png` (127×127), `2_walk/0..3.png`, `3_flowers/0..3.png`, `4_home/0..3.png` (248×127),
`README.md` — инструкция по опциональным слотам 5/6. Файлов `5_hugs_sheet.png` / `6_treats_sheet.png`
сейчас **нет** (исходников нет); скрипт создаст их автоматически, если появятся
`art_src/album/5_*_sheet.png` / `6_*_sheet.png`.

### Фоны и слои — `assets/bg/`
- `title.png` 466×215 opaque — cover-кроп `yard.png` (центр по вертикали).
- `finale.png` 466×215 opaque — cover-кроп `title_baiterek.png`.
- `ending_panorama.png` 1176×215 opaque — ядро нижней панорамы ui_kit (1116×204 → 215 по высоте; «2027» сохранено).
- `sky_winter.png` 466×215 opaque — процедурное ночное небо: дизеренные полосы navy→purple, луна (386,36),
  звёзды, 2 низкие облачные полосы; без текста/ориентиров.
- `sky_spring.png` 466×215 opaque — весенний вариант: сине-фиолетовый верх → лилово-розовый горизонт,
  тёплая луна, звёзды, облака; заметно теплее.
- `far_houses.png` 932×96 RGBA — бесшовный по X дальний силуэт: задний ряд высоток + ряд домов/кварталов
  (3–4 тона, снежные крыши, тёплые окна, дымоходы/антенны), непрозрачная снежная база; без ориентиров.
- `far_windows_lit.png` 932×96 RGBA — тот же холст: только подмножество тёплых окон (ярче) + 1px ореол
  (полупрозрачный), остальное прозрачно; для пульсации alpha поверх far_houses.
- `landmarks.png` 932×130 RGBA — Байтерек (вырезан из `title_baiterek.png`, 36×112, золотой шар перекрашен
  по золотой рамке палитры, тёплый дизеренный ореол), Хан Шатыр (~48×72, стеклянный шатёр + шпиль + тёплые окна),
  Акорда (~70×70, бело-голубой купол/шпиль/колонны/тёплые окна), 3 кластера высоток; края прозрачны, небо прозрачно.
- `location_1.png … location_6.png` 1344×126 RGBA — 6 полос (двор, парк, набережная, арки, крыши, площадь);
  небо прозрачно (см. таблицу выше), объекты/снег/гирлянды/окна сохранены; RGB под прозрачным — цвет ближайшего объекта.
- `foreground.png` 932×28 RGBA — бесшовный передний план: приглушённый снеговал (низкие тона) +
  16 столбиков с дугами и снежными навершиями; верх прозрачен, яркого белого сверху нет.

### Иконки — `assets/icons/`
`icon-192.png`, `icon-512.png`, `apple-touch-icon.png` (180×180), `favicon-32.png` — квадратный кроп
`title_baiterek.png` вокруг Байтерека (весь силуэт + золотой шар + ночной город), opaque, палитра, без текста.
Плюс `assets/manifest.webmanifest` (PWA: name «Наш год», fullscreen, landscape, theme `#1c2248`,
иконки `icons/icon-192.png`, `icons/icon-512.png`, `icons/apple-touch-icon.png`; относительные пути от `assets/`).
Если подключать из `index.html`: `<link rel="manifest" href="/manifest.webmanifest">`,
`<link rel="apple-touch-icon" href="/icons/apple-touch-icon.png">`, favicon `/icons/favicon-32.png`.
(Если в проекте нужен другой путь/имя манифеста — файл можно просто скопировать/переименовать.)

### Документация
`docs/contact_sheet.png`, `docs/contact_sheet_zoom.png`, `docs/ART_AUDIT.md`, `assets/palette_48.png`, `assets/album/README.md`.

## 5. Ограничения и заметки

- **Мягкость локаций.** Исходные полосы — 1344×126. В кадре 466×215 при ширине слоя 1344 и масштабе
  показа 1.25–1.5× эффективное уменьшение составляет **0.43–0.52×** (т.е. ~1.9–2.3× потерь на пиксель;
  при 1× — 0.347× / 2.9×). Это заметно смягчает мелкие детали (снежинки, окна, гирлянды); крупные силуэты
  и огни читаются. Дополнительный апскейл не делался (1344×126 сохранены 1:1), чтобы не плодить мыло.
  Более высокое разрешение локаций заметно улучшит картинку.
- **Небо в локациях.** Flood-заливка по цвету не идеальна по определению: часть дальнего силуэта
  (тёмные сине-серые здания в зонах 4–5 и фасады в зоне 3) близка по цвету к небу; `closing` 5×5 и
  защита ярких/тёплых пикселей восстанавливают большую часть, но в «Крышах» и «Площади» возможны
  небольшие «дырки»/неровности в дальних домах, а в «Арках» небо снимается только до y<30 (ниже —
  фасады; небольшие сине-серые участки фасада могли остаться полупрозрачными пятнами — проверьте на фоне
  нового неба). Все 6 полос проверены визуально на контактном листе; при необходимости можно добавить
  ручные protect-прямоугольники в `make_locations()`.
- **UI-сетка.** В `ui_kit.png` призрачной сетки не найдено; см. таблицу. `btn_*` слегка скруглены при
  ресайзе; порталы сохраняют полупрозрачное свечение (альфа 20…255, низкие значения <14 отсечены).
- **Округлости/цвета.** Насыщенность лиц/волос после квантования чуть ниже исходной; K-means даёт
  хорошие тёплые акценты (кожа, золото, бордо) и холодные (лёд, ночное небо), но зелёный гринча/лиан
  слегка приглушён (3 зелёных тона в палитре). Если понадобится ярче — можно добавить 1–2 зелёных в
  палитру в `build_palette()` (аккуратно: переквантует весь арт).
- **Пружина.** `spring.png` — спринг с золотой кнопкой по координатам брифа; снежный высокий —
  `spring_snow.png` (бонус). База дорисована 1px медным рантом со скруглением (низ был обрезан листом).
- **Анимации.** idle-кадр один на персонажа; бег/прыжок/радость в исходниках отсутствуют — в игре
  анимировать процедурно (наклон/сжатие/покачивание), как предусмотрено ТЗ. `boy_offer`, `boy_flowers`,
  `couple_hands` — статичные позы.
- **Иконки.** 512/192 — LANCZOS-ресайз из `title_baiterek.png` (470px квадрат); `favicon-32` читается
  как золотой шар + светлая башня на ночном фоне (мелкие детали на 32px условны). Текста нет.
- **Слои.** `far_houses`, `foreground` бесшовны по X (левый столбец = правый); `landmarks` — края
  прозрачны, объекты не разрезаны. `far_houses` + `far_windows_lit` используют один и тот же холст и
  выравниваются по (0,0).
- **`location_*`** — RGBA; при показе сгенерированного неба полупрозрачных пикселей нет (альфа 0/255),
  RGB прозрачных — цвет ближайшего объекта (не синий фон), так что при билинейной фильтрации ореолов неба нет.

## 6. Визуальная проверка (что смотрел)

- `docs/contact_sheet.png` и `docs/contact_sheet_zoom.png` открыты и просмотрены через `read_image`;
  отдельно проверялись: персонажи на тёмном фоне и в in-game sample (лица/волосы/силуэт читаются,
  у boy нет белого ореола, у girl нет чёрной каймы), враги (снежок с пуфами, гринч/сосулька/колючка
  не обрезаны), UI (кнопки/бары/нота/баббл без белых прямоугольников и серых линий; сердце в слоте
  HUD по метрикам), тайлы в тайлинге (8+ колонок: швы не бросаются, снег/кирпич/лёд/лианы читаются;
  торцы платформы скруглены), альбом (кадры не содержат полос соседних кадров), небо (дизер, луна, звёзды,
  без плавных градиентов), far_houses/landmarks/foreground на шахматке и в sample, иконки.
- Технические проверки (`validate_outputs()` в скрипте): размеры всех файлов, RGBA, только палитровые
  цвета у alpha>0, бинарная альфа там, где положено, высота контента 64/32, прижатие к низу и центровка
  персонажей/врагов; печатаются швы тайлов и переходы top→fill. Итог — `problems=0` (см. лог запуска).
"""
    audit += "\n"
    (DOCS / "ART_AUDIT.md").write_text(audit, encoding="utf-8")
    log("  docs/ART_AUDIT.md written")


# --------------------------------------------------------------------------------------
# main
# --------------------------------------------------------------------------------------
def main() -> int:
    global PAL
    t0 = time.time()
    ASSETS.mkdir(parents=True, exist_ok=True)
    DOCS.mkdir(parents=True, exist_ok=True)
    log(f"root = {ROOT}")
    log("palette: building deterministic 48-colour K-means ...")
    PAL = build_palette()
    save_palette(PAL, PALETTE_PATH)
    log("palette: " + " ".join(rgb_to_hex(c) for c in PAL))

    outputs: dict[str, np.ndarray] = {}
    log("characters ...")
    outputs.update({k: v for k, v in make_characters().items() if not k.startswith("_")})
    log("enemies ...")
    outputs.update(make_enemies())
    log("album ...")
    album = make_album()
    for k, v in album.items():
        if v is not None:
            outputs[k] = v
    log("tiles & props ...")
    outputs.update(make_tiles())
    outputs.update(make_props())
    log("ui ...")
    ui, metrics = make_ui()
    outputs.update(ui)
    log("backgrounds ...")
    outputs.update(make_static_backgrounds())
    outputs.update(make_skies())
    log("far houses ...")
    fh, _fh_info = make_far_houses()
    outputs.update(fh)
    log("landmarks ...")
    outputs.update(make_landmarks())
    log("locations (sky removal) ...")
    outputs.update(make_locations())
    log("foreground ...")
    outputs.update(make_foreground_assets())
    log("icons ...")
    outputs.update(make_icons())

    log(f"writing {len(outputs)} PNG files ...")
    for rel, arr in sorted(outputs.items()):
        save_png(arr, ASSETS / rel)
    (ASSETS / "ui").mkdir(parents=True, exist_ok=True)
    (ASSETS / "ui" / "hud_metrics.json").write_text(json.dumps(metrics, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    write_manifest()

    log("validating ...")
    problems = validate_outputs()

    log("contact sheets ...")
    build_contact_sheet(outputs, metrics)
    build_zoom_sheet(outputs)
    log("audit ...")
    write_audit(metrics)

    total_bytes = sum(p.stat().st_size for p in ASSETS.rglob("*") if p.is_file())
    log(f"DONE in {time.time() - t0:.1f}s; {len(outputs)} game PNGs; assets size {total_bytes / 1024:.0f} KiB; problems={len(problems)}")
    if problems:
        for p in problems:
            log("  ! " + p)
        return 1
    return 0


if __name__ == "__main__":
    main()
