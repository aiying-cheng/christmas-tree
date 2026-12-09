"""把一份礼物打包成一个可以双击打开的离线 HTML。

参考项目 Octy-10/xmas 也提供这个能力，我们用自己的方式实现：整棵树的布局、
主题、照片、音乐全部内嵌进同一个 HTML 文件，朋友收到后不需要服务器、不需要
网络，双击就能看到完整的圣诞树。

实现上只做三件事（都用纯 Python 的字符串处理完成，不引入打包工具）：

1. 把 static/js 下几个 ES module 按依赖顺序拼成一段脚本，去掉 import/export；
2. 把照片、音乐读成 base64 的 data URL；
3. 把一段完整的配置 JSON 塞进页面里的 #xmas-config。
"""

from __future__ import annotations

import base64
import json
import mimetypes
import re
from pathlib import Path

# 依赖顺序很重要：被依赖的放前面（app-view 最后，它用到其余四个）
JS_ORDER = ("scene.js", "scene-gl.js", "audio.js", "gesture.js", "app-view.js")

_IMPORT_RE = re.compile(r"^[ \t]*import[ \t][^;\n]*;[ \t]*\n", re.M)
_EXPORT_RE = re.compile(r"^([ \t]*)export[ \t]+(?=(?:async[ \t]+)?(?:function|const|let|var|class)\b)", re.M)
_CONFIG_RE = re.compile(
    r'(<script type="application/json" id="xmas-config">)(.*?)(</script>)', re.S
)
_ENTRY_RE = re.compile(r"await import\('/static/js/app-view\.js(?:\?[^']*)?'\);")

DATA_URL_LIMIT = 30 * 1024 * 1024  # 单文件上限，和分享接口保持一致


class BundleError(RuntimeError):
    """打包失败（缺文件、太大等）。"""


_AWAIT_IMPORT_RE = re.compile(r"const \{[^}]*\} = await import\([^)]*\);", re.S)
_EXPORT_NAME_RE = re.compile(
    r"^[ \t]*export[ \t]+(?:async[ \t]+)?(?:function|const|let|var|class)[ \t]+([A-Za-z_$][\w$]*)",
    re.M,
)


_LOCAL_GESTURE_STUB = (
    "const startLocalGesture = () => false, clientGestureSupported = () => false, "
    "insecureReason = () => '离线单文件里不能开摄像头', warmUpModel = () => {};"
)


def read_js(static_dir: Path) -> str:
    """把几个 module 拼成一段脚本。

    每个文件各自包一层立即执行函数，只把 export 的名字交出来：
    否则几个文件里的 TAU / clamp 之类的同名变量会在同一个作用域里打架。
    """
    chunks: list[str] = []
    for name in JS_ORDER:
        path = Path(static_dir) / "js" / name
        if not path.is_file():
            raise BundleError(f"缺少脚本：{name}")
        src = path.read_text(encoding="utf-8")
        exported = _EXPORT_NAME_RE.findall(src)
        src = _IMPORT_RE.sub("", src)
        # 离线包里没有 module 上下文：import.meta.url 会直接 SyntaxError
        src = src.replace("new URL(import.meta.url).search", "''")
        src = src.replace("import.meta.url", "location.href")
        # 离线包里没有 module 上下文：顶层 await import(...) 会 SyntaxError。
        # 这里逐行丢掉那行解构，并在文件开头补一份桩函数——离线包本来就不做摄像头手势。
        kept, needed_stub = [], False
        for line in src.splitlines():
            if "= await import(" in line:
                # gesture-local 的四个名字没有内联来源，得补桩；
                # 其它模块（scene/audio/gesture…）在前面已经作为顶层 const 内联过，直接删掉这一行即可。
                if "gesture-local.js" in line:
                    needed_stub = True
                continue
            kept.append(line)
        src = "\n".join(kept)
        if needed_stub:
            src = _LOCAL_GESTURE_STUB + "\n" + src
        src = _EXPORT_RE.sub(r"\1", src)
        src = src.strip()
        if exported:
            names = ", ".join(exported)
            chunks.append(
                f"/* ---------- {name} ---------- */\n"
                f"const {{ {names} }} = (() => {{\n{src}\nreturn {{ {names} }};\n}})();\n"
            )
        else:
            chunks.append(
                f"/* ---------- {name} ---------- */\n(() => {{\n{src}\n}})();\n"
            )
    return "\n".join(chunks)


def data_url(path: Path, mime: str | None = None) -> str:
    raw = Path(path).read_bytes()
    kind = mime or mimetypes.guess_type(str(path))[0] or "application/octet-stream"
    return f"data:{kind};base64,{base64.b64encode(raw).decode('ascii')}"


def media_src(store, src: str) -> str | None:
    """把记录里的 /media/<id>/p0.jpg 换成 data URL。"""
    if not src:
        return None
    rel = src.lstrip("/")
    path = Path(store.root) / rel
    if rel.startswith("media/"):
        path = Path(store.root) / rel
    if not path.is_file():
        return None
    return data_url(path, "image/jpeg")


def build_html(
    *,
    page: str,
    gift: dict,
    store,
    static_dir: Path,
    layout: dict,
    themes: list[dict],
    tracks: list[dict],
    base_tracks: list[dict] | None = None,
) -> str:
    """page 是已经渲染好的 view.html（Jinja 已展开）。"""
    photos = []
    for item in gift.get("photos", []):
        src = media_src(store, item.get("src", ""))
        if not src:
            continue
        photos.append({"src": src, "caption": item.get("caption", ""), "w": item["w"], "h": item["h"]})

    # 音乐：只内嵌被选中的那首，避免整个曲库塞进来
    offline_tracks: list[dict] = []
    chosen = gift.get("track")
    if chosen:
        for track in tracks:
            if track.get("id") != chosen:
                continue
            path = Path(static_dir) / "audio" / "loop" / Path(track["file"]).name
            if not path.is_file():
                path = Path(static_dir) / "audio" / Path(track["file"]).name
            if path.is_file():
                offline_tracks.append(
                    {
                        "id": track["id"],
                        "title": track.get("title", ""),
                        "url": data_url(path, "audio/mpeg"),
                        "size": path.stat().st_size,
                    }
                )
            break

    offline_gift = {
        "id": gift.get("id", ""),
        "recipient": gift.get("recipient", ""),
        "greeting": gift.get("greeting", ""),
        "title": gift.get("title", "") or "Merry Christmas",
        "theme": gift.get("theme", "frost"),
        "track": chosen if offline_tracks else "",
        "photos": photos,
        "created_at": gift.get("created_at", ""),
    }

    config = {
        "themes": themes,
        "gift": offline_gift,
        "layout": layout,
        "tracks": offline_tracks,
        "giftId": "",
        "shareUrl": "",
        "defaultTheme": offline_gift["theme"],
        "debug": False,
        "offline": True,
    }
    payload = json.dumps(config, ensure_ascii=False, separators=(",", ":"))
    # </script> 出现在 JSON 里会提前结束标签
    payload = payload.replace("</", "<\\/")

    html = _CONFIG_RE.sub(lambda m: m.group(1) + payload + m.group(3), page, count=1)
    html = _inline_css(html, Path(static_dir))
    script = read_js(static_dir)
    html = _ENTRY_RE.sub(lambda m: "", html)
    html = html.replace(
        "</body>",
        "  <script type=\"module\">\n" + script + "\n  </script>\n</body>",
        1,
    )

    if len(html.encode("utf-8")) > DATA_URL_LIMIT:
        raise BundleError("这份礼物打包后太大了（超过 30MB），试着少放几张照片")
    title = offline_gift.get("recipient") or "你"
    html = html.replace("<title>", f"<title>给{title}的圣诞树 · ", 1)
    return html


_CSS_LINK_RE = re.compile(
    r'<link[^>]+rel="stylesheet"[^>]+href="(/static/[^"]+\.css)"[^>]*>',
    re.IGNORECASE,
)


def _inline_css(html: str, static_dir: Path) -> str:
    """把 /static 下的样式表（含内嵌字体）直接塞进页面，离线双击才有同样的排版。"""

    def repl(match: re.Match) -> str:
        rel = match.group(1).lstrip("/")
        path = static_dir.parent / rel
        if not path.is_file():
            return ""
        return "<style>/* %s */\n%s\n</style>" % (rel, path.read_text(encoding="utf-8"))

    return _CSS_LINK_RE.sub(repl, html)
