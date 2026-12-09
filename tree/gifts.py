"""礼物的存取：短 ID、JSON 快照、照片落地、过期清理。

设计取舍：一台机器、几十份礼物，用「一份礼物一个目录」比数据库更好讲也更好备份；
gift.json 里只放文字和图片路径，照片单独成文件走浏览器缓存，避免 base64 撑爆页面。
"""

from __future__ import annotations

import json
import secrets
import shutil
from datetime import datetime, timedelta, timezone
from pathlib import Path

from . import media

ALPHABET = "23456789abcdefghjkmnpqrstuvwxyz"   # 去掉 0/1/i/l/o，口头念也不容易错
ID_LEN = 8
TTL_DAYS = 7
MAX_PHOTOS = 6
CAPTION_LIMIT = 40
GREETING_LIMIT = 120
TITLE_LIMIT = 26
RECIPIENT_LIMIT = 20
UPLOAD_TTL = timedelta(days=1)


class GiftError(ValueError):
    """带错误码的校验错误，路由层直接翻成 400。"""

    def __init__(self, code: str, message: str):
        super().__init__(message)
        self.code = code
        self.message = message


def _now() -> datetime:
    return datetime.now(timezone.utc)


def _iso(dt: datetime) -> str:
    return dt.astimezone(timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z")


def _parse(text: str) -> datetime:
    return datetime.fromisoformat(text.replace("Z", "+00:00"))


def _clean_text(value, limit: int, field: str) -> str:
    if value is None:
        return ""
    if not isinstance(value, str):
        raise GiftError(f"bad-{field}", f"{field} 必须是文字")
    text = " ".join(value.split()).strip()
    if len(text) > limit:
        raise GiftError(f"long-{field}", f"{field} 最多 {limit} 个字")
    return text


class GiftStore:
    def __init__(self, root: Path, ttl_days: int = TTL_DAYS):
        self.root = Path(root)
        self.gifts_dir = self.root / "data" / "gifts"
        self.media_dir = self.root / "data" / "media"
        self.uploads_dir = self.root / "data" / "uploads"
        for d in (self.gifts_dir, self.media_dir, self.uploads_dir):
            d.mkdir(parents=True, exist_ok=True)
        self.ttl = timedelta(days=ttl_days)

    # ---------- ID 与路径 ----------

    def new_id(self, prefix: str = "") -> str:
        while True:
            gid = prefix + "".join(secrets.choice(ALPHABET) for _ in range(ID_LEN))
            if not (self.gifts_dir / f"{gid}.json").exists():
                return gid

    def _record_path(self, gid: str) -> Path:
        return self.gifts_dir / f"{gid}.json"

    def gift_dir(self, gid: str) -> Path:
        return self.media_dir / gid

    # ---------- 上传的临时图片 ----------

    def save_upload(self, data: bytes) -> dict:
        jpeg, (w, h) = media.probe_upload(data)
        token = self.new_id("u")
        media.save_bytes(self.uploads_dir / f"{token}.jpg", jpeg)
        return {
            "upload": token,
            "src": f"/uploads/{token}.jpg",
            "thumb": f"/uploads/{token}.jpg",
            "w": w,
            "h": h,
        }

    def upload_file(self, token: str) -> Path:
        if not token or not token.startswith("u") or len(token) != ID_LEN + 1:
            raise GiftError("bad-upload", "图片编号不合法")
        path = self.uploads_dir / f"{token}.jpg"
        if not path.exists():
            raise GiftError("missing-upload", "图片已经不在了，请重新上传")
        return path

    # ---------- 创建 / 读取 ----------

    def create(self, payload: dict) -> dict:
        if not isinstance(payload, dict):
            raise GiftError("bad-body", "请求内容不对")
        recipient = _clean_text(payload.get("recipient"), RECIPIENT_LIMIT, "recipient")
        title = _clean_text(payload.get("title"), TITLE_LIMIT, "title") or "Merry Christmas"
        greeting = _clean_text(payload.get("greeting"), GREETING_LIMIT, "greeting")
        theme = payload.get("theme") or "frost"
        if not isinstance(theme, str) or not theme:
            raise GiftError("bad-theme", "主题不合法")
        track = payload.get("track")
        if track is not None and not isinstance(track, str):
            raise GiftError("bad-track", "背景音乐不合法")
        if isinstance(track, str) and track:
            # 前端可能传文件名（angel.mp3），统一存成 id（angel）
            track = track.strip()
            if track.endswith(".mp3"):
                track = track[:-4]

        raw_photos = payload.get("photos") or []
        if not isinstance(raw_photos, list):
            raise GiftError("bad-photos", "照片列表不对")
        if len(raw_photos) > MAX_PHOTOS:
            raise GiftError("too-many-photos", f"最多 {MAX_PHOTOS} 张照片")

        gid = self.new_id("g")
        out_dir = self.gift_dir(gid)
        out_dir.mkdir(parents=True, exist_ok=True)
        photos = []
        try:
            for i, item in enumerate(raw_photos):
                if not isinstance(item, dict):
                    raise GiftError("bad-photos", "照片列表不对")
                token = item.get("upload")
                caption = _clean_text(item.get("caption"), CAPTION_LIMIT, "caption")
                data = self.upload_file(token).read_bytes()
                jpeg, (w, h) = media.make_card(data)
                name = f"p{i}.jpg"
                media.save_bytes(out_dir / name, jpeg)
                photos.append(
                    {
                        "src": f"/media/{gid}/{name}",
                        "caption": caption,
                        "w": w,
                        "h": h,
                    }
                )
        except Exception:
            shutil.rmtree(out_dir, ignore_errors=True)
            raise

        created = _now()
        record = {
            "id": gid,
            "created_at": _iso(created),
            "expires_at": _iso(created + self.ttl),
            "recipient": recipient,
            "title": title,
            "greeting": greeting,
            "theme": theme,
            "track": track,
            "photos": photos,
        }
        self._write(record)
        return record

    def _write(self, record: dict) -> None:
        path = self._record_path(record["id"])
        tmp = path.with_suffix(".json.tmp")
        tmp.write_text(json.dumps(record, ensure_ascii=False, indent=2), encoding="utf-8")
        tmp.replace(path)

    def get(self, gid: str) -> dict:
        if not isinstance(gid, str) or len(gid) != ID_LEN + 1 or not gid.startswith("g"):
            raise GiftError("not-found", "没有这份礼物")
        path = self._record_path(gid)
        if not path.exists():
            raise GiftError("not-found", "没有这份礼物")
        record = json.loads(path.read_text(encoding="utf-8"))
        if _parse(record["expires_at"]) < _now():
            self.remove(gid)
            raise GiftError("expired", "这份礼物已经过期了")
        return record

    def remove(self, gid: str) -> None:
        shutil.rmtree(self.gift_dir(gid), ignore_errors=True)
        self._record_path(gid).unlink(missing_ok=True)

    # ---------- 清理 ----------

    def cleanup(self) -> dict:
        """删掉过期礼物与超时的临时上传，返回删了多少。"""
        now = _now()
        removed_gifts = 0
        for path in self.gifts_dir.glob("*.json"):
            try:
                record = json.loads(path.read_text(encoding="utf-8"))
                if _parse(record["expires_at"]) < now:
                    self.remove(path.stem)
                    removed_gifts += 1
            except (OSError, ValueError, KeyError):
                continue
        removed_uploads = 0
        for path in self.uploads_dir.glob("*.jpg"):
            try:
                age = now.timestamp() - path.stat().st_mtime
            except OSError:
                continue
            if age > UPLOAD_TTL.total_seconds():
                path.unlink(missing_ok=True)
                removed_uploads += 1
        return {"gifts": removed_gifts, "uploads": removed_uploads}

    def stats(self) -> dict:
        return {
            "gifts": len(list(self.gifts_dir.glob("*.json"))),
            "uploads": len(list(self.uploads_dir.glob("*.jpg"))),
            "ttl_days": self.ttl.days,
        }
