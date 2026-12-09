"""免安装的公网隧道：用系统自带的 ssh 连 serveo.net，把本机端口映射成一个 https 地址。

为什么需要它：手机浏览器只在安全上下文（https / localhost）里允许调摄像头，
而局域网 http 地址在手机上拿不到手势；自签证书又会拦一次红页。
serveo 给的是真实证书的 https 域名，朋友用手机打开就能直接用手势，也不用装任何东西。

用法（在 app.py --tunnel 里自动调用）：
    t = start(port=5000, on_change=lambda url: print(url))
    print(t.url)
    t.stop()

注意两个坑（都踩过）：
1. `-R` 目标必须写 127.0.0.1，写 localhost 会先解析到 ::1，而 Flask 只监听 IPv4 → 一直 502。
2. 子进程的 stdin 必须保持打开：serveo 是在远程 shell 里挂端口的，stdin 一 EOF 隧道就断。
"""

from __future__ import annotations

import re
import shutil
import subprocess
import threading
import time
from pathlib import Path

URL_RE = re.compile(r"https://[a-z0-9.-]+\.serveousercontent\.com")
URL_FILE = Path(__file__).resolve().parent.parent / "data" / "tunnel_url.txt"


class TunnelError(RuntimeError):
    pass


def _ssh() -> str:
    found = shutil.which("ssh")
    if not found:
        raise TunnelError("没找到 ssh（Windows 一般自带 OpenSSH 客户端）")
    return found


class Tunnel:
    """一条会自我修复的 serveo 隧道。serveo 偶尔会断开，断了就自动重连。"""

    def __init__(self, spawn, url: str, on_change=None) -> None:
        self._spawn = spawn
        self._on_change = on_change
        self.proc: subprocess.Popen = spawn()
        self.url = url
        self._stopping = False
        self._restarts = 0
        threading.Thread(target=self._watch, daemon=True).start()

    def _watch(self) -> None:
        while not self._stopping:
            try:
                self.proc.wait()
            except Exception:  # pragma: no cover
                return
            if self._stopping:
                return
            for attempt in range(4):
                time.sleep(2 + attempt * 4)
                if self._stopping:
                    return
                try:
                    proc = self._spawn()
                    url = _wait_url(proc, 25)
                    self.proc = proc
                    self.url = url
                    self._restarts += 1
                    _remember(url)
                    if self._on_change:
                        self._on_change(url)
                    break
                except TunnelError:
                    continue
            else:
                return

    def stop(self) -> None:
        self._stopping = True
        try:
            self.proc.terminate()
        except Exception:  # pragma: no cover
            pass

    @property
    def alive(self) -> bool:
        return self.proc.poll() is None


def _remember(url: str) -> None:
    try:
        URL_FILE.parent.mkdir(parents=True, exist_ok=True)
        URL_FILE.write_text(url + "\n", encoding="utf-8")
    except OSError:
        pass


def _spawn(port: int, host: str) -> subprocess.Popen:
    cmd = [
        _ssh(),
        "-o", "StrictHostKeyChecking=no",
        "-o", "UserKnownHostsFile=NUL",
        "-o", "ServerAliveInterval=20",
        "-o", "ServerAliveCountMax=3",
        "-o", "ExitOnForwardFailure=yes",
        "-R", f"80:127.0.0.1:{port}",
        host,
    ]
    return subprocess.Popen(
        cmd,
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        text=True,
        encoding="utf-8",
        errors="replace",
        bufsize=1,
    )


def _wait_url(proc: subprocess.Popen, timeout: float) -> str:
    holder: dict[str, str] = {}
    ready = threading.Event()

    def reader() -> None:
        assert proc.stdout is not None
        for line in proc.stdout:
            if ready.is_set():
                continue
            match = URL_RE.search(line)
            if match:
                holder["url"] = match.group(0)
                ready.set()

    threading.Thread(target=reader, daemon=True).start()
    if not ready.wait(timeout):
        try:
            proc.terminate()
        except Exception:  # pragma: no cover
            pass
        raise TunnelError(
            "serveo 没有在 25 秒内返回地址。可能是到 serveo.net 的 22 端口不通，或者临时被限流。"
        )
    return holder["url"]


def start(port: int, timeout: float = 30.0, host: str = "serveo.net", on_change=None) -> Tunnel:
    """开一条（可自愈的）serveo 隧道，返回 Tunnel（带 .url）。"""
    proc = _spawn(port, host)
    url = _wait_url(proc, timeout)
    _remember(url)
    tunnel = object.__new__(Tunnel)
    # 构造时不再重复 spawn，直接把已经起来的进程塞进去
    tunnel._spawn = lambda: _spawn(port, host)
    tunnel._on_change = on_change
    tunnel.proc = proc
    tunnel.url = url
    tunnel._stopping = False
    tunnel._restarts = 0
    threading.Thread(target=tunnel._watch, daemon=True).start()
    return tunnel
