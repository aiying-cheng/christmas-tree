"""图片处理：按相框比例裁切、限制尺寸、统一转 JPEG，并把 EXIF 方向摆正。"""

from __future__ import annotations

import io
from pathlib import Path

from PIL import Image, ImageOps

# 拍立得卡片是竖版 4:5，照片按这个比例居中裁切，避免变形
CARD_RATIO = 4 / 5
MAX_UPLOAD_SIDE = 2400
MAX_CARD_SIDE = 1280
THUMB_SIDE = 360
JPEG_QUALITY = 84


class PhotoError(ValueError):
    """图片不合法（不是图片、太大、打不开）。"""


def load_photo(data: bytes) -> Image.Image:
    if len(data) > 32 * 1024 * 1024:
        raise PhotoError("图片超过 32MB")
    try:
        img = Image.open(io.BytesIO(data))
        img.load()
    except Exception as exc:  # noqa: BLE001 - 统一转成业务异常
        raise PhotoError("这不是一张能打开的图片") from exc
    img = ImageOps.exif_transpose(img)
    if img.mode in ("RGBA", "LA", "P"):
        img = img.convert("RGBA")
        bg = Image.new("RGB", img.size, (12, 16, 26))
        bg.paste(img, mask=img.split()[-1])
        img = bg
    else:
        img = img.convert("RGB")
    return img


def fit(img: Image.Image, side: int) -> Image.Image:
    """等比缩到最长边不超过 side。"""
    w, h = img.size
    scale = min(1.0, side / max(w, h))
    if scale >= 1.0:
        return img.copy()
    return img.resize((max(1, round(w * scale)), max(1, round(h * scale))), Image.LANCZOS)


def crop_card(img: Image.Image) -> Image.Image:
    """按 4:5 居中裁切（拍立得相纸比例）。"""
    w, h = img.size
    if w / h > CARD_RATIO:
        new_w = round(h * CARD_RATIO)
        left = (w - new_w) // 2
        return img.crop((left, 0, left + new_w, h))
    new_h = round(w / CARD_RATIO)
    top = (h - new_h) // 2
    return img.crop((0, top, w, top + new_h))


def _to_jpeg(img: Image.Image, quality: int = JPEG_QUALITY) -> bytes:
    buf = io.BytesIO()
    img.save(buf, format="JPEG", quality=quality, optimize=True, progressive=True)
    return buf.getvalue()


def make_card(data: bytes) -> tuple[bytes, tuple[int, int]]:
    """分享用的大图：最长边 1280、4:5 裁切、JPEG。"""
    img = crop_card(fit(load_photo(data), MAX_CARD_SIDE))
    return _to_jpeg(img), img.size


def make_thumb(data: bytes) -> bytes:
    """编辑器预览用的小图。"""
    img = crop_card(fit(load_photo(data), THUMB_SIDE))
    return _to_jpeg(img, 78)


def probe_upload(data: bytes) -> tuple[bytes, tuple[int, int]]:
    """入库时归一化：最长边 2400，保留原始比例。"""
    img = fit(load_photo(data), MAX_UPLOAD_SIDE)
    return _to_jpeg(img), img.size


def save_bytes(path: Path, data: bytes) -> Path:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(path.suffix + ".tmp")
    tmp.write_bytes(data)
    tmp.replace(path)          # 原子替换，中途断电也不会留下半个文件
    return path
