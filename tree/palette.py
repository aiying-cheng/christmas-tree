"""主题配色：5 套预设 + 由主色推导整套配色。"""
from __future__ import annotations

import colorsys
import re

HEX = re.compile(r"^#[0-9a-fA-F]{6}$")

THEMES = {
    "classic": {
        "label": "松绿暖金",
        "main": "#f6e6c8",
        "warm": "#ffc978",
        "accent": "#e2403a",
        "bg": "#04100b",
        "bgBottom": "#020806",
        "haze": "#0d3a28",
        "needle": "#12331f",
        "needleLit": "#3d7d4c",
        "aurora": ["#0f5c3a", "#2f8f63"],
        "garland": "#ffd68a",
        "text": "#fff6e4",
    },
    "frost": {
        "label": "霜雪蓝白",
        "main": "#cfe3ff",
        "warm": "#ffd9a0",
        "accent": "#8fb8ff",
        "bg": "#05070f",
        "aurora": ["#1b6c8c", "#2b8f9e"],
        "garland": "#ffd27a",
        "text": "#f2f7ff",
    },
    "gold": {
        "label": "赤金",
        "main": "#ffd58a",
        "warm": "#ff9d5c",
        "accent": "#ff6f61",
        "bg": "#0a0603",
        "aurora": ["#8c5a1b", "#b8792b"],
        "garland": "#ffe3a3",
        "text": "#fff6e8",
    },
    "aurora": {
        "label": "极光青",
        "main": "#b6ffe9",
        "warm": "#ffd6f2",
        "accent": "#7ef0ff",
        "bg": "#03070b",
        "aurora": ["#1b7a8c", "#2ad3c8"],
        "garland": "#d9fff4",
        "text": "#effffb",
    },
    "mist": {
        "label": "粉雾",
        "main": "#ffd7e6",
        "warm": "#ffe8c2",
        "accent": "#c9b6ff",
        "bg": "#0d060a",
        "aurora": ["#8c2b68", "#c2588f"],
        "garland": "#ffdfee",
        "text": "#fff2f7",
    },
}

DEFAULT = "classic"


def _hex_to_hls(s: str):
    r, g, b = (int(s[i:i + 2], 16) / 255 for i in (1, 3, 5))
    return colorsys.rgb_to_hls(r, g, b)


def _hls_to_hex(h: float, l: float, s: float) -> str:
    r, g, b = colorsys.hls_to_rgb(h % 1.0, max(0.0, min(1.0, l)), max(0.0, min(1.0, s)))
    return "#%02x%02x%02x" % (round(r * 255), round(g * 255), round(b * 255))


def derive(main: str) -> dict:
    """由一个主色推导暖色、点缀色、背景、极光与彩带色，保证整体协调。"""
    if not HEX.match(main or ""):
        raise ValueError("main 必须是 #rrggbb")
    h, l, s = _hex_to_hls(main)
    warm = _hls_to_hex(h - 0.08, min(0.86, l * 0.92 + 0.06), max(0.55, s * 0.9))
    accent = _hls_to_hex(h + 0.42, 0.62, 0.78)
    bg = _hls_to_hex(h + 0.02, 0.035, 0.55)
    garland = _hls_to_hex(h - 0.10, 0.72, 0.85)
    return {
        "label": "自定义",
        "main": main.lower(),
        "warm": warm,
        "accent": accent,
        "bg": bg,
        "aurora": [_hls_to_hex(h - 0.05, 0.32, 0.62), _hls_to_hex(h + 0.08, 0.45, 0.66)],
        "garland": garland,
        "text": "#ffffff",
        "bgBottom": _hls_to_hex(h + 0.02, 0.02, 0.5),
        "haze": _hls_to_hex(h + 0.05, 0.18, 0.5),
        "needle": _hls_to_hex(0.34, 0.16, 0.45),
        "needleLit": _hls_to_hex(0.33, 0.34, 0.5),
    }


def resolve(theme: str, main: str | None = None) -> dict:
    """取预设主题；theme=custom 时用 main 推导。"""
    if theme == "custom":
        if not main:
            raise ValueError("custom 主题需要 main")
        return derive(main)
    if theme not in THEMES:
        raise ValueError(f"未知主题 {theme}")
    return THEMES[theme]


def all_themes() -> list[dict]:
    return [{"id": k, **v} for k, v in THEMES.items()]
