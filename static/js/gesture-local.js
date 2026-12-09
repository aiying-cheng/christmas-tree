/* 浏览器端手势：用收礼人自己的摄像头识别，不再依赖「送礼人那台电脑」的摄像头。
 *
 * 为什么要有它：
 *   - 分享出去的链接，朋友是在自己的手机/电脑上打开的，摄像头得用他自己的；
 *   - 全程在页面里跑，没有 HTTP 轮询，跟手度比服务端方案高一个档次。
 *
 * 依赖 MediaPipe Tasks Vision（从 CDN 动态加载）。加载失败就退回服务端方案，
 * 两边都不行就提示用户，不会把页面卡死。 */

// 资源顺序：国内镜像优先（快两个数量级）→ 本站自托管兜底。
// 原因：PythonAnywhere 免费实例给 wasm 只有 ~10KB/s，18MB 要十几分钟；
// npmmirror 同文件 2.7MB/s（3 秒），ghfast 的模型 780KB/s（10 秒）。
// 本机访问（127.0.0.1 / localhost）走自带资源，零下载；线上优先国内镜像。
const IS_LOCAL_HOST = ['127.0.0.1', 'localhost', '::1'].includes(location.hostname);

const VISION_SOURCES = [
  // 本机就把自带的那份先跑起来（零下载）；线上优先国内镜像。
  { base: IS_LOCAL_HOST ? '/static/vendor/mp' : 'https://registry.npmmirror.com/@mediapipe/tasks-vision/0.10.14/files', label: '首选' },
  { base: IS_LOCAL_HOST ? 'https://registry.npmmirror.com/@mediapipe/tasks-vision/0.10.14/files' : '/static/vendor/mp', label: '备用' },
];
// 本机访问（127.0.0.1 / localhost）直接从本地 Flask 拿，秒开；
// 线上（PythonAnywhere 带宽只有 ~10KB/s）走 GitHub 加速镜像。
const MODEL_SOURCES = IS_LOCAL_HOST
  ? ['/static/models/hand_landmarker.task']
  : [
      'https://ghfast.top/https://raw.githubusercontent.com/facebookresearch/GeoRT/main/hand_landmarker.task',
      '/static/models/hand_landmarker.task',
    ];
const MODEL_CACHE = 'xmas-hand-model-v1';

const WRIST = 0;
const THUMB_TIP = 4;
const INDEX_MCP = 5;
const INDEX_PIP = 6;
const INDEX_TIP = 8;
const MIDDLE_MCP = 9;
const MIDDLE_PIP = 10;
const MIDDLE_TIP = 12;
const RING_PIP = 14;
const RING_TIP = 16;
const PINKY_MCP = 17;
const PINKY_PIP = 18;
const PINKY_TIP = 20;

const CONNECTIONS = [
  [0, 1], [1, 2], [2, 3], [3, 4],
  [0, 5], [5, 6], [6, 7], [7, 8],
  [5, 9], [9, 10], [10, 11], [11, 12],
  [9, 13], [13, 14], [14, 15], [15, 16],
  [13, 17], [17, 18], [18, 19], [19, 20], [0, 17],
];

const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);

/** 加载 mediapipe：镜像优先，本站兜底；都失败返回 null */
async function loadVision(onProgress) {
  for (const src of VISION_SOURCES) {
    try {
      onProgress && onProgress(`正在加载手势组件（${src.label}）…`);
      const mod = await import(`${src.base}/vision_bundle.mjs`);
      return { mod, base: src.base };
    } catch (err) {
      /* 换下一个源 */
    }
  }
  return null;
}

/**
 * 把模型拉下来并记住（CacheStorage），下次打开直接命中。
 * 返回 mediapipe 能吃的 URL（blob: 或最后一个源地址）。
 */
async function loadModel(onProgress) {
  try {
    const cache = await caches.open(MODEL_CACHE);
    const hit = await cache.match('/hand_landmarker.task');
    if (hit) {
      onProgress && onProgress(1);
      return URL.createObjectURL(await hit.blob());
    }
  } catch (e) {
    /* 隐私模式没有 caches，忽略 */
  }

  for (const src of MODEL_SOURCES) {
    try {
      const res = await fetch(src);
      if (!res.ok || !res.body || !res.body.getReader) throw new Error('http ' + res.status);
      const total = Number(res.headers.get('content-length')) || 7819105;
      const reader = res.body.getReader();
      const chunks = [];
      let got = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        chunks.push(value);
        got += value.length;
        onProgress && onProgress(Math.min(1, got / total));
      }
      const blob = new Blob(chunks, { type: 'application/octet-stream' });
      try {
        const cache = await caches.open(MODEL_CACHE);
        await cache.put('/hand_landmarker.task', new Response(blob));
      } catch (e) {
        /* 存不下就算了 */
      }
      return URL.createObjectURL(blob);
    } catch (err) {
      /* 换下一个源 */
    }
  }
  // 都失败：交给 mediapipe 自己下最后一个源
  return MODEL_SOURCES[MODEL_SOURCES.length - 1];
}

/**
 * 页面空闲时就把模型拉进缓存：用户点「手势控制」时通常已经下完了。
 * 失败无所谓，点击时还会再试一次。
 */
export async function warmUpModel() {
  try {
    await loadModel(() => {});
    return true;
  } catch (e) {
    return false;
  }
}

export function clientGestureSupported() {
  // 手机浏览器只在安全上下文（https / localhost）里允许开摄像头
  if (!window.isSecureContext) return false;
  return !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia);
}

export function insecureReason() {
  if (window.isSecureContext) return '';
  return '手机浏览器要求 https 才能开摄像头：用「启动-https.bat」起服务，或点「隧道」拿到 https 链接';
}

/**
 * 开启浏览器端手势。
 * @returns {{stop: () => void}} 句柄
 */

/**
 * 先把 wasm 拉一遍（带进度），后面 FilesetResolver 取的就是缓存，不会再等一次。
 */
async function prefetchWasm(base, onProgress) {
  try {
    const res = await fetch(`${base}/wasm/vision_wasm_internal.wasm`);
    if (!res.ok || !res.body || !res.body.getReader) return;
    const total = Number(res.headers.get('content-length')) || 0;
    const reader = res.body.getReader();
    let got = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      got += value ? value.length : 0;
      if (total) onProgress(got / total);
    }
    onProgress(1);
  } catch (e) {
    /* 拿不到就算了，交给 FilesetResolver 自己下 */
  }
}

export async function startLocalGesture({ video, canvas, onState, onError, onReady, onProgress }) {
  const say = (msg) => { try { onProgress && onProgress(msg); } catch (e) {} };

  // 1) 先把摄像头开起来（权限提示立刻出现，画面马上就能看到）
  let stream = null;
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      video: { width: { ideal: 640 }, height: { ideal: 480 }, facingMode: 'user' },
      audio: false,
    });
  } catch (err) {
    const name = err && err.name;
    onError && onError(
      name === 'NotAllowedError'
        ? '摄像头权限被拒绝了：在地址栏的相机图标里允许一下'
        : name === 'NotFoundError'
        ? '没找到摄像头'
        : '摄像头打不开：可能被别的程序占用了'
    );
    return null;
  }

  if (video) {
    video.srcObject = stream;
    video.muted = true;
    video.playsInline = true;
    await video.play().catch(() => {});
  }

  // 2) 再加载识别组件（首次要下 ~18MB，给个明确进度，别让人以为卡死）
  say('摄像头已开，正在加载手势组件…');
  const loaded = await loadVision(say);
  if (!loaded) {
    onError && onError('手势组件加载失败：检查网络，或刷新页面重试');
    stopAll();
    return null;
  }
  const { mod: vision, base } = loaded;

  await prefetchWasm(base, (pct) => say(`正在下载手势组件 ${Math.round(pct * 100)}%`));
  const modelUrl = await loadModel((pct) => say(`正在下载手势模型 ${Math.round(pct * 100)}%`));

  let landmarker = null;
  let fileset = null;
  try {
    fileset = await vision.FilesetResolver.forVisionTasks(`${base}/wasm`);
  } catch (err) {
    onError && onError('手势组件下载失败：网络慢的话多等几秒再点一次');
    stopAll();
    return null;
  }
  say('组件就绪，正在启动识别…');

  // 先试 GPU（快），不行退 CPU（老手机 / 部分 iOS 上 GPU 会失败）
  let delegateUsed = '';
  async function build(delegate) {
    try {
      // 有的显卡上 GPU 初始化会一直挂着，给 15 秒超时就换 CPU
      const made = await Promise.race([
        vision.HandLandmarker.createFromOptions(fileset, {
          baseOptions: { modelAssetPath: modelUrl, delegate },
          runningMode: 'VIDEO',
          numHands: 2,
          minHandDetectionConfidence: 0.5,
          minHandPresenceConfidence: 0.5,
          minTrackingConfidence: 0.5,
        }),
        new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), 15000)),
      ]);
      return made || null;
    } catch (err) {
      return null;
    }
  }
  // 手机上偶尔 GPU 委派"能初始化、但永远识别不到手"，所以给个手动开关：?delegate=cpu
  const wantCpu = new URLSearchParams(location.search).get('delegate') === 'cpu';
  for (const delegate of wantCpu ? ['CPU'] : ['GPU', 'CPU']) {
    landmarker = await build(delegate);
    if (landmarker) { delegateUsed = delegate; break; }
  }
  if (!landmarker) {
    onError && onError('手势模型初始化失败，换个浏览器（Chrome / Edge）再试');
    stopAll();
    return null;
  }
  say(`识别已就绪（${delegateUsed}）`);

  const ctx2d = canvas ? canvas.getContext('2d') : null;
  let raf = 0;
  let running = true;
  let lastVideoTime = -1;
  let lastStamp = 0;
  const history = [];       // 记录最近几次手心 x，用来判挥手
  let lastSwipeAt = 0;
  let lastSeenAt = 0;

  function draw(landmarks) {
    if (!canvas || !ctx2d) return;
    const w = canvas.width;
    const h = canvas.height;
    ctx2d.clearRect(0, 0, w, h);
    if (!landmarks) return;
    ctx2d.strokeStyle = 'rgba(255, 214, 150, .85)';
    ctx2d.fillStyle = 'rgba(140, 220, 255, .95)';
    ctx2d.lineWidth = 2;
    for (const link of CONNECTIONS) {
      const a = landmarks[link[0]];
      const b = landmarks[link[1]];
      if (!a || !b) continue;
      ctx2d.beginPath();
      ctx2d.moveTo(a.x * w, a.y * h);
      ctx2d.lineTo(b.x * w, b.y * h);
      ctx2d.stroke();
    }
    for (const p of landmarks) {
      ctx2d.beginPath();
      ctx2d.arc(p.x * w, p.y * h, 2.6, 0, Math.PI * 2);
      ctx2d.fill();
    }
  }

  function compute(results, now) {
    const hands = (results && results.landmarks) || [];
    if (!hands.length) {
      if (now - lastSeenAt > 520) onState && onState({ hand: false });
      return;
    }
    lastSeenAt = now;
    const h0 = hands[0];
    const p = (i) => [h0[i].x, h0[i].y];

    const wrist = p(WRIST);
    const middlePip = p(MIDDLE_PIP);
    const palm = [(wrist[0] + middlePip[0]) / 2, (wrist[1] + middlePip[1]) / 2];
    const scale = Math.max(0.04, dist(wrist, middlePip));

    const pinchDist = dist(p(THUMB_TIP), p(INDEX_TIP)) / scale;
    const pinch = 1 - Math.min(1, pinchDist / 1.25);

    let fingers = 0;
    let spread = 0;
    for (const [tip, pip] of [
      [INDEX_TIP, INDEX_PIP],
      [MIDDLE_TIP, MIDDLE_PIP],
      [RING_TIP, RING_PIP],
      [PINKY_TIP, PINKY_PIP],
    ]) {
      const dy = p(pip)[1] - p(tip)[1];
      if (dy > 0.01) fingers += 1;
      spread += clamp((dy + 0.02) / 0.06, 0, 1);
    }
    spread /= 4;

    const roll = Math.atan2(
      p(PINKY_MCP)[1] - p(INDEX_MCP)[1],
      p(PINKY_MCP)[0] - p(INDEX_MCP)[0]
    );

    let span = 0;
    let clasp = false;
    if (hands.length >= 2) {
      const h1 = hands[1];
      const w1 = [h1[WRIST].x, h1[WRIST].y];
      const m1 = [h1[MIDDLE_PIP].x, h1[MIDDLE_PIP].y];
      span = dist(palm, [(w1[0] + m1[0]) / 2, (w1[1] + m1[1]) / 2]);
      // 双手合十：两个手腕贴在一起（用第一只手的尺度归一化），而且两只手都不是拳头
      const palmGap = dist(wrist, w1) / scale;
      let fingers2 = 0;
      for (const [tip, pip] of [
        [INDEX_TIP, INDEX_PIP],
        [MIDDLE_TIP, MIDDLE_PIP],
        [RING_TIP, RING_PIP],
        [PINKY_TIP, PINKY_PIP],
      ]) {
        if (h1[pip].y - h1[tip].y > 0.01) fingers2 += 1;
      }
      clasp = palmGap < 1.55 && fingers >= 3 && fingers2 >= 3;
    }

    // 挥手：手心在 0.35 秒内横向移动超过 0.22
    history.push({ x: palm[0], t: now });
    while (history.length > 12) history.shift();
    let swipe = false;
    const old = history[0];
    if (history.length >= 6 && now - old.t < 360 && Math.abs(palm[0] - old.x) > 0.22) {
      if (now - lastSwipeAt > 1400) {
        swipe = true;
        lastSwipeAt = now;
        history.length = 0;
      }
    }

    onState &&
      onState({
        hand: true,
        hands: hands.length,
        x: palm[0],
        y: palm[1],
        roll,
        spread,
        pinch: Math.max(0, pinch),
        pinchDist: Math.min(3, pinchDist),
        fingers,
        fist: fingers <= 1,
        open: fingers >= 4,
        span,
        clasp,
        swipe,
        local: true,
      });
  }

  const stats = { frames: 0, hands: 0, errors: 0, lastError: '' };
  window.__xmasLocalStats = stats;

  let cpuRetried = false;
  async function rebuildCpu() {
    say('GPU 认不出手，切 CPU 再试…');
    const old = landmarker;
    const made = await build('CPU');
    if (!made) { say('CPU 也没起来'); return; }
    landmarker = made;
    delegateUsed = 'CPU';
    try { old && old.close && old.close(); } catch (e) {}
    stats.frames = 0;
    stats.hands = 0;
    say('已切到 CPU 识别');
  }

  function loop(now) {
    if (!running) return;
    raf = requestAnimationFrame(loop);
    if (!video || video.readyState < 2) return;
    // 视频帧没变就别重复推理
    if (video.currentTime === lastVideoTime && now - lastStamp < 120) return;
    lastVideoTime = video.currentTime;
    lastStamp = now;
    try {
      const results = landmarker.detectForVideo(video, now);
      stats.frames += 1;
      const lm = (results && results.landmarks && results.landmarks[0]) || null;
      if (lm) stats.hands += 1;
      draw(lm);
      compute(results, now);
      stats.errors = 0;
      // GPU 能初始化却始终认不出手（iOS 上偶发）→ 自动重建为 CPU 跑一次
      if (!cpuRetried && delegateUsed === 'GPU' && stats.frames === 90 && stats.hands === 0) {
        cpuRetried = true;
        rebuildCpu();
      }
    } catch (err) {
      stats.errors += 1;
      stats.lastError = String((err && err.message) || err).slice(0, 160);
      // 连续失败说明推理根本没跑起来（手机 GPU 委派不支持是常见原因）→ 报一次，别静默
      if (stats.errors === 30) {
        onError && onError(new Error('识别失败：' + stats.lastError));
      }
    }
  }

  function stopAll() {
    if (stream) {
      for (const track of stream.getTracks()) track.stop();
      stream = null;
    }
    if (video) video.srcObject = null;
  }

  // 摄像头小窗里放的是 <video>，尺寸跟它一致，骨架才不歪
  if (video && video.videoWidth) {
    if (canvas) {
      canvas.width = video.videoWidth;
      canvas.height = video.videoHeight;
    }
  } else if (video) {
    video.addEventListener('loadedmetadata', () => {
      if (canvas) {
        canvas.width = video.videoWidth || 320;
        canvas.height = video.videoHeight || 240;
      }
    }, { once: true });
  }

  onReady && onReady();
  raf = requestAnimationFrame(loop);

  return {
    stop() {
      running = false;
      cancelAnimationFrame(raf);
      try { landmarker && landmarker.close(); } catch (err) {}
      stopAll();
      if (canvas && ctx2d) ctx2d.clearRect(0, 0, canvas.width, canvas.height);
    },
  };
}
