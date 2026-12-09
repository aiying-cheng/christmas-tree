"""打一个可直接上传到云主机（PythonAnywhere 等）的部署包。

用法：
    python scripts/make_deploy_zip.py
输出：
    dist/xmas_deploy.zip

刻意不打的：.venv、docs 截图、.preview 调试图、data/gifts 里的私人礼物、
data/cert 自签证书、本地隧道二进制。云主机上用不到，还会把包撑大。
"""

from __future__ import annotations

import sys
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / "dist" / "xmas_deploy.zip"

EXCLUDE_DIRS = {
    ".venv", ".git", ".preview", "docs", "dist", "tools", "__pycache__", ".pytest_cache",
}
EXCLUDE_FILES = {
    "启动.bat", "启动-手势.bat", "启动-https.bat", "启动-手机扫码.bat",
}
# data 下只留结构，不留私人内容
DATA_KEEP = {"data/samples", "data/.gitkeep"}


def keep(rel: str) -> bool:
    parts = rel.split("/")
    if any(p in EXCLUDE_DIRS for p in parts):
        return False
    if parts[0] in EXCLUDE_FILES:
        return False
    if rel.startswith("data/"):
        if rel.startswith(("data/gifts/", "data/cert/", "data/ssh/")):
            return False
        if rel == "data/tunnel_url.txt":
            return False
        return True
    if rel.endswith((".pyc", ".zip", ".log")):
        return False
    return True


def main() -> int:
    OUT.parent.mkdir(parents=True, exist_ok=True)
    count = 0
    total = 0
    with zipfile.ZipFile(OUT, "w", zipfile.ZIP_DEFLATED, compresslevel=6) as zf:
        for path in sorted(ROOT.rglob("*")):
            if not path.is_file():
                continue
            rel = path.relative_to(ROOT).as_posix()
            if not keep(rel):
                continue
            zf.write(path, f"christmas_tree/{rel}")
            count += 1
            total += path.stat().st_size
    size = OUT.stat().st_size
    print(f"打包完成：{OUT}")
    print(f"  {count} 个文件，原始 {total / 1e6:.1f} MB，压缩后 {size / 1e6:.1f} MB")
    return 0


if __name__ == "__main__":
    sys.exit(main())
