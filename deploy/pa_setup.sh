#!/usr/bin/env bash
# PythonAnywhere 上一条命令装好本项目。
#
# 前提：已经注册并建好一个 "Manual configuration / Python 3.10" 的 Web App，
#       且已经把 xmas_deploy.zip 上传到 /home/<用户名>/ 并解压成 christmas_tree/。
#
# 用法（在 PythonAnywhere 的 Bash console 里）：
#   bash ~/christmas_tree/deploy/pa_setup.sh
#
# 它会：建 venv → 装依赖 → 建 data 目录 → 写好 WSGI 文件 → 打印还要点的两处设置。

set -euo pipefail

USER_NAME="$(whoami)"
ROOT="/home/${USER_NAME}/christmas_tree"
VENV="${ROOT}/venv"
WSGI="/var/www/${USER_NAME}_pythonanywhere_com_wsgi.py"

if [ ! -d "$ROOT" ]; then
  echo "找不到 $ROOT，先把 xmas_deploy.zip 解压到 /home/${USER_NAME}/ 下" >&2
  exit 1
fi

echo "==> 1/4 建虚拟环境"
# PythonAnywhere 的系统默认 python3 是 3.13，而 Web App 默认 3.10，版本要对上
PYBIN="$(command -v python3.10 || command -v python3)"
if [ ! -d "$VENV" ]; then
  "$PYBIN" -m venv "$VENV"
fi

echo "==> 2/4 装依赖（Flask / Pillow / qrcode）"
"$VENV/bin/pip" install --quiet --upgrade pip
"$VENV/bin/pip" install --quiet -r "${ROOT}/requirements.txt"

echo "==> 3/4 准备数据目录"
mkdir -p "${ROOT}/data/gifts" "${ROOT}/data/samples"
touch "${ROOT}/data/.gitkeep"

echo "==> 4/4 写 WSGI 配置"
if [ ! -f "$WSGI" ]; then
  echo "没找到 $WSGI —— 先在 Web 页面建好 Web App（Manual configuration / Python 3.10），再重跑本脚本" >&2
  exit 1
fi

cat > "$WSGI" <<PYEOF
# 由 deploy/pa_setup.sh 生成
import sys

path = "${ROOT}"
if path not in sys.path:
    sys.path.insert(0, path)

from app import create_app

application = create_app()
PYEOF

echo
echo "==============================================="
echo "装好了。还剩两处要在 Web 页面手动点（只能用界面）："
echo "  1) Virtualenv       填：${VENV}"
echo "  2) Static files 加一行：URL /static/  →  ${ROOT}/static/"
echo "然后点页面上的绿色 Reload 按钮。"
echo
echo "你的地址： https://${USER_NAME}.pythonanywhere.com"
echo "==============================================="
