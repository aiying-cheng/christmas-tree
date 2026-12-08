"""粒子圣诞树的几何布局引擎（纯 Python，确定性）。

输出 ``static/assets/layout.json``，前端渲染层只负责把坐标画出来：
树冠剖面 -> 枝条贝塞尔采样 -> 螺旋彩带 -> 挂饰 -> 底座礼盒 -> 树顶星。

坐标约定：y 向上，树底 y=0，树顶 y≈1；水平半径以树高为单位。
"""
from __future__ import annotations

import json
import math
import random
from pathlib import Path

SEED = 2026
N_TIERS = 9
TIER_Y0 = 0.110
TIER_STEP = 0.098
TIER_H = 0.094
MAX_R = 0.42
SAMPLES = 5
GOLDEN = math.pi * (3.0 - math.sqrt(5.0))
OUT = Path(__file__).resolve().parents[1] / "static" / "assets" / "layout.json"


def tier_radius(i: int) -> float:
    """第 i 层树冠的最大半径，从下往上收敛（越往上越尖）。"""
    return MAX_R * max(0.0, 1.0 - i / N_TIERS) ** 1.10


def tier_y(i: int) -> float:
    return TIER_Y0 + i * TIER_STEP


def envelope(y: float) -> float:
    """给定高度处的树冠外轮廓半径，用于彩带与挂饰贴面。"""
    if y <= tier_y(0):
        return tier_radius(0)
    for i in range(N_TIERS - 1):
        y0, y1 = tier_y(i), tier_y(i + 1)
        if y <= y1:
            r0, r1 = tier_radius(i), tier_radius(i + 1)
            return r0 + (r1 - r0) * (y - y0) / (y1 - y0)
    return 0.012


def surface_radius(y: float) -> float:
    """树冠表面半径：彩带与挂饰贴在叶面上，比最大轮廓略收一点。"""
    return envelope(y) * 0.93


def _bezier(p0, p1, p2, p3, t: float):
    mt = 1.0 - t
    a, b, c, d = mt ** 3, 3 * mt * mt * t, 3 * mt * t * t, t ** 3
    return tuple(a * p0[k] + b * p1[k] + c * p2[k] + d * p3[k] for k in range(3))


def branch_points(y: float, r: float, theta: float, sag: float, n: int = SAMPLES):
    """一根枝条的三次贝塞尔采样：从树干向外上扬，末端下垂（枞树枝形）。"""
    ca, sa = math.cos(theta), math.sin(theta)
    p0 = (0.16 * r, y, 0.0)
    p1 = (0.44 * r, y + 0.52 * TIER_H, 0.0)
    p2 = (0.80 * r, y + 0.22 * TIER_H - 0.42 * sag, 0.0)
    p3 = (r, y - sag, 0.0)
    pts = []
    for k in range(n):
        t = k / (n - 1)
        x, yy, _ = _bezier(p0, p1, p2, p3, t)
        pts.append((round(x * ca, 3), round(max(yy, 0.006), 3), round(x * sa, 3)))
    return pts


def build(seed: int = SEED) -> dict:
    rng = random.Random(seed)

    tiers = []
    branches = []
    for i in range(N_TIERS):
        y = tier_y(i)
        r = tier_radius(i)
        # 底层的枝端不能垂到地面以下：下垂量随离地高度收缩
        sag = min(0.078 - 0.004 * i, (y - 0.006) * 0.65)
        count = max(4, round(2 * math.pi * r / 0.076))
        tiers.append({
            "y": round(y, 3),
            "r": round(r, 3),
            "branches": count,
            "sag": round(sag, 3),
        })
        # 每层两圈：外圈垂下、内圈略高略短，叠出蓬松感
        for ring, (rr, dy, aa, ss) in enumerate((
            (1.00, 0.000, 0.00, 1.00),
            (0.70, 0.055, 0.50, 0.80),
            (0.62, 0.064, 0.66, 0.72),
        )):
            offset = rng.random() * math.tau
            for b in range(count):
                theta = offset + (b + aa) * (math.tau / count) + b * 0.0
                jitter_r = 0.88 + 0.12 * rng.random()
                pts = branch_points(
                    y + dy + rng.uniform(-0.006, 0.006),
                    r * rr * jitter_r,
                    theta + rng.uniform(-0.05, 0.05),
                    sag * ss * (0.85 + 0.3 * rng.random()),
                )
                branches.append({"t": i, "ring": ring, "a": round(theta, 3), "pts": pts})

    # 顶部尖梢
    for k in range(9):
        theta = k * GOLDEN + 0.7
        y = 0.792 + k * 0.019
        pts = branch_points(y, 0.030 * (1 - k / 10) + 0.004, theta, 0.012, n=6)
        branches.append({"t": N_TIERS, "ring": 2, "a": round(theta, 3), "pts": pts})

    # 树干（底部可见，向上收细）
    trunk = []
    for k in range(14):
        t = k / 13
        y = 0.004 + t * 0.62
        rr = 0.030 * (1 - 0.82 * t) + 0.003
        trunk.append([round(rr * math.cos(k * 2.1), 3), round(y, 3), round(rr * math.sin(k * 2.1), 3)])

    # 三条螺旋彩带，贴着树冠外轮廓自下而上缠绕
    garland = []
    for s, (turns, phase, lift) in enumerate(((2.4, 0.0, 0.94), (2.0, 2.1, 0.86), (1.6, 4.2, 0.78))):
        pts = []
        steps = 190
        for k in range(steps):
            t = k / (steps - 1)
            y = 0.075 + t * 0.80
            theta = phase + t * turns * math.tau
            rr = surface_radius(y) * lift + 0.004
            wobble = 0.006 * math.sin(t * 9 + s)
            pts.append([round(rr * math.cos(theta), 3), round(y + wobble, 3), round(rr * math.sin(theta), 3)])
        garland.append(pts)

    # 挂饰（球）：随机贴在树冠表面
    baubles = []
    for k in range(46):
        y = rng.uniform(0.12, 0.86)
        theta = rng.uniform(0, math.tau)
        rr = envelope(y) * rng.uniform(0.86, 0.98)
        baubles.append({
            "p": [round(rr * math.cos(theta), 3), round(y, 3), round(rr * math.sin(theta), 3)],
            "s": round(rng.uniform(0.008, 0.017), 3),
            "c": k % 4,
        })

    # 底座礼盒
    gifts = []
    for k in range(7):
        theta = k * (math.tau / 7) + 0.35
        rr = rng.uniform(0.27, 0.43)
        size = rng.uniform(0.052, 0.082)
        gifts.append({
            "p": [round(rr * math.cos(theta), 3), round(size * 0.42, 3), round(rr * math.sin(theta), 3)],
            "s": round(size, 3),
            "rot": round(rng.uniform(-0.35, 0.35), 3),
            "c": k % 4,
        })

    return {
        "version": 1,
        "seed": seed,
        "height": 1.0,
        "tiers": tiers,
        "branches": branches,
        "trunk": trunk,
        "garland": garland,
        "baubles": baubles,
        "gifts": gifts,
        "star": {"p": [0.0, 1.062, 0.0], "size": 0.058, "rays": 10},
    }


def write(path: Path = OUT, seed: int = SEED) -> Path:
    data = build(seed)
    path.parent.mkdir(parents=True, exist_ok=True)
    text = json.dumps(data, ensure_ascii=False, separators=(",", ":"))
    path.write_text(text, encoding="utf-8")
    return path


if __name__ == "__main__":
    out = write()
    data = json.loads(out.read_text(encoding="utf-8"))
    n = sum(len(b["pts"]) for b in data["branches"])
    print(f"layout -> {out}")
    print(f"branches={len(data['branches'])} points={n} size={out.stat().st_size / 1024:.1f}KB")






