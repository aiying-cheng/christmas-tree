"""cloudflared 快速隧道：把本机 127.0.0.1 的服务临时暴露成一个 https 地址。

为什么一定要 https：浏览器的摄像头（getUserMedia）只在安全上下文里可用，
手机上通过局域网 http://192.168.x.x 打开是拿不到手势的。
"""

from __future__ import annotations

import os
import platform
import re
import shutil
import subprocess
import sys
import threading
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
TOOLS = ROOT / "tools"
URL_RE = re.compile(r"https://[a-z0-9-]+\.trycloudflare\.com")
GITHUB_LATEST = "https://github.com/cloudflare/cloudflared/releases/latest/download/"


class TunnelError(RuntimeError):
    pass


def _binary_name() -> str:
    if platform.system() == "Windows":
        return "cloudflared.exe"
    return "cloudflared"


def find_cloudflared() -> Path | None:
    """先找 PATH，再找项目里的 tools/cloudflared.exe。"""
    found = shutil.which("cloudflared") or shutil.which("cloudflared.exe")
    if found:
        return Path(found)
    local = TOOLS / _binary_name()
    return local if local.exists() else None


def download(dest: Path | None = None) -> Path:
    """从 GitHub 下最新的 cloudflared（约 40MB）。失败时给出明确的手动安装提示。"""
    import urllib.request

    dest = dest or (TOOLS / _binary_name())
    dest.parent.mkdir(parents=True, exist_ok=True)
    name = "cloudflared-windows-amd64.exe" if platform.system() == "Windows" else (
        "cloudflared-linux-amd64" if platform.system() == "Linux" else "cloudflared-darwin-amd64"
    )
    # GitHub 直连在国内经常卡在 0 字节，依次试官方和几个镜像
    candidates = [
        GITHUB_LATEST + name,
        "https://ghproxy.net/https://github.com/cloudflare/cloudflared/releases/latest/download/" + name,
        "https://gh-proxy.com/https://github.com/cloudflare/cloudflared/releases/latest/download/" + name,
    ]
    last: Exception | None = None
    for url in candidates:
        print(f"[tunnel] 正在下载 {url}")
        try:
            with urllib.request.urlopen(url, timeout=180) as resp, dest.open("wb") as fh:
                shutil.copyfileobj(resp, fh)
            if dest.stat().st_size > 5_000_000:
                return dest
            print("[tunnel] 这个源下回来的文件不对，换下一个")
        except Exception as exc:  # noqa: BLE001
            last = exc
            print(f"[tunnel] 这个源不行：{exc}")
    raise TunnelError(
        "下载 cloudflared 失败，请手动安装后重试（winget install Cloudflare.cloudflared）"
    ) from last
    if os.name != "nt":
        dest.chmod(0o755)
    return dest


class Tunnel:
    def __init__(self, proc: subprocess.Popen, url: str):
        self.proc = proc
        self.url = url

    def stop(self) -> None:
        try:
            self.proc.terminate()
        except Exception:  # noqa: BLE001
            pass


def start(port: int, timeout: float = 40.0) -> Tunnel:
    binary = find_cloudflared()
    if binary is None:
        raise TunnelError(
            "没找到 cloudflared。装一个再试：winget install Cloudflare.cloudflared\n"
            "或者 python -c \"from tree import tunnel; tunnel.download()\""
        )
    proc = subprocess.Popen(
        [str(binary), "tunnel", "--url", f"http://127.0.0.1:{port}", "--no-autoupdate"],
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        text=True,
        encoding="utf-8",
        errors="replace",
        bufsize=1,
        creationflags=subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0,
    )

    found: dict[str, str] = {}
    ready = threading.Event()

    def pump() -> None:
        assert proc.stdout is not None
        for line in proc.stdout:
            match = URL_RE.search(line)
            if match and not found:
                found["url"] = match.group(0)
                ready.set()
            if os.environ.get("TREE_TUNNEL_VERBOSE"):
                sys.stdout.write(f"[cloudflared] {line}")
        ready.set()

    threading.Thread(target=pump, daemon=True).start()
    ready.wait(timeout)
    if "url" not in found:
        proc.terminate()
        raise TunnelError("cloudflared 没吐出公网地址，检查一下网络或防火墙")
    return Tunnel(proc, found["url"])
