/* 收礼人页面：加载礼物 → 渲染圣诞树 → 拆礼物 → 彩蛋。 */

// 带上页面传进来的 ?v=xx，保证每次部署后浏览器拿到的都是新模块
// （PythonAnywhere 的静态服务不发 Cache-Control，浏览器会按启发式缓存旧文件）
const VERSION = new URL(import.meta.url).search || '';
const { createScene } = await import('./scene.js' + VERSION);
const { createSceneGL } = await import('./scene-gl.js' + VERSION);
const { createAudio } = await import('./audio.js' + VERSION);
const { createGesture, warmUpGestureModel } = await import('./gesture.js' + VERSION);

// 首屏资源加载完 + 空闲 6 秒后才开始下 18MB 的手势资源；
// 2G/省流量模式或后台标签页直接跳过（点按钮时仍会按需加载）。
function scheduleWarmUp() {
  const conn = navigator.connection || {};
  if (conn.saveData || /(^|-)(2g|slow-2g)$/.test(conn.effectiveType || '')) return;
  const start = () => {
    // 音乐在播就先别抢带宽：PythonAnywhere 免费实例整站才 ~20KB/s
    if (window.__xmasAudioPlaying && window.__xmasAudioPlaying()) { setTimeout(start, 20000); return; }
    if (document.visibilityState !== 'visible') {
      document.addEventListener('visibilitychange', function once() {
        if (document.visibilityState !== 'visible') return;
        document.removeEventListener('visibilitychange', once);
        setTimeout(warmUpGestureModel, 2000);
      });
      return;
    }
    setTimeout(warmUpGestureModel, 2000);
  };
  if (document.readyState === 'complete') setTimeout(start, 6000);
  else window.addEventListener('load', () => setTimeout(start, 6000), { once: true });
}

const cfg = window.__XMAS__ || {};
const $ = (sel) => document.querySelector(sel);

async function getJSON(url) {
  const res = await fetch(url, { cache: 'no-store' });
  if (!res.ok) {
    const err = new Error(`HTTP ${res.status}`);
    err.status = res.status;
    throw err;
  }
  return res.json();
}

function pickTheme(themes, id) {
  return themes.find((t) => t.id === id) || themes[0];
}

function fmtDate(iso) {
  if (!iso) return '';
  try {
    const d = new Date(iso);
    return `${d.getMonth() + 1} 月 ${d.getDate()} 日`;
  } catch {
    return '';
  }
}

async function main() {
  const canvas = $('#scene');
  const veil = $('#veil');
  const title = $('#title');
  const topline = $('#topline');
  const hint = $('#hint');
  const progress = $('#progress');
  const musicBtn = $('#music');
  const finale = $('#finale');
  const finaleText = $('#finale-text');
  const finaleFrom = $('#finale-from');
  const gestureBtn = $('#gesture');
  const gestureHud = $('#gesture-hud');
  const themeBar = $('#themes');

  // 离线单文件版会把布局、曲库、礼物全部内嵌，不再请求服务器
  const layout = cfg.layout || await getJSON('/api/layout');
  const tracks = cfg.tracks || await getJSON('/api/tracks');
  let gift = cfg.gift || null;
  const draft = new URLSearchParams(location.search).has('draft');
  if (!gift && cfg.giftId) {
    try {
      gift = await getJSON(`/api/gifts/${cfg.giftId}`);
    } catch (err) {
      veil.innerHTML = `<p>这份礼物暂时打不开了（${err.status || '网络'}）</p>`;
      return;
    }
  } else if (!gift && draft) {
    try {
      gift = JSON.parse(localStorage.getItem('xmas:draft') || 'null');
    } catch {
      gift = null;
    }
  }

  // 左上角那行英文：收礼页可由制作台自定义，留空就用默认
  const titleEl = $('#title');
  const customTitle = gift && typeof gift.title === 'string' ? gift.title.trim() : '';
  if (customTitle) {
    titleEl.textContent = customTitle;
    document.title = `${customTitle} · 给${gift.recipient || '你'}的圣诞树`;
  }

  const photos = (gift && gift.photos) || [];

/* 照片大图：点已拆开的照片（或左下角缩略图）打开后就停在这里，再点一次 / Esc 才关 */
  const photoView = $('#photo-view');
  const pvImg = $('#pv-img');
  const pvCap = $('#pv-cap');
  const pvCount = $('#pv-count');
  const pvPrev = $('#pv-prev');
  const pvNext = $('#pv-next');
  const chipsBox = $('#photo-chips');
  let pvIndex = 0;

  function showPhoto(idx) {
    if (!photoView) return false;
    const item = photos[idx];
    if (!item) return false;
    const src = item.url || item.dataUrl || item.src;
    if (!src) return false;
    pvIndex = idx;
    pvImg.src = src;
    pvCap.textContent = item.caption || '';
    pvCap.style.display = item.caption ? '' : 'none';
    const multi = photos.length > 1;
    if (pvPrev) pvPrev.hidden = !multi;
    if (pvNext) pvNext.hidden = !multi;
    if (pvCount) pvCount.textContent = multi ? `${idx + 1} / ${photos.length}` : '';
    photoView.classList.add('on');
    photoView.setAttribute('aria-hidden', 'false');
    return true;
  }

  function openPhotoViewer(i, photo) {
    let idx = typeof i === 'number' ? i : photos.indexOf(i);
    if (photo && photos.indexOf(photo) >= 0) idx = photos.indexOf(photo);
    if (typeof idx !== 'number' || idx < 0) idx = 0;
    return showPhoto(idx);
  }

  function closePhotoViewer() {
    if (!photoView || !photoView.classList.contains('on')) return;
    photoView.classList.remove('on');
    photoView.setAttribute('aria-hidden', 'true');
    setTimeout(() => { if (!photoView.classList.contains('on')) pvImg.removeAttribute('src'); }, 320);
  }

  function stepPhoto(delta) {
    if (!photos.length || !photoView.classList.contains('on')) return;
    showPhoto((pvIndex + delta + photos.length) % photos.length);
  }

  /* 拆开一个礼物，就在左下角留一张缩略图，之后随时点开看 */
  function addPhotoChip(gi, photo) {
    if (!chipsBox || !photo) return;
    const key = `chip-${gi}`;
    if (chipsBox.querySelector(`[data-chip="${key}"]`)) return;
    const src = photo.url || photo.dataUrl || photo.src;
    if (!src) return;
    const el = document.createElement('div');
    el.className = 'chip';
    el.dataset.chip = key;
    const img = document.createElement('img');
    img.src = src;
    img.alt = '';
    el.appendChild(img);
    el.addEventListener('click', (ev) => {
      ev.stopPropagation();
      openPhotoViewer(photos.indexOf(photo));
    });
    chipsBox.appendChild(el);
  }

  if (photoView) {
    photoView.addEventListener('click', closePhotoViewer);
    pvPrev && pvPrev.addEventListener('click', (e) => { e.stopPropagation(); stepPhoto(-1); });
    pvNext && pvNext.addEventListener('click', (e) => { e.stopPropagation(); stepPhoto(1); });
    document.addEventListener('keydown', (e) => {
      if (!photoView.classList.contains('on')) return;
      if (e.key === 'Escape') closePhotoViewer();
      else if (e.key === 'ArrowLeft') stepPhoto(-1);
      else if (e.key === 'ArrowRight') stepPhoto(1);
    });
  }

  const themeId = (gift && gift.theme) || cfg.defaultTheme || 'frost';
  let palette = pickTheme(cfg.themes, themeId);

  // 与制作台的试听联动：谁在放，另一头就停，避免两首一起响
  const inFrame = window.parent && window.parent !== window;
  const tellParent = (playing) => {
    if (!inFrame) return;
    try { window.parent.postMessage({ type: 'xmas:audio-playing', playing }, '*'); } catch { /* 忽略 */ }
  };
  window.addEventListener('message', (ev) => {
    const data = ev.data || {};
    if (data.type === 'xmas:audio-pause') audio.pause();
  });

  const audio = createAudio({
    onBuffering(on, ratio) {
      musicBtn.classList.toggle('buffering', !!on);
      if (on) {
        const pct = Math.round((ratio || 0) * 100);
        musicBtn.title = pct > 0 ? `音乐加载中 ${pct}%` : '正在准备音乐…';
      } else {
        musicBtn.title = audio.state.track ? '关掉音乐 / 打开音乐' : '';
      }
    },
    onState(s) {
      window.__xmasAudio = audio;
      tellParent(s.playing);
      musicBtn.classList.toggle('playing', !!s.playing);
      musicBtn.classList.toggle('off', !s.track);
      musicBtn.classList.toggle('muted', !!s.track && !s.wanted);
      musicBtn.setAttribute('aria-label', s.playing ? '关闭音乐' : '播放音乐');
      musicBtn.title = s.track ? (s.playing ? '关掉音乐' : '打开音乐') : '这份礼物没有配音乐';
    },
  });

  // 有 WebGL2 就用着色器版本，否则退回 Canvas2D
  let scene;
  try {
    scene = createSceneGL($("#stage"), {
      layout,
      palette,
      onGiftOpen(i, photo) {
        audio.giftChime(i);
        audio.duck(true);
        setTimeout(() => audio.duck(false), 1600);
        updateProgress();
        addPhotoChip(i, photo);
      },
      onAllOpen() {
        showFinale();
      },
      onPhotoTap: openPhotoViewer,
      onStats(s) { window.__xmasStats = s; },
    });
  } catch (err) {
    console.warn('[scene] WebGL2 不可用，退回 Canvas2D：', err && err.message);
    const canvas = document.createElement('canvas');
    canvas.className = 'layer';
    $("#stage").appendChild(canvas);
    scene = createScene(canvas, {
      layout,
      palette,
      onGiftOpen(i, photo) {
        audio.giftChime(i);
        audio.duck(true);
        setTimeout(() => audio.duck(false), 1600);
        updateProgress();
        addPhotoChip(i, photo);
      },
      onAllOpen() {
        showFinale();
      },
      onPhotoTap: openPhotoViewer,
    });
  }

  // 仅 ?gtest=1：把 scene 暴露给调试脚本（验证"手停画面停"），正常访问不会挂上
  if (/(?:^|[?&])gtest=1/.test(location.search)) window.__xmasScene = scene;

  scene.setPhotos(photos);
  scene.start();
  // 页面彻底空下来再预热手势模型：别和首屏抢带宽（18MB），也别在后台标签页里下
  scheduleWarmUp();

  const params = new URLSearchParams(location.search);
  const still = params.has('still');   // 截图 / 无动画模式
  if (params.has('scatter')) {
    // 调试/演示用：直接看散开状态
    scene.setScatter && scene.setScatter(Number(params.get('scatter')) || 1);
  }
  // ---------- 形态切换 ----------
  const SHAPE_TEXT = {
    tree: ["THE CHRISTMAS TREE", "让美好，慢慢聚拢"],
    cloud: ["THE STARLIGHT CLOUD", "掌心一推，星光散开"],
    ring: ["THE CHRISTMAS WREATH", "一圈光，围住这一晚"],
    heart: ["THE HEART", "把想说的，摆成一颗心"],
  };
  const shapeNav = $('#shapes');
  const shapeCaption = $('#shape-caption');
  function applyShape(name, instant) {
    if (!scene.setShape || !scene.setShape(name, instant)) return;
    shapeNav.querySelectorAll('button').forEach((b) => b.classList.toggle('on', b.dataset.shape === name));
    const [en, zh] = SHAPE_TEXT[name] || SHAPE_TEXT.tree;
    if (shapeCaption) shapeCaption.innerHTML = `<span>${en}</span><b>${zh}</b>`;
    try { localStorage.setItem('xmas-shape', name); } catch (e) {}
  }
  if (shapeNav) {
    shapeNav.addEventListener('click', (e) => {
      const btn = e.target.closest('button[data-shape]');
      if (btn) applyShape(btn.dataset.shape);
    });
  }
  // 手势切换形态时，同步 dock 与文案
  window.addEventListener('xmas:shape', (e) => {
    const name = e.detail && e.detail.name;
    if (!name || !shapeNav) return;
    shapeNav.querySelectorAll('button').forEach((b) => b.classList.toggle('on', b.dataset.shape === name));
    const [en, zh] = SHAPE_TEXT[name] || SHAPE_TEXT.tree;
    if (shapeCaption) shapeCaption.innerHTML = `<span>${en}</span><b>${zh}</b>`;
  });
  const wantShape = params.get('shape');
  if (wantShape && SHAPE_TEXT[wantShape]) applyShape(wantShape, still);

  if (still) {
    scene.skipIntro();
    veil.remove();
    title.classList.add('show');
    const rule = $('#rule'); if (rule) rule.classList.add('show');
  } else {
    requestAnimationFrame(() => veil.classList.add('hide'));
    setTimeout(() => veil.remove(), 1400);
  }
  window.xmasBootOK && window.xmasBootOK();

  // ---------- 抬头文字 ----------
  const recipient = (gift && gift.recipient) || '';
  topline.textContent = recipient ? `TO ${recipient}` : '';
  if (!still) setTimeout(() => title.classList.add('show'), 1200);

  // ---------- 音乐 ----------
  // 兼容两种写法：存 id（没有扩展名）或存文件名（带 .mp3）
  const track = gift && gift.track
    ? tracks.find((t) => t.id === gift.track || t.file === gift.track || `${t.id}.mp3` === gift.track) || null
    : null;
  if (track) {
    audio.setTrack(track);
    musicBtn.classList.remove('hidden');
  } else {
    musicBtn.classList.add('hidden');
  }
  window.__xmasAudioPlaying = () => {
    const st = audio.state;
    return !!(st.wanted && st.playing);
  };
  musicBtn.addEventListener('click', () => {
    audio.toggle();
    if (!audio.state.wanted) setTimeout(() => { if (!window.__xmasAudioPlaying()) warmUpGestureModel(); }, 1500);
  });
  // 第一次碰到画面（拖拽/点树都算）就把音乐淡入，跟参考项目一个手感
  $('#stage').addEventListener('pointerdown', () => {
    if (track && !audio.state.wanted) audio.play();
  }, { once: true });

  // ---------- 进度 ----------
  function updateProgress() {
    if (!photos.length) { hint.classList.add('hidden'); return; }
    const opened = scene.openedCount;
    progress.textContent = `${opened}/${photos.length}`;
    hint.classList.toggle('hidden', opened === photos.length);
  }
  updateProgress();
  if (!photos.length) hint.classList.add('hidden');
  setInterval(updateProgress, 400);   // 卡片是动画升起的，进度晚一点才算数

  // ---------- 提示 ----------
  const firstOpen = photos.length ? '点树 → 散成星尘 · 拖动旋转 · 礼物里有照片' : '';
  if (firstOpen) hint.textContent = firstOpen;

  // ---------- 主题（仅在草稿/预览模式切换） ----------
  if (themeBar) {
    const canSwitch = !cfg.giftId;
    themeBar.classList.toggle('hidden', !canSwitch);
    cfg.themes.forEach((t) => {
      const btn = document.createElement('button');
      btn.className = 'pill';
      btn.textContent = t.label;
      btn.dataset.id = t.id;
      if (t.id === palette.id) btn.classList.add('active');
      btn.addEventListener('click', () => {
        palette = t;
        scene.setTheme(t);
        themeBar.querySelectorAll('.pill').forEach((el) => el.classList.toggle('active', el === btn));
        saveDraft({ theme: t.id });
      });
      themeBar.appendChild(btn);
    });
  }

  // ---------- 彩蛋 ----------
  let finaleShown = false;
  function showFinale() {
    if (finaleShown) return;
    finaleShown = true;
    audio.chime([659.3, 880, 1046.5, 1318.5]);
    const mark = $('#finale-mark');
  if (mark) mark.textContent = `for ${recipient || 'you'}`;
  finaleFrom.textContent = recipient ? `—— ${recipient}` : '';
    finaleText.textContent = (gift && gift.greeting) || '圣诞快乐，愿你被温柔以待。';
    finale.classList.remove('hidden');
    requestAnimationFrame(() => finale.classList.add('show'));
    hint.classList.add('hidden');
  }

  $('#finale-close')?.addEventListener('click', () => {
    finale.classList.remove('show');
    setTimeout(() => finale.classList.add('hidden'), 600);
  });

  // ---------- 手势（摄像头） ----------
  const gesture = cfg.offline ? null : createGesture({
    scene,
    audio,
    hud: gestureHud,
    camInset: $('#cam-inset'),
    camImg: $('#cam-img'),
    camVideo: $('#cam-video'),
    camCanvas: $('#cam-canvas'),
    camHide: $('#cam-hide'),
    // 浏览器端识别优先：用自己的摄像头，跟手度最好，好友在手机上也能用
    preferLocal: true,
  });
  if ((gift || draft) && gesture) {
    gestureBtn.classList.remove('hidden');
    let gestureBusy = false;
    gestureBtn.addEventListener('click', async () => {
      if (gestureBusy) return;
      gestureBusy = true;
      // 进度提示由 gesture.js 通过顶部 HUD 显示，这里不要重复弹（本文件没有 toast 函数）
      const ok = await gesture.toggle();
      gestureBusy = false;
      gestureBtn.classList.toggle('active', ok);
      gestureBtn.textContent = ok ? '手势已开启' : '手势控制';
    });
  }

  // ?open=all：自动拆开所有礼物（截图与课堂演示用）
  if (params.has('dbg')) {
    setTimeout(() => { document.title = 'DBG ' + JSON.stringify((scene.debug && scene.debug()) || []); }, 6000);
  }
  if (/^\d+$/.test(params.get('expand') || '')) {
    const ei = Number(params.get('expand'));
    setTimeout(() => {
      scene.openGift && scene.openGift(ei);
      scene.expandGift && scene.expandGift(ei);
    }, 300);
  }
  if (/^\d+$/.test(params.get('open') || '')) {
    const idx = Number(params.get('open'));
    setTimeout(() => { if (scene.openGift) scene.openGift(idx); }, still ? 200 : 2400);
  }
  if (params.get('open') === 'all') {
    setTimeout(() => { scene.openAll(); updateProgress(); }, still ? 300 : 2600);
  }

  // 空格：一键拆开（演示时不用手忙脚乱点鼠标）
  window.addEventListener('keydown', (e) => {
    if (e.code === 'Space') {
      e.preventDefault();
      if (scene.openedCount < photos.length) { scene.openAll(); updateProgress(); }
      else showFinale();
    }
  });

  // ---------- 自检（?probe=1，仅开发用） ----------
  if (params.has('probe')) {
    setTimeout(() => musicBtn.click(), 500);
    setTimeout(() => gestureBtn.click(), 1400);
    setTimeout(() => {
      document.title = 'PROBE ' + JSON.stringify({
        audio: audio.state,
        paused: audio.el.paused,
        t: Number(audio.el.currentTime.toFixed(1)),
        src: String(audio.el.src || '').slice(-42),
        btn: gestureBtn.className,
        btnText: gestureBtn.textContent,
        hud: gestureHud.textContent,
      });
    }, 4200);
  }

  // ---------- 草稿保存 ----------
  let draftTimer = 0;
  function saveDraft(patch) {
    if (cfg.giftId) return;
    clearTimeout(draftTimer);
    draftTimer = setTimeout(() => {
      try {
        const cur = JSON.parse(localStorage.getItem('xmas:draft') || '{}');
        const next = { ...cur, ...patch, photos: photos };
        localStorage.setItem('xmas:draft', JSON.stringify(next));
      } catch {
        /* 隐私模式下写不进去，忽略 */
      }
    }, 200);
  }

  // ---------- 调试信息 ----------
  const hud = $('#hud');
  if (cfg.debug) {
    hud.classList.remove('hidden');
    setInterval(() => {
      const s = scene.stats;
      hud.textContent = `${s.particles} 粒子 · ${Math.round(s.fps)} fps · ${s.level}`;
    }, 500);
  }

  if (cfg.tunnel) {
    const tag = $('#share-tag');
    if (tag) tag.textContent = `有效期至 ${fmtDate(gift && gift.expires_at)}`;
  }
}

main().catch((err) => {
  console.error(err);
  const veil = document.querySelector('#veil');
  if (veil) veil.innerHTML = `<p>加载失败：${err.message}</p>`;
});


