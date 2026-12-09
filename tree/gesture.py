"""摄像头手势识别（Python 侧）。

画面只在本机处理，不上传任何图像。识别结果放进一个线程安全的状态字典，
前端每 40ms 取一次 /api/gesture/state，翻译成「转树 / 拆礼物 / 切歌 / 缩放」。

为什么放在 Python：作业要求 Python 是主要实现语言，手势这条链路
（摄像头采集 → MediaPipe 关键点 → 手势判定）就由 Python 承担，
浏览器端只负责渲染。
"""

from __future__ import annotations

import math
import threading
import time
from pathlib import Path
from typing import Any

MODEL_PATH = Path(__file__).resolve().parent.parent / "static" / "models" / "hand_landmarker.task"

MIN_MODEL_BYTES = 1_000_000

WRIST, THUMB_TIP, INDEX_TIP = 0, 4, 8
INDEX_PIP, MIDDLE_TIP, MIDDLE_PIP = 6, 12, 10
RING_TIP, RING_PIP = 16, 14
PINKY_TIP, PINKY_PIP = 20, 18
INDEX_MCP, PINKY_MCP = 5, 17

SWIPE_DISTANCE = 0.16
SWIPE_COOLDOWN = 1.0
LOST_AFTER = 0.5
FINGER_STABLE_FRAMES = 3  # 伸指数要连续 N 帧一致才更新，避免在临界点来回抖

# 21 个关键点的骨架连线（含指尖）
HAND_BONES = (
    (0, 1), (1, 2), (2, 3), (3, 4),
    (0, 5), (5, 6), (6, 7), (7, 8),
    (5, 9), (9, 10), (10, 11), (11, 12),
    (9, 13), (13, 14), (14, 15), (15, 16),
    (13, 17), (17, 18), (18, 19), (19, 20), (0, 17),
)
TIPS = {4, 8, 12, 16, 20}


def draw_hand(frame, pts, pinching: bool) -> None:
    """在小窗里把 21 个关键点画出来，方便对照自己的手势。"""
    import cv2

    h, w = frame.shape[:2]
    line_col = (120, 220, 255) if not pinching else (255, 210, 120)
    for a, b in HAND_BONES:
        cv2.line(
            frame,
            (int(pts[a][0] * w), int(pts[a][1] * h)),
            (int(pts[b][0] * w), int(pts[b][1] * h)),
            line_col, 1, cv2.LINE_AA,
        )
    for i, (px, py) in enumerate(pts):
        x, y = int(px * w), int(py * h)
        r = 3 if i in TIPS else 2
        cv2.circle(frame, (x, y), r, (255, 255, 255), -1, cv2.LINE_AA)
        cv2.circle(frame, (x, y), r + 1, line_col, 1, cv2.LINE_AA)


class GestureError(RuntimeError):
    """摄像头或模型不可用。"""


def availability() -> tuple[bool, str]:
    """返回 (能用吗, 不能用的原因)。"""
    if not MODEL_PATH.exists():
        return False, "手势模型没找到：static/models/hand_landmarker.task"
    if MODEL_PATH.stat().st_size < MIN_MODEL_BYTES:
        return False, "手势模型还没下载完，等下载结束再试"
    try:
        import mediapipe  # noqa: F401
    except Exception:  # pragma: no cover - 环境问题
        return False, "没装 mediapipe：pip install mediapipe"
    return True, ""


def _dist(a: tuple[float, float], b: tuple[float, float]) -> float:
    return ((a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2) ** 0.5


class GestureTracker:
    """后台线程读摄像头，主线程随时取最新状态。"""

    def __init__(self, camera: int = 0, fps: int = 24) -> None:
        self.camera = camera
        self.fps = fps
        self._lock = threading.Lock()
        self._state: dict[str, Any] = {"hand": False, "ts": 0.0}
        self._stop = threading.Event()
        self._thread: threading.Thread | None = None
        self._error: str = ""
        self._jpeg = b""          # 小窗预览用的 JPEG（后台线程只保留最新一帧）
        # 诊断信息（诊断接口一眼可查）
        self._backend = ""
        self._fps_measured = 0.0
        self._frames = 0
        self._last_frame_ts = 0.0
        self._read_ms = 0.0
        self._infer_ms = 0.0
        self._jpeg_ms = 0.0

    # ------------------------------------------------------------------ 生命周期
    def start(self) -> None:
        ok, why = availability()
        if not ok:
            raise GestureError(why)
        if self._thread and self._thread.is_alive():
            return
        self._stop.clear()
        self._error = ""
        self._frames = 0
        self._last_frame_ts = 0.0
        self._fps_measured = 0.0
        self._backend = ""
        self._read_ms = self._infer_ms = self._jpeg_ms = 0.0
        with self._lock:
            self._state = {"hand": False, "ts": time.time()}
        self._thread = threading.Thread(target=self._run, name="gesture", daemon=True)
        self._thread.start()

        # 等它真的拿到第一帧或报错，避免「看着已开启、其实黑屏」。
        # MediaPipe 加载模型 + 打开摄像头一般 1~3 秒，留 6 秒余量。
        deadline = time.time() + 6.0
        while time.time() < deadline and not self._stop.is_set():
            # 拿到第一帧还不行，要等第一张预览 JPEG 也生成，小窗才不会先黑一下
            if self._error or (self._frames > 0 and self.jpeg):
                break
            time.sleep(0.05)
        if self._error:
            err = self._error
            self.stop()
            raise GestureError(err)
        if self._frames == 0 or not self.jpeg:
            self.stop()
            raise GestureError("摄像头启动超时：6 秒内没读到画面（驱动被占用或相机被别的程序占用）")

    def stop(self) -> None:
        self._stop.set()
        thread = self._thread
        if thread and thread.is_alive():
            # 循环每一轮都会检查 _stop，推理约 60ms 一轮，join 3 秒足够它自己退出并释放设备
            thread.join(timeout=3.0)
        self._thread = None
        with self._lock:
            self._state = {"hand": False, "ts": time.time()}

    @property
    def running(self) -> bool:
        return bool(self._thread and self._thread.is_alive())

    @property
    def error(self) -> str:
        return self._error

    @property
    def jpeg(self) -> bytes:
        with self._lock:
            return self._jpeg

    @property
    def state(self) -> dict[str, Any]:
        with self._lock:
            return dict(self._state)

    def diagnostics(self) -> dict[str, Any]:
        """一次性看清摄像头可用性 / 后端 / 帧率 / 耗时 / 错误原因。"""
        ok, why = availability()
        return {
            "available": ok,
            "running": self.running,
            "backend": self._backend,
            "camera_index": self.camera,
            "fps_measured": self._fps_measured,
            "frames": self._frames,
            "last_frame_ts": self._last_frame_ts,
            "model_present": MODEL_PATH.exists(),
            "read_ms": round(self._read_ms, 2),
            "infer_ms": round(self._infer_ms, 2),
            "jpeg_ms": round(self._jpeg_ms, 2),
            "error": why if not ok else self._error,
        }

    # ------------------------------------------------------------------ 主循环
    def _run(self) -> None:
        try:
            import cv2
            import mediapipe as mp  # noqa: F401
            from mediapipe.tasks import python as mp_python
            from mediapipe.tasks.python import vision
        except Exception as exc:  # pragma: no cover - 环境问题
            self._error = f"依赖加载失败：{exc}"
            return

        capture = None
        landmarker = None
        try:
            opened_any = False
            # 后端要挑：这台机器上 MSMF 能跑 30fps，DSHOW 只有 9fps（同样 640x480）
            for backend, label in (
                (getattr(cv2, "CAP_MSMF", None), "MSMF"),
                (getattr(cv2, "CAP_DSHOW", None), "DSHOW"),
                (0, "默认"),
            ):
                if backend is None:
                    continue
                try:
                    cap = cv2.VideoCapture(self.camera, backend) if backend else cv2.VideoCapture(self.camera)
                except Exception:
                    cap = None
                if cap is None or not cap.isOpened():
                    if cap is not None:
                        cap.release()
                    continue
                opened_any = True
                cap.set(cv2.CAP_PROP_FRAME_WIDTH, 640)
                cap.set(cv2.CAP_PROP_FRAME_HEIGHT, 480)
                cap.set(cv2.CAP_PROP_BUFFERSIZE, 1)
                cap.set(cv2.CAP_PROP_FPS, 30)
                # 读几帧确认真的能出画面，同时量一下实际帧率（避免「打开了但其实是黑帧」的误判）
                ok = False
                reads = 0
                t0 = time.time()
                for _ in range(8):
                    got, _frame = cap.read()
                    if got:
                        ok = True
                        reads += 1
                        if reads >= 4:
                            break
                    if time.time() - t0 > 1.0:
                        break
                if not ok:
                    cap.release()
                    continue
                elapsed = max(1e-3, time.time() - t0)
                self._fps_measured = round(reads / elapsed, 1)
                capture = cap
                self._backend = label
                break

            if capture is None:
                if opened_any:
                    self._error = "摄像头能打开但读不到画面：驱动/后端异常（已依次尝试 MSMF/DSHOW/默认），换根线或重启后再试"
                else:
                    self._error = "打不开摄像头：可能被 Windows 相机 / 腾讯会议 / OBS 等程序占用，或系统隐私设置禁用了相机"
                return
            # 用内存里的字节建模型：路径里有中文、或者文件被占用时 MediaPipe 的 C++ 侧会读不到
            model_bytes = MODEL_PATH.read_bytes()
            if len(model_bytes) < MIN_MODEL_BYTES:
                self._error = "手势模型还没下载完"
                return
            options = vision.HandLandmarkerOptions(
                base_options=mp_python.BaseOptions(model_asset_buffer=model_bytes),
                running_mode=vision.RunningMode.VIDEO,
                num_hands=1,
                min_hand_detection_confidence=0.45,
                min_hand_presence_confidence=0.5,
                min_tracking_confidence=0.4,
            )
            landmarker = vision.HandLandmarker.create_from_options(options)
            self._error = ""

            started = time.time()
            frames = 0
            last_seen = 0.0
            swipe_at = 0.0
            history: list[tuple[float, float]] = []
            interval = 1.0 / max(1, self.fps)
            read_failures = 0

            # 伸指数滞回：连续 FINGER_STABLE_FRAMES 帧一致才更新 committed，避免抖一下就切形态
            pending_fingers = 0
            pending_count = 0
            committed_fingers = 0

            while not self._stop.is_set():
                t0 = time.time()
                ok, frame = capture.read()
                self._read_ms = (time.time() - t0) * 1000
                if not ok:
                    read_failures += 1
                    if read_failures > 60:
                        self._error = "摄像头连接中断：一直读不到帧"
                        break
                    time.sleep(0.05)
                    continue
                read_failures = 0
                if self._stop.is_set():
                    break
                frames += 1
                self._frames = frames
                self._last_frame_ts = time.time()

                # 预览单独镜像一次：自拍视角看着自然；识别仍用未镜像的 det，方向不受影响
                try:
                    preview = cv2.flip(cv2.resize(frame, (208, 156)), 1)
                except Exception:
                    preview = None
                # 识别用小图就够了：关键点是归一化坐标，降分辨率只省时间
                det = cv2.resize(frame, (384, 288), interpolation=cv2.INTER_AREA)
                rgb = cv2.cvtColor(det, cv2.COLOR_BGR2RGB)
                image = mp.Image(image_format=mp.ImageFormat.SRGB, data=rgb)
                stamp = int((time.time() - started) * 1000)
                t0 = time.time()
                result = landmarker.detect_for_video(image, stamp)
                self._infer_ms = (time.time() - t0) * 1000

                now = time.time()
                hands = result.hand_landmarks or []
                if not hands:
                    t0 = time.time()
                    if preview is not None:
                        try:
                            okj, buf = cv2.imencode(".jpg", preview, [int(cv2.IMWRITE_JPEG_QUALITY), 58])
                            if okj:
                                with self._lock:
                                    self._jpeg = buf.tobytes()
                        except Exception:
                            pass
                    self._jpeg_ms = (time.time() - t0) * 1000
                    if now - last_seen > LOST_AFTER:
                        with self._lock:
                            self._state = {"hand": False, "ts": now, "frames": frames}
                    time.sleep(interval)
                    continue

                primary = [(float(p.x), float(p.y)) for p in hands[0]]
                palm = ((primary[WRIST][0] + primary[MIDDLE_PIP][0]) / 2,
                        (primary[WRIST][1] + primary[MIDDLE_PIP][1]) / 2)
                scale = max(0.04, _dist(primary[WRIST], primary[MIDDLE_PIP]))
                pinch = 1.0 - min(1.0, _dist(primary[THUMB_TIP], primary[INDEX_TIP]) / (scale * 1.25))

                raw_fingers = 0
                spread = 0.0
                for tip, pip in ((INDEX_TIP, INDEX_PIP), (MIDDLE_TIP, MIDDLE_PIP),
                                 (RING_TIP, RING_PIP), (PINKY_TIP, PINKY_PIP)):
                    dy = primary[pip][1] - primary[tip][1]
                    if dy > 0.01:
                        raw_fingers += 1
                    # 连续值：手指伸得越直越接近 1，用来驱动「散开」的力度
                    spread += max(0.0, min(1.0, (dy + 0.02) / 0.06))
                spread /= 4.0

                # 伸指数滞回：候选值要连续稳定几帧才生效
                if raw_fingers != pending_fingers:
                    pending_fingers = raw_fingers
                    pending_count = 1
                else:
                    pending_count += 1
                if pending_count >= FINGER_STABLE_FRAMES:
                    committed_fingers = pending_fingers

                # 手掌朝向：食指根 → 小指根 的方向角，手转树也转
                roll = math.atan2(primary[PINKY_MCP][1] - primary[INDEX_MCP][1],
                                  primary[PINKY_MCP][0] - primary[INDEX_MCP][0])

                span = 0.0
                if len(hands) >= 2:
                    second = [(float(p.x), float(p.y)) for p in hands[1]]
                    span = _dist(palm, ((second[WRIST][0] + second[MIDDLE_PIP][0]) / 2,
                                        (second[WRIST][1] + second[MIDDLE_PIP][1]) / 2))

                history.append((now, palm[0]))
                history = [(t, x) for (t, x) in history if now - t < 0.45]
                swipe = 0
                if len(history) > 3 and now - swipe_at > SWIPE_COOLDOWN:
                    move = history[-1][1] - history[0][1]
                    if abs(move) > SWIPE_DISTANCE:
                        swipe = 1 if move > 0 else -1
                        swipe_at = now
                        history.clear()

                last_seen = now
                t0 = time.time()
                if preview is not None:
                    try:
                        draw_hand(preview, primary, pinch > 0.6)
                        if len(hands) >= 2:
                            draw_hand(preview, [(float(q.x), float(q.y)) for q in hands[1]], False)
                        okj, buf = cv2.imencode(".jpg", preview, [int(cv2.IMWRITE_JPEG_QUALITY), 58])
                        if okj:
                            with self._lock:
                                self._jpeg = buf.tobytes()
                    except Exception:
                        pass
                self._jpeg_ms = (time.time() - t0) * 1000

                with self._lock:
                    self._state = {
                        "hand": True,
                        "x": round(palm[0], 4),
                        "y": round(palm[1], 4),
                        "pinch": round(max(0.0, pinch), 3),
                        "pinchDist": round(min(3.0, _dist(primary[THUMB_TIP], primary[INDEX_TIP]) / scale), 3),
                        "fingers": committed_fingers,
                        "fist": committed_fingers <= 1,
                        "open": committed_fingers >= 4,
                        "spread": round(spread, 3),
                        "roll": round(roll, 4),
                        "hands": len(hands),
                        "span": round(span, 4),
                        "swipe": swipe,
                        "ts": now,
                        "frames": frames,
                    }
                spent = time.time() - now
                if spent < interval:
                    time.sleep(interval - spent)
        except Exception as exc:  # pragma: no cover - 运行时异常
            if not self._stop.is_set():
                self._error = f"手势识别出错：{exc}"
        finally:
            # 先把「手已离开」写进状态（快），再释放设备；模型 close 慢也不会拖累 stop
            with self._lock:
                self._state = {"hand": False, "ts": time.time()}
            if capture is not None:
                try:
                    capture.release()
                except Exception:
                    pass
            if landmarker is not None:
                try:
                    landmarker.close()
                except Exception:
                    pass
