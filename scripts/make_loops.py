"""把完整曲目压成「可循环的短版」：PythonAnywhere 免费实例带宽只有 ~14KB/s，
完整曲目动辄 3~10MB，流式播放必然断断续续。这里截取一段 48 秒、单声道 32kbps，
配上淡入淡出，循环播放时接缝不明显，体积从几 MB 降到 200KB 左右。

用法：
    python scripts/make_loops.py --ffmpeg C:\\xmasdeploy\\ff\\package\\ffmpeg.exe
"""

from __future__ import annotations

import argparse
import json
import subprocess
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SRC = ROOT / "static" / "audio"
OUT = SRC / "loop"

SECONDS = 48
START = 6          # 跳过前奏空白
BITRATE = "32k"
RATE = "32000"
FADE = 1.2


def encode(ffmpeg: str, src: Path, dst: Path) -> int:
    dst.parent.mkdir(parents=True, exist_ok=True)
    fade_out_at = SECONDS - FADE
    af = (
        f"afade=t=in:st=0:d={FADE},"
        f"afade=t=out:st={fade_out_at}:d={FADE}"
    )
    cmd = [
        ffmpeg, "-hide_banner", "-loglevel", "error", "-y",
        "-ss", str(START), "-t", str(SECONDS), "-i", str(src),
        "-ac", "1", "-ar", RATE, "-b:a", BITRATE,
        "-af", af,
        str(dst),
    ]
    subprocess.run(cmd, check=True)
    return dst.stat().st_size


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--ffmpeg", required=True)
    args = ap.parse_args()

    total_full = total_loop = 0
    for src in sorted(SRC.glob("*.mp3")):
        dst = OUT / src.name
        size = encode(args.ffmpeg, src, dst)
        total_full += src.stat().st_size
        total_loop += size
        print(f"{src.name:38s} {src.stat().st_size/1e6:6.2f}MB -> {size/1e3:6.0f}KB")

    print(f"\n合计 {total_full/1e6:.1f}MB -> {total_loop/1e3:.0f}KB")


if __name__ == "__main__":
    main()
