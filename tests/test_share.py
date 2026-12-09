"""礼物存取与分享接口的测试：覆盖校验、图片落地、过期、以及 HTTP 层。"""

from __future__ import annotations

import io
import json
from datetime import datetime, timedelta, timezone

import pytest
from PIL import Image

from app import create_app
from tree.gifts import GiftError, GiftStore


def jpeg_bytes(size=(800, 600), color=(120, 170, 220)) -> bytes:
    buf = io.BytesIO()
    Image.new("RGB", size, color).save(buf, format="JPEG", quality=90)
    return buf.getvalue()


@pytest.fixture()
def store(tmp_path):
    return GiftStore(tmp_path)


def payload(store: GiftStore, **over) -> dict:
    up = store.save_upload(jpeg_bytes())
    base = {
        "recipient": "妈妈",
        "greeting": "圣诞快乐，记得早点睡",
        "theme": "frost",
        "track": "angel",
        "photos": [{"upload": up["upload"], "caption": "去年冬天的第一场雪"}],
    }
    base.update(over)
    return base


def test_create_and_get(store):
    record = store.create(payload(store))
    assert record["id"].startswith("g") and len(record["id"]) == 9
    assert record["photos"][0]["src"].startswith(f"/media/{record['id']}/")
    assert (store.gift_dir(record["id"]) / "p0.jpg").exists()
    again = store.get(record["id"])
    assert again["recipient"] == "妈妈"
    assert again["photos"][0]["caption"] == "去年冬天的第一场雪"


def test_caption_is_optional(store):
    p = payload(store)
    p["photos"][0]["caption"] = None
    record = store.create(p)
    assert record["photos"][0]["caption"] == ""


def test_one_photo_per_publish(store):
    # 同一张上传图可以被多次使用（编辑时反复预览再发布）
    up = store.save_upload(jpeg_bytes())
    record = store.create({"photos": [{"upload": up["upload"]}, {"upload": up["upload"]}], "theme": "pine"})
    assert len(record["photos"]) == 2
    assert record["photos"][0]["src"] != record["photos"][1]["src"]


def test_rejects_too_many_photos(store):
    up = store.save_upload(jpeg_bytes())
    with pytest.raises(GiftError) as err:
        store.create({"photos": [{"upload": up["upload"]} for _ in range(7)]})
    assert err.value.code == "too-many-photos"


def test_rejects_long_caption_and_bad_upload(store):
    up = store.save_upload(jpeg_bytes())
    with pytest.raises(GiftError):
        store.create({"photos": [{"upload": up["upload"], "caption": "字" * 41}]})
    with pytest.raises(GiftError) as err:
        store.create({"photos": [{"upload": "u00000000"}]})
    assert err.value.code == "missing-upload"


def test_bad_id_and_missing_gift(store):
    with pytest.raises(GiftError) as err:
        store.get("nope")
    assert err.value.code == "not-found"
    with pytest.raises(GiftError):
        store.get("g" + "z" * 8)


def test_expired_gift_is_removed(store):
    record = store.create(payload(store))
    path = store.gifts_dir / f"{record['id']}.json"
    data = json.loads(path.read_text(encoding="utf-8"))
    data["expires_at"] = (datetime.now(timezone.utc) - timedelta(minutes=1)).isoformat()
    path.write_text(json.dumps(data), encoding="utf-8")

    with pytest.raises(GiftError) as err:
        store.get(record["id"])
    assert err.value.code == "expired"
    assert not path.exists()
    assert not store.gift_dir(record["id"]).exists()


def test_cleanup_removes_expired_and_stale_uploads(store):
    record = store.create(payload(store))
    path = store.gifts_dir / f"{record['id']}.json"
    data = json.loads(path.read_text(encoding="utf-8"))
    data["expires_at"] = (datetime.now(timezone.utc) - timedelta(days=1)).isoformat()
    path.write_text(json.dumps(data), encoding="utf-8")
    for f in store.uploads_dir.glob("*.jpg"):
        f.touch()
        import os

        os.utime(f, (0, 0))
    result = store.cleanup()
    assert result["gifts"] >= 1
    assert result["uploads"] >= 1


# ---------- HTTP 层 ----------

@pytest.fixture()
def client(tmp_path):
    app = create_app(tmp_path)
    app.config["TESTING"] = True
    return app.test_client()


def test_upload_publish_and_read(client):
    resp = client.post(
        "/api/upload",
        data={"photo": (io.BytesIO(jpeg_bytes()), "a.jpg")},
        content_type="multipart/form-data",
    )
    assert resp.status_code == 201
    up = resp.get_json()
    assert up["upload"].startswith("u")

    resp = client.post(
        "/api/gifts",
        json={"recipient": "你", "greeting": "圣诞快乐", "theme": "aurora",
              "track": "angel", "photos": [{"upload": up["upload"], "caption": "hi"}]},
    )
    assert resp.status_code == 201
    gift = resp.get_json()
    assert gift["url"].endswith(f"/g/{gift['id']}")
    assert gift["url"].startswith(("http://", "https://"))

    detail = client.get(f"/api/gifts/{gift['id']}")
    assert detail.status_code == 200
    assert detail.get_json()["theme"] == "aurora"

    page = client.get(f"/g/{gift['id']}")
    assert page.status_code == 200
    assert "圣诞" in page.get_data(as_text=True)

    missing = client.get("/api/gifts/gnosuch00")
    assert missing.status_code == 404


def test_upload_rejects_non_image(client):
    resp = client.post(
        "/api/upload",
        data={"photo": (io.BytesIO(b"not an image"), "a.txt")},
        content_type="multipart/form-data",
    )
    assert resp.status_code == 400
    assert resp.get_json()["error"] == "bad-photo"


def test_share_page_for_expired_gift(client):
    assert client.get("/g/gnosuch00").status_code == 404
