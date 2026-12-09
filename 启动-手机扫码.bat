@echo off
set PYTHONIOENCODING=utf-8
cd /d "%~dp0"
if not exist .venv (
  py -3 -m venv .venv || python -m venv .venv
)
.venv\Scripts\python.exe -m pip install -q -r requirements.txt
echo 正在开一条临时隧道（第一次会自动下载 cloudflared）...
echo 看到 https://xxxx.trycloudflare.com 后，把它填进制作台的「生成链接」结果里，
echo 手机就能扫码打开；关掉这个窗口链接就失效。
.venv\Scripts\python.exe app.py --tunnel
pause
