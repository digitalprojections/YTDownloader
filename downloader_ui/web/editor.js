'use strict';
// Reaction editor: two clips on a canvas, a timeline to line them up, and a render button.
const $ = (s) => document.querySelector(s);
const $$ = (s) => [...document.querySelectorAll(s)];
const token = document.querySelector('meta[name="app-session"]').content;
const KINDS = ['target', 'influencer'];
const NAMES = {target: 'TARGET', influencer: 'INFLUENCER'};
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const esc = (t) => String(t ?? '').replace(/[&<>"']/g, (c) => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));

async function api(path, data) {
  const r = await fetch(path, {method: data ? 'POST' : 'GET', headers: {'X-App-Token': token, ...(data ? {'Content-Type': 'application/json'} : {})}, ...(data ? {body: JSON.stringify(data)} : {})});
  const j = await r.json();
  if (!r.ok) throw new Error(j.error || 'The request failed.');
  return j;
}
function status(text, err = false) { const s = $('#status'); s.textContent = text || ''; s.title = text || ''; s.classList.toggle('err', !!err); }

// ---------------- state ----------------
const S = {
  canvas: {w: 1920, h: 1080}, preset: 'pip-br', edited: false,
  src: {target: null, influencer: null},          // {id, name, path, vw, vh, dur}
  layers: {target: {x: 0, y: 0, w: 1920, h: 1080, fit: 'contain', px: .5, py: .5, border: 0},
           influencer: {x: 1280, y: 680, w: 576, h: 324, fit: 'cover', px: .5, py: .5, border: 8}},
  order: ['target', 'influencer'], sel: 'influencer',
  offset: 0, trimStart: 0, trimEnd: null, infIn: 0, infOut: null, vol: {target: 1, influencer: 1}, duck: true, output: '',
  tracks: {target: {mute: false, hide: false, lock: false}, influencer: {mute: false, hide: false, lock: false}},
  zoom: 1, view0: 0, snap: true,
};
const video = {target: $('.layer[data-k=target] video'), influencer: $('.layer[data-k=influencer] video')};
const layerEl = {target: $('.layer[data-k=target]'), influencer: $('.layer[data-k=influencer]')};
function save() { try { localStorage.setItem('ytd-editor', JSON.stringify({...S, src: {target: S.src.target && {path: S.src.target.path}, influencer: S.src.influencer && {path: S.src.influencer.path}}})); } catch {} }
const tDur = () => S.src.target?.dur || 0;
const iDur = () => S.src.influencer?.dur || 0;
const cutEnd = () => S.trimEnd == null ? tDur() : Math.min(S.trimEnd, tDur());
const fps = () => 30;
const infOutV = () => Math.min(S.infOut ?? iDur(), iDur() || Infinity);
const infLen = () => Math.max(0.05, infOutV() - S.infIn);

// ---------------- layout presets ----------------
function aspect(kind) { const s = S.src[kind]; return s?.vw && s?.vh ? s.vw / s.vh : 16 / 9; }
function boxFor(ar, maxW, maxH) { let w = maxW, h = w / ar; if (h > maxH) { h = maxH; w = h * ar; } return {w: Math.round(w), h: Math.round(h)}; }
function corner(kind, where, scale) {
  const {w: W, h: H} = S.canvas, m = Math.round(Math.min(W, H) * 0.035);
  const portrait = H > W;
  const b = boxFor(aspect(kind), W * (portrait ? scale * 1.6 : scale), H * 0.5);
  return {x: where.includes('l') ? m : W - b.w - m, y: where.includes('t') ? m : H - b.h - m, w: b.w, h: b.h};
}
function applyPreset(name, user = true) {
  const {w: W, h: H} = S.canvas, L = S.layers;
  const set = (k, box, extra) => Object.assign(L[k], box, {px: .5, py: .5}, extra);
  if (name === 'swap') {
    const a = {...L.target}, b = {...L.influencer};
    ['x', 'y', 'w', 'h'].forEach((p) => { L.target[p] = b[p]; L.influencer[p] = a[p]; });
    S.order.reverse();
  } else if (name.startsWith('pip')) {
    set('target', {x: 0, y: 0, w: W, h: H}, {fit: 'contain', border: 0});
    set('influencer', corner('influencer', name.slice(4), 0.3), {fit: 'cover', border: 8});
    S.order = ['target', 'influencer'];
  } else if (name === 'side') {
    set('target', {x: 0, y: 0, w: W / 2, h: H}, {fit: 'contain', border: 0});
    set('influencer', {x: W / 2, y: 0, w: W / 2, h: H}, {fit: 'cover', border: 0});
  } else if (name === 'stack' || name === 'stack-rev') {
    const top = {x: 0, y: 0, w: W, h: H / 2}, bottom = {x: 0, y: H / 2, w: W, h: H / 2};
    set('target', name === 'stack' ? top : bottom, {fit: 'contain', border: 0});
    set('influencer', name === 'stack' ? bottom : top, {fit: 'cover', border: 0});
  } else if (name === 'inf-full') {
    set('influencer', {x: 0, y: 0, w: W, h: H}, {fit: 'cover', border: 0});
    set('target', corner('target', 'tr', 0.42), {fit: 'cover', border: 8});
    S.order = ['influencer', 'target'];
  }
  if (name !== 'swap') S.preset = name;
  S.edited = false;
  if (user) status('');
  render(); save();
}

// ---------------- stage drawing ----------------
let K = 1; // screen px per canvas px
function fitStage() {
  const vp = $('#viewport'), pad = 36;
  K = Math.min((vp.clientWidth - pad) / S.canvas.w, (vp.clientHeight - pad) / S.canvas.h);
  $('#stage').style.width = S.canvas.w * K + 'px';
  $('#stage').style.height = S.canvas.h * K + 'px';
  render();
}
function render() {
  KINDS.forEach((k) => {
    const L = S.layers[k], el = layerEl[k], v = video[k];
    Object.assign(el.style, {left: L.x * K + 'px', top: L.y * K + 'px', width: L.w * K + 'px', height: L.h * K + 'px',
      zIndex: 10 + S.order.indexOf(k), outline: L.border && S.sel !== k ? `${Math.max(1, L.border * K)}px solid #fff` : ''});
    v.style.objectFit = L.fit;
    v.style.objectPosition = L.fit === 'cover' ? `${L.px * 100}% ${L.py * 100}%` : '50% 50%';
    el.classList.toggle('sel', S.sel === k);
    el.classList.toggle('noclip', !S.src[k]);
    el.classList.toggle('locked', S.tracks[k].lock);
    el.classList.toggle('hiddenlayer', S.tracks[k].hide);
    v.muted = S.tracks[k].mute;
    const tr = $(`.track[data-k=${k}]`);
    tr.classList.toggle('muted', S.tracks[k].mute); tr.classList.toggle('hidden', S.tracks[k].hide); tr.classList.toggle('locked', S.tracks[k].lock);
    tr.querySelectorAll('.tb').forEach((b) => b.classList.toggle('on', !!S.tracks[k][b.dataset.t]));
  });
  const L = S.layers[S.sel];
  $('#sel-name').textContent = NAMES[S.sel]; $('#sel-name').className = 'tag ' + (S.sel === 'target' ? 't' : 'i');
  $$('#fit button').forEach((b) => b.classList.toggle('on', b.dataset.v === L.fit));
  $('#border').value = String(L.border || 0);
  [['nx', 'x'], ['ny', 'y'], ['nw', 'w'], ['nh', 'h']].forEach(([id, p]) => { if (document.activeElement !== $('#' + id)) $('#' + id).value = Math.round(L[p]); });
  $('#render').disabled = !(S.src.target && S.src.influencer) || !!job;
  drawTimeline();
}

// ---------------- stage interaction ----------------
KINDS.forEach((k) => ['nw', 'ne', 'sw', 'se', 'n', 's', 'e', 'w'].forEach((d) => {
  const h = document.createElement('i'); h.className = 'h ' + d; h.dataset.d = d; layerEl[k].appendChild(h);
}));
let drag = null;
function pt(e) { const r = $('#stage').getBoundingClientRect(); return {x: (e.clientX - r.left) / K, y: (e.clientY - r.top) / K}; }
function snapMove(k, L, alt) {
  const gx = $('.guide.gx'), gy = $('.guide.gy'); gx.hidden = gy.hidden = true;
  if (alt) return;
  const o = S.layers[k === 'target' ? 'influencer' : 'target'], W = S.canvas.w, H = S.canvas.h, thr = 8 / K;
  const xs = [0, W / 2, W, o.x, o.x + o.w, o.x + o.w / 2], ys = [0, H / 2, H, o.y, o.y + o.h, o.y + o.h / 2];
  const best = (lines, pos, size) => {
    let r = null;
    for (const line of lines) for (const [edge, off] of [[pos, 0], [pos + size / 2, size / 2], [pos + size, size]]) {
      const d = Math.abs(edge - line); if (d < thr && (!r || d < r.d)) r = {d, v: line - off, line};
    }
    return r;
  };
  const bx = best(xs, L.x, L.w), by = best(ys, L.y, L.h);
  if (bx) { L.x = bx.v; gx.hidden = false; gx.style.left = bx.line * K + 'px'; }
  if (by) { L.y = by.v; gy.hidden = false; gy.style.top = by.line * K + 'px'; }
}
$('#stage').addEventListener('pointerdown', (e) => {
  const el = e.target.closest('.layer'); if (!el) return;
  const k = el.dataset.k; S.sel = k;
  const L = S.layers[k], h = e.target.closest('.h');
  drag = {k, start: {...L}, p0: pt(e), mode: h ? h.dataset.d : (e.shiftKey ? 'pan' : 'move')};
  $('#stage').setPointerCapture(e.pointerId); render(); e.preventDefault();
});
$('#stage').addEventListener('pointermove', (e) => {
  if (!drag) return;
  const p = pt(e), dx = p.x - drag.p0.x, dy = p.y - drag.p0.y, s = drag.start, L = S.layers[drag.k], m = drag.mode, MIN = 40;
  if (m === 'move') { L.x = s.x + dx; L.y = s.y + dy; snapMove(drag.k, L, e.altKey); }
  else if (m === 'pan') {
    const src = S.src[drag.k]; if (L.fit !== 'cover' || !src?.vw) return;
    const sc = Math.max(L.w / src.vw, L.h / src.vh), ox = src.vw * sc - L.w, oy = src.vh * sc - L.h;
    if (ox > 1) L.px = clamp(s.px - dx / ox, 0, 1);
    if (oy > 1) L.py = clamp(s.py - dy / oy, 0, 1);
  } else if (m.length === 2) {           // corner: scale, keep shape (Alt = free)
    const ar = s.w / s.h, west = m.includes('w'), north = m.includes('n');
    let w = s.w + (west ? -dx : dx), h = s.h + (north ? -dy : dy);
    if (!e.altKey) { if (Math.abs(w - s.w) >= Math.abs(h - s.h) * ar) h = w / ar; else w = h * ar; }
    w = Math.max(MIN, w); h = Math.max(MIN, h);
    L.w = w; L.h = h; L.x = west ? s.x + s.w - w : s.x; L.y = north ? s.y + s.h - h : s.y;
  } else {                                 // side: crop one dimension
    if (m === 'e') L.w = Math.max(MIN, s.w + dx);
    if (m === 'w') { L.w = Math.max(MIN, s.w - dx); L.x = s.x + s.w - L.w; }
    if (m === 's') L.h = Math.max(MIN, s.h + dy);
    if (m === 'n') { L.h = Math.max(MIN, s.h - dy); L.y = s.y + s.h - L.h; }
  }
  S.edited = true; render();
});
$('#stage').addEventListener('pointerup', () => { if (drag) { drag = null; $('.guide.gx').hidden = $('.guide.gy').hidden = true; save(); } });
$('#viewport').addEventListener('pointerdown', (e) => { if (e.target === $('#viewport')) { /* keep selection */ } });

// ---------------- properties ----------------
$$('#fit button').forEach((b) => b.onclick = () => { S.layers[S.sel].fit = b.dataset.v; render(); save(); });
$('#border').onchange = () => { S.layers[S.sel].border = +$('#border').value; render(); save(); };
$('#front').onclick = () => { S.order = S.order.filter((k) => k !== S.sel).concat(S.sel); render(); save(); };
$('#back').onclick = () => { S.order = [S.sel, ...S.order.filter((k) => k !== S.sel)]; render(); save(); };
[['nx', 'x'], ['ny', 'y'], ['nw', 'w'], ['nh', 'h']].forEach(([id, p]) => $('#' + id).addEventListener('change', () => {
  const v = Number($('#' + id).value); if (!isFinite(v)) return;
  S.layers[S.sel][p] = p === 'w' || p === 'h' ? Math.max(40, v) : v; render(); save();
}));
$('#fill-canvas').onclick = () => { Object.assign(S.layers[S.sel], {x: 0, y: 0, w: S.canvas.w, h: S.canvas.h}); render(); save(); };
$('#center').onclick = () => { const L = S.layers[S.sel]; L.x = (S.canvas.w - L.w) / 2; L.y = (S.canvas.h - L.h) / 2; render(); save(); };
$('#refocus').onclick = () => { Object.assign(S.layers[S.sel], {px: .5, py: .5}); render(); save(); };
$$('.presets button').forEach((b) => b.onclick = () => applyPreset(b.dataset.preset));
$('#canvas').onchange = () => {
  const [w, h] = $('#canvas').value.split('x').map(Number), fx = w / S.canvas.w, fy = h / S.canvas.h;
  S.canvas = {w, h};
  if (S.edited) KINDS.forEach((k) => { const L = S.layers[k]; L.x *= fx; L.w *= fx; L.y *= fy; L.h *= fy; });
  else applyPreset(S.preset, false);
  fitStage(); save();
};
function setVol(k, v) { S.vol[k] = v; video[k].volume = clamp(v, 0, 1); $(k === 'target' ? '#vol-t-v' : '#vol-i-v').textContent = Math.round(v * 100) + '%'; save(); }
$('#vol-t').oninput = () => setVol('target', +$('#vol-t').value);
$('#vol-i').oninput = () => setVol('influencer', +$('#vol-i').value);
$('#duck').onchange = () => { S.duck = $('#duck').checked; save(); };
$('#output').onchange = () => { S.output = $('#output').value.trim(); save(); };

// ---------------- sources ----------------
function srcCard(kind) { return $(`.src[data-kind=${kind}]`); }
function srcMsg(kind, text, err) { const m = srcCard(kind).querySelector('.src-msg'); m.textContent = text || ''; m.classList.toggle('err', !!err); }
function fmtT(x) { x = Math.max(0, x || 0); const m = Math.floor(x / 60), s = x - m * 60; return m + ':' + (s < 10 ? '0' : '') + s.toFixed(1); }
function fmtSize(b) { return b > 1073741824 ? (b / 1073741824).toFixed(1) + ' GB' : Math.round(b / 1048576) + ' MB'; }
function loadSource(kind, item) {
  if (!item) return;
  if (S.src[kind] && S.src[kind].path !== item.path && kind === 'influencer') { S.infIn = 0; S.infOut = null; }
  if (S.src[kind] && S.src[kind].path !== item.path && kind === 'target') { S.trimStart = 0; S.trimEnd = null; }
  const v = video[kind];
  S.src[kind] = {...item};
  srcCard(kind).querySelector('.src-name').innerHTML = esc(item.name) + '<small>Loading…</small>';
  srcMsg(kind, '');
  v.src = `/audio/m/${item.id}`;
  v.onloadedmetadata = () => {
    Object.assign(S.src[kind], {vw: v.videoWidth, vh: v.videoHeight, dur: v.duration});
    srcCard(kind).querySelector('.src-name').innerHTML = esc(item.name) + `<small>${v.videoWidth}×${v.videoHeight} · ${fmtT(v.duration)}</small>`;
    if (kind === 'target') { if (S.trimEnd != null && S.trimEnd > v.duration) S.trimEnd = null; if (S.trimStart >= v.duration) S.trimStart = 0; v.currentTime = S.trimStart; }
    if (kind === 'influencer') { if (S.infOut != null && S.infOut > v.duration) S.infOut = null; if (S.infIn >= v.duration) S.infIn = 0; }
    loadPeaks(kind);
    if (!S.edited) applyPreset(S.preset, false);
    syncNow(); render(); save();
  };
  v.onerror = () => {
    srcCard(kind).querySelector('.src-name').innerHTML = esc(item.name) + '<small>No preview</small>';
    srcMsg(kind, 'The browser can\u2019t preview this file\u2019s format, so its picture stays blank here. It will still render. Converting it to MP4 first gives you a preview.', true);
    Object.assign(S.src[kind], {vw: S.src[kind].vw || 1920, vh: S.src[kind].vh || 1080, dur: S.src[kind].dur || 0});
    render();
  };
  v.volume = clamp(S.vol[kind], 0, 1);
  render(); save();
}
async function pick(kind) {
  srcMsg(kind, 'Choose a file in the window that just opened…');
  try { const r = await api('/api/media/pick', {title: kind === 'target' ? 'Choose the clip you react to' : 'Choose your reaction clip'}); srcMsg(kind, ''); if (r.item) loadSource(kind, r.item); refreshLib(); }
  catch (e) { srcMsg(kind, e.message, true); }
}
async function pastePath(kind) {
  let text = '';
  try { text = await navigator.clipboard.readText(); } catch {}
  text = prompt('Full path of the video file (in File Explorer: Shift + right-click → Copy as path)', text.trim()) || '';
  if (!text.trim()) return;
  try { loadSource(kind, await api('/api/media/register', {path: text.trim()})); } catch (e) { srcMsg(kind, e.message, true); }
}
async function fetchYouTube(kind) {
  const url = srcCard(kind).querySelector('.yt input').value.trim();
  if (!url) { srcMsg(kind, 'Paste a YouTube link first.', true); return; }
  try {
    const {id} = await api('/api/download', {url, mode: 'video', quality: '1080', playlist: false, output: $('#output').value.trim() || S.output, language: 'en', speech_language: 'auto', model: 'small'});
    srcMsg(kind, 'Downloading…');
    const tick = async () => {
      const st = await api('/api/state'); const j = st.jobs.find((x) => x.id === id);
      if (!j) return;
      if (['running', 'cancelling'].includes(j.state)) { srcMsg(kind, `${j.stage}${j.progress != null ? ' · ' + Math.round(j.progress) + '%' : ''}`); setTimeout(tick, 700); return; }
      if (j.state === 'completed' && j.files.length) { srcMsg(kind, ''); srcCard(kind).querySelector('.yt input').value = ''; loadSource(kind, await api('/api/media/register', {path: j.files[0]})); refreshLib(); }
      else srcMsg(kind, j.message || 'Download failed.', true);
    };
    tick();
  } catch (e) { srcMsg(kind, e.message, true); }
}
$$('.src').forEach((card) => card.addEventListener('click', (e) => {
  const b = e.target.closest('button[data-act]'); if (!b) return;
  const kind = card.dataset.kind;
  ({browse: pick, path: pastePath, fetch: fetchYouTube})[b.dataset.act](kind);
}));
$$('.src .yt input').forEach((i) => i.addEventListener('keydown', (e) => { if (e.key === 'Enter') fetchYouTube(i.closest('.src').dataset.kind); }));
let libItems = [];
async function refreshCategories() {
  try {
    const st = await api('/api/state'), sel = $('#ed-category'), cur = sel.value || S.category || '';
    sel.innerHTML = '<option value="">No category</option>' + (st.categories || []).map((c) => `<option value="${esc(c)}">${esc(c)}</option>`).join('') + '<option value="__new__">+ New category…</option>';
    sel.value = (st.categories || []).includes(cur) ? cur : '';
  } catch {}
}
$('#ed-category').onchange = async () => {
  const sel = $('#ed-category');
  if (sel.value === '__new__') {
    const name = (prompt('Name for the new category (for example: Shorts, Reactions, Music)') || '').trim();
    if (name) { try { await api('/api/categories', {action: 'add', name}); S.category = name; } catch (e) { status(e.message, true); } }
    await refreshCategories(); sel.value = name && [...sel.options].some((o) => o.value === name) ? name : '';
  }
  S.category = sel.value; save();
};
async function refreshLib() {
  refreshCategories();
  try {
    const r = await api('/api/media'); libItems = r.items;
    if (!S.output) { S.output = r.output; }
    if (!$('#output').value) $('#output').value = S.output;
    $('#lib').innerHTML = libItems.length ? libItems.map((it, n) => `<div class="li" title="${esc(it.path)}"><span>${esc(it.name)}</span><small>${fmtSize(it.size)}</small><button class="t" data-n="${n}" data-k="target" title="Use as target">T</button><button class="i" data-n="${n}" data-k="influencer" title="Use as influencer">I</button></div>`).join('') : '<p class="hint">No videos in your downloads folder yet.</p>';
  } catch (e) { status(e.message, true); }
}
$('#lib').addEventListener('click', (e) => { const b = e.target.closest('button[data-k]'); if (b) loadSource(b.dataset.k, libItems[+b.dataset.n]); });
$('#lib-refresh').onclick = refreshLib;

// ---------------- playback (target is the clock) ----------------
const tv = video.target, iv = video.influencer;
function infAt(t) { const d = t - S.offset; return d >= 0 && d < infLen() ? S.infIn + d : null; }   // reaction source time at target time t
function syncNow() {
  if (!S.src.influencer) return;
  const src = S.src.target ? infAt(tv.currentTime) : S.infIn;
  layerEl.influencer.classList.toggle('hidden-now', !!S.src.target && src == null);
  if (src != null && Math.abs(iv.currentTime - src) > 0.04 && !iv.seeking) iv.currentTime = src;
}
function playing() { return S.src.target ? !tv.paused : !iv.paused; }
function togglePlay() {
  if (!S.src.target) { if (S.src.influencer) iv.paused ? iv.play() : iv.pause(); return; }
  if (tv.paused) { if (tv.currentTime >= cutEnd() - 0.05 || tv.currentTime < S.trimStart - 0.01) tv.currentTime = S.trimStart; tv.play().catch(() => {}); }
  else tv.pause();
}
function seek(t) { if (!S.src.target) return; tv.currentTime = clamp(t, 0, tDur()); syncNow(); followPlayhead(true); }
function step(frames) { tv.pause(); seek(tv.currentTime + frames / fps()); }
function frame() {
  if (S.src.target) {
    const t = tv.currentTime;
    if (!tv.paused && t >= cutEnd()) { if ($('#loop').checked) tv.currentTime = S.trimStart; else tv.pause(); }
    if (S.src.influencer) {
      const src = infAt(t);
      layerEl.influencer.classList.toggle('hidden-now', src == null);
      if (!tv.paused && src != null) {
        if (iv.paused) iv.play().catch(() => {});
        if (Math.abs(iv.currentTime - src) > 0.2) iv.currentTime = src;
      } else if (!iv.paused) iv.pause();
      if (tv.paused && src != null && Math.abs(iv.currentTime - src) > 0.04 && !iv.seeking) iv.currentTime = src;
    }
    $('#time').textContent = `${fmtT2(t)} / ${fmtT2(tDur())}`;
    if (!tv.paused) followPlayhead(false);
    placePlayhead(t);
  }
  $('#play').textContent = playing() ? '❚❚' : '▶';
  requestAnimationFrame(frame);
}
function fmtT2(x) { x = Math.max(0, x || 0); const m = Math.floor(x / 60), s = x - m * 60; return m + ':' + (s < 10 ? '0' : '') + s.toFixed(2); }
$('#play').onclick = togglePlay;
$('#to-start').onclick = () => seek(S.trimStart);
$('#fr-back').onclick = () => step(-1);
$('#fr-fwd').onclick = () => step(1);
function setOffset(v) { S.offset = Math.round(v * 1000) / 1000; syncNow(); drawTimeline(); save(); }
$('#off-m').onclick = () => setOffset(S.offset - 1 / fps());
$('#off-p').onclick = () => setOffset(S.offset + 1 / fps());
$('#off-here').onclick = () => setOffset(tv.currentTime);
$('#trim-in').onclick = () => { if (!S.src.target) return; S.trimStart = Math.min(tv.currentTime, cutEnd() - 0.5); drawTimeline(); save(); };
$('#trim-out').onclick = () => { if (!S.src.target) return; S.trimEnd = Math.max(tv.currentTime, S.trimStart + 0.5); drawTimeline(); save(); };
$('#split-inf').onclick = () => { const src = infAt(tv.currentTime); if (src == null) { status('The playhead is not over the reaction clip.', true); return; } S.infOut = Math.max(S.infIn + 0.1, src); drawTimeline(); save(); };
$('#trim-reset').onclick = () => { S.trimStart = 0; S.trimEnd = null; S.infIn = 0; S.infOut = null; drawTimeline(); save(); };
// exact-time fields
function fieldSet(id, fn) { $(id).addEventListener('change', () => { const v = Number($(id).value); if (isFinite(v)) fn(v); drawTimeline(); syncNow(); save(); }); }
fieldSet('#f-tin', (v) => { S.trimStart = clamp(v, 0, cutEnd() - 0.5); });
fieldSet('#f-tout', (v) => { S.trimEnd = clamp(v, S.trimStart + 0.5, tDur()); });
fieldSet('#f-off', (v) => { S.offset = Math.round(v * 1000) / 1000; });
fieldSet('#f-iin', (v) => { S.infIn = clamp(v, 0, infOutV() - 0.1); });
fieldSet('#f-iout', (v) => { S.infOut = clamp(v, S.infIn + 0.1, iDur()); });
function syncFields() {
  const put = (id, v) => { if (document.activeElement !== $(id)) $(id).value = v == null ? '' : (+v).toFixed(2); };
  put('#f-tin', S.trimStart); put('#f-tout', cutEnd()); put('#f-off', S.offset); put('#f-iin', S.infIn); put('#f-iout', iDur() ? infOutV() : null);
}
// track buttons
$$('.track .tb').forEach((b) => b.onclick = () => { const k = b.closest('.track').dataset.k; S.tracks[k][b.dataset.t] = !S.tracks[k][b.dataset.t]; render(); save(); });
document.addEventListener('keydown', (e) => {
  if (['INPUT', 'SELECT', 'TEXTAREA'].includes(document.activeElement.tagName) || !$('#modal').hidden) return;
  const L = S.layers[S.sel], n = e.shiftKey ? 10 : 1;
  if (e.altKey && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) { e.preventDefault(); step(e.key === 'ArrowLeft' ? -1 : 1); return; }
  const move = (fn) => () => { if (!S.tracks[S.sel].lock) { fn(); S.edited = true; } };
  const keys = {ArrowLeft: move(() => L.x -= n), ArrowRight: move(() => L.x += n), ArrowUp: move(() => L.y -= n), ArrowDown: move(() => L.y += n),
    ' ': togglePlay, k: togglePlay, K: togglePlay, j: () => seek(tv.currentTime - 1), J: () => seek(tv.currentTime - 1), l: () => seek(tv.currentTime + 1), L: () => seek(tv.currentTime + 1),
    ',': () => setOffset(S.offset - 1 / fps()), '.': () => setOffset(S.offset + 1 / fps()),
    '[': () => $('#trim-in').click(), ']': () => $('#trim-out').click(), Home: () => seek(S.trimStart), End: () => seek(cutEnd()),
    m: () => { S.tracks[S.sel].mute = !S.tracks[S.sel].mute; }, M: () => { S.tracks[S.sel].mute = !S.tracks[S.sel].mute; },
    h: () => { S.tracks[S.sel].hide = !S.tracks[S.sel].hide; }, H: () => { S.tracks[S.sel].hide = !S.tracks[S.sel].hide; },
    '=': () => setZoom(S.zoom * 1.5), '+': () => setZoom(S.zoom * 1.5), '-': () => setZoom(S.zoom / 1.5),
    Tab: () => { S.sel = S.sel === 'target' ? 'influencer' : 'target'; }};
  if (!keys[e.key]) return;
  e.preventDefault(); keys[e.key](); render(); save();
});

// ---------------- timeline ----------------
let full = [0, 10], tlDrag = null;
const peaks = {target: null, influencer: null};
function lane() { return $('#lane-t'); }
function span() { return (full[1] - full[0]) / S.zoom; }
function xOf(t) { return (t - S.view0) / span() * lane().clientWidth; }
function tOf(px) { return S.view0 + px / lane().clientWidth * span(); }
function computeFull() {
  const a = Math.min(0, S.src.influencer ? S.offset - S.infIn : 0), b = Math.max(tDur(), S.src.influencer ? S.offset + infLen() : 0, 1);
  const pad = (b - a) * 0.02; full = [a - pad, b + pad];
}
function clampView() { S.view0 = clamp(S.view0, full[0], full[1] - span()); }
function setZoom(z, anchorT) {
  const W = lane().clientWidth, anchor = anchorT ?? (S.src.target ? tv.currentTime : S.view0 + span() / 2);
  const ax = clamp(xOf(anchor), 0, W) / W;
  S.zoom = clamp(z, 1, 400);
  S.view0 = anchor - ax * span(); clampView();
  $('#zoom').value = Math.round(Math.log(S.zoom) / Math.log(400) * 100);
  drawTimeline(); save();
}
$('#zoom').oninput = () => setZoom(Math.pow(400, $('#zoom').value / 100));
$('#zoom-in').onclick = () => setZoom(S.zoom * 1.5);
$('#zoom-out').onclick = () => setZoom(S.zoom / 1.5);
$('#zoom-fit').onclick = () => setZoom(1);
$('#snap').onclick = () => { S.snap = !S.snap; $('#snap').classList.toggle('on', S.snap); save(); };
$('#timeline').addEventListener('wheel', (e) => {
  e.preventDefault();
  if (e.ctrlKey || e.metaKey) setZoom(S.zoom * (e.deltaY < 0 ? 1.25 : 0.8), tOf(lanePx(e)));
  else { S.view0 += (e.deltaX || e.deltaY) / lane().clientWidth * span(); clampView(); drawTimeline(); }
}, {passive: false});
function followPlayhead(jump) {
  if (S.zoom <= 1.001 || tlDrag) return;
  const x = xOf(tv.currentTime), W = lane().clientWidth;
  if (x > W * 0.92 || x < 0) { S.view0 = tv.currentTime - span() * (jump ? 0.5 : 0.1); clampView(); drawTimeline(); }
}
function drawWave(kind) {
  const c = $(kind === 'target' ? '#wave-t' : '#wave-i'), W = c.clientWidth, H = c.clientHeight, dpr = window.devicePixelRatio || 1;
  if (c.width !== Math.round(W * dpr)) { c.width = Math.round(W * dpr); c.height = Math.round(H * dpr); }
  const g = c.getContext('2d'); g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, W, H);
  const p = peaks[kind]; if (!p || !p.peaks.length || !S.src[kind]) return;
  g.fillStyle = kind === 'target' ? 'rgba(200,225,255,.55)' : 'rgba(235,215,255,.6)';
  const mid = H / 2, amp = H / 2 - 5;
  for (let x = 0; x < W; x++) {
    let a = tOf(x), b = tOf(x + 1);
    if (kind === 'target') { if (b < 0 || a > tDur()) continue; }
    else { if (b < S.offset || a > S.offset + infLen()) continue; a = a - S.offset + S.infIn; b = b - S.offset + S.infIn; }
    let i0 = Math.max(0, Math.floor(a * p.rate)), i1 = Math.min(p.peaks.length - 1, Math.ceil(b * p.rate)), m = 0;
    for (let i = i0; i <= i1; i++) if (p.peaks[i] > m) m = p.peaks[i];
    const h = Math.max(0.6, m * amp); g.fillRect(x, mid - h, 1, h * 2);
  }
}
async function loadPeaks(kind) {
  peaks[kind] = null; const id = S.src[kind]?.id; if (!id) return;
  try { const p = await api('/api/media/peaks?id=' + id); if (S.src[kind]?.id === id) { peaks[kind] = p; drawTimeline(); } } catch {}
}
function drawTimeline() {
  if (!tlDrag) computeFull();
  clampView();
  const W = lane().clientWidth || 1, sp = span();
  const step = [0.1, 0.25, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600].find((s) => sp / s <= Math.max(4, W / 80)) || 1200;
  const ruler = $('#ruler'); ruler.textContent = '';
  for (let t = Math.ceil(S.view0 / step) * step; t <= S.view0 + sp; t += step) {
    const tick = document.createElement('span'); tick.style.left = xOf(t) + 'px';
    tick.textContent = step < 1 ? fmtT2(t) : fmtT(t).replace(/\.0$/, ''); ruler.appendChild(tick);
  }
  const bt = $('#bar-t'), bi = $('#bar-i'), gh = $('#ghost-i');
  bt.classList.toggle('on', !!S.src.target); bi.classList.toggle('on', !!S.src.influencer); gh.hidden = !S.src.influencer;
  if (S.src.target) {
    const x0 = xOf(0), w = Math.max(2, xOf(tDur()) - x0);
    Object.assign(bt.style, {left: x0 + 'px', width: w + 'px'});
    const a = xOf(S.trimStart) - x0, b = xOf(cutEnd()) - x0;
    bt.querySelector('.trim-dim.l').style.width = Math.max(0, a) + 'px'; bt.querySelector('.trim-dim.r').style.width = Math.max(0, w - b) + 'px';
    bt.querySelector('.trim.in').style.left = a + 'px'; bt.querySelector('.trim.out').style.left = (b - 8) + 'px';
    const em = bt.querySelector('em'); em.style.left = Math.max(a + 12, -x0 + 12) + 'px'; em.textContent = S.src.target.name;
    $('#cut').textContent = `Video length ${fmtT2(cutEnd() - S.trimStart)}`;
  } else $('#cut').textContent = '';
  if (S.src.influencer) {
    const x0 = xOf(S.offset), w = Math.max(2, xOf(S.offset + infLen()) - x0);
    Object.assign(bi.style, {left: x0 + 'px', width: w + 'px'});
    bi.querySelector('.trim.out').style.left = (w - 8) + 'px';
    Object.assign(gh.style, {left: xOf(S.offset - S.infIn) + 'px', width: Math.max(2, xOf(S.offset - S.infIn + iDur()) - xOf(S.offset - S.infIn)) + 'px'});
    const em = bi.querySelector('em'); em.style.left = Math.max(12, -x0 + 12) + 'px';
    em.textContent = `${S.src.influencer.name} · starts at ${fmtT2(S.offset)}${S.infIn || S.infOut != null ? ` · uses ${fmtT2(S.infIn)}–${fmtT2(infOutV())}` : ''}`;
  }
  drawWave('target'); drawWave('influencer'); syncFields();
  if (S.src.target) placePlayhead(tv.currentTime);
}
function placePlayhead(t) {
  const x = xOf(t), ph = $('#playhead');
  ph.style.left = (lane().offsetLeft + x - 1) + 'px';
  ph.hidden = !S.src.target || x < -1 || x > lane().clientWidth + 1;
}
function lanePx(e) { return e.clientX - lane().getBoundingClientRect().left; }
function snapT(t, exclude, e) {
  const line = $('#snapline'); line.hidden = true;
  if (!S.snap || e.altKey) return t;
  const pts = [0, tDur(), S.trimStart, cutEnd(), S.src.target ? tv.currentTime : 0];
  if (S.src.influencer && !exclude.includes('inf')) pts.push(S.offset, S.offset + infLen());
  const thr = 7 / lane().clientWidth * span();
  let best = null; for (const p of pts) { const d = Math.abs(p - t); if (d < thr && (best == null || d < Math.abs(best - t))) best = p; }
  if (best == null) return t;
  line.hidden = false; line.style.left = (lane().offsetLeft + xOf(best)) + 'px'; return best;
}
$('#timeline').addEventListener('pointerdown', (e) => {
  if (e.target.closest('.thead')) return;
  const trim = e.target.closest('.trim'), bi = e.target.closest('#bar-i'), bt = e.target.closest('#bar-t'), ph = e.target.closest('.playhead b');
  const t0 = tOf(lanePx(e));
  if (trim) {
    const kind = trim.dataset.trim.startsWith('i') ? 'influencer' : 'target';
    if (S.tracks[kind].lock) return;
    tlDrag = {mode: trim.dataset.trim, in0: S.infIn, off0: S.offset}; S.sel = kind;
  } else if (bi && !S.tracks.influencer.lock) { tlDrag = {mode: 'offset', t0, o0: S.offset}; S.sel = 'influencer'; }
  else if (ph || e.target.closest('#ruler') || e.target.closest('.lane')) { tlDrag = {mode: 'seek'}; if (bt) S.sel = 'target'; if (bi) S.sel = 'influencer'; seek(t0); }
  else return;
  $('#timeline').setPointerCapture(e.pointerId); render(); e.preventDefault();
});
$('#timeline').addEventListener('pointermove', (e) => {
  if (!tlDrag) return;
  const raw = tOf(lanePx(e)), m = tlDrag.mode;
  if (m === 'seek') { seek(raw); return; }
  if (m === 'in') { S.trimStart = clamp(snapT(raw, [], e), 0, cutEnd() - 0.5); seek(S.trimStart); }
  else if (m === 'out') { S.trimEnd = clamp(snapT(raw, [], e), S.trimStart + 0.5, tDur()); seek(S.trimEnd); }
  else if (m === 'iin') {          // trim the reaction's start: the rest of it stays where it is
    const t = snapT(raw, ['inf'], e), n = clamp(tlDrag.in0 + (t - tlDrag.off0), 0, infOutV() - 0.1);
    S.infIn = n; S.offset = tlDrag.off0 + (n - tlDrag.in0); seek(S.offset);
  } else if (m === 'iout') {
    const t = snapT(raw, ['inf'], e); S.infOut = clamp(S.infIn + (t - S.offset), S.infIn + 0.1, iDur()); seek(Math.min(t, S.offset + infLen()));
  } else if (m === 'offset') {
    let o = tlDrag.o0 + (raw - tlDrag.t0);
    const startSnap = snapT(o, ['inf'], e);
    if (startSnap !== o) o = startSnap; else { const end = snapT(o + infLen(), ['inf'], e); o = end - infLen(); }
    S.offset = Math.round(o * 1000) / 1000; syncNow();
  }
  drawTimeline();
});
$('#timeline').addEventListener('pointerup', () => { if (tlDrag) { tlDrag = null; $('#snapline').hidden = true; drawTimeline(); save(); } });
new ResizeObserver(() => drawTimeline()).observe($('#timeline'));

// ---------------- render ----------------
let job = null;
$('#render').onclick = async () => {
  const r2 = (L, k) => ({x: Math.round(L.x), y: Math.round(L.y), w: Math.round(L.w), h: Math.round(L.h), fit: L.fit, px: +L.px.toFixed(4), py: +L.py.toFixed(4), border: L.border || 0, hidden: !!S.tracks[k].hide});
  const end = cutEnd();
  try {
    tv.pause();
    const {id} = await api('/api/compose', {target: S.src.target.id, influencer: S.src.influencer.id, canvas: S.canvas,
      layers: {target: r2(S.layers.target, 'target'), influencer: r2(S.layers.influencer, 'influencer')}, order: S.order, offset: S.offset,
      trim_start: +S.trimStart.toFixed(3), trim_end: Math.abs(end - tDur()) < 0.01 ? null : +end.toFixed(3),
      inf_in: +S.infIn.toFixed(3), inf_out: S.infOut == null || Math.abs(infOutV() - iDur()) < 0.01 ? null : +infOutV().toFixed(3),
      vol_target: S.tracks.target.mute ? 0 : S.vol.target, vol_influencer: S.tracks.influencer.mute ? 0 : S.vol.influencer, duck: S.duck, output: $('#output').value.trim(),
      category: $('#ed-category').value === '__new__' ? '' : $('#ed-category').value});
    job = id; $('#job').hidden = false; $('#job-actions').innerHTML = ''; render(); pollJob();
  } catch (e) { status(e.message, true); }
};
async function pollJob() {
  if (!job) return;
  let j;
  try { j = (await api('/api/state')).jobs.find((x) => x.id === job); } catch { setTimeout(pollJob, 1500); return; }
  if (!j) return;
  const busy = ['running', 'cancelling'].includes(j.state);
  $('#job-fill').style.width = (busy ? (j.progress ?? 3) : 100) + '%';
  $('#job-msg').textContent = busy ? `${j.stage}${j.progress != null ? ' · ' + Math.round(j.progress) + '%' : ''}` : j.message;
  $('#job-msg').classList.toggle('error', j.state === 'error');
  if (busy) {
    $('#job-actions').innerHTML = '<button class="secondary" id="job-cancel">Cancel</button>';
    $('#job-cancel').onclick = () => api('/api/cancel', {id: job}).catch((e) => status(e.message, true));
    setTimeout(pollJob, 500); return;
  }
  const id = job; job = null;
  if (j.state === 'completed') {
    status('Rendered: ' + j.files[0]);
    $('#job-actions').innerHTML = '<button class="secondary listen" id="job-watch">▶ Watch</button><button class="secondary" id="job-folder">Open folder ↗</button>';
    $('#job-watch').onclick = () => { tv.pause(); $('#modal-title').textContent = j.files[0].split(/[\\/]/).pop(); $('#modal-video').src = `/audio/${id}/0`; $('#modal').hidden = false; $('#modal-video').play().catch(() => {}); };
    $('#job-folder').onclick = () => api('/api/open-folder', {id}).catch((e) => status(e.message, true));
    refreshLib();
  } else $('#job-actions').innerHTML = '';
  render();
}
$('#modal-close').onclick = () => { $('#modal-video').pause(); $('#modal').hidden = true; };
$('#modal').onclick = (e) => { if (e.target === $('#modal')) $('#modal-close').click(); };

// ---------------- start ----------------
(async function init() {
  let saved = null;
  try { saved = JSON.parse(localStorage.getItem('ytd-editor') || 'null'); } catch {}
  if (saved) {
    for (const k of ['canvas', 'preset', 'edited', 'layers', 'order', 'offset', 'trimStart', 'trimEnd', 'infIn', 'infOut', 'vol', 'duck', 'output', 'category', 'tracks', 'zoom', 'view0', 'snap']) if (saved[k] !== undefined) S[k] = saved[k];
  }
  $('#canvas').value = `${S.canvas.w}x${S.canvas.h}`;
  if (!$('#canvas').value) { $('#canvas').value = '1920x1080'; S.canvas = {w: 1920, h: 1080}; }
  $('#duck').checked = S.duck; $('#snap').classList.toggle('on', S.snap);
  $('#zoom').value = Math.round(Math.log(S.zoom) / Math.log(400) * 100);
  $('#vol-t').value = S.vol.target; $('#vol-i').value = S.vol.influencer; setVol('target', S.vol.target); setVol('influencer', S.vol.influencer);
  if (S.output) $('#output').value = S.output;
  new ResizeObserver(fitStage).observe($('#viewport'));
  fitStage();
  await refreshLib();
  for (const k of KINDS) {
    const p = saved?.src?.[k]?.path;
    if (p) { try { loadSource(k, await api('/api/media/register', {path: p})); } catch { /* moved or deleted */ } }
  }
  requestAnimationFrame(frame);
})();
