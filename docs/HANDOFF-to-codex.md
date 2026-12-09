# 交接给 Codex：修复「圣诞树礼物」的摄像头手势与摄像头可用性

> 这份文档是给另一个 AI 编码代理的自包含任务说明。项目里没有 git 仓库，动手前请先 `git init && git add -A && git commit -m "baseline"`，或至少把整个目录复制一份备份。

---

## 一、项目背景

这是一个 Python 课程作业的圣诞礼物项目：用户做一棵会发光的 3D 粒子圣诞树，放照片、写祝福、选音乐，发布后生成链接分享给对方；对方在页面上拆开礼盒，照片会飞上树变成挂饰。

- 项目根目录：`E:\AI\Python项目设计\christmas_tree`
- 技术栈：Python 3.14 + Flask（后端） / 原生 JS + WebGL2（前端渲染，无框架、无构建步骤）
- 虚拟环境：`E:\AI\Python项目设计\christmas_tree\.venv`（已装 flask / pillow / pytest / qrcode / opencv-python / mediapipe）
- 启动命令（在项目根目录）：
  ```
  .\.venv\Scripts\python.exe -m flask --app app run --port 5001 --no-reload
  ```
  然后浏览器打开 `http://127.0.0.1:5001`
- 测试：`.\.venv\Scripts\python.exe -m pytest -q` → 当前 **20 passed**，任何改动都不能让测试变红。

### 目录与职责

```
app.py                     Flask 入口：页面、上传、发布、二维码、手势接口
tree/layout.py             生成圣诞树几何（枝条采样点、彩带、挂球、礼盒位置）→ static/assets/layout.json
tree/palette.py            5 套配色主题（classic/frost/gold/aurora/mist）
tree/gifts.py              礼物记录：照片压缩、祝福语、标题，存 data/gifts/<id>.json
tree/bundle.py             离线单文件 HTML 打包（内联 JS/CSS/图片/音乐/字体）
tree/gesture.py            摄像头手势识别（OpenCV + MediaPipe Tasks HandLandmarker）
templates/editor.html      制作台（左侧表单 + 右侧预览 iframe）
templates/view.html        收礼页（粒子场景 + 叠加层 CSS + 摄像头小窗 DOM）
static/js/scene-gl.js      主渲染器，约 2000 行：粒子、极光、bloom、四形态、礼盒、挂饰、卡片
static/js/app-view.js      收礼页逻辑：加载配置、主题、音乐、手势、礼物点击、字幕、终结卡
static/js/gesture.js       把 Python 识别出的手势状态翻译成场景动作（轮询 /api/gesture/state）
static/js/audio.js         背景音乐播放/静音
static/js/editor.js        制作台表单、照片上传、发布、二维码、离线包下载
static/js/scene.js         早期的 Canvas2D 渲染器（已废弃，作为 WebGL2 不可用时的兜底）
```

### 页面路由

- `GET /` 制作台
- `GET /view` 收礼页（草稿模式，读 `data/draft.json`）
- `GET /g/<id>` 收礼页（分享模式）
- `GET /g/<id>/offline` 下载离线单文件 HTML
- `GET /api/layout`、`GET /api/themes`、`POST /api/share`、`GET /api/gift/<id>`、`GET /api/qr`
- 手势：`POST /api/gesture/start`、`POST /api/gesture/stop`、`GET /api/gesture/status`、`GET /api/gesture/state`、`GET /api/gesture/stream`（MJPEG 预览）

---

## 二、现状：手势链路是怎么走的

**关键设计：摄像头接在「跑服务的那台电脑」上，由 Python 进程打开，浏览器只负责显示和转发意图。** 浏览器端从不调用 `getUserMedia`。

1. `tree/gesture.py` 里一个 daemon 线程：OpenCV 取帧 → MediaPipe HandLandmarker（VIDEO 模式，`num_hands=1`）→ 计算掌心、捏合距离、伸指数、双手间距、挥手速度 → 写进受锁保护的 `_state`。
2. 同时把每帧缩到 208×156、JPEG 编码（质量 58），用 `cv2` 把 21 个关键点和骨架画上去（白点 + 青线，捏合时线变金），存进 `_jpeg`。
3. `GET /api/gesture/stream` 用 `multipart/x-mixed-replace` 持续吐 `_jpeg`，`templates/view.html` 里的 `<img id="cam-img">` 显示它（CSS 里 `scaleX(-1)` 做了镜像）。
4. `static/js/gesture.js` 每 40ms 轮询 `/api/gesture/state`，把结果做平滑（EMA 0.42）后调用 `scene.setOrbit / setScatter / setShape / setZoom / openGift`。
5. 手势语义：右手伸 1~4 指切形态；张手散开、握拳聚拢、转手掌转树、拇指食指捏合缩放（`pinchDist` 映射 0.72~1.87）、握拳保持 0.9s 拆下一条礼物、挥手切歌。
6. 摄像头后端选择：`CAP_MSMF → CAP_DSHOW → 默认` 逐个尝试，第一个能读出帧的胜出。**实测同一个摄像头 MSMF 约 30fps、DSHOW 约 9fps**，所以优先 MSMF。
7. 识别循环约 16fps（受 CPU 推理限制，输入已降到 384×288 推理，收益很小）。

---

## 三、要修的三个问题（按优先级）

### 问题 1（最重要）隐藏摄像头小窗后，再点「手势控制」打不开画面

现象：点小窗右上角「隐藏」→ 小窗消失 → 再点右上角「手势控制」按钮或想恢复小窗 → 摄像头画面出不来（黑框 / 空框 / 一直转圈）。

`static/js/gesture.js` 里的相关代码（大约第 20~35 行）：

```js
function setCamera(show) {
  if (!camInset) return;
  camInset.classList.toggle('hidden', !show);
  if (show && camImg) camImg.src = `/api/gesture/stream?t=${Date.now()}`;
  if (!show && camImg) camImg.removeAttribute('src');   // ← 这里直接掐断了 MJPEG 连接
}
```

隐藏时把 `src` 直接删掉，会强制中断 MJPEG 长连接；再设 `src` 时，如果服务端那条生成器没有正确退出（Flask 开发服务器默认 threaded，但生成器可能仍卡在 `read()` 或 `sleep`），新连接会排队甚至全部线程被占满，于是「再也打不开」。请修成：

- 隐藏时**不要**动 `src`，只用 CSS 隐藏（保留连接），或显式调用一个「暂停预览」的接口；
- 恢复时总是重新设 `src`（带时间戳防缓存），并且**先确认旧连接已断开**；
- 服务端 `/api/gesture/stream` 必须做到：客户端断开能感知（写失败就退出生成器）、每次请求最多吐 N 帧或带超时、支持任意次重连；
- 建议改成「一个后台线程只保留最新一帧 JPEG，HTTP 端点每次只读当前帧并 `yield`（间隔 30~40ms），连续失败 3 次就结束响应」——不要在一个长连接里做阻塞的 `capture.read()`。

### 问题 2 浏览器打开网址时摄像头不可用

现象：打开 `http://127.0.0.1:5001`（或分享页）后点「手势控制」，提示打不开摄像头 / 摄像头被占用 / 画面全黑；刷新或重启服务后有时又正常。

可能的原因（请按怀疑顺序排查并给出结论）：

1. **设备被上一次的进程/线程占用没释放。** `tree/gesture.py` 的 `stop()` 只 `join(timeout=2.0)`，如果推理卡住超过 2s，`capture.release()` 还没执行，摄像头就一直被占；下一次 `start()` 就失败。要把释放做成确定的（`stop()` 里主动 `release()`，或用上下文管理器），并保证 `start()` 幂等。
2. **残留的 MJPEG 连接把 Flask 线程池占满**（与问题 1 同源），表现为整个站点变慢/新请求无响应。
3. **Windows 隐私设置 / 其他程序占用**（相机被 OBS、腾讯会议、Windows 相机 App 占用）。这种情况要在错误信息里明确说「被 XXX 占用」，而不是笼统的「打不开」。
4. `cv2.VideoCapture` 打开成功但读不到帧（驱动/后端问题）——当前实现会回退后端，但回退后没有再验证 FPS，容易误判。

**要求**：加一个 `GET /api/gesture/diagnostics`，返回 JSON：`{available, running, backend(实际用的后端名), camera_index, fps_measured, frames, last_frame_ts, model_present, error}`，让问题一眼可查；页面上「手势控制」失败时把 `error` 原文显示在 toast 里。

### 问题 3 手势仍然「不好用」

用户反馈：跟手性差、动作触发不稳定。当前参数：轮询 40ms、掌心 EMA 0.42、形态切换冷却 220ms、捏合缩放、握拳 0.9s 拆礼物。

请从**体感**出发做一轮系统性优化，不要只调一个数：

- **延迟**：端到端 = 摄像头曝光 + 推理 + 轮询 + 缓动。要给出每一段的实测耗时（可以在 `tree/gesture.py` 里统计 `read_ms / infer_ms / jpeg_ms`，在 `diagnostics` 里暴露），再决定优化哪一段。
- **抖动**：现在是固定 EMA，建议换成「速度自适应平滑」（一阶低通 + 速度门限：慢速时强平滑、快速时弱平滑），或者 One-Euro filter。
- **误判**：伸指数判定、捏合判定都基于阈值，建议加滞回（hysteresis）与最短持续时间，避免抖一下就切形态。
- **可预期性**：任何手势触发时给一个明确的视觉反馈（小窗边框闪一下 / toast 一行字），让用户知道「它看到了」。
- 允许把 `num_hands` 改回 2（如果对稳定性有帮助），但不要影响帧率太多。

---

## 四、硬性约束（不要违反）

1. **不要重写渲染器**。`static/js/scene-gl.js` 是 WebGL2 自研管线，里面有四形态变形、花环、照片球、拆礼物照片飞上树成挂饰、5 套主题，这些都是已经验收过的功能，改动要局部化。
2. **不要引入前端构建步骤**（不要 webpack/vite/npm）。所有 JS 都是原生模块，直接 `<script type="module">` 引入。
3. **不要新增重量级依赖**。后端新增依赖必须写进 `requirements.txt` 并说明理由；能只用标准库 + 已有依赖就不要加。
4. **保持离线可用**：手势模型在 `static/models/hand_landmarker.task`（约 7.8MB，仓库内已有），不要改成联网下载；离线单文件导出（`tree/bundle.py`）不能坏。
5. **保持中文 UI 与注释风格**，面向老师演示；代码注释用中文，简洁。
6. **不要动 `.preview/`、`docs/` 下的截图**（那是文档素材），除非你要更新它们。
7. 所有页面在 **手机宽度（390px）** 下不能错位；手势按钮只在 `127.0.0.1` / `localhost` 时显示（手机端点击没意义）。

---

## 五、验收方式（请逐条自测并贴结果）

```powershell
cd 'E:\AI\Python项目设计\christmas_tree'
.\.venv\Scripts\python.exe -m pytest -q                     # 必须 20 passed（或更多）

# 1) 启服务
.\.venv\Scripts\python.exe -m flask --app app run --port 5001 --no-reload

# 2) 开手势，连续查询状态与诊断
curl -X POST http://127.0.0.1:5001/api/gesture/start
curl http://127.0.0.1:5001/api/gesture/diagnostics
curl http://127.0.0.1:5001/api/gesture/state

# 3) 停掉再开，重复 3 次，必须每次都能开（验证设备释放）
curl -X POST http://127.0.0.1:5001/api/gesture/stop
curl -X POST http://127.0.0.1:5001/api/gesture/start
```

浏览器里手测（Windows + Edge/Chrome）：

1. 点「手势控制」→ 小窗出现 → 画面里有 21 点骨架；
2. 点「隐藏」→ 再点「手势控制」→ **小窗必须能再次出现并且有画面**（这是问题 1 的验收点）；
3. 刷新页面（Ctrl+F5）→ 点「手势控制」→ 必须一次成功（问题 2）；
4. 手在镜头前移动，树跟着动；伸 1/2/3/4 指能切形态；捏合能缩放；握拳 0.9s 能拆礼物；每次触发都有反馈（问题 3）。

> 提示：无头浏览器截图可以用来验证视觉（Edge 参数：`--headless=new --use-gl=angle --use-angle=swiftshader --enable-unsafe-swiftshader --screenshot=...`），但**手势必须真实摄像头手测**。调试参数：`?still=1`（跳过片头）、`?shape=heart|cloud|ring`、`?open=<n>`、`?expand=<n>`、`?dbg=1`（把场景状态写进 document.title）。

---

## 六、已知的坑（别重复踩）

1. **不要在服务跑着的时候另开进程测摄像头**：第二个 `cv2.VideoCapture` 抢不到设备，会得到「DSHOW 1fps / MSMF 全报错」的假数据，还会刷屏 `cap_msmf.cpp grabFrame` 警告。
2. **MediaPipe 模型要用内存字节建**：`BaseOptions(model_asset_buffer=MODEL_PATH.read_bytes())`。项目路径含中文，用 `model_asset_path` 时 MediaPipe 的 C++ 侧读不到文件，会报 `Unable to open file ...hand_landmarker.task`。
3. **Canvas2D 绝对坐标必须 `ctx.setTransform(dpr,0,0,dpr,0,0)` 复位**：礼盒是在 `translate/rotate` 过的上下文里画的，往里面再画屏幕坐标的卡片会被二次平移（之前照片挂饰「数据都在但画不出来」就是这个）。
4. `_GestureSlot.state` 是 `@property`，不要当函数调用（会得到 `TypeError: 'dict' object is not callable`）；`jpeg` 也必须是 `@property`。
5. 前端所有 JS/CSS 带缓存，改完让用户 **Ctrl+F5**，或者给静态资源加版本号。
6. 分享页 `/g/<id>` 的失败态是 `templates/expired.html`（7 天过期），不要误判为摄像头问题。

---

## 七、交付

- 改完请给出：改了哪些文件、每个问题的根因是什么、诊断接口的输出样例、测试结果、以及「隐藏→恢复」「刷新→开启」「反复 start/stop」三次手测结论。
- 如果某个问题无法在本机复现（比如需要真实摄像头），请明确说明你验证到哪一步、留了哪些日志/接口给用户自查。
- 不要为了「看起来修好了」而吞掉异常；错误要原样显示给用户，方便定位。

---

## 八、补充证据（2026-12-08 11:39 服务自己退出）

上一版服务用 MSMF 后端跑了约 10.7 小时后进程退出（exit code 1），stderr 被这条警告刷满：

```
[ WARN:0@38490.761] global cap_msmf.cpp:1837 grabFrame videoio(MSMF): can't grab frame. Error: -1072873822
```

同一秒内反复出现、每 50ms 一条，说明**摄像头掉线/被系统休眠回收后，识别循环仍在空转**：
`capture.read()` 返回 False，但代码只是继续下一轮，既不重连、也不置 `_error`、也不换后端，
于是页面看起来「摄像头不可用」，而 `status` 里可能还是 `running: true`。

请一并修掉（这很可能就是用户遇到「打开网址时摄像头不可用」的真实现场之一）：

1. 连续 `read()` 失败（例如 30 次 / 3 秒）→ 关闭并重开设备，重开时重新走 MSMF → DSHOW 回退；
2. 重连 3 次仍失败 → `self._error = "摄像头掉线了（可能被休眠或被别的程序占用），点『手势控制』重试"`，
   并把 `running` 置 false，让前端能显示真实原因；
3. 把「连续失败次数 / 最后一次成功取帧时间」放进 `/api/gesture/diagnostics`；
4. 可选：`stop()` 时显式 `capture.release()` 并把 `_jpeg` 清空，避免下次拿到上一轮的旧帧。
