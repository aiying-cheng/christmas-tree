/* 音乐与音效：浏览器不允许自动播放，所以第一次交互才解锁；解锁后给一段淡入。 */

export function createAudio({ onState } = {}) {
  const el = new Audio();
  el.loop = true;
  el.preload = 'auto';
  el.volume = 0;

  let track = null;          // {id, title, url}
  let unlocked = false;
  let wanted = false;        // 用户是否想听（先静音，等第一次交互）
  let ducked = false;
  let fadeTimer = 0;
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

  function desiredVolume() {
    return wanted ? (ducked ? BASE_VOLUME * 0.35 : BASE_VOLUME) : 0;
  }

  async function tryPlay() {
    if (!track || !wanted) return;
    try {
      await el.play();
      fadeTo(desiredVolume());
    } catch {
      /* 还没拿到用户手势，等 unlock */
    }
    emit();
  }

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
      el.src = track.url;
      el.currentTime = 0;
    }
    if (unlocked) tryPlay();
    emit();
  }

  function unlock() {
    if (unlocked) return;
    unlocked = true;
    if (track && wanted) tryPlay();
    emit();
  }

  function play() {
    if (!track) return false;
    unlocked = true;
    wanted = true;
    tryPlay();
    emit();
    return true;
  }

  function pause() {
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

  /* 极简合成音效：拆礼物的叮、点卡片的噗 */
  function chime(notes = [880, 1174.7, 1567.9]) {
    const ctx = audioCtx();
    if (!ctx) return;
    if (ctx.state === 'suspended') ctx.resume();
    const now = ctx.currentTime;
    notes.forEach((freq, i) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.value = freq;
      const t = now + i * 0.075;
      gain.gain.setValueAtTime(0, t);
      gain.gain.linearRampToValueAtTime(0.06, t + 0.01);
      gain.gain.exponentialRampToValueAtTime(0.0008, t + 0.9);
      osc.connect(gain).connect(ctx.destination);
      osc.start(t);
      osc.stop(t + 0.95);
    });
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
    setTrack, toggle, play, pause, unlock, duck, chime, pop, el,
    get state() { return { track, unlocked, wanted, playing: !el.paused && !el.ended }; },
  };
}
