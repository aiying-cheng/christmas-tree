@echo off
set PYTHONIOENCODING=utf-8
cd /d "%~dp0"
if not exist .venv (
  py -3 -m venv .venv || python -m venv .venv
)
echo 正在检查手势相关依赖（第一次会比较久）...
.venv\Scripts\python.exe -m pip install -q -r requirements.txt -r requirements-gesture.txt
start "" cmd /c "timeout /t 3 >nul & start http://127.0.0.1:5000"
echo 摄像头会亮起：把手抬到镜头前，用捏合/挥手/双手开合控制那棵树。
.venv\Scripts\python.exe app.py --gesture
pause
