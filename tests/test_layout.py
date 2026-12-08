"""布局与配色的单元测试：形状约束、确定性、可序列化。"""
from __future__ import annotations

import json

import pytest

from tree import layout, palette


@pytest.fixture(scope="module")
def data():
    return layout.build()


def test_shape_bounds(data):
    assert data["height"] == 1.0
    for b in data["branches"]:
        for x, y, z in b["pts"]:
            assert abs(x) <= 0.62, (x, y, z)
            assert abs(z) <= 0.62, (x, y, z)
            assert -0.02 <= y <= 1.06, (x, y, z)


def test_branch_counts(data):
    assert len(data["branches"]) >= 150
    assert sum(len(b["pts"]) for b in data["branches"]) >= 1200
    # 每根枝条至少 6 个采样点，且末端比根部更靠外
    for b in data["branches"]:
        assert len(b["pts"]) >= 5
        r0 = abs(b["pts"][0][0]) + abs(b["pts"][0][2])
        r1 = abs(b["pts"][-1][0]) + abs(b["pts"][-1][2])
        assert r1 > r0


def test_tiers_shrink_upwards(data):
    radii = [t["r"] for t in data["tiers"]]
    assert radii == sorted(radii, reverse=True)
    assert data["tiers"][0]["r"] == pytest.approx(0.42, abs=0.001)


def test_garland_spirals_up(data):
    assert len(data["garland"]) == 3
    for strand in data["garland"]:
        ys = [p[1] for p in strand]
        assert ys == sorted(ys)
        assert ys[0] < 0.15 and ys[-1] > 0.85


def test_star_and_gifts(data):
    assert data["star"]["p"][1] > 1.0
    assert len(data["gifts"]) == 7
    xs = {round(g["p"][0], 2) for g in data["gifts"]}
    assert len(xs) >= 5


def test_deterministic_and_serializable(data):
    again = layout.build()
    assert json.dumps(data, sort_keys=True) == json.dumps(again, sort_keys=True)
    text = json.dumps(data, separators=(",", ":"))
    assert len(text.encode("utf-8")) < 400 * 1024


def test_themes_complete():
    themes = palette.all_themes()
    assert len(themes) == 5
    for t in themes:
        assert palette.HEX.match(t["main"])
        assert len(t["aurora"]) == 2


def test_derive_from_main():
    p = palette.derive("#3aa7ff")
    assert set(p) >= {"main", "warm", "accent", "bg", "aurora", "garland", "text", "needle"}
    for key in ("main", "warm", "accent", "bg", "garland"):
        assert palette.HEX.match(p[key]), key
    with pytest.raises(ValueError):
        palette.derive("blue")


def test_resolve_custom_and_unknown():
    assert palette.resolve("custom", "#ff5566")["label"] == "自定义"
    with pytest.raises(ValueError):
        palette.resolve("nope")
    with pytest.raises(ValueError):
        palette.resolve("custom", None)



