"""圣诞树礼物：Flask 入口。

用法：
    python app.py                 # http://127.0.0.1:5000
    python app.py --tunnel        # 额外开一条 cloudflared 隧道，拿到 https 公网地址
"""

from __future__ import annotations

import argparse
import json
import os
import time
from datetime import timezone
from pathlib import Path

from flask import Flask, Response, abort, jsonify, redirect, render_template, request, send_file, send_from_directory

from tree import layout as layout_mod
from tree import bundle
from tree import gesture, palette
from tree.gifts import GiftError, GiftStore

ROOT = Path(__file__).resolve().parent
LAYOUT = ROOT / "static" / "assets" / "layout.json"
TRACKS = ROOT / "static" / "audio" / "tracks.json"
DEFAULT_TRACKS = ROOT / "static" / "audio"


def ensure_layout() -> Path:
    """布局是构建产物：不存在就现算一份，保证 clone 下来直接能跑。"""
    if not LAYOUT.exists() or os.environ.get("TREE_REBUILD"):
        layout_mod.write(LAYOUT)
    return LAYOUT


def load_tracks() -> list[dict]:
    """背景音乐清单：只列真实存在的文件，缺了就当没有。"""
    if not TRACKS.exists():
        return []
    import json

    items = json.loads(TRACKS.read_text(encoding="utf-8"))
    out = []
    for item in items:
        path = DEFAULT_TRACKS / item["file"]
        if path.exists():
            item = dict(item)
            item["size"] = path.stat().st_size
            item["url"] = f"/static/audio/{item['file']}"
            out.append(item)
    return out


def error(code: str, message: str, status: int = 400):
    return jsonify({"error": code, "message": message}), status


class _GestureSlot:
    """懒加载的手势追踪器：没人用就不碰摄像头。"""

    def __init__(self) -> None:
        self._tracker = None

    @property
    def instance(self):
        if self._tracker is None:
            self._tracker = gesture.GestureTracker()
        return self._tracker

    def start(self) -> None:
        self.instance.start()

    def stop(self) -> None:
        if self._tracker is not None:
            self._tracker.stop()

    @property
    def running(self) -> bool:
        return bool(self._tracker and self._tracker.running)

    @property
    def error(self) -> str:
        return self._tracker.error if self._tracker else ""

    def state(self) -> dict:
        return self._tracker.state if self._tracker else {"hand": False}


def create_app(store_dir: Path | None = None) -> Flask:
    app = Flask(__name__)
    app.config["MAX_CONTENT_LENGTH"] = 64 * 1024 * 1024
    app.config["TEMPLATES_AUTO_RELOAD"] = True
    app.config["SEND_FILE_MAX_AGE_DEFAULT"] = 0
    ensure_layout()

    store = GiftStore(store_dir or ROOT)
    app.extensions["gift_store"] = store
    app.extensions["gift_store"].cleanup()

    # ---------- 页面 ----------

    @app.get("/")
    def index():
        return render_template("editor.html", themes=palette.all_themes(), tracks=load_tracks())

    @app.get("/view")
    def view():
        return render_template("view.html", themes=palette.all_themes())

    @app.get("/g/<gid>")
    def share(gid: str):
        try:
            record = store.get(gid)
        except GiftError as exc:
            return render_template("expired.html", message=exc.message), 404
        return render_template(
            "view.html",
            themes=palette.all_themes(),
            gift_id=record["id"],
            share_url=request.url,
        )

    @app.get("/g/<gid>/offline")
    def offline(gid: str):
        """把这份礼物打包成一个可以双击打开的离线 HTML。"""
        try:
            record = store.get(gid)
        except GiftError as exc:
            return render_template("expired.html", message=exc.message), 404
        page = render_template("view.html", themes=palette.all_themes())
        try:
            html = bundle.build_html(
                page=page,
                gift=record,
                store=store,
                static_dir=ROOT / "static",
                layout=json.loads(LAYOUT.read_text(encoding="utf-8")),
                themes=palette.all_themes(),
                tracks=load_tracks(),
            )
        except bundle.BundleError as exc:
            return jsonify({"error": "bundle-failed", "message": str(exc)}), 400
        headers = {
            "Content-Disposition": f'attachment; filename="christmas-tree-{gid}.html"',
            "Cache-Control": "no-store",
        }
        return Response(html, mimetype="text/html; charset=utf-8", headers=headers)

    # ---------- 静态资源 ----------

    @app.get("/api/layout")
    def api_layout():
        return send_file(LAYOUT, mimetype="application/json", max_age=31536000)

    @app.get("/api/themes")
    def api_themes():
        """所有预设主题（编辑器与收礼页都用这份列表）。"""
        return jsonify(palette.all_themes())

    @app.get("/api/themes/<tid>")
    def api_theme(tid: str):
        """解析一套主题；给 main 就按自定义主色推导整套配色。"""
        main = request.args.get("main")
        try:
            return jsonify(palette.resolve(tid, main))
        except ValueError as exc:
            return error("bad-theme", str(exc)), 400

    @app.get("/api/tracks")
    def api_tracks():
        return jsonify(load_tracks())

    @app.get("/uploads/<name>")
    def upload_file(name: str):
        return send_from_directory(store.uploads_dir, name, max_age=3600)

    @app.get("/media/<gid>/<name>")
    def media_file(gid: str, name: str):
        folder = store.gift_dir(gid)
        if not folder.exists():
            abort(404)
        return send_from_directory(folder, name, max_age=86400 * 30)

    # ---------- 接口 ----------

    @app.post("/api/upload")
    def api_upload():
        file = request.files.get("photo")
        if file is None:
            return error("no-file", "没有收到图片")
        data = file.read()
        try:
            info = store.save_upload(data)
        except Exception as exc:  # noqa: BLE001 - 图片坏了统一 400
            return error("bad-photo", str(exc))
        return jsonify(info), 201

    @app.post("/api/gifts")
    def api_create_gift():
        payload = request.get_json(silent=True)
        try:
            record = store.create(payload or {})
        except GiftError as exc:
            return error(exc.code, exc.message)
        return (
            jsonify(
                {
                    "id": record["id"],
                    "url": f"/g/{record['id']}",
                    "expires_at": record["expires_at"],
                }
            ),
            201,
        )

    @app.get("/api/gifts/<gid>")
    def api_get_gift(gid: str):
        try:
            record = store.get(gid)
        except GiftError as exc:
            status = 410 if exc.code == "expired" else 404
            return error(exc.code, exc.message, status)
        return jsonify(record)

    @app.get("/api/qr")
    def api_qr():
        """把分享链接画成二维码，方便手机上直接扫。"""
        text = (request.args.get("text") or "").strip()
        if not text or len(text) > 1500:
            return error("bad-request", "缺少要编码的文本", 400)
        try:
            import qrcode
            from io import BytesIO
        except ImportError:  # pragma: no cover - 依赖缺失
            return error("no-qrcode", "没装 qrcode：pip install qrcode", 503)
        image = qrcode.make(text, border=2, box_size=7)
        buffer = BytesIO()
        image.save(buffer, format="PNG")
        return Response(buffer.getvalue(), mimetype="image/png",
                        headers={"Cache-Control": "no-store"})

    @app.get("/api/stats")
    def api_stats():
        return jsonify(store.stats())

    @app.get("/api/health")
    def health():
        return jsonify({"ok": True, "branches": len(_cache()["branches"])})

    # --------------------------------------------------------------- 手势（Python 端识别）
    tracker = _GestureSlot()
    app.extensions["gesture"] = tracker

    @app.get("/api/gesture/status")
    def gesture_status():
        ok, why = gesture.availability()
        active = tracker.running
        if not ok:
            message = why
        elif active:
            message = "手势已开启"
        else:
            message = "用 python app.py --gesture 启动，或点下面的按钮打开摄像头"
        return jsonify({
            "available": ok,
            "running": active,
            "message": message,
            "camera": tracker.instance.camera if active else 0,
            "error": tracker.error,
        })

    @app.post("/api/gesture/start")
    def gesture_start():
        ok, why = gesture.availability()
        if not ok:
            return error("unavailable", why, 503)
        try:
            tracker.start()
        except gesture.GestureError as exc:
            return error("camera", str(exc), 503)
        return jsonify({"running": True, "message": "把手抬到镜头前"})

    @app.post("/api/gesture/stop")
    def gesture_stop():
        tracker.stop()
        return jsonify({"running": False})

    @app.get("/api/gesture/stream")
    def gesture_stream():
        """MJPEG 小窗：摄像头画面，浏览器用 <img> 直接显示。"""
        def gen():
            boundary = b"--frame\r\n"
            while True:
                inst = tracker.instance
                frame = inst.jpeg if inst else b""
                if not frame:
                    time.sleep(0.2)
                    continue
                yield (boundary + b"Content-Type: image/jpeg\r\nContent-Length: "
                       + str(len(frame)).encode() + b"\r\n\r\n" + frame + b"\r\n")
                time.sleep(0.035)

        return Response(gen(), mimetype="multipart/x-mixed-replace; boundary=frame")

    @app.get("/api/gesture/state")
    def gesture_state():
        return jsonify(tracker.state())

    @app.errorhandler(413)
    def too_large(_exc):
        return error("too-large", "上传内容太大了", 413)

    return app


_cache_value: dict = {}


def _cache() -> dict:
    if not _cache_value:
        import json

        _cache_value.update(json.loads(LAYOUT.read_text(encoding="utf-8")))
    return _cache_value


app = create_app()


def main() -> None:
    parser = argparse.ArgumentParser(description="圣诞树礼物")
    parser.add_argument("--port", type=int, default=int(os.environ.get("PORT", 5000)))
    parser.add_argument("--tunnel", action="store_true", help="开一条 cloudflared 隧道")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--gesture", action="store_true", help="启动摄像头手势识别（本机处理）")
    args = parser.parse_args()

    if args.tunnel:
        from tree import tunnel

        proc = tunnel.start(args.port)
        print(f"[tunnel] {proc.url}  ->  http://127.0.0.1:{args.port}")
        print(f"[tunnel] 用手机扫码或直接打开这个 https 地址即可（关闭窗口后失效）")
    if args.gesture:
        ok, why = gesture.availability()
        if not ok:
            print(f"[gesture] 暂时用不了：{why}")
        else:
            try:
                app.extensions["gesture"].start()
                print("[gesture] 摄像头已就绪，把手抬到镜头前")
            except gesture.GestureError as exc:
                print(f"[gesture] 启动失败：{exc}")

    app.run(host=args.host, port=args.port, debug=True, use_reloader=not args.tunnel)


if __name__ == "__main__":
    main()





