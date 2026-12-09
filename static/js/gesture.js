/* 手势客户端：Python 负责摄像头识别，这里只负责把状态翻译成场景动作。
 * 没有摄像头 / 没开 --gesture 时，一切照常，鼠标和触摸都能用。 */

const VERSION = new URL(import.meta.url).search || '';
const { startLocalGesture, clientGestureSupported, insecureReason, warmUpModel } = await import('./gesture-local.js' + VERSION);

const POLL_MS = 40;
// 只有在服务端那台机器上打开时，才允许用「服务端摄像头」兜底
const LOCAL_HOST = ['127.0.0.1', 'localhost', '[::1]', '::1'].includes(location.hostname);
const SWIPE_COOLDOWN = 1400;

/** 页面空闲时把模型预热进缓存，点按钮时基本秒开 */
export function warmUpGestureModel() {
  try {
    if (clientGestureSupported()) warmUpModel();
  } catch (e) {
    /* 忽略 */
  }
}

export function createGesture({ scene, audio, hud, camInset, camImg, camVideo, camCanvas, camHide, preferLocal = true }) {
  let on = false;
  let timer = 0;
  let lastPinch = false;
  let lastPinchAt = 0;
  let lastSwipe = 0;
  let claspSince = 0;
  let lastClaspAt = 0;
  let baseSpan = null;
  let lastRoll = null;
let spin = 0;                 // 手腕累计自转（弧度），有上限
const ROLL_DEADZONE = 0.021;  // ≈1.2°：小于它当噪声
const ROLL_GAIN = 0.9;        // 手转 1° → 树转 0.9°
const SPIN_LIMIT = 1.1;       // 最多 ±63°，不会转到背面
const ROLL_MAX_STEP = 0.105;  // 单帧最多认 6°
  let lastPinchDist = null;   // 捏合缩放用：记录上一帧的指距
  let waveTrack = [];
let lastWaveAt = 0;
    let pinchLatched = false;   // 捏合滞回：高于 0.6 才捏上，低于 0.42 才松开
  let lastFeedback = 0;       // 节流：提示语别刷屏
  const smooth = { x: 0.5, y: 0.5 };
  let localHandle = null;
  let starting = false;      // 浏览器端识别器的句柄（有它就是本地模式）

  // 两种渲染器的 photoCount 返回方式不同（GL 是函数，Canvas2D 是属性），统一取值
  const photoCount = () => (typeof scene.photoCount === 'function' ? scene.photoCount() : scene.photoCount);

  const camBadge = document.querySelector('#cam-badge');
  let badgeTimer = 0;
  function setBadge(text, bad) {
    if (!camBadge) return;
    camBadge.textContent = text;
    camBadge.classList.toggle('bad', !!bad);
  }
  // 摄像头小窗角上的实时状态：帧数 / 识别到的手数。手机上打不开控制台时，这行就是全部线索
  function watchBadge() {
    clearInterval(badgeTimer);
    badgeTimer = setInterval(() => {
      if (!on) { clearInterval(badgeTimer); return; }
      const st = window.__xmasLocalStats;
      const ls = window.__xmasLastState;
      if (st) {
        if (st.errors > 0) setBadge('识别异常 ' + String(st.lastError || '').slice(0, 14), true);
        else if (st.frames === 0) setBadge('视频帧未就绪…');
        else if (st.hands === 0) setBadge(`f=${st.frames} h=0 没看到手`);
        else setBadge(`f=${st.frames} h=1 已识别`);
      } else if (ls) {
        setBadge(ls.hand ? 'h=1 已识别' : 'h=0 没看到手');
      }
    }, 500);
  }

  // 摄像头小窗：开了手势就显示，可手动隐藏。
  // 关键：隐藏时不要动 src（保留 MJPEG 连接），恢复时再重新设一条带时间戳的流。
  function showCam(show) {
  if (!camInset) return;
    camInset.classList.toggle('hidden', !show);
    if (!show) return;
    if (localHandle) {
      camInset.classList.add('local');
      return;
    }
    if (camImg) camImg.src = `/api/gesture/stream?t=${Date.now()}`;
    // 不再 removeAttribute('src')：那会掐断连接，服务端旧生成器可能没退干净，导致下次打不开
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

  // 小窗边框闪一下：让用户知道「它看到了」
  function flashCam() {
    if (!camInset) return;
    camInset.classList.remove('flash');
    void camInset.offsetWidth; // 强制重排，让动画能连续触发
    camInset.classList.add('flash');
    clearTimeout(flashCam._t);
    flashCam._t = setTimeout(() => camInset.classList.remove('flash'), 620);
  }

  function feedback(msg) {
    const now = performance.now();
    if (msg && now - lastFeedback > 900) {
      lastFeedback = now;
      toast(msg, 1400);
    }
    flashCam();
  }

  /* 浏览器端识别：用收礼人自己的摄像头，识别和渲染都在一个页面里，延迟最低 */
  async function startLocal() {
    toast('正在打开摄像头…', 6000);
    // 先把小窗打开（此时是本地 <video>），用户立刻能看到画面，而不是干等
    if (camInset) {
      camInset.classList.add('local');
      camInset.classList.remove('hidden');
    }
    const handle = await startLocalGesture({
      video: camVideo,
      canvas: camCanvas,
      // 加载/下载进度直接显示在顶部 HUD，用户能看到「在动」而不是卡死
      onProgress: (msg) => { toast(msg, 30000); setBadge(String(msg).slice(0, 16)); },
      onReady: () => {
        on = true;
        smooth.x = 0.5;
        smooth.y = 0.5;
        baseSpan = null;
        lastRoll = null;
        waveTrack.length = 0;
        pinchLatched = false;
        // 注意：这里不能碰 handle —— startLocalGesture 是先回调 onReady 再返回句柄，
        // 在 await 完成前引用 handle 会踩 TDZ（ReferenceError），按钮就永远停在「手势控制」
        showCam(true);
        // 开摄像头会切走音频会话（iOS 上尤其明显），这里把音乐接回去
        setTimeout(() => {
          if (audio && audio.state && audio.state.wanted && !audio.state.playing) audio.play();
        }, 900);
        setBadge('已开启，等手入镜');
        watchBadge();
        toast('手势已开 · 挥手换形态 · 张开手散星尘 · 捏合缩放 · 双手合十切歌 · 握拳拆礼物', 5600);
      },
      onState: (state) => apply(state),
      onError: (msg) => {
        toast(msg || '手势启动失败', 6000);
        setBadge('出错：' + String((msg && msg.message) || msg || '').slice(0, 12), true);
        if (camInset) camInset.classList.remove('hidden');
        on = false;
      },
    });
    if (!handle) {
      on = false;
      if (camInset) { camInset.classList.remove('local'); camInset.classList.add('hidden'); }
      return false;
    }
    localHandle = handle;
    on = true;
    return true;
  }

  async function toggle() {
    if (on) {
      stop();
      toast('手势已关闭');
      return false;
    }
    if (preferLocal && clientGestureSupported()) {
      if (starting) { toast('正在启动，稍等一下…', 2400); return false; }
      // 不再抢跑超时：首次要下 18MB 模型，HUD 有实时进度，用户也能再点一次取消
      starting = true;
      const ok = await startLocal();
      starting = false;
      if (ok === true) return true;
      if (!LOCAL_HOST) {
        // 好友在自己手机上打开：没有本机服务端可用，直接说清楚原因
        toast(insecureReason() || '手势没起来：检查一下摄像头权限', 4600);
        return false;
      }
      // 只有跑在服务端那台机器上，才退到服务端摄像头
    }
    let status = { running: false, available: false, message: '' };
    try {
      status = await fetch('/api/gesture/status').then((r) => r.json());
    } catch {
      toast('连不上服务器：需要本机的 python app.py 在跑');
      return false;
    }

    if (!status.available) {
      toast(status.message || '手势用不了：没装 mediapipe 或缺模型文件');
      return false;
    }

    // 直接调 start：后端幂等（已开就秒回），并且会真的等到第一帧或把错误原文返回
    toast('正在打开摄像头…', 6000);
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

    on = true;
    smooth.x = 0.5;
    smooth.y = 0.5;
    baseSpan = null;
    lastRoll = null;
    pinchLatched = false;
    try { if (sessionStorage.getItem('xmas-cam') !== '0') showCam(true); } catch (e) { showCam(true); }
    toast('手势已开 · 1~4 指换形态 · 张开手散星尘 · 捏合缩放 · 转手掌转树 · 握拳拆礼物', 5200);
    poll();
    return true;
  }

  function stop() {
    on = false;
    clearTimeout(timer);
    if (localHandle) {
      try { localHandle.stop(); } catch (err) {}
      localHandle = null;
    }
    clearInterval(badgeTimer);
    camInset && camInset.classList.remove('local');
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

  // 速度自适应平滑：慢速强平滑（稳）、快速弱平滑（跟手）
  function smoothAlpha(cur, prev) {
    const v = Math.abs(cur - prev); // 每 40ms 的位置变化量
    // 整体调慢：慢速更强平滑（不抖），快速也不至于跟不上
    return clamp(0.06 + v * 2.2, 0.06, 0.26);
  }

  // 仅 ?gtest=1 打开：方便用脚本喂假状态验证"不漂移"，不影响正常使用
  const DEBUG_FEED = /(?:^|[?&])gtest=1/.test(location.search);
  if (DEBUG_FEED) {
    window.__xmasGestureFeed = (s) => { try { apply(s); } catch (e) { return String(e); } return 'ok'; };
    window.__xmasGestureSpin = () => spin;
  }

  function apply(state) {
    window.__xmasLastState = state || null;
    const now = performance.now();
    if (!state || !state.hand) {
      lastPinch = false;
      baseSpan = null;
      lastRoll = null;
      lastPinchDist = null;
      pinchLatched = false;
      waveTrack.length = 0;
      // 手离开画面 → 星光重新聚回树上，形态保持用户最后一次挥手选的那个
      scene.setScatter && scene.setScatter(0);
      return;
    }

    // 掌心位置 → 轻微的俯仰/偏航
    smooth.x += (state.x - smooth.x) * smoothAlpha(state.x, smooth.x);
    smooth.y += (state.y - smooth.y) * smoothAlpha(state.y, smooth.y);

    // 手腕转动 → 整棵树"绝对角度"自转：
    // 只把这一帧的角度增量累进 spin（有死区、有上限），手停住就不动，绝不按速度积分
    if (typeof state.roll === 'number') {
      if (lastRoll === null) {
        lastRoll = state.roll;
      } else {
        let delta = state.roll - lastRoll;
        while (delta > Math.PI) delta -= Math.PI * 2;
        while (delta < -Math.PI) delta += Math.PI * 2;
        lastRoll = state.roll;
        // 单帧最多认 6°：手腕信号偶发的 ±20° 抖动不会被积分成"疯转"
        if (Math.abs(delta) >= ROLL_DEADZONE) {
          const step = clamp(delta, -ROLL_MAX_STEP, ROLL_MAX_STEP);
          spin = clamp(spin + step * ROLL_GAIN, -SPIN_LIMIT, SPIN_LIMIT);
        }
      }
    }

    // setOrbit 是绝对角度：手停住 → 参数不变 → 画面就不动（绝不能再调增量版的 orbit）
    const yawOff = (smooth.x - 0.5) * 0.12 + spin;
    const pitchOff = (smooth.y - 0.5) * 0.08;
    if (scene.setOrbit) scene.setOrbit(yawOff, pitchOff);

    // 张开 → 散开，握拳 → 聚拢（连续量，不是开关）
    if (typeof state.spread === 'number' && scene.setScatter) {
      const amount = clamp((state.spread - 0.58) / 0.30, 0, 1);
      scene.setScatter(amount);
    }

    // 单手捏合 → 缩放：按「指距变化量」连续缩放（有死区，不会因为一抖就跳）
    if (state.hands === 1 && typeof state.pinchDist === 'number' && scene.zoomBy) {
      const d = state.pinchDist;
      if (lastPinchDist !== null) {
        const dd = d - lastPinchDist;
        if (Math.abs(dd) > 0.015) scene.zoomBy(1 + clamp(dd * 1.5, -0.06, 0.06));
      }
      lastPinchDist = d;
    } else {
      lastPinchDist = null;
    }

    // 双手开合 → 缩放
    if (state.hands === 2 && state.span > 0.02) {
      if (baseSpan === null) baseSpan = state.span;
      const factor = state.span / baseSpan;
      if (Math.abs(factor - 1) > 0.14) {
        scene.zoomBy && scene.zoomBy(1 + clamp(factor - 1, -0.25, 0.25) * 0.06);
      }
    } else {
      baseSpan = null;
    }

    // 捏合滞回：避免在阈值附近来回触发「爱心」
    if (state.pinch > 0.6) pinchLatched = true;
    else if (state.pinch < 0.42) pinchLatched = false;

    // 形态只由「挥手」切换：默认一直是圣诞树，不再用手指数量或捏合去猜
    if (state.hands === 1 && typeof state.x === 'number') {
      waveTrack.push([now, state.x]);
      while (waveTrack.length && now - waveTrack[0][0] > 620) waveTrack.shift();
      let lo = Infinity;
      let hi = -Infinity;
      for (const [, x] of waveTrack) { if (x < lo) lo = x; if (x > hi) hi = x; }
      if (hi - lo > 0.28 && now - lastWaveAt > 1800) {
        lastWaveAt = now;
        waveTrack.length = 0;
        const order = ['tree', 'cloud', 'ring', 'heart'];
        const NAME = { tree: '圣诞树', cloud: '星光云', ring: '圣诞花环', heart: '爱心' };
        const cur = scene.getShape ? scene.getShape() : 'tree';
        const next = order[(Math.max(0, order.indexOf(cur)) + 1) % order.length];
        if (scene.setShape && scene.setShape(next)) feedback(`挥手 · ${NAME[next]}`);
      }
    } else {
      waveTrack.length = 0;
    }

    // 手离开画面 → 散开的星尘自动收拢回当前形态
    if (!state.hand && scene.setScatter) scene.setScatter(0);

    // 握拳保持 0.9 秒 → 拆下一个礼物；全拆完 → 都收回去
    const fist = state.fist && state.spread < 0.28;
    if (fist) {
      if (!lastPinch) lastPinchAt = now;
      if (now - lastPinchAt > 1200) {
        lastPinchAt = now;
        const total = photoCount();
        if (scene.openedCount < total) {
          for (let i = 0; i < total; i++) {
            if (!scene.isOpened(i)) { scene.openGift(i); feedback('握拳 · 拆礼物'); break; }
          }
        } else {
          scene.closeAll();
          feedback('握拳 · 收礼物');
        }
      }
    }
    lastPinch = fist;

    // 双手合十保持 1 秒 → 开/关音乐（比挥手稳，不会误触）
    if (state.clasp) {
      if (!claspSince) claspSince = now;
      else if (now - claspSince > 1000 && now - lastClaspAt > 2500) {
        lastClaspAt = now;
        claspSince = 0;
        audio && audio.toggle();
        feedback('双手合十 · 音乐');
      }
    } else {
      claspSince = 0;
    }

  }

  return { toggle, stop, feed: apply, get local() { return !!localHandle; }, get on() { return on; } };
}

function clamp(v, a, b) {
  return v < a ? a : v > b ? b : v;
}
