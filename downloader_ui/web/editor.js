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
  offset: 0, trimStart: 0, trimEnd: null, vol: {target: 1, influencer: 1}, duck: true, output: '',
};
const video = {target: $('.layer[data-k=target] video'), influencer: $('.layer[data-k=influencer] video')};
const layerEl = {target: $('.layer[data-k=target]'), influencer: $('.layer[data-k=influencer]')};
function save() { try { localStorage.setItem('ytd-editor', JSON.stringify({...S, src: {target: S.src.target && {path: S.src.target.path}, influencer: S.src.influencer && {path: S.src.influencer.path}}})); } catch {} }
const tDur = () => S.src.target?.dur || 0;
const iDur = () => S.src.influencer?.dur || 0;
const cutEnd = () => S.trimEnd == null ? tDur() : Math.min(S.trimEnd, tDur());
const fps = () => 30;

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
  const v = video[kind];
  S.src[kind] = {...item};
  srcCard(kind).querySelector('.src-name').innerHTML = esc(item.name) + '<small>Loading…</small>';
  srcMsg(kind, '');
  v.src = `/audio/m/${item.id}`;
  v.onloadedmetadata = () => {
    Object.assign(S.src[kind], {vw: v.videoWidth, vh: v.videoHeight, dur: v.duration});
    srcCard(kind).querySelector('.src-name').innerHTML = esc(item.name) + `<small>${v.videoWidth}×${v.videoHeight} · ${fmtT(v.duration)}</small>`;
    if (kind === 'target') { if (S.trimEnd != null && S.trimEnd > v.duration) S.trimEnd = null; if (S.trimStart >= v.duration) S.trimStart = 0; v.currentTime = S.trimStart; }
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
  srcMsg(kind, 'A file window is open. It may be behind your browser.');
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
function syncNow() {
  if (!S.src.influencer) return;
  const d = (S.src.target ? tv.currentTime : 0) - S.offset, inside = d >= 0 && d < iDur();
  layerEl.influencer.classList.toggle('hidden-now', !!S.src.target && !inside);
  if (inside && Math.abs(iv.currentTime - d) > 0.04 && !iv.seeking) iv.currentTime = d;
}
function playing() { return S.src.target ? !tv.paused : !iv.paused; }
function togglePlay() {
  if (!S.src.target) { if (S.src.influencer) iv.paused ? iv.play() : iv.pause(); return; }
  if (tv.paused) { if (tv.currentTime >= cutEnd() - 0.05 || tv.currentTime < S.trimStart) tv.currentTime = S.trimStart; tv.play().catch(() => {}); }
  else tv.pause();
}
function seek(t) { if (!S.src.target) return; tv.currentTime = clamp(t, 0, tDur()); syncNow(); }
function frame() {
  if (S.src.target) {
    const t = tv.currentTime;
    if (!tv.paused && t >= cutEnd()) { if ($('#loop').checked) tv.currentTime = S.trimStart; else tv.pause(); }
    if (S.src.influencer) {
      const d = t - S.offset, inside = d >= 0 && d < iDur();
      layerEl.influencer.classList.toggle('hidden-now', !inside);
      if (!tv.paused && inside) {
        if (iv.paused) iv.play().catch(() => {});
        if (Math.abs(iv.currentTime - d) > 0.2) iv.currentTime = d;
      } else if (!iv.paused) iv.pause();
      if (tv.paused && inside && Math.abs(iv.currentTime - d) > 0.04 && !iv.seeking) iv.currentTime = d;
    }
    $('#time').textContent = `${fmtT(t)} / ${fmtT(tDur())}`;
    placePlayhead(t);
  }
  $('#play').textContent = playing() ? '❚❚' : '▶';
  requestAnimationFrame(frame);
}
$('#play').onclick = togglePlay;
$('#to-start').onclick = () => seek(S.trimStart);
function setOffset(v) { S.offset = Math.round(v * 1000) / 1000; $('#offset').value = S.offset.toFixed(2); syncNow(); drawTimeline(); save(); }
$('#offset').onchange = () => setOffset(Number($('#offset').value) || 0);
$('#off-m').onclick = () => setOffset(S.offset - 1 / fps());
$('#off-p').onclick = () => setOffset(S.offset + 1 / fps());
$('#off-here').onclick = () => setOffset(tv.currentTime);
$('#trim-in').onclick = () => { if (!S.src.target) return; S.trimStart = Math.min(tv.currentTime, cutEnd() - 0.5); drawTimeline(); save(); };
$('#trim-out').onclick = () => { if (!S.src.target) return; S.trimEnd = Math.max(tv.currentTime, S.trimStart + 0.5); drawTimeline(); save(); };
$('#trim-reset').onclick = () => { S.trimStart = 0; S.trimEnd = null; drawTimeline(); save(); };
document.addEventListener('keydown', (e) => {
  if (['INPUT', 'SELECT', 'TEXTAREA'].includes(document.activeElement.tagName) || !$('#modal').hidden) return;
  const L = S.layers[S.sel], n = e.shiftKey ? 10 : 1;
  const keys = {ArrowLeft: () => L.x -= n, ArrowRight: () => L.x += n, ArrowUp: () => L.y -= n, ArrowDown: () => L.y += n,
    ' ': togglePlay, ',': () => setOffset(S.offset - 1 / fps()), '.': () => setOffset(S.offset + 1 / fps()),
    '[': () => $('#trim-in').click(), ']': () => $('#trim-out').click(), Home: () => seek(S.trimStart),
    Tab: () => { S.sel = S.sel === 'target' ? 'influencer' : 'target'; }};
  if (!keys[e.key]) return;
  e.preventDefault(); keys[e.key](); if (e.key.startsWith('Arrow')) S.edited = true; render(); save();
});

// ---------------- timeline ----------------
let range = [0, 10], tlDrag = null;
function lane() { return $('#lane-t'); }
function xOf(t) { return (t - range[0]) / (range[1] - range[0]) * lane().clientWidth; }
function tOf(px) { return range[0] + px / lane().clientWidth * (range[1] - range[0]); }
function computeRange() {
  const a = Math.min(0, S.src.influencer ? S.offset : 0), b = Math.max(tDur(), S.src.influencer ? S.offset + iDur() : 0, 1);
  const pad = (b - a) * 0.03; range = [a - pad, b + pad];
}
function drawTimeline() {
  if (!tlDrag) computeRange();
  const W = lane().clientWidth || 1, span = range[1] - range[0];
  const step = [0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600].find((s) => span / s <= Math.max(4, W / 90)) || 1200;
  const ruler = $('#ruler'); ruler.textContent = '';
  for (let t = Math.ceil(range[0] / step) * step; t <= range[1]; t += step) {
    const tick = document.createElement('span'); tick.style.left = xOf(t) + 'px'; tick.textContent = fmtT(t).replace(/\.0$/, ''); ruler.appendChild(tick);
  }
  const bt = $('#bar-t'), bi = $('#bar-i');
  bt.classList.toggle('on', !!S.src.target); bi.classList.toggle('on', !!S.src.influencer);
  if (S.src.target) {
    const x0 = xOf(0), x1 = xOf(tDur()), w = Math.max(2, x1 - x0);
    Object.assign(bt.style, {left: x0 + 'px', width: w + 'px'});
    const a = xOf(S.trimStart) - x0, b = xOf(cutEnd()) - x0;
    bt.querySelector('.trim-dim.l').style.width = a + 'px'; bt.querySelector('.trim-dim.r').style.width = (w - b) + 'px';
    bt.querySelector('.trim.in').style.left = a + 'px'; bt.querySelector('.trim.out').style.left = (b - 8) + 'px';
    bt.querySelector('em').style.left = (a + 12) + 'px';
    bt.querySelector('em').textContent = `${S.src.target.name}`;
    $('#cut').textContent = `Video length ${fmtT(cutEnd() - S.trimStart)}`;
  } else $('#cut').textContent = '';
  if (S.src.influencer) {
    Object.assign(bi.style, {left: xOf(S.offset) + 'px', width: Math.max(2, xOf(S.offset + iDur()) - xOf(S.offset)) + 'px'});
    bi.querySelector('em').textContent = `${S.src.influencer.name} · starts at ${S.offset.toFixed(2)} s`;
  }
  if (S.src.target) placePlayhead(tv.currentTime);
}
function placePlayhead(t) { $('#playhead').style.left = (lane().offsetLeft + xOf(t) - 1) + 'px'; $('#playhead').hidden = !S.src.target; }
function lanePx(e) { return e.clientX - lane().getBoundingClientRect().left; }
$('#timeline').addEventListener('pointerdown', (e) => {
  const trim = e.target.closest('.trim'), bi = e.target.closest('#bar-i'), ph = e.target.closest('.playhead b');
  if (trim) tlDrag = {mode: trim.dataset.trim};
  else if (bi) tlDrag = {mode: 'offset', x0: lanePx(e), o0: S.offset};
  else if (ph || e.target.closest('#ruler') || e.target.closest('.lane')) { tlDrag = {mode: 'seek'}; seek(tOf(lanePx(e))); }
  else return;
  $('#timeline').setPointerCapture(e.pointerId); e.preventDefault();
});
$('#timeline').addEventListener('pointermove', (e) => {
  if (!tlDrag) return;
  const t = tOf(lanePx(e));
  if (tlDrag.mode === 'seek') seek(t);
  else if (tlDrag.mode === 'in') { S.trimStart = clamp(t, 0, cutEnd() - 0.5); seek(S.trimStart); drawTimeline(); }
  else if (tlDrag.mode === 'out') { S.trimEnd = clamp(t, S.trimStart + 0.5, tDur()); seek(S.trimEnd); drawTimeline(); }
  else if (tlDrag.mode === 'offset') {
    let o = tlDrag.o0 + (lanePx(e) - tlDrag.x0) / lane().clientWidth * (range[1] - range[0]);
    const snapPx = 7 * (range[1] - range[0]) / lane().clientWidth;
    for (const target of [0, S.src.target ? tv.currentTime : 0, S.trimStart]) if (Math.abs(o - target) < snapPx) o = target;
    S.offset = Math.round(o * 1000) / 1000; $('#offset').value = S.offset.toFixed(2); syncNow(); drawTimeline();
  }
});
$('#timeline').addEventListener('pointerup', () => { if (tlDrag) { tlDrag = null; drawTimeline(); save(); } });

// ---------------- render ----------------
let job = null;
$('#render').onclick = async () => {
  const r2 = (L) => ({x: Math.round(L.x), y: Math.round(L.y), w: Math.round(L.w), h: Math.round(L.h), fit: L.fit, px: +L.px.toFixed(4), py: +L.py.toFixed(4), border: L.border || 0});
  const end = cutEnd();
  try {
    tv.pause();
    const {id} = await api('/api/compose', {target: S.src.target.id, influencer: S.src.influencer.id, canvas: S.canvas,
      layers: {target: r2(S.layers.target), influencer: r2(S.layers.influencer)}, order: S.order, offset: S.offset,
      trim_start: +S.trimStart.toFixed(3), trim_end: Math.abs(end - tDur()) < 0.01 ? null : +end.toFixed(3),
      vol_target: S.vol.target, vol_influencer: S.vol.influencer, duck: S.duck, output: $('#output').value.trim(),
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
    for (const k of ['canvas', 'preset', 'edited', 'layers', 'order', 'offset', 'trimStart', 'trimEnd', 'vol', 'duck', 'output', 'category']) if (saved[k] !== undefined) S[k] = saved[k];
  }
  $('#canvas').value = `${S.canvas.w}x${S.canvas.h}`;
  if (!$('#canvas').value) { $('#canvas').value = '1920x1080'; S.canvas = {w: 1920, h: 1080}; }
  $('#offset').value = S.offset.toFixed(2); $('#duck').checked = S.duck;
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
