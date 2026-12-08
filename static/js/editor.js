/* 制作台：选照片 → 写祝福 → 挑主题/音乐 → 发布链接 → 手机上扫码打开。 */

const $ = (sel) => document.querySelector(sel);
const MAX_PHOTOS = 6;
const MAX_SIDE = 1400;

const state = {
  photos: [],          // {dataUrl, caption}
  theme: 'frost',
  track: '',
  themes: [],
  tracks: [],
  busy: false,
};
let previewTimer = 0;
let audition = null;

/* ---------------------------------------------------------------- 工具 */
function setHint(text, tone = '') {
  const el = $('#hintline');
  el.textContent = text || '';
  el.style.color = tone === 'error' ? '#ff9b9b' : tone === 'ok' ? '#a8e4b7' : '';
}

function clamp(v, a, b) { return v < a ? a : v > b ? b : v; }

async function downscale(file) {
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, MAX_SIDE / Math.max(bitmap.width, bitmap.height));
  const w = Math.round(bitmap.width * scale);
  const h = Math.round(bitmap.height * scale);
  const canvas = document.createElement('canvas');
  canvas.width = w; canvas.height = h;
  canvas.getContext('2d').drawImage(bitmap, 0, 0, w, h);
  bitmap.close?.();
  return canvas.toDataURL('image/jpeg', 0.86);
}

function dataUrlToBlob(dataUrl) {
  const [head, b64] = dataUrl.split(',');
  const mime = /:(.*?);/.exec(head)[1];
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new Blob([bytes], { type: mime });
}

/* ---------------------------------------------------------------- 照片 */
async function addFiles(files) {
  const list = [...files].filter((f) => f.type.startsWith('image/'));
  const room = MAX_PHOTOS - state.photos.length;
  if (room <= 0) { setHint(`最多 ${MAX_PHOTOS} 张照片，先删一张再加吧`, 'error'); return; }
  const take = list.slice(0, room);
  if (list.length > room) setHint(`这次只放得下 ${room} 张，剩下的下次再放`, 'error');
  for (const file of take) {
    try {
      const dataUrl = await downscale(file);
      state.photos.push({ dataUrl, caption: '' });
    } catch (err) {
      console.warn('照片读取失败', err);
      setHint('有一张照片读不出来，换一张试试', 'error');
    }
  }
  renderPhotos();
  save();
}

function renderPhotos() {
  const box = $('#photos');
  box.innerHTML = '';
  state.photos.forEach((photo, i) => {
    const row = document.createElement('div');
    row.className = 'photo';
    row.innerHTML = `
      <img alt="" src="${photo.dataUrl}">
      <div>
        <input class="cap" maxlength="40" placeholder="这张照片的一句话（可不写）" value="${photo.caption.replace(/"/g, '&quot;')}">
        <div class="num">${String(i + 1).padStart(2, '0')}</div>
      </div>
      <button class="del" title="移除">×</button>`;
    row.querySelector('.cap').addEventListener('input', (e) => {
      photo.caption = e.target.value;
      save(true);
    });
    row.querySelector('.del').addEventListener('click', () => {
      state.photos.splice(i, 1);
      renderPhotos();
      save();
    });
    box.appendChild(row);
  });
  $('#photo-note').textContent = `${state.photos.length} / ${MAX_PHOTOS}`;
  $('#drop').style.display = state.photos.length >= MAX_PHOTOS ? 'none' : '';
}

/* ---------------------------------------------------------------- 主题 / 音乐 */
function renderThemes() {
  const box = $('#themes');
  box.innerHTML = '';
  state.themes.forEach((t) => {
    const btn = document.createElement('button');
    btn.className = 'theme' + (t.id === state.theme ? ' active' : '');
    btn.innerHTML = `<span class="dot" style="background:${t.main};color:${t.main}"></span>${t.label}`;
    btn.addEventListener('click', () => {
      state.theme = t.id;
      renderThemes();
      save(true);
      refreshPreview();
    });
    box.appendChild(btn);
  });
}

function renderTracks() {
  const box = $('#tracks');
  box.innerHTML = '';
  const none = document.createElement('div');
  none.className = 'track' + (state.track ? '' : ' active');
  none.innerHTML = '<span class="play">—</span>不要音乐';
  none.addEventListener('click', () => { state.track = ''; renderTracks(); save(true); stopAudition(); });
  box.appendChild(none);

  state.tracks.forEach((t) => {
    const row = document.createElement('div');
    row.className = 'track' + (state.track === t.id ? ' active' : '');
    row.innerHTML = `<span class="play">▶</span>${t.title}<span class="mood">${t.mood || ''}</span>`;
    row.addEventListener('click', () => {
      if (state.track === t.id && audition) { stopAudition(); return; }
      state.track = t.id;
      renderTracks();
      save(true);
      auditionTrack(t);
    });
    box.appendChild(row);
  });
}

function auditionTrack(track) {
  stopAudition();
  try {
    audition = new Audio(track.url);
    audition.volume = 0.5;
    audition.play().catch(() => setHint('浏览器拦住了试听，点一下页面再试'));
  } catch { /* 忽略 */ }
}
function stopAudition() {
  if (audition) { audition.pause(); audition = null; }
}

/* ---------------------------------------------------------------- 草稿 & 预览 */
function save(silent = false) {
  const draft = {
    photos: state.photos.map((p) => ({ src: p.dataUrl, caption: p.caption })),
    title: $('#title').value.trim(),
    greeting: $('#greeting').value.trim(),
    recipient: $('#recipient').value.trim(),
    theme: state.theme,
    track: state.track,
  };
  try {
    localStorage.setItem('xmas:draft', JSON.stringify(draft));
  } catch {
    if (!silent) setHint('照片太大了，浏览器存不下草稿（已上传的照片仍然能发布）', 'error');
  }
}

function refreshPreview() {
  clearTimeout(previewTimer);
  previewTimer = setTimeout(() => {
    const frame = $('#preview');
    // 预览直接用最终画面（still=1），编辑时不用等片头一遍遍重放
    frame.src = `/view?draft=1&still=1&t=${Date.now()}`;
  }, 260);
}

/* ---------------------------------------------------------------- 发布 */
async function publish() {
  if (state.busy) return;
  if (!state.photos.length) {
    setHint('先放至少一张照片吧', 'error');
    return;
  }
  state.busy = true;
  const btn = $('#publish');
  btn.disabled = true;
  btn.textContent = '正在包装…';
  setHint('');

  try {
    const refs = [];
    for (let i = 0; i < state.photos.length; i++) {
      const photo = state.photos[i];
      const blob = dataUrlToBlob(photo.dataUrl);
      const form = new FormData();
      form.append('photo', blob, `photo-${i + 1}.jpg`);
      const res = await fetch('/api/upload', { method: 'POST', body: form });
      const data = await res.json();
      if (!res.ok) throw new Error(data.message || `上传失败（${res.status}）`);
      refs.push({ upload: data.upload, caption: photo.caption.trim() });
      btn.textContent = `正在包装 ${i + 1}/${state.photos.length}`;
    }

    const res = await fetch('/api/gifts', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        photos: refs,
        title: $('#title').value.trim(),
        greeting: $('#greeting').value.trim(),
        recipient: $('#recipient').value.trim(),
        theme: state.theme,
        track: state.track,
      }),
    });
    const gift = await res.json();
    if (!res.ok) throw new Error(gift.message || `发布失败（${res.status}）`);

    const url = new URL(gift.url, location.origin).href;
    $('#share-url').value = url;
    $('#qr').src = `/api/qr?text=${encodeURIComponent(url)}`;
    $('#open-link').href = url;
    const days = Math.max(1, Math.round((new Date(gift.expires_at) - Date.now()) / 86400000));
    $('#expire').textContent = `${days} 天`;
    const offline = $('#download-offline');
    offline.href = `/g/${gift.id}/offline`;
    offline.hidden = false;
    $('#result').hidden = false;
    $('#qrwrap').hidden = false;

    if (location.hostname === '127.0.0.1' || location.hostname === 'localhost') {
      setHint('链接已生成。要让手机扫码打开，请用 python app.py --tunnel 启动，再用隧道地址重新发布。', 'ok');
    } else {
      setHint('好了，把链接（或二维码）发过去吧。', 'ok');
    }
  } catch (err) {
    console.error(err);
    setHint(err.message || '出了点问题，再试一次', 'error');
  } finally {
    state.busy = false;
    btn.disabled = false;
    btn.textContent = '生成链接';
  }
}

/* ---------------------------------------------------------------- 事件绑定 */
async function boot() {
  const [themes, tracks] = await Promise.all([
    fetch('/api/themes').then((r) => r.json()),
    fetch('/api/tracks').then((r) => r.json()),
  ]);
  state.themes = themes;
  state.tracks = tracks;

  // 恢复草稿
  try {
    const draft = JSON.parse(localStorage.getItem('xmas:draft') || 'null');
    if (draft) {
      state.photos = (draft.photos || []).map((p) => ({ dataUrl: p.src, caption: p.caption || '' }));
      state.theme = draft.theme || state.theme;
      state.track = draft.track || '';
      $('#greeting').value = draft.greeting || '';
      $('#recipient').value = draft.recipient || '';
      $('#title').value = draft.title || '';
    }
  } catch { /* 草稿坏了就重来 */ }

  renderPhotos();
  renderThemes();
  renderTracks();
  updateGreetCount();

  $('#drop').addEventListener('click', () => $('#file').click());
  $('#file').addEventListener('change', (e) => { addFiles(e.target.files); e.target.value = ''; });

  ['dragenter', 'dragover'].forEach((type) => {
    $('#drop').addEventListener(type, (e) => { e.preventDefault(); $('#drop').classList.add('over'); });
  });
  ['dragleave', 'drop'].forEach((type) => {
    $('#drop').addEventListener(type, (e) => { e.preventDefault(); $('#drop').classList.remove('over'); });
  });
  $('#drop').addEventListener('drop', (e) => {
    if (e.dataTransfer?.files?.length) addFiles(e.dataTransfer.files);
  });
  window.addEventListener('paste', (e) => {
    const files = [...(e.clipboardData?.files || [])];
    if (files.length) addFiles(files);
  });

  const onText = () => { updateGreetCount(); save(true); refreshPreview(); };
  $('#greeting').addEventListener('input', onText);
  $('#recipient').addEventListener('input', onText);
  $('#title').addEventListener('input', onText);

  $('#publish').addEventListener('click', publish);
  $('#clear').addEventListener('click', () => {
    if (!confirm('清空所有照片和文字？')) return;
    state.photos = [];
    $('#greeting').value = '';
    $('#recipient').value = '';
    $('#title').value = '';
    $('#result').hidden = true;
    localStorage.removeItem('xmas:draft');
    renderPhotos();
    updateGreetCount();
    refreshPreview();
    setHint('已经清空了');
  });

  $('#copy').addEventListener('click', async () => {
    const url = $('#share-url').value;
    try {
      await navigator.clipboard.writeText(url);
      $('#copy').textContent = '已复制';
      setTimeout(() => { $('#copy').textContent = '复制'; }, 1600);
    } catch {
      $('#share-url').select();
      setHint('浏览器不让自动复制，链接已选中，Ctrl+C 一下吧');
    }
  });

  $('#refresh').addEventListener('click', refreshPreview);
  $('#open-view').addEventListener('click', () => window.open('/view?draft=1', '_blank'));

  // 预览里拆礼物时，音频上下文需要用户手势，这里不主动播放
  refreshPreview();
}

function updateGreetCount() {
  $('#greet-count').textContent = `${$('#greeting').value.length} / 120`;
}

boot().catch((err) => {
  console.error(err);
  setHint(`页面加载失败：${err.message}`, 'error');
});

