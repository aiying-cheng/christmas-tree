"""摄像头手势识别（Python 侧）。

画面只在本机处理，不上传任何图像。识别结果放进一个线程安全的状态字典，
前端每 80ms 取一次 /api/gesture/state，翻译成「转树 / 拆礼物 / 切歌 / 缩放」。

为什么放在 Python：作业要求 Python 是主要实现语言，手势这条链路
（摄像头采集 → MediaPipe 关键点 → 手势判定）就由 Python 承担，
浏览器端只负责渲染。
"""

from __future__ import annotations

import threading
import math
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
        self._jpeg = b""          # 小窗预览用的 JPEG（约 12fps 更新）

    # ------------------------------------------------------------------ 生命周期
    def start(self) -> None:
        ok, why = availability()
        if not ok:
            raise GestureError(why)
        if self._thread and self._thread.is_alive():
            return
        self._stop.clear()
        self._error = ""
        self._thread = threading.Thread(target=self._run, name="gesture", daemon=True)
        self._thread.start()

    def stop(self) -> None:
        self._stop.set()
        thread = self._thread
        if thread and thread.is_alive():
            thread.join(timeout=2.0)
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

    # ------------------------------------------------------------------ 主循环
    def _run(self) -> None:
        try:
            import cv2
            import mediapipe as mp
            from mediapipe.tasks import python as mp_python
            from mediapipe.tasks.python import vision
        except Exception as exc:  # pragma: no cover - 环境问题
            self._error = f"依赖加载失败：{exc}"
            return

        capture = None
        landmarker = None
        try:
            # 后端要挑：这台机器上 MSMF 能跑 30fps，DSHOW 只有 9fps（同样 640x480）
            for backend, label in (
                (getattr(cv2, "CAP_MSMF", None), "MSMF"),
                (cv2.CAP_DSHOW, "DSHOW"),
                (0, "默认"),
            ):
                if backend is None:
                    continue
                capture = cv2.VideoCapture(self.camera, backend) if backend else cv2.VideoCapture(self.camera)
                if not capture.isOpened():
                    capture.release()
                    capture = None
                    continue
                capture.set(cv2.CAP_PROP_FRAME_WIDTH, 640)
                capture.set(cv2.CAP_PROP_FRAME_HEIGHT, 480)
                capture.set(cv2.CAP_PROP_BUFFERSIZE, 1)
                capture.set(cv2.CAP_PROP_FPS, 30)
                ok = False
                for _ in range(6):
                    ok, _frame = capture.read()
                    if ok:
                        break
                if ok:
                    break
                capture.release()
                capture = None
            if capture is None:
                self._error = "打不开摄像头（被别的程序占用？）"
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

            while not self._stop.is_set():
                ok, frame = capture.read()
                if not ok:
                    time.sleep(0.05)
                    continue
                frames += 1
                frame = cv2.flip(frame, 1)  # 镜像，抬手向右画面也向右
                preview = None
                try:
                    preview = cv2.resize(frame, (208, 156))
                except Exception:
                    preview = None
                # 识别用小图就够了：关键点是归一化坐标，降分辨率只省时间
                det = cv2.resize(frame, (384, 288), interpolation=cv2.INTER_AREA)
                rgb = cv2.cvtColor(det, cv2.COLOR_BGR2RGB)
                image = mp.Image(image_format=mp.ImageFormat.SRGB, data=rgb)
                stamp = int((time.time() - started) * 1000)
                result = landmarker.detect_for_video(image, stamp)

                now = time.time()
                hands = result.hand_landmarks or []
                if not hands:
                    if preview is not None:
                        try:
                            okj, buf = cv2.imencode(".jpg", preview, [int(cv2.IMWRITE_JPEG_QUALITY), 58])
                            if okj:
                                with self._lock:
                                    self._jpeg = buf.tobytes()
                        except Exception:
                            pass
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

                extended = 0
                spread = 0.0
                for tip, pip in ((INDEX_TIP, INDEX_PIP), (MIDDLE_TIP, MIDDLE_PIP),
                                 (RING_TIP, RING_PIP), (PINKY_TIP, PINKY_PIP)):
                    if primary[tip][1] < primary[pip][1] - 0.01:
                        extended += 1
                    # 连续值：手指伸得越直越接近 1，用来驱动「散开」的力度
                    spread += max(0.0, min(1.0, (primary[pip][1] - primary[tip][1] + 0.02) / 0.06))
                spread /= 4.0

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
                with self._lock:
                    self._state = {
                        "hand": True,
                        "x": round(palm[0], 4),
                        "y": round(palm[1], 4),
                        "pinch": round(max(0.0, pinch), 3),
                        "pinchDist": round(min(3.0, _dist(primary[THUMB_TIP], primary[INDEX_TIP]) / scale), 3),
                        "fingers": extended,
                        "fist": extended <= 1,
                        "open": extended >= 4,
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
            self._error = f"手势识别出错：{exc}"
        finally:
            if landmarker is not None:
                landmarker.close()
            if capture is not None:
                capture.release()
            with self._lock:
                self._state = {"hand": False, "ts": time.time()}
