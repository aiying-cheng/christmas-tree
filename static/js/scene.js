/* 圣诞树渲染核心：夜空 / 极光 / 粒子树 / 彩带 / 挂饰 / 礼盒 / 星 / 雪。
 * 只依赖 layout.json 与一份配色，不含任何业务逻辑。 */

const TAU = Math.PI * 2;
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const easeOut = (t) => 1 - Math.pow(1 - t, 3);

function hexToRgb(hex) {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}
function rgba(hex, a) {
  const [r, g, b] = hexToRgb(hex);
  return `rgba(${r},${g},${b},${a})`;
}
function mix(a, b, t) {
  const A = hexToRgb(a), B = hexToRgb(b);
  return `rgb(${A.map((v, i) => Math.round(v + (B[i] - v) * t)).join(',')})`;
}

/* 一颗辉光粒子：亮核 + 外晕，四类颜色各预渲染一张 */
function makeSprite(hex) {
  const s = 64, c = document.createElement('canvas');
  c.width = c.height = s;
  c.__color = hex;
  const g = c.getContext('2d');
  const [r, gg, b] = hexToRgb(hex);
  const rg = g.createRadialGradient(s / 2, s / 2, 0, s / 2, s / 2, s / 2);
  rg.addColorStop(0, 'rgba(255,255,255,1)');
  rg.addColorStop(0.16, `rgba(${Math.min(255, r + 90)},${Math.min(255, gg + 90)},${Math.min(255, b + 90)},0.98)`);
  rg.addColorStop(0.42, `rgba(${r},${gg},${b},0.36)`);
  rg.addColorStop(1, `rgba(${r},${gg},${b},0)`);
  g.fillStyle = rg;
  g.fillRect(0, 0, s, s);
  return c;
}

function catmullRom(p0, p1, p2, p3, t) {
  const t2 = t * t, t3 = t2 * t;
  const f = (a, b, c, d) =>
    0.5 * ((2 * b) + (-a + c) * t + (2 * a - 5 * b + 4 * c - d) * t2 + (-a + 3 * b - 3 * c + d) * t3);
  return [f(p0[0], p1[0], p2[0], p3[0]), f(p0[1], p1[1], p2[1], p3[1]), f(p0[2], p1[2], p2[2], p3[2])];
}

export function createScene(canvas, options) {
  const { layout } = options;
  const opts = options;
  const ctx = canvas.getContext('2d', { alpha: false });
  let W = 0, H = 0, dpr = 1;
  let theme = options.palette;
  let quality = 1;          // 1 = 全量, 0.6 = 降级
  let yaw = 0.22, pitch = 0.10, zoom = 1;
  let dragging = false, lastX = 0, lastY = 0;
  let t0 = 0;
  let intro = 1;            // 0..1 片头进度
  let started = false;
  let currentCam = null;
  let stats = { fps: 0, particles: 0, level: 'full' };

  const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;

  /* ---------- 粒子 ---------- */
  const layers = { base: [], garland: [] };
  let sprites = [];
  let P = null;             // 粒子字段（TypedArray）

  function buildParticles() {
    const pts = [];
    const mobile = Math.min(window.innerWidth, window.innerHeight) < 760;
    const needles = 2;
    const steps = mobile ? 4 : 6;
    let rnd = 987654321;
    const rand = () => ((rnd = (rnd * 1664525 + 1013904223) >>> 0) / 4294967296);

    layout.branches.forEach((b) => {
      const p = b.pts;
      for (let s = 0; s < p.length - 1; s++) {
        const a = p[Math.max(0, s - 1)], b2 = p[s], c = p[s + 1], d = p[Math.min(p.length - 1, s + 2)];
        for (let k = 0; k < steps; k++) {
          const t = k / steps;
          const q = catmullRom(a, b2, c, d, t);
          const dx = c[0] - b2[0], dz = c[2] - b2[2];
          const len = Math.hypot(dx, dz) || 1;
          const nx = -dz / len, nz = dx / len;      // 枝条横向：松针向两侧张开
          const spread = (s === 0 ? 0.6 : 1) * (0.0042 + 0.0026 * rand());
          for (let n = 0; n < needles; n++) {
            const side = n === 0 ? 1 : n === 1 ? -1 : rand() * 2 - 1;
            const off = spread * (n === 2 ? rand() * 1.6 : 1);
            pts.push([
              q[0] + nx * side * off + (rand() - 0.5) * 0.004,
              q[1] + (rand() - 0.5) * 0.006,
              q[2] + nz * side * off + (rand() - 0.5) * 0.004,
              rand(),
              rand(),
            ]);
          }
        }
      }
    });

    // 树冠整体补一层低亮体积粒子，撑起「蓬松」的体积感
    for (let i = 0; i < 140; i++) {
      const y = 0.08 + rand() * 0.72;
      const r = (0.34 * Math.pow(1 - y / 1.0, 1.18)) * Math.sqrt(rand());
      const a = rand() * TAU;
      pts.push([Math.cos(a) * r, y, Math.sin(a) * r, rand(), rand()]);
    }

    const n = pts.length;
    P = {
      n,
      x: new Float32Array(n), y: new Float32Array(n), z: new Float32Array(n),
      phase: new Float32Array(n), size: new Float32Array(n),
      cls: new Uint8Array(n), delay: new Float32Array(n),
      sx: new Float32Array(n), sy: new Float32Array(n), sz: new Float32Array(n),
    };
    const clsPick = [0, 0, 0, 1, 1, 2, 2, 2, 3, 3, 3, 3];
    for (let i = 0; i < n; i++) {
      const [x, y, z, r1, r2] = pts[i];
      P.x[i] = x; P.y[i] = y; P.z[i] = z;
      P.phase[i] = r1 * TAU;
      P.size[i] = 0.65 + r2 * 1.5;
      P.cls[i] = clsPick[(i * 7 + Math.floor(r2 * 11)) % clsPick.length];
      P.delay[i] = (1 - y) * 0.35 + r1 * 0.35;           // 自下而上依次归位
      // 片头起点：远处球壳上随机散落
      const th = r1 * TAU, ph = Math.acos(2 * r2 - 1);
      const R = 1.15 + r2 * 0.5;
      P.sx[i] = Math.sin(ph) * Math.cos(th) * R;
      P.sy[i] = 0.4 + Math.cos(ph) * 0.75;
      P.sz[i] = Math.sin(ph) * Math.sin(th) * R;
    }
    stats.particles = n;
    return n;
  }

  function buildSprites() {
    sprites = [
      makeSprite(theme.main),       // 0 主色（冷白蓝）
      makeSprite(theme.warm),       // 1 暖金
      makeSprite(theme.accent),     // 2 点缀
      makeSprite(theme.text),       // 3 高光白
    ];
  }

  /* ---------- 极光 ---------- */
  const AUR = document.createElement('canvas');
  AUR.width = 320; AUR.height = 180;
  const actx = AUR.getContext('2d');

  function drawAurora(t, w, h) {
    actx.clearRect(0, 0, AUR.width, AUR.height);
    actx.lineCap = 'round';
    for (let b = 0; b < 4; b++) {
      const yBase = 22 + b * 19;
      const amp = 9 + b * 5;
      const phase = t * (0.08 + b * 0.022) + b * 1.7;
      actx.beginPath();
      for (let x = -24; x <= AUR.width + 24; x += 6) {
        const y = yBase + Math.sin(x * 0.009 + phase) * amp + Math.sin(x * 0.024 - phase * 1.3) * amp * 0.45;
        actx[x > -24 ? 'lineTo' : 'moveTo'](x, y);
      }
      actx.strokeStyle = theme.aurora[b % 2];
      actx.globalAlpha = 0.09;
      actx.lineWidth = 36;
      actx.stroke();
      actx.globalAlpha = 0.20;
      actx.lineWidth = 12;
      actx.stroke();
    }
    actx.globalAlpha = 1;
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    ctx.globalAlpha = 0.55;
    ctx.imageSmoothingEnabled = true;
    ctx.drawImage(AUR, 0, 0, w, h * 0.68);
    ctx.restore();
  }

  /* ---------- 雪 ---------- */
  const snow = [];
  function seedSnow() {
    snow.length = 0;
    const n = Math.round(180 * quality);
    for (let i = 0; i < n; i++) {
      snow.push({
        x: Math.random(), y: Math.random(),
        r: 0.5 + Math.random() * 2.4,
        v: 0.012 + Math.random() * 0.05,
        sway: Math.random() * TAU,
        a: 0.12 + Math.random() * 0.5,
      });
    }
  }

  /* ---------- 星 ---------- */
  const stars = [];
  function seedStars() {
    stars.length = 0;
    for (let i = 0; i < 140; i++) {
      stars.push({ x: Math.random(), y: Math.random() * 0.75, r: Math.random() * 1.1 + 0.4, p: Math.random() * TAU });
    }
  }

  /* ---------- 尺寸 ---------- */
  function resize() {
    dpr = Math.min(window.devicePixelRatio || 1, quality < 1 ? 1.25 : 2);
    W = Math.floor(canvas.clientWidth * dpr);
    H = Math.floor(canvas.clientHeight * dpr);
    canvas.width = W; canvas.height = H;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
  }

  /* ---------- 主循环 ---------- */
  let last = 0, frames = 0, acc = 0;

  function project(x, y, z, cam) {
    const x1 = x * cam.cy - z * cam.sy;
    const z1 = x * cam.sy + z * cam.cy;
    const y1 = y * cam.cp - z1 * cam.sp;
    const z2 = y * cam.sp + z1 * cam.cp;
    const persp = 1 / (1 + z2 * 0.55);
    return [cam.cx + x1 * cam.scale * persp, cam.cyy - y1 * cam.scale * persp, persp, z2];
  }

  function frame(now) {
    if (!started) return;
    if (!last) last = now;
    const dt = Math.min(50, now - last);
    last = now;
    const t = (now - t0) / 1000;

    // 片头进度（1.9s 聚拢 + 0.5s 点亮）
    if (!reduce && intro < 1) intro = clamp((now - t0) / 2450, 0, 1);

    const portrait = H > W * 1.15;
    const cam = {
      cy: Math.cos(yaw), sy: Math.sin(yaw),
      cp: Math.cos(pitch), sp: Math.sin(pitch),
      cx: W / 2, cyy: H * (portrait ? 0.80 : 0.86),
      scale: Math.min(H * (portrait ? 0.72 : 0.80), W * (portrait ? 1.05 : 0.62)) * zoom,
    };
    currentCam = cam;

    // 背景
    const bg = ctx.createRadialGradient(W * 0.5, H * 0.55, 0, W * 0.5, H * 0.55, Math.max(W, H) * 0.8);
    bg.addColorStop(0, mix(theme.bg, theme.aurora[0], 0.10));
    bg.addColorStop(0.55, theme.bg);
    bg.addColorStop(1, '#010204');
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, W, H);

    drawAurora(t, W, H);

    // 星星
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    for (const s of stars) {
      const a = 0.35 + 0.45 * (0.5 + 0.5 * Math.sin(t * 1.1 + s.p)) * (1 - s.y * 0.4);
      ctx.fillStyle = rgba(theme.text, a);
      ctx.beginPath();
      ctx.arc(s.x * W, s.y * H, s.r * dpr, 0, TAU);
      ctx.fill();
    }
    ctx.restore();

    // 地面光晕：把树"放"在地上
    {
      const gy = cam.cyy - 6 * dpr;
      const gr = ctx.createRadialGradient(cam.cx, gy, 0, cam.cx, gy, cam.scale * 0.55);
      gr.addColorStop(0, rgba(theme.aurora[0], 0.13));
      gr.addColorStop(0.5, rgba(theme.aurora[1], 0.04));
      gr.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      ctx.fillStyle = gr;
      ctx.beginPath();
      ctx.ellipse(cam.cx, gy, cam.scale * 0.55, cam.scale * 0.1, 0, 0, TAU);
      ctx.fill();
      ctx.restore();
    }

    // 树的粒子
    const fade = reduce ? 1 : easeOut(intro);
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    const n = P ? P.n : 0;
    const stride = quality >= 1 ? 1 : 2;
    for (let i = 0; i < n; i += stride) {
      const delay = P.delay[i] * 0.55;
      const p = clamp((fade * 1.55 - delay) / 1.0, 0, 1);
      if (p <= 0.001) continue;
      const e = easeOut(p);
      const swirl = (1 - e) * 1.4;
      const cs = Math.cos(swirl), ss = Math.sin(swirl);
      let x = P.sx[i] + (P.x[i] - P.sx[i]) * e;
      let z = P.sz[i] + (P.z[i] - P.sz[i]) * e;
      const xr = x * cs - z * ss, zr = x * ss + z * cs;
      x = xr; z = zr;
      const y = P.sy[i] + (P.y[i] - P.sy[i]) * e;
      const [px, py, persp] = project(x, y, z, cam);
      const twinkle = 0.62 + 0.38 * Math.sin(t * 1.4 + P.phase[i]);
      const sz = P.size[i] * cam.scale * persp * 0.0026 * (1 + (1 - e) * 1.8);
      const spr = sprites[P.cls[i]] || sprites[0];
      const spark = i % 19 === 0;
      // 越靠树冠表面越亮：内部暗下去才有体积，不会糊成一根白柱
      const rr = Math.hypot(x, z) / Math.max(0.02, 0.34 * Math.pow(1 - clamp(y, 0, 1), 1.1));
      // 枝条末梢提亮，长出层层的锯齿轮廓
      const tip = clamp((rr - 0.80) / 0.20, 0, 1);
      const shade = (0.26 + 0.74 * Math.pow(clamp(rr, 0, 1), 0.55)) * (1 + tip * 0.65);
      if (spark) {
        // 少数「亮片」：一颗颗小辉光，负责闪烁
        const gs = sz * 3.4;
        ctx.globalAlpha = clamp(0.32 * twinkle * persp * e * shade, 0, 1);
        ctx.drawImage(spr, px - gs, py - gs, gs * 2, gs * 2);
      } else {
        // 大多数：硬边小点，边界清楚，树才不会糊成雾
        ctx.globalAlpha = clamp(0.26 * twinkle * persp * e * shade, 0, 1);
        ctx.fillStyle = spr.__color;
        ctx.beginPath();
        ctx.arc(px, py, Math.max(0.7, sz * 1.15), 0, TAU);
        ctx.fill();
      }
    }
    ctx.restore();

    // 彩带
    drawGarland(t, cam, fade);

    // 挂饰
    drawBaubles(t, cam);

    // 礼盒
    drawGifts(t, cam, dt / 1000);

    // 树顶星
    drawStar(t, cam, fade);

    // 雪
    drawSnow(dt / 1000, t);
    drawBursts(dt / 1000);

    // 全部拆开的那一刻回调一次
    if (photoCount > 0 && !allOpenFired && gifts.slice(0, photoCount).every((g) => g.opened)) {
      allOpenFired = true;
      opts.onAllOpen && opts.onAllOpen();
    }

    stats.fps = stats.fps * 0.9 + (1000 / Math.max(1, dt)) * 0.1;
    acc += dt; frames++;
    if (acc > 500) {
      const avg = acc / frames;
      if (avg > 26 && quality > 0.5) { quality = 0.5; stats.level = 'reduced'; resize(); seedSnow(); }
      acc = 0; frames = 0;
      opts.onStats && opts.onStats(stats);
    }
    requestAnimationFrame(frame);
  }

  function drawGarland(t, cam, fade) {
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    layout.garland.forEach((strand, si) => {
      // 先描一条细线保证连续，再用辉光点做流动高光
      for (let i = 0; i < strand.length - 1; i++) {
        const [x, y, z] = strand[i];
        const [x2, y2, z2] = strand[i + 1];
        const a1 = project(x, y, z, cam), a2 = project(x2, y2, z2, cam);
        const u = i / strand.length;
        const grow = clamp(fade * 1.7 - u * 0.6, 0, 1);
        const pulse = Math.pow(Math.max(0, Math.sin((t * 0.5 - u * 2.0 + si) * Math.PI)), 10);
        ctx.globalAlpha = (0.16 + pulse * 0.5) * grow;
        ctx.strokeStyle = theme.garland;
        ctx.lineWidth = (1.1 + pulse * 1.6) * dpr * a1[2];
        ctx.beginPath();
        ctx.moveTo(a1[0], a1[1]);
        ctx.lineTo(a2[0], a2[1]);
        ctx.stroke();
        if (i % 3 === 0) {
          const sz = (1.4 + pulse * 3.2) * dpr * a1[2];
          ctx.globalAlpha = (0.22 + pulse * 0.6) * grow;
          ctx.drawImage(sprites[1], a1[0] - sz, a1[1] - sz, sz * 2, sz * 2);
        }
      }
    });
    ctx.restore();
  }

  function drawBaubles(t, cam) {
    ctx.save();
    for (const b of layout.baubles) {
      const [px, py, persp] = project(b.p[0], b.p[1], b.p[2], cam);
      const r = b.s * cam.scale * persp * 0.95;
      const col = [theme.accent, theme.warm, theme.main, theme.garland][b.c % 4];
      const g = ctx.createRadialGradient(px - r * 0.35, py - r * 0.4, r * 0.05, px, py, r);
      g.addColorStop(0, 'rgba(255,255,255,0.95)');
      g.addColorStop(0.35, rgba(col, 0.9));
      g.addColorStop(0.8, rgba(col, 0.45));
      g.addColorStop(1, rgba(col, 0.05));
      ctx.globalAlpha = 0.9 * persp;
      ctx.fillStyle = g;
      ctx.beginPath(); ctx.arc(px, py, r, 0, TAU); ctx.fill();
      // 挂绳
      ctx.strokeStyle = rgba(theme.garland, 0.18);
      ctx.lineWidth = 1 * dpr;
      ctx.beginPath(); ctx.moveTo(px, py - r); ctx.lineTo(px, py - r * 3.2); ctx.stroke();
    }
    ctx.restore();
  }

  /* ---------- 照片礼物 ---------- */
  const imageCache = new Map();
  function loadImage(src) {
    if (!imageCache.has(src)) {
      const img = new Image();
      img.decoding = 'async';
      img.src = src;
      imageCache.set(src, img);
    }
    return imageCache.get(src);
  }

  const gifts = [];        // 每个盒子：{phase, target, opened, photo}
  let allOpenFired = false;
  let photoCount = 0;

  function setPhotos(list) {
    const items = (list || []).slice(0, layout.gifts.length);
    photoCount = items.length;
    allOpenFired = false;
    gifts.length = 0;
    layout.gifts.forEach((_, i) => {
      const photo = items[i] || null;
      gifts.push({ phase: 0, target: 0, opened: false, photo, img: photo ? loadImage(photo.src) : null });
    });
  }

  function giftOpacity(i) { return i < photoCount ? 1 : 0.55; }

  function openGift(i, silent) {
    const g = gifts[i];
    if (!g || !g.photo || g.target === 1) return false;
    g.target = 1;
    const [px, py] = giftAnchor(i);
    spawnBurst(px, py - 10 * dpr, 46);
    opts.onGiftOpen && opts.onGiftOpen(i);
    return true;
  }

  function closeGift(i) {
    const g = gifts[i];
    if (!g) return;
    g.target = 0;
  }

  function giftAnchor(i) {
    const cam = currentCam;
    const g = layout.gifts[i];
    const [px, py] = project(g.p[0], g.p[1], g.p[2], cam);
    return [px, py];
  }

  function allOpened() {
    return photoCount > 0 && gifts.slice(0, photoCount).every((g) => g.opened);
  }

  /* ---------- 开启时炸开的金色雪屑 ---------- */
  const bursts = [];
  function spawnBurst(px, py, n) {
    for (let k = 0; k < n; k++) {
      const a = -Math.PI / 2 + (Math.random() - 0.5) * Math.PI * 1.8;
      const sp = (60 + Math.random() * 260) * dpr;
      bursts.push({
        x: px, y: py,
        vx: Math.cos(a) * sp, vy: Math.sin(a) * sp,
        life: 1, decay: 0.55 + Math.random() * 0.5,
        r: (0.8 + Math.random() * 2.2) * dpr,
        c: Math.random() < 0.6 ? 1 : 2,
      });
    }
  }

  function drawBursts(dt) {
    if (!bursts.length) return;
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    for (let i = bursts.length - 1; i >= 0; i--) {
      const b = bursts[i];
      b.life -= b.decay * dt;
      if (b.life <= 0) { bursts.splice(i, 1); continue; }
      b.vy += 420 * dpr * dt;
      b.vx *= 0.985;
      b.x += b.vx * dt;
      b.y += b.vy * dt;
      const spr = sprites[b.c % sprites.length];
      const sz = b.r * (0.6 + b.life);
      ctx.globalAlpha = b.life * 0.9;
      ctx.drawImage(spr, b.x - sz, b.y - sz, sz * 2, sz * 2);
    }
    ctx.restore();
  }

  /* ---------- 礼盒与拍立得 ---------- */
  function drawGifts(t, cam, dt) {
    ctx.save();
    for (let i = 0; i < layout.gifts.length; i++) {
      const g = layout.gifts[i];
      const state = gifts[i] || { phase: 0, target: 0, photo: null };
      if (state.target !== undefined) {
        const k = Math.min(1, dt * 9);
        state.phase += (state.target - state.phase) * k;
        if (state.target === 1 && state.phase > 0.985) state.opened = true;
      }
      const phase = state.phase || 0;
      const [px, py, persp] = project(g.p[0], g.p[1], g.p[2], cam);
      const w = g.s * cam.scale * persp * 0.85;
      const h = w * 0.92;
      const col = [theme.accent, theme.warm, theme.garland, theme.main][g.c % 4];
      const alpha = giftOpacity(i) * (0.55 + 0.45 * persp);

      ctx.save();
      ctx.translate(px, py + h * 0.06);
      ctx.rotate(g.rot * 0.25);
      ctx.globalAlpha = alpha;

      // 地面影子
      const sh = ctx.createRadialGradient(0, 0, 0, 0, 0, w * 0.75);
      sh.addColorStop(0, 'rgba(0,0,0,0.5)');
      sh.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = sh;
      ctx.beginPath(); ctx.ellipse(0, 0, w * 0.7, h * 0.18, 0, 0, TAU); ctx.fill();

      // 盒身
      const body = ctx.createLinearGradient(-w / 2, -h, w / 2, 0);
      body.addColorStop(0, mix(col, '#ffffff', 0.42));
      body.addColorStop(0.55, col);
      body.addColorStop(1, mix(col, '#000000', 0.4));
      ctx.fillStyle = body;
      roundRect(ctx, -w / 2, -h, w, h, w * 0.08);
      ctx.fill();

      // 缎带（竖）
      ctx.fillStyle = rgba(theme.garland, 0.92);
      ctx.fillRect(-w * 0.045, -h, w * 0.09, h);
      // 缎带（横）
      ctx.fillRect(-w / 2, -h * 0.52, w, h * 0.1);

      // 盒盖：打开时向后翻起并抬升
      ctx.save();
      ctx.translate(0, -h * 0.98 - phase * h * 0.55);
      ctx.rotate(-phase * 0.55);
      const lid = ctx.createLinearGradient(-w * 0.55, -h * 0.2, w * 0.55, h * 0.2);
      lid.addColorStop(0, mix(col, '#ffffff', 0.5));
      lid.addColorStop(1, mix(col, '#000000', 0.15));
      ctx.fillStyle = lid;
      roundRect(ctx, -w * 0.55, -h * 0.16, w * 1.1, h * 0.2, w * 0.05);
      ctx.fill();
      ctx.fillStyle = rgba(theme.garland, 0.95);
      ctx.fillRect(-w * 0.05, -h * 0.16, w * 0.1, h * 0.2);
      // 蝴蝶结
      if (phase < 0.6) {
        ctx.save();
        ctx.translate(0, -h * 0.16);
        ctx.globalAlpha = alpha * (1 - phase / 0.6);
        ctx.strokeStyle = rgba(theme.garland, 0.9);
        ctx.lineWidth = w * 0.06;
        ctx.beginPath();
        ctx.moveTo(-w * 0.16, -h * 0.02);
        ctx.quadraticCurveTo(-w * 0.02, -h * 0.16, 0, 0);
        ctx.quadraticCurveTo(w * 0.02, -h * 0.16, w * 0.16, -h * 0.02);
        ctx.stroke();
        ctx.restore();
      }
      ctx.restore();

      // 盒内暖光
      if (phase > 0.02) {
        const glow = ctx.createRadialGradient(0, -h * 0.8, 0, 0, -h * 0.8, w * 1.1);
        glow.addColorStop(0, rgba(theme.warm, 0.9 * phase));
        glow.addColorStop(0.45, rgba(theme.warm, 0.28 * phase));
        glow.addColorStop(1, rgba(theme.warm, 0));
        ctx.globalCompositeOperation = 'lighter';
        ctx.fillStyle = glow;
        ctx.beginPath(); ctx.arc(0, -h * 0.8, w * 1.1, 0, TAU); ctx.fill();
        ctx.globalCompositeOperation = 'source-over';
      }

      // 拍立得卡片：从盒子里升起来
      if (state.photo && phase > 0.01) {
        const cw = Math.max(96 * dpr, w * 1.65) * (0.72 + 0.28 * phase);
        const ch = cw * 1.24;
        const rise = phase * (w * 2.1 + ch * 0.58);
        const cardCY = py + h * 0.06 - (w * 0.9 + rise);
        state.hit = [px - cw / 2, cardCY - ch / 2, cw, ch];
        drawCard(ctx, state, phase, cw, ch, rise, dpr);
      } else {
        state.hit = null;
      }
      ctx.restore();
    }
    ctx.restore();
  }

  function drawCard(c, state, phase, cw, ch, rise, scale) {
    const boxW = cw / 2.6;
    const tilt = (state.tilt || 0) * 0.08 + Math.sin(performance.now() / 1400 + cw) * 0.012 * phase;
    c.save();
    c.translate(0, -boxW * 0.9 - rise);
    c.rotate(tilt);
    c.globalAlpha = Math.min(1, phase * 1.6) * 0.98;

    // 卡片阴影
    c.save();
    c.shadowColor = 'rgba(0,0,0,0.55)';
    c.shadowBlur = 26 * scale;
    c.shadowOffsetY = 10 * scale;
    c.fillStyle = '#f7f3ea';
    roundRect(c, -cw / 2, -ch / 2, cw, ch, cw * 0.02);
    c.fill();
    c.restore();

    // 照片区（4:5）
    const pad = cw * 0.07;
    const pw = cw - pad * 2;
    const ph = ch - pad * 2 - cw * 0.19;
    const img = state.img;
    const ready = img && img.complete && img.naturalWidth;
    c.save();
    c.beginPath();
    c.rect(-cw / 2 + pad, -ch / 2 + pad, pw, ph);
    c.clip();
    if (ready) {
      // cover 裁切，避免把照片拉变形
      const ir = img.naturalWidth / img.naturalHeight;
      const br = pw / ph;
      let dw = pw, dh = ph, dx = 0, dy = 0;
      if (ir > br) { dw = ph * ir; dx = (pw - dw) / 2; } else { dh = pw / ir; dy = (ph - dh) / 2; }
      const x0 = -cw / 2 + pad, y0 = -ch / 2 + pad;
      c.drawImage(img, x0 + dx, y0 + dy, dw, dh);
    } else {
      const ph2 = c.createLinearGradient(0, -ch / 2, 0, ch / 2);
      ph2.addColorStop(0, rgba(theme.aurora[0], 0.5));
      ph2.addColorStop(1, rgba(theme.bg, 0.9));
      c.fillStyle = ph2;
      c.fillRect(-cw / 2 + pad, -ch / 2 + pad, pw, ph);
    }
    c.restore();

    // 卡片内框
    c.strokeStyle = 'rgba(255,255,255,0.35)';
    c.lineWidth = 1 * scale;
    c.strokeRect(-cw / 2 + pad, -ch / 2 + pad, pw, ph);

    // 手写祝福
    const caption = (state.photo.caption || '').trim();
    if (caption) {
      c.fillStyle = '#2a2f3a';
      const size = Math.round(cw * 0.082);
      c.font = `${size}px "Segoe Script","Bradley Hand","Kaiti SC","STKaiti","KaiTi",cursive`;
      c.textAlign = 'center';
      c.textBaseline = 'middle';
      const maxW = cw * 0.86;
      const lines = wrapText(c, caption, maxW).slice(0, 2);
      const baseY = ch / 2 - pad - cw * 0.075 * (lines.length);
      lines.forEach((line, k) => {
        c.fillText(line, 0, baseY + k * size * 1.25);
      });
    }
    c.restore();
  }

  function wrapText(c, text, maxWidth) {
    const lines = [];
    let line = '';
    for (const ch of text) {
      const test = line + ch;
      if (c.measureText(test).width > maxWidth && line) {
        lines.push(line);
        line = ch;
      } else {
        line = test;
      }
    }
    if (line) lines.push(line);
    return lines;
  }

  function drawStar(t, cam, fade) {
    const s = layout.star;
    const [px, py, persp] = project(s.p[0], s.p[1] - 0.03, s.p[2], cam);
    const r = s.size * cam.scale * persp;
    const grow = clamp((fade - 0.55) / 0.45, 0, 1);
    if (grow <= 0) return;
    const pulse = 0.88 + 0.12 * Math.sin(t * 1.6);
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    ctx.globalAlpha = 0.42 * grow;
    const g = ctx.createRadialGradient(px, py, 0, px, py, r * 3.4 * pulse);
    g.addColorStop(0, rgba(theme.garland, 0.95));
    g.addColorStop(0.22, rgba(theme.warm, 0.55));
    g.addColorStop(1, rgba(theme.warm, 0));
    ctx.fillStyle = g;
    ctx.beginPath(); ctx.arc(px, py, r * 3.4 * pulse, 0, TAU); ctx.fill();

    // 光芒射线
    ctx.strokeStyle = rgba(theme.text, 0.20);
    ctx.lineWidth = 1.1 * dpr;
    for (let i = 0; i < s.rays; i++) {
      const a = (i / s.rays) * TAU + t * 0.12;
      const l = r * (1.7 + 1.1 * (0.5 + 0.5 * Math.sin(t * 1.2 + i)));
      ctx.beginPath();
      ctx.moveTo(px + Math.cos(a) * r * 0.9, py + Math.sin(a) * r * 0.9);
      ctx.lineTo(px + Math.cos(a) * l, py + Math.sin(a) * l);
      ctx.stroke();
    }

    // 五角星
    ctx.fillStyle = rgba(theme.text, 0.98);
    ctx.beginPath();
    for (let i = 0; i < 10; i++) {
      const a = -Math.PI / 2 + (i * Math.PI) / 5;
      const rr = i % 2 ? r * 0.36 : r;
      ctx[i ? 'lineTo' : 'moveTo'](px + Math.cos(a) * rr, py + Math.sin(a) * rr);
    }
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  }

  function drawSnow(dt, t) {
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    for (const f of snow) {
      f.y += f.v * dt;
      f.sway += dt * 0.7;
      if (f.y > 1.05) { f.y = -0.05; f.x = Math.random(); }
      const x = (f.x + Math.sin(f.sway) * 0.02) * W;
      const y = f.y * H;
      ctx.globalAlpha = f.a * 0.8;
      ctx.fillStyle = '#ffffff';
      ctx.beginPath(); ctx.arc(x, y, f.r * dpr, 0, TAU); ctx.fill();
    }
    ctx.restore();
  }

  function roundRect(c, x, y, w, h, r) {
    c.beginPath();
    c.moveTo(x + r, y);
    c.arcTo(x + w, y, x + w, y + h, r);
    c.arcTo(x + w, y + h, x, y + h, r);
    c.arcTo(x, y + h, x, y, r);
    c.arcTo(x, y, x + w, y, r);
    c.closePath();
  }

  /* ---------- 对外接口 ---------- */
  const api = {
    start() {
      if (started) return;
      started = true;
      t0 = performance.now();
      resize(); seedSnow(); seedStars();
      if (!reduce) intro = 0;
      requestAnimationFrame(frame);
    },
    restartIntro() { t0 = performance.now(); intro = reduce ? 1 : 0; },
    skipIntro() { intro = 1; t0 = performance.now() - 20000; },
    setTheme(p) { theme = p; buildSprites(); },
    setQuality(q) { quality = q; stats.level = q >= 1 ? 'full' : 'reduced'; resize(); buildParticles(); seedSnow(); },
    setPhotos,
    openGift,
    closeGift,
    toggleGift(i) {
      const g = gifts[i];
      if (!g || !g.photo) return;
      if (g.target === 1) closeGift(i); else openGift(i);
    },
    openAll() {
      for (let i = 0; i < photoCount; i++) openGift(i);
    },
    closeAll() { gifts.forEach((_, i) => closeGift(i)); },
    isOpened(i) { return !!(gifts[i] && gifts[i].target === 1); },
    get openedCount() { return gifts.slice(0, photoCount).filter((g) => g.opened).length; },
    get photoCount() { return photoCount; },
    get stats() { return stats; },
    get intro() { return intro; },
    resize,
    orbit(dx, dy) { yaw += dx * 0.005; pitch = clamp(pitch + dy * 0.003, -0.25, 0.45); },
    zoomBy(f) { zoom = clamp(zoom * f, 0.6, 1.8); },
  };

  buildParticles();
  buildSprites();
  resize();

  /* 点一下礼盒拆开，再点卡片收回；拖拽超过 8px 算旋转而不是点击 */
  let downX = 0, downY = 0;

  function tapAt(clientX, clientY) {
    const rect = canvas.getBoundingClientRect();
    const x = (clientX - rect.left) * dpr;
    const y = (clientY - rect.top) * dpr;

    // 先看已经展开的卡片：点卡片 = 收回去
    for (let i = gifts.length - 1; i >= 0; i--) {
      const st = gifts[i];
      if (!st || !st.hit || st.phase < 0.5) continue;
      const [hx, hy, hw, hh] = st.hit;
      if (x >= hx && x <= hx + hw && y >= hy && y <= hy + hh) {
        closeGift(i);
        return true;
      }
    }
    // 再看盒子本体：点盒子 = 拆开
    for (let i = gifts.length - 1; i >= 0; i--) {
      const st = gifts[i];
      if (!st || !st.photo) continue;
      const g = layout.gifts[i];
      const [px, py, persp] = project(g.p[0], g.p[1], g.p[2], currentCam);
      const w = Math.max(30 * dpr, g.s * currentCam.scale * persp * 0.85);
      if (Math.abs(x - px) < w * 0.9 && Math.abs(y - (py - w * 0.5)) < w * 0.9) {
        if (st.target === 1) closeGift(i); else openGift(i);
        return true;
      }
    }
    return false;
  }

  canvas.addEventListener('pointerdown', (e) => {
    dragging = true;
    lastX = downX = e.clientX;
    lastY = downY = e.clientY;
    canvas.setPointerCapture(e.pointerId);
  });
  canvas.addEventListener('pointerup', (e) => {
    dragging = false;
    if (Math.hypot(e.clientX - downX, e.clientY - downY) < 8) {
      if (!tapAt(e.clientX, e.clientY)) opts.onSceneTap && opts.onSceneTap(e);
    }
  });
  canvas.addEventListener('pointercancel', () => { dragging = false; });
  canvas.addEventListener('pointermove', (e) => {
    if (!dragging) return;
    api.orbit(e.clientX - lastX, e.clientY - lastY);
    lastX = e.clientX; lastY = e.clientY;
  });
  canvas.addEventListener('wheel', (e) => { e.preventDefault(); api.zoomBy(e.deltaY > 0 ? 0.96 : 1.04); }, { passive: false });
  window.addEventListener('resize', () => api.resize());

  return api;
}














