@echo off
set PYTHONIOENCODING=utf-8
cd /d "%~dp0"
if not exist .venv (
  py -3 -m venv .venv || python -m venv .venv
)
.venv\Scripts\python.exe -m pip install -q -r requirements.txt
.venv\Scripts\python.exe -m pip install -q cryptography
echo.
echo   手机要用手势，必须走 https（浏览器只在 https 下允许网页调摄像头）。
echo.
echo   下面会把本机自签证书装进「当前 Windows 用户」的受信任列表，
echo   弹出 Windows 安全警告时点「是」，之后这台电脑上就不会再报证书错误。
echo   手机第一次打开仍会提示"不安全"，点 高级 - 继续访问 即可。
echo.
.venv\Scripts\python.exe -c "from tree.tls import ensure_cert, install_trust; ensure_cert(); print('cert trust:', install_trust())"
echo.
.venv\Scripts\python.exe app.py --https
pause