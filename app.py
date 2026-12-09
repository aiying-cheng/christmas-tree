"""圣诞树礼物：Flask 入口。

用法：
    python app.py                 # http://127.0.0.1:5000
    python app.py --tunnel        # 额外开一条 cloudflared 隧道，拿到 https 公网地址
"""

from __future__ import annotations

import argparse
import hashlib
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


def _is_local_request() -> bool:
    """局域网/本机访问时带宽充足，直接放完整曲目。"""
    try:
        host = (request.host or "").split(":")[0]
    except Exception:
        return False
    return host in {"127.0.0.1", "localhost", "::1"} or host.startswith("192.168.") or host.startswith("10.")


def load_tracks(prefer_full: bool | None = None) -> list[dict]:
    """背景音乐清单：只列真实存在的文件，缺了就当没有。"""
    if prefer_full is None:
        prefer_full = _is_local_request()
    if not TRACKS.exists():
        return []
    import json

    items = json.loads(TRACKS.read_text(encoding="utf-8"))
    out = []
    for item in items:
        path = DEFAULT_TRACKS / item["file"]
        if path.exists():
            item = dict(item)
            loop = DEFAULT_TRACKS / "loop" / item["file"]
            # 线上优先用 48 秒循环短版：完整曲目最大 10MB，PythonAnywhere 免费实例
            # 带宽只有 ~14KB/s，流式播放必然断续；短版 190KB 十几秒就能整段下完。
            use_loop = loop.exists() and not prefer_full
            src = loop if use_loop else path
            item["size"] = src.stat().st_size
            item["full_size"] = path.stat().st_size
            item["loop"] = use_loop
            item["url"] = f"/static/audio/loop/{item['file']}" if use_loop else f"/audio/{item['file']}"
            item["file_url"] = f"/audio/{item['file']}"
            out.append(item)
    return out


_PUBLIC_BASE = ""


def set_public_base(url: str) -> None:
    """--tunnel 拿到公网地址后写进这里，分享链接就用它。"""
    global _PUBLIC_BASE
    _PUBLIC_BASE = (url or "").rstrip("/")


def lan_ip() -> str:
    """本机在局域网里的地址（手机要访问的就是它）。"""
    import socket

    try:
        sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        sock.connect(("8.8.8.8", 80))
        ip = sock.getsockname()[0]
        sock.close()
        return ip
    except OSError:
        return "127.0.0.1"


def public_base() -> str:
    """生成分享链接用的前缀：从 127.0.0.1 打开制作台时，自动换成局域网地址。"""
    if _PUBLIC_BASE:
        return _PUBLIC_BASE
    host, _, port = request.host.partition(":")
    host = host.lower()
    scheme = request.environ.get("wsgi.url_scheme", "http")
    if host in {"127.0.0.1", "localhost", "::1", "[::1]"}:
        suffix = f":{port}" if port and port.isdigit() else ""
        return f"{scheme}://{lan_ip()}{suffix}"
    return request.host_url.rstrip("/")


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

    def diagnostics(self) -> dict:
        if self._tracker is None:
            ok, why = gesture.availability()
            return {
                "available": ok,
                "running": False,
                "backend": "",
                "camera_index": 0,
                "fps_measured": 0.0,
                "frames": 0,
                "last_frame_ts": 0.0,
                "model_present": gesture.MODEL_PATH.exists(),
                "read_ms": 0.0,
                "infer_ms": 0.0,
                "jpeg_ms": 0.0,
                "error": "" if ok else why,
            }
        return self._tracker.diagnostics()


_ASSET_V = {"stamp": "", "at": 0.0}


def asset_version() -> str:
    """静态资源版本号：内容一改就变，用来给 JS/CSS 打 ?v= 破缓存。"""
    now = time.time()
    if _ASSET_V["stamp"] and now - _ASSET_V["at"] < 3:
        return _ASSET_V["stamp"]
    h = hashlib.sha1()
    for path in sorted((ROOT / "static").rglob("*")):
        if path.suffix in {".js", ".css"} and path.is_file():
            st = path.stat()
            h.update(f"{path.name}:{int(st.st_mtime)}:{st.st_size}".encode())
    _ASSET_V["stamp"] = h.hexdigest()[:8]
    _ASSET_V["at"] = now
    return _ASSET_V["stamp"]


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
            share_url=f"{public_base()}/g/{gid}",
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

    @app.get("/audio/<path:filename>")
    def audio_file(filename: str):
        """音频走 Flask：PythonAnywhere 的静态服务不发 Accept-Ranges，
        浏览器就没法流式播放 / 循环，会卡顿甚至停住。conditional=True 让 Range 生效。"""
        folder = DEFAULT_TRACKS
        if not (folder / filename).is_file():
            abort(404)
        return send_from_directory(folder, filename, conditional=True, max_age=86400 * 7)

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
                    "url": f"{public_base()}/g/{record['id']}",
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
        """MJPEG 小窗：后台线程只保留最新一帧 JPEG，这里按约 30fps 吐当前帧。

        客户端断开（生成器被 close）就立即结束，不长期占线程；
        连续取不到帧或吐满 N 帧也会自己收尾，支持任意次重连。
        """
        boundary = b"--frame\r\n"
        max_idle = 3.0       # 连续 3 秒没有新帧就结束
        max_frames = 12000   # 最多约 6~7 分钟，之后由前端重连

        def gen():
            count = 0
            idle = 0.0
            try:
                while count < max_frames:
                    inst = tracker.instance
                    frame = inst.jpeg if inst else b""
                    if not frame:
                        idle += 0.04
                        if idle >= max_idle:
                            break
                        time.sleep(0.04)
                        continue
                    idle = 0.0
                    count += 1
                    yield (boundary + b"Content-Type: image/jpeg\r\nContent-Length: "
                           + str(len(frame)).encode() + b"\r\n\r\n" + frame + b"\r\n")
                    time.sleep(0.033)
            finally:
                # 客户端刷新/隐藏/关闭时，Werkzeug 会 close 生成器，走到这里结束
                pass

        return Response(gen(), mimetype="multipart/x-mixed-replace; boundary=frame")

    @app.get("/api/gesture/state")
    def gesture_state():
        return jsonify(tracker.state())

    @app.get("/api/gesture/diagnostics")
    def gesture_diagnostics():
        return jsonify(tracker.diagnostics())

    @app.errorhandler(413)
    def too_large(_exc):
        return error("too-large", "上传内容太大了", 413)

    @app.context_processor
    def inject_asset_v():
        return {"asset_v": asset_version()}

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
    parser.add_argument("--host", default="0.0.0.0", help="0.0.0.0 = 局域网可见，手机才能打开")
    parser.add_argument("--gesture", action="store_true", help="启动摄像头手势识别（本机处理）")
    parser.add_argument("--https", action="store_true", help="用自签证书开 https（手机端手势必须）")
    args = parser.parse_args()

    if args.tunnel:
        # 首选 serveo（系统自带 ssh，不用下载任何东西）；cloudflared 装了也能用
        url = ""
        try:
            from tree import tunnel_ssh

            def _changed(new_url: str) -> None:
                set_public_base(new_url)
                print(f"[tunnel] 断开后已重连：{new_url}（分享链接跟着自动更新）")

            served = tunnel_ssh.start(args.port, on_change=_changed)
            url = served.url
            print(f"[tunnel] serveo: {url}")
        except Exception as exc:
            print(f"[tunnel] serveo 不可用：{exc}")
        if not url:
            try:
                from tree import tunnel

                proc = tunnel.start(args.port)
                url = proc.url
                print(f"[tunnel] cloudflared: {url}")
            except Exception as exc:
                print(f"[tunnel] cloudflared 也不可用：{exc}")
        if url:
            set_public_base(url)
            print(f"[tunnel] 分享链接会直接用它（真实 https 证书，手机不会弹安全警告）")
            print(f"[tunnel] 关掉这个窗口链接就失效")
        else:
            print("[tunnel] 没拿到公网地址，退回局域网：手机要连同一个 Wi-Fi")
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

    ssl_ctx = None
    if args.https:
        from tree import tls

        ssl_ctx = tls.context()
        print(f"[https] 自签证书已就绪（手机首次打开会提示不安全，点「继续访问」即可）")

    scheme = "https" if args.https else "http"
    if args.host == "0.0.0.0":
        print(f"[local] {scheme}://{lan_ip()}:{args.port}  ← 手机用这个（同一个 Wi-Fi）")
    app.run(
        host=args.host,
        port=args.port,
        debug=True,
        use_reloader=not args.tunnel,
        ssl_context=ssl_ctx,
    )


if __name__ == "__main__":
    main()
