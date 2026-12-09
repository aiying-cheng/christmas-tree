/* 音乐与音效：浏览器不允许自动播放，所以第一次交互才解锁；解锁后给一段淡入。 */

export function createAudio({ onState, onBuffering } = {}) {
  const el = new Audio();
  el.loop = true;
  el.preload = 'auto';
  el.volume = 0;

  let track = null;          // {id, title, url}
  let unlocked = false;
  let wanted = false;        // 用户是否想听（先静音，等第一次交互）
  let ducked = false;
  let userPaused = false;      // 只有用户按暂停才是 true，其它都算意外中断
  let fadeTimer = 0;
  let buffering = false;       // 正在等数据（网络慢时不要硬播，否则就是断续的杂音）
  const MIN_AHEAD = 3.5;       // 启动前至少缓冲 3.5 秒
  const blobUrl = { key: '', url: '' };
  const BASE_VOLUME = 0.55;

  const ctxRef = { ctx: null };
  function audioCtx() {
    if (!ctxRef.ctx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (AC) ctxRef.ctx = new AC();
    }
    return ctxRef.ctx;
  }

  function emit() {
    onState && onState({
      track,
      playing: !el.paused && !el.ended,
      unlocked,
      muted: !wanted,
    });
  }

  function fadeTo(target, ms = 900) {
    cancelAnimationFrame(fadeTimer);
    const start = el.volume;
    const t0 = performance.now();
    const step = (now) => {
      const k = Math.min(1, (now - t0) / ms);
      el.volume = Math.max(0, Math.min(1, start + (target - start) * k));
      if (k < 1) fadeTimer = requestAnimationFrame(step);
    };
    fadeTimer = requestAnimationFrame(step);
  }

  /* 往前已经缓冲了多少秒 */
  function ahead() {
    try {
      const t = el.currentTime;
      for (let i = 0; i < el.buffered.length; i++) {
        if (el.buffered.start(i) <= t + 0.25 && t <= el.buffered.end(i)) {
          return el.buffered.end(i) - t;
        }
      }
      return el.buffered.length ? Math.max(0, el.buffered.end(el.buffered.length - 1) - t) : 0;
    } catch (e) {
      return 0;
    }
  }

  function setBuffering(on, ratio) {
    if (buffering === on) {
      if (on && onBuffering) onBuffering(true, ratio || 0);
      return;
    }
    buffering = on;
    if (on) fadeTo(0, 180);
    onBuffering && onBuffering(on, ratio || 0);
  }

  /* 等够 MIN_AHEAD 再真正开播：一次性把这几秒补上，就不会一顿一顿 */
  async function playWhenReady() {
    if (!track || !wanted || !unlocked) return;
    if (buffering) return;
    if (ahead() >= MIN_AHEAD || el.readyState >= 4) {
      await tryPlay();
      return;
    }
    setBuffering(true);
    const t0 = performance.now();
    while (wanted && track && performance.now() - t0 < 15000) {
      await new Promise((r) => setTimeout(r, 220));
      if (ahead() >= MIN_AHEAD || el.readyState >= 4) break;
    }
    setBuffering(false);
    if (wanted && track) await tryPlay();
  }

  function desiredVolume() {
    return wanted ? (ducked ? BASE_VOLUME * 0.35 : BASE_VOLUME) : 0;
  }

  async function tryPlay() {
    if (!track || !wanted) return;
    if (ahead() < MIN_AHEAD && el.readyState < 4) { playWhenReady(); return; }
    try {
      await el.play();
      fadeTo(desiredVolume());
    } catch {
      /* 还没拿到用户手势，等 unlock */
    }
    emit();
  }

  // 网络抖动 / 无 Range 的服务器会让 <audio> 自己停住；只要用户没按暂停就自动续上
  el.addEventListener('waiting', () => { if (wanted && !userPaused) playWhenReady(); });
  el.addEventListener('stalled', () => { if (wanted && !userPaused) playWhenReady(); });
  el.addEventListener('canplaythrough', () => { if (wanted && !userPaused && el.paused) tryPlay(); });
  el.addEventListener('progress', () => {
    // 数据在涨：如果因为缓冲停着，够量了就续上
    if (buffering && ahead() >= MIN_AHEAD) { setBuffering(false); tryPlay(); }
  });
  el.addEventListener('error', () => { if (wanted && !userPaused) setTimeout(() => tryPlay(), 900); });
  el.addEventListener('ended', () => {
    if (!wanted) return;
    try { el.currentTime = 0; } catch (e) {}
    tryPlay();
  });
  el.addEventListener('pause', () => {
    if (!wanted || userPaused) return;
    setTimeout(() => { if (wanted && !userPaused && el.paused) tryPlay(); }, 360);
  });

  const blobCache = new Map();   // url -> objectURL

  function setTrack(next) {
    const same = track && next && track.id === next.id;
    track = next || null;
    if (!track) {
      el.pause();
      el.removeAttribute('src');
      emit();
      return;
    }
    if (!same) {
      el.pause();
      el.removeAttribute('src');
      el.load();
      loadAudio(track.url);
    }
    if (unlocked) tryPlay();
    emit();
  }

  /* 短版只有 ~190KB：整段下完再播，中途永远不会断
   * （PythonAnywhere 免费实例带宽约 14KB/s，边下边播一定卡） */
  async function loadAudio(url) {
    if (!url) return;
    const cached = blobCache.get(url);
    if (cached) {
      el.src = cached;
      el.currentTime = 0;
      if (unlocked && wanted) tryPlay();
      return;
    }
    setBuffering(true, 0);
    try {
      const res = await fetch(url, { cache: 'force-cache' });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const total = Number(res.headers.get('content-length') || 0);
      const chunks = [];
      let got = 0;
      if (res.body && res.body.getReader) {
        const reader = res.body.getReader();
        for (;;) {
          const step = await reader.read();
          if (step.done) break;
          chunks.push(step.value);
          got += step.value.length;
          setBuffering(true, total ? got / total : 0);
        }
      } else {
        const buf = await res.arrayBuffer();
        chunks.push(new Uint8Array(buf));
      }
      const obj = URL.createObjectURL(new Blob(chunks, { type: 'audio/mpeg' }));
      blobCache.set(url, obj);
      if (!track || track.url !== url) return;
      el.src = obj;
      el.currentTime = 0;
    } catch (e) {
      if (track && track.url === url) el.src = url;   // 兜底：直连流式
    } finally {
      setBuffering(false, 1);
    }
    if (unlocked && wanted) tryPlay();
  }

  function unlock() {
    if (unlocked) return;
    unlocked = true;
    if (track && wanted) tryPlay();
    emit();
  }

  function play() {
    if (!track) return false;
    userPaused = false;
    unlocked = true;
    wanted = true;
    tryPlay();
    emit();
    return true;
  }

  function pause() {
    userPaused = true;
    wanted = false;
    fadeTo(0, 420);
    setTimeout(() => { if (!wanted) el.pause(); }, 460);
    emit();
  }

  /* 按钮：暂停中就播放，正在播才暂停——第一次点击必然是「开」 */
  function toggle() {
    if (!track) { emit(); return false; }
    const playing = !el.paused && !el.ended;
    if (playing && wanted) { pause(); return false; }
    return play();
  }

  function duck(on) {
    ducked = on;
    if (!el.paused) fadeTo(desiredVolume(), 500);
  }

  /* 拆礼物的声音：一声很轻的「纸被推开」+ 一串温暖的小铃
   * 要点：不要尖锐。所以只用低通 2.4kHz、泛音只留八度、起音软、拖尾长。
   * 全部实时合成，不依赖音频文件，离线包里也能响。 */
  function chime(notes = [523.25, 659.25, 783.99], opts = {}) {
    const ctx = audioCtx();
    if (!ctx) return;
    if (ctx.state === 'suspended') ctx.resume();
    const now = ctx.currentTime;
    const level = opts.gain == null ? 1 : opts.gain;

    const bus = ctx.createGain();
    bus.gain.value = 0.85 * level;
    // 一道温和的低通：把 3kHz 以上全削掉，这是"不刺耳"的关键
    const tone = ctx.createBiquadFilter();
    tone.type = 'lowpass';
    tone.frequency.setValueAtTime(2400, now);
    tone.frequency.exponentialRampToValueAtTime(1500, now + 1.6);
    tone.Q.value = 0.25;
    bus.connect(tone).connect(ctx.destination);

    /* ① 极轻的纸声：只是给"拆开"一点触感，音量压到很低 */
    if (opts.noise !== 0) {
      const len = Math.floor(ctx.sampleRate * 0.28);
      const buf = ctx.createBuffer(1, len, ctx.sampleRate);
      const data = buf.getChannelData(0);
      for (let i = 0; i < len; i++) {
        const k = i / len;
        data[i] = (Math.random() * 2 - 1) * Math.pow(1 - k, 3.2) * Math.min(1, k * 10);
      }
      const noise = ctx.createBufferSource();
      noise.buffer = buf;
      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.setValueAtTime(1100, now);
      bp.frequency.exponentialRampToValueAtTime(520, now + 0.28);
      bp.Q.value = 0.7;
      const ng = ctx.createGain();
      ng.gain.value = 0.05;
      noise.connect(bp).connect(ng).connect(bus);
      noise.start(now);
    }

    /* ② 铃音：正弦为主 + 一个八度泛音（不加三度泛音，那是最尖的来源） */
    notes.forEach((freq, i) => {
      const t = now + 0.05 + i * 0.075;
      const amp = 0.055 * (1 - i * 0.1);
      [[1, 1], [2, 0.16]].forEach(([mul, g0], hi) => {
        const osc = ctx.createOscillator();
        const g = ctx.createGain();
        osc.type = 'sine';
        osc.frequency.value = freq * mul;
        g.gain.setValueAtTime(0, t);
        g.gain.linearRampToValueAtTime(amp * g0, t + 0.025);   // 软起音
        g.gain.exponentialRampToValueAtTime(0.0003, t + (hi ? 3.2 : 2.4));
        osc.connect(g).connect(bus);
        osc.start(t);
        osc.stop(t + 3.4);
      });
    });
  }

  /* 五声音阶：每个礼物往上走两度，拆得越多旋律越高，像一串铃铛 */
  const PENTA = [261.63, 293.66, 329.63, 392.0, 440.0]; // C D E G A
  function noteAt(k) {
    const i = ((k % 5) + 5) % 5;
    return PENTA[i] * Math.pow(2, Math.floor(k / 5));
  }
  function giftChime(index) {
    const k = (index * 2) % 10;
    chime([noteAt(k), noteAt(k + 2), noteAt(k + 4)], { gain: 0.95 });
  }

  function pop() {
    const ctx = audioCtx();
    if (!ctx) return;
    if (ctx.state === 'suspended') ctx.resume();
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(420, now);
    osc.frequency.exponentialRampToValueAtTime(180, now + 0.16);
    gain.gain.setValueAtTime(0.05, now);
    gain.gain.exponentialRampToValueAtTime(0.0005, now + 0.2);
    osc.connect(gain).connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.22);
  }

  // 第一次交互解锁音频（iOS / Chrome 都吃这一套）
  const onFirst = () => {
    unlock();
    window.removeEventListener('pointerdown', onFirst);
    window.removeEventListener('keydown', onFirst);
    window.removeEventListener('touchstart', onFirst);
  };
  window.addEventListener('pointerdown', onFirst, { once: true });
  window.addEventListener('keydown', onFirst, { once: true });
  window.addEventListener('touchstart', onFirst, { once: true });

  return {
    setTrack, toggle, play, pause, unlock, duck, chime, giftChime, pop, el,
    get state() { return { track, unlocked, wanted, playing: !el.paused && !el.ended }; },
  };
}
