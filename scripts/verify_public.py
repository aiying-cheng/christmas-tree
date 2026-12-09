"""部署后自检：给一个站点根地址，逐项检查关键路径。

用法：
    python scripts/verify_public.py https://xmas2026.pythonanywhere.com
    python scripts/verify_public.py http://127.0.0.1:5000

检查项：
  1. /api/health                     服务活着
  2. /api/themes                     主题列表（应为 5 个）
  3. /api/layout                     布局 JSON 能取到
  4. /                              制作台页面
  5. /static/css/fonts.css           静态资源
  6. /static/audio/ 第一首           音乐能取（HEAD）
  7. POST /api/gifts                 能创建分享
  8. /g/<id>                         分享页能打开
  9. /g/<id>/offline                 离线单文件能生成
 10. /api/gesture/status             手势状态（云上没有 mediapipe 应为 available=false）

只用标准库，云主机或本机都能跑。
"""

from __future__ import annotations

import json
import sys
import urllib.error
import urllib.request

TIMEOUT = 25


def call(method: str, url: str, payload: dict | None = None) -> tuple[int, bytes, dict]:
    data = None
    headers = {"User-Agent": "xmas-selftest/1.0"}
    if payload is not None:
        data = json.dumps(payload).encode()
        headers["Content-Type"] = "application/json"
    req = urllib.request.Request(url, data=data, method=method, headers=headers)
    try:
        with urllib.request.urlopen(req, timeout=TIMEOUT) as r:
            return r.status, r.read(), dict(r.headers)
    except urllib.error.HTTPError as e:
        return e.code, e.read(), dict(e.headers or {})


def small_png() -> bytes:
    # 1x1 红色 PNG，用来测上传
    import base64

    return base64.b64decode(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=="
    )


def main() -> int:
    if len(sys.argv) < 2:
        print(__doc__)
        return 1
    base = sys.argv[1].rstrip("/")
    ok = fail = 0

    def check(name: str, fn):
        nonlocal ok, fail
        try:
            good, detail = fn()
        except Exception as exc:  # noqa: BLE001
            good, detail = False, f"{type(exc).__name__}: {exc}"
        if good:
            ok += 1
            print(f"  [OK]   {name}  {detail}")
        else:
            fail += 1
            print(f"  [FAIL] {name}  {detail}")

    print(f"自检 {base}\n")

    check("health", lambda: (call("GET", base + "/api/health")[0] == 200, "200"))
    check("themes", lambda: _themes(base))
    check("layout", lambda: _json_ok(base + "/api/layout"))
    check("editor", lambda: (call("GET", base + "/")[0] == 200, "/"))
    check("fonts.css", lambda: (call("GET", base + "/static/css/fonts.css")[0] == 200, ""))
    check("audio", lambda: _audio(base))
    check("create gift", lambda: _create(base))
    check("gift page", lambda: _gift_page(base))
    check("offline html", lambda: _offline(base))
    check("gesture status", lambda: _gesture(base))

    print(f"\n{ok} 项通过，{fail} 项失败")
    return 0 if fail == 0 else 2


def _themes(base: str):
    status, body, _ = call("GET", base + "/api/themes")
    data = json.loads(body or b"[]")
    items = data["themes"] if isinstance(data, dict) else data
    return status == 200 and len(items) >= 5, f"{len(items)} 个主题"


def _json_ok(url: str):
    status, body, _ = call("GET", url)
    json.loads(body)
    return status == 200, f"{len(body) // 1024}KB"


def _audio(base: str):
    status, body, _ = call("GET", base + "/api/tracks")
    tracks = json.loads(body or b"[]")
    items = tracks["tracks"] if isinstance(tracks, dict) else tracks
    if not items:
        return False, "没有曲目"
    path = items[1].get("url") if len(items) > 1 else items[0].get("url")
    status, _, headers = call("HEAD", base + path)
    size = headers.get("Content-Length", "?")
    return status == 200, f"{path} {size}B"


def _upload(base: str) -> str:
    boundary = "----xmasselftest"
    body = (
        f"--{boundary}\r\n"
        'Content-Disposition: form-data; name="photo"; filename="t.png"\r\n'
        "Content-Type: image/png\r\n\r\n"
    ).encode() + small_png() + f"\r\n--{boundary}--\r\n".encode()
    req = urllib.request.Request(
        base + "/api/upload", data=body, method="POST",
        headers={"Content-Type": f"multipart/form-data; boundary={boundary}"},
    )
    with urllib.request.urlopen(req, timeout=TIMEOUT) as r:
        return json.loads(r.read())["upload"]


def _create(base: str):
    token = _upload(base)
    payload = {
        "recipient": "自检",
        "title": "Merry Christmas",
        "greeting": "这是一次自动自检。",
        "theme": "classic",
        "track": "merry-christmas-mr-lawrence.mp3",
        "photos": [{"upload": token, "caption": "自检"}],
    }
    status, body, _ = call("POST", base + "/api/gifts", payload)
    if status not in (200, 201):
        return False, f"HTTP {status} {body[:160]!r}"
    gift = json.loads(body)
    globals()["_GIFT"] = gift
    return True, gift["url"]


def _gift_page(base: str):
    gift = globals().get("_GIFT")
    if not gift:
        return False, "上一步没建成"
    status, body, _ = call("GET", f"{base}/g/{gift['id']}")
    return status == 200 and b"app-view" in body, f"{len(body) // 1024}KB"


def _offline(base: str):
    gift = globals().get("_GIFT")
    if not gift:
        return False, "上一步没建成"
    gid = gift["id"]
    status, body, _ = call("GET", f"{base}/g/{gid}/offline")
    return status == 200 and b"data:image" in body, f"{len(body) / 1e6:.2f}MB"


def _gesture(base: str):
    status, body, _ = call("GET", base + "/api/gesture/status")
    data = json.loads(body)
    return status == 200, f"available={data.get('available')} msg={data.get('message', '')[:30]}"


if __name__ == "__main__":
    sys.exit(main())
