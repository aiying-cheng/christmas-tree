/* 手势客户端：Python 负责摄像头识别，这里只负责把状态翻译成场景动作。
 * 没有摄像头 / 没开 --gesture 时，一切照常，鼠标和触摸都能用。 */

const POLL_MS = 40;
const PINCH_COOLDOWN = 1100;
const SWIPE_COOLDOWN = 1400;

export function createGesture({ scene, audio, hud, camInset, camImg, camHide }) {
  let on = false;
  let timer = 0;
  let lastPinch = false;
  let lastPinchAt = 0;
  let lastSwipe = 0;
  let baseSpan = null;
  let lastRoll = null;
  let lastYaw = null;
  let shapeWant = null;
  let shapeSince = 0;
  let basePinch = null;
  const smooth = { x: 0.5, y: 0.5 };

  // 摄像头小窗：开了手势就显示，可手动隐藏
  function showCam(show) {
    if (!camInset) return;
    camInset.classList.toggle('hidden', !show);
    if (show && camImg) camImg.src = `/api/gesture/stream?t=${Date.now()}`;
    if (!show && camImg) camImg.removeAttribute('src');
  }
  if (camHide) {
    camHide.addEventListener('click', () => {
      showCam(false);
      try { sessionStorage.setItem('xmas-cam', '0'); } catch (e) {}
    });
  }

  const toast = (msg, ms = 3000) => {
    if (!hud) return;
    hud.textContent = msg;
    hud.classList.remove('hidden');
    clearTimeout(toast._t);
    toast._t = setTimeout(() => hud.classList.add('hidden'), ms);
  };

  async function toggle() {
    if (on) {
      stop();
      toast('手势已关闭');
      return false;
    }
    let status = { running: false, message: '' };
    try {
      status = await fetch('/api/gesture/status').then((r) => r.json());
    } catch {
      /* 服务器没响应就当没开 */
    }

    // 没开就顺手把摄像头打开（服务器那边是懒加载，不会提前占用摄像头）
    if (!status.running && status.available) {
      toast('正在打开摄像头…', 4000);
      try {
        const res = await fetch('/api/gesture/start', { method: 'POST' });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          toast(data.message || '摄像头打不开：可能被别的程序占用了');
          return false;
        }
      } catch {
        toast('连不上服务器，手势需要本机的 python app.py 在跑');
        return false;
      }
    } else if (!status.running && !status.available) {
      toast(status.message || '手势用不了：没装 mediapipe 或缺模型文件');
      return false;
    }
    on = true;
    smooth.x = 0.5;
    smooth.y = 0.5;
    baseSpan = null;
    lastRoll = null;
    lastYaw = null;
    try { if (sessionStorage.getItem('xmas-cam') !== '0') showCam(true); } catch (e) { showCam(true); }
    toast('手势已开 · 1~4 指换形态 · 张开手散星尘 · 捏合缩放 · 转手掌转树 · 握拳拆礼物', 5200);
    poll();
    return true;
  }

  function stop() {
    on = false;
    clearTimeout(timer);
    showCam(false);
    scene.setScatter && scene.setScatter(0);
  }

  async function poll() {
    if (!on) return;
    let state = null;
    try {
      state = await fetch('/api/gesture/state', { cache: 'no-store' }).then((r) => r.json());
    } catch {
      /* 偶尔失败，等下一帧 */
    }
    if (state) apply(state);
    timer = setTimeout(poll, POLL_MS);
  }

  function apply(state) {
    const now = performance.now();
    if (!state || !state.hand) {
      lastPinch = false;
      baseSpan = null;
      basePinch = null;
      lastRoll = null;
      return;
    }

    // 掌心位置 → 轻微的俯仰/偏航（幅度小一点，避免和旋转打架）
    smooth.x += (state.x - smooth.x) * 0.34;
    smooth.y += (state.y - smooth.y) * 0.34;
    scene.orbit((smooth.x - 0.5) * 0.36, (smooth.y - 0.5) * 0.26);

    // 手掌朝向 → 整棵树跟着转
    if (typeof state.roll === 'number' && scene.addYaw) {
      if (lastRoll === null) {
        lastRoll = state.roll;
      } else {
        let delta = state.roll - lastRoll;
        while (delta > Math.PI) delta -= Math.PI * 2;
        while (delta < -Math.PI) delta += Math.PI * 2;
        lastRoll = state.roll;
        // 转动慢一点、稳一点：只取一部分增量
        const target = (lastYaw === null ? 0 : lastYaw) + delta * 1.4;
        lastYaw = target;
        scene.addYaw(delta * 1.4);
      }
    }

    // 张开 → 散开，握拳 → 聚拢（连续量，不是开关）
    if (typeof state.spread === 'number' && scene.setScatter) {
      const amount = clamp((state.spread - 0.42) / 0.38, 0, 1);
      scene.setScatter(amount);
    }

    // 单手捏合 → 缩放：拇指和食指张开 = 拉近，捏上 = 推远
    if (state.hands === 1 && typeof state.pinchDist === 'number' && scene.setZoom) {
      const d = state.pinchDist;
      const z = 0.72 + clamp((d - 0.18) / (1.35 - 0.18), 0, 1) * 1.15;
      scene.setZoom(z);
    }

    // 双手开合 → 缩放
    if (state.hands === 2 && state.span > 0.02) {
      if (baseSpan === null) baseSpan = state.span;
      const factor = state.span / baseSpan;
      if (Math.abs(factor - 1) > 0.08) {
        scene.zoomBy(1 + clamp(factor - 1, -0.25, 0.25) * 0.15);
      }
    } else {
      baseSpan = null;
    }

    // 手指数 → 形态：1 树 / 2 星云 / 3 花环 / 4 指 + 拇指收进掌心 = 爱心
    // 手完全张开（spread 高）时留给"散开"，不抢形态
    let wantShape = null;
    if (state.hands === 1 && typeof state.fingers === 'number') {
      if (state.fingers >= 4 && state.pinch > 0.55) wantShape = 'heart';
      else if (state.fingers >= 1 && state.fingers <= 3 && state.spread < 0.72) {
        wantShape = ['tree', 'cloud', 'ring', 'heart'][state.fingers];
      }
    }
    if (wantShape !== shapeWant) {
      shapeWant = wantShape;
      shapeSince = now;
    } else if (wantShape && now - shapeSince > 220 && scene.setShape && scene.getShape() !== wantShape) {
      scene.setShape(wantShape);
      shapeSince = now + 1e9; // 只触发一次，等手势变化再重置
    }

    // 握拳保持 0.9 秒 → 拆下一个礼物；全拆完 → 都收回去
    const fist = state.fist && state.spread < 0.34;
    if (fist) {
      if (!lastPinch) lastPinchAt = now;
      if (now - lastPinchAt > 900) {
        lastPinchAt = now;
        if (scene.openedCount < scene.photoCount) {
          for (let i = 0; i < scene.photoCount; i++) {
            if (!scene.isOpened(i)) { scene.openGift(i); break; }
          }
        } else {
          scene.closeAll();
        }
      }
    }
    lastPinch = fist;

    // 挥手 → 开关音乐
    if (state.swipe && now - lastSwipe > SWIPE_COOLDOWN) {
      lastSwipe = now;
      audio && audio.toggle();
    }
  }

  return { toggle, stop, get on() { return on; } };
}

function clamp(v, a, b) {
  return v < a ? a : v > b ? b : v;
}
