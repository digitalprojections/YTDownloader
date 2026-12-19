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
  clips: {target: [], influencer: []}, nextId: 1, time: 0, selClip: null,
  vol: {target: 1, influencer: 1}, duck: true, output: '',
  tracks: {target: {mute: false, hide: false, lock: false}, influencer: {mute: false, hide: false, lock: false}},
  zoom: 1, view0: 0, snap: true,
};
const video = {target: $('.layer[data-k=target] video'), influencer: $('.layer[data-k=influencer] video')};
const layerEl = {target: $('.layer[data-k=target]'), influencer: $('.layer[data-k=influencer]')};
function save() { try { localStorage.setItem('ytd-editor', JSON.stringify({...S, src: {target: S.src.target && {path: S.src.target.path}, influencer: S.src.influencer && {path: S.src.influencer.path}}})); } catch {} }
const tDur = () => S.src.target?.dur || 0;
const iDur = () => S.src.influencer?.dur || 0;
const fps = () => 30;
const durOf = (k) => S.src[k]?.dur || 0;
const len = (c) => c.out - c.in;
const endOf = (c) => c.start + len(c);
const total = () => Math.max(0, ...KINDS.flatMap((k) => S.clips[k].map(endOf)));
const clipAt = (k, t) => S.clips[k].find((c) => t >= c.start - 1e-6 && t < endOf(c) - 1e-6) || null;
const selected = () => S.selClip && S.clips[S.selClip.k].find((c) => c.id === S.selClip.id) || null;
function sortClips(k) { S.clips[k].sort((a, b) => a.start - b.start); }
function newClip(k, c) { const n = {id: S.nextId++, in: c.in, out: c.out, start: c.start, rev: !!c.rev}; S.clips[k].push(n); sortClips(k); return n; }
// source time shown at timeline time t (a reversed clip runs from its out point back to its in point)
const srcOf = (c, t) => c.rev ? c.out - (t - c.start) : c.in + (t - c.start);
// the part of clip c that covers timeline [a, b], as a new clip description
function sub(c, a, b) { return c.rev ? {in: c.out - (b - c.start), out: c.out - (a - c.start), start: a, rev: true} : {in: c.in + (a - c.start), out: c.in + (b - c.start), start: a, rev: false}; }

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
  if (S.src[kind] && S.src[kind].path !== item.path) { pushUndo(); S.clips[kind] = []; if (S.selClip?.k === kind) S.selClip = null; }
  const v = video[kind];
  S.src[kind] = {...item};
  srcCard(kind).querySelector('.src-name').innerHTML = esc(item.name) + '<small>Loading…</small>';
  srcMsg(kind, '');
  v.src = `/audio/m/${item.id}`;
  v.onloadedmetadata = () => {
    Object.assign(S.src[kind], {vw: v.videoWidth, vh: v.videoHeight, dur: v.duration});
    srcCard(kind).querySelector('.src-name').innerHTML = esc(item.name) + `<small>${v.videoWidth}×${v.videoHeight} · ${fmtT(v.duration)}</small>`;
    if (!S.clips[kind].length) newClip(kind, {in: 0, out: v.duration, start: 0});
    loadPeaks(kind); seek(S.time);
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

// ---------------- playback: the timeline has its own clock; each video follows its clip ----------------
const tv = video.target, iv = video.influencer;
let playingNow = false, lastTick = 0;
const lastClip = {target: null, influencer: null};
function srcTime(k, t) { const c = clipAt(k, t); return c ? {c, t: srcOf(c, t)} : null; }
function follow(k, hard) {
  const v = video[k], s = S.src[k] ? srcTime(k, S.time) : null;
  layerEl[k].classList.toggle('hidden-now', !!S.src[k] && !s);
  if (!S.src[k] || !s) { if (!v.paused) v.pause(); lastClip[k] = null; return; }
  const want = Math.min(s.t, Math.max(0, durOf(k) - 0.03)), held = s.t >= durOf(k) - 0.03;
  const jumped = lastClip[k] !== s.c.id; lastClip[k] = s.c.id;
  if (s.c.rev) {   // browsers can't play backwards: show it frame by frame, silently
    if (!v.paused) v.pause();
    if (!v.seeking && (hard || jumped || Math.abs(v.currentTime - want) > 1 / 50)) v.currentTime = want;
    return;
  }
  if (playingNow && !held) {
    if (v.paused) { v.currentTime = want; v.play().catch(() => {}); }
    else if (jumped || Math.abs(v.currentTime - want) > 0.25) v.currentTime = want;
  } else {
    if (!v.paused) v.pause();
    if ((hard || jumped || Math.abs(v.currentTime - want) > 0.04) && !v.seeking) v.currentTime = want;
  }
}
function syncNow() { KINDS.forEach((k) => follow(k, true)); }
function playing() { return playingNow; }
function togglePlay() {
  if (!total()) return;
  playingNow = !playingNow;
  if (playingNow && S.time >= total() - 0.05) S.time = 0;
  lastTick = performance.now(); KINDS.forEach((k) => follow(k, true));
}
function seek(t) { S.time = clamp(t, 0, Math.max(total(), 0)); syncNow(); followPlayhead(true); placePlayhead(S.time); showTime(); }
function step(frames) { playingNow = false; seek(S.time + frames / fps()); }
function showTime() { $('#time').textContent = `${fmtT2(S.time)} / ${fmtT2(total())}`; }
function frame(now) {
  if (playingNow) {
    S.time += Math.min(0.25, (now - lastTick) / 1000);
    if (S.time >= total()) { if ($('#loop').checked && total() > 0) { S.time = 0; lastClip.target = lastClip.influencer = null; } else { S.time = total(); playingNow = false; } }
    KINDS.forEach((k) => follow(k, false));
    followPlayhead(false); placePlayhead(S.time); showTime();
  }
  lastTick = now;
  $('#play').textContent = playingNow ? '❚❚' : '▶';
  requestAnimationFrame(frame);
}
function fmtT2(x) { x = Math.max(0, x || 0); const m = Math.floor(x / 60), s = x - m * 60; return m + ':' + (s < 10 ? '0' : '') + s.toFixed(2); }
$('#play').onclick = togglePlay;
$('#to-start').onclick = () => seek(0);
$('#fr-back').onclick = () => step(-1);
$('#fr-fwd').onclick = () => step(1);

// ---------------- editing: undo, split, delete, ripple, cut/copy/paste ----------------
const undo = [], redo = [];
let clipboard = null;
function snapshot() { return JSON.stringify({clips: S.clips, nextId: S.nextId, selClip: S.selClip}); }
function pushUndo() { undo.push(snapshot()); if (undo.length > 100) undo.shift(); redo.length = 0; }
function restore(json) { const o = JSON.parse(json); S.clips = o.clips; S.nextId = o.nextId; S.selClip = o.selClip; changed(); }
function doUndo() { if (!undo.length) return; redo.push(snapshot()); restore(undo.pop()); status('Undone'); }
function doRedo() { if (!redo.length) return; undo.push(snapshot()); restore(redo.pop()); status('Redone'); }
function changed() { lastClip.target = lastClip.influencer = null; S.time = Math.min(S.time, total()); syncNow(); render(); save(); }
function editable(k) { if (S.tracks[k].lock) { status(`The ${k} track is locked. Unlock it (🔒) to edit.`, true); return false; } return true; }
function split(kinds) {
  let did = false;
  for (const k of kinds) {
    if (S.tracks[k].lock) continue;
    const c = clipAt(k, S.time);
    if (!c || S.time - c.start < 0.02 || endOf(c) - S.time < 0.02) continue;
    if (!did) pushUndo(); did = true;
    const left = sub(c, c.start, S.time), right = newClip(k, sub(c, S.time, endOf(c)));
    c.in = left.in; c.out = left.out; S.selClip = {k, id: right.id};
  }
  if (did) { status('Split at ' + fmtT2(S.time)); changed(); } else status('Put the playhead over a clip to split it.', true);
}
function removeRange(k, a, b, shift) {   // remove [a,b) of timeline from track k; shift later clips left when shift
  const out = [];
  for (const c of S.clips[k]) {
    const e = endOf(c);
    if (e <= a + 1e-6) out.push(c);
    else if (c.start >= b - 1e-6) out.push(shift ? {...c, start: c.start - (b - a)} : c);
    else {
      if (c.start < a - 0.02) out.push({...sub(c, c.start, a), id: c.id});
      if (e > b + 0.02) { const r = sub(c, b, e); out.push({...r, id: S.nextId++, start: shift ? a : b}); }
    }
  }
  S.clips[k] = out; sortClips(k);
}
function deleteSel(ripple) {
  const c = selected(); if (!c) { status('Click a clip on the timeline first.', true); return; }
  const k = S.selClip.k; if (!editable(k)) return;
  pushUndo();
  if (ripple) { const a = c.start, b = endOf(c); KINDS.forEach((kk) => { if (!S.tracks[kk].lock || kk === k) removeRange(kk, a, b, true); }); }
  else S.clips[k] = S.clips[k].filter((x) => x.id !== c.id);
  S.selClip = null; status(ripple ? 'Removed that stretch from both tracks and closed the gap' : 'Deleted (gap left)'); changed();
}
function copySel() { const c = selected(); if (!c) { status('Click a clip on the timeline first.', true); return false; } clipboard = {k: S.selClip.k, in: c.in, out: c.out, rev: !!c.rev}; status('Copied'); return true; }
function placeClip(k, c) { removeRange(k, c.start, c.start + (c.out - c.in), false); const n = newClip(k, c); S.selClip = {k, id: n.id}; return n; }
function paste() {
  if (!clipboard) { status('Copy or cut a clip first.', true); return; }
  if (!S.src[clipboard.k] || !editable(clipboard.k)) return;
  pushUndo(); placeClip(clipboard.k, {in: clipboard.in, out: clipboard.out, start: S.time, rev: clipboard.rev});
  status(`Pasted on the ${clipboard.k} track at ${fmtT2(S.time)}`); changed();
}
function duplicate() {
  const c = selected(); if (!c) { status('Click a clip on the timeline first.', true); return; }
  const k = S.selClip.k; if (!editable(k)) return;
  pushUndo(); const n = placeClip(k, {in: c.in, out: c.out, start: endOf(c), rev: c.rev}); seek(n.start); status('Duplicated'); changed();
}
function cutSel() { if (copySel()) deleteSel(false); }
function reverseSel() {
  const c = selected(); if (!c) { status('Click a clip on the timeline first.', true); return; }
  if (!editable(S.selClip.k)) return;
  pushUndo(); c.rev = !c.rev;
  status(c.rev ? `Reversed. The preview shows it without sound${len(c) > 60 ? '. Long reversed clips need a lot of memory to render' : ''}.` : 'Playing forwards again');
  changed();
}
$('#t-rev').onclick = reverseSel;
$('#t-split').onclick = (e) => split(e.shiftKey ? KINDS : [S.selClip?.k || S.sel]);
$('#t-cut').onclick = cutSel; $('#t-copy').onclick = copySel; $('#t-paste').onclick = paste; $('#t-dup').onclick = duplicate;
$('#t-del').onclick = () => deleteSel(false); $('#t-ripple').onclick = () => deleteSel(true);
$('#t-undo').onclick = doUndo; $('#t-redo').onclick = doRedo;
$('#t-reset').onclick = () => { pushUndo(); KINDS.forEach((k) => { S.clips[k] = []; if (S.src[k]?.dur) newClip(k, {in: 0, out: S.src[k].dur, start: 0}); }); S.selClip = null; changed(); };
// selected clip fields
function moveSel(start) { const c = selected(); if (!c || !editable(S.selClip.k)) return; pushUndo(); c.start = Math.max(0, start); fixOverlap(S.selClip.k, c); sortClips(S.selClip.k); changed(); }
function fixOverlap(k, c) {   // keep a moved/extended clip from covering its neighbours: neighbours give way (overwrite)
  const others = S.clips[k].filter((x) => x.id !== c.id); S.clips[k] = others; removeRange(k, c.start, endOf(c), false); S.clips[k].push(c); sortClips(k);
}
$('#cf-m').onclick = () => { const c = selected(); if (c) moveSel(c.start - 1 / fps()); };
$('#cf-p').onclick = () => { const c = selected(); if (c) moveSel(c.start + 1 / fps()); };
$('#cf-here').onclick = () => moveSel(S.time);
$('#cf-trimin').onclick = () => { const c = selected(); if (!c || !editable(S.selClip.k)) return; if (S.time <= c.start || S.time >= endOf(c) - 0.04) { status('Put the playhead inside the selected clip.', true); return; } pushUndo(); Object.assign(c, sub(c, S.time, endOf(c))); changed(); };
$('#cf-trimout').onclick = () => { const c = selected(); if (!c || !editable(S.selClip.k)) return; if (S.time <= c.start + 0.04) { status('Put the playhead after the clip\u2019s start.', true); return; } pushUndo(); Object.assign(c, sub(c, c.start, S.time)); fixOverlap(S.selClip.k, c); changed(); };
function fieldSet(id, fn) { $(id).addEventListener('change', () => { const c = selected(), v = Number($(id).value); if (!c || !isFinite(v) || !editable(S.selClip.k)) { syncFields(); return; } pushUndo(); fn(c, v); fixOverlap(S.selClip.k, c); changed(); }); }
fieldSet('#cf-start', (c, v) => { c.start = Math.max(0, v); });
fieldSet('#cf-in', (c, v) => { c.in = clamp(v, 0, c.out - 0.05); });
fieldSet('#cf-out', (c, v) => { c.out = Math.max(c.in + 0.05, v); });
function syncFields() {
  const c = selected(), on = !!c;
  $$('#clip-fields input, #clip-fields button').forEach((el) => { el.disabled = !on; });
  ['#t-cut', '#t-copy', '#t-dup', '#t-del', '#t-ripple', '#t-rev'].forEach((id) => { $(id).disabled = !on; });
  $('#t-rev').classList.toggle('on', !!c?.rev);
  $('#t-paste').disabled = !clipboard; $('#t-undo').disabled = !undo.length; $('#t-redo').disabled = !redo.length;
  const name = $('#cf-name');
  if (!c) { name.textContent = 'No clip selected'; name.className = 'lab'; ['#cf-start', '#cf-in', '#cf-out'].forEach((id) => { $(id).value = ''; }); $('#cf-len').textContent = ''; return; }
  const k = S.selClip.k; name.textContent = (k === 'target' ? 'Target clip' : 'Reaction clip'); name.className = 'lab ' + (k === 'target' ? 't' : 'i');
  const put = (id, v) => { if (document.activeElement !== $(id)) $(id).value = (+v).toFixed(2); };
  put('#cf-start', c.start); put('#cf-in', c.in); put('#cf-out', c.out);
  const hold = Math.max(0, c.out - durOf(k));
  $('#cf-len').textContent = `length ${fmtT2(len(c))}${c.rev ? ' · ◀ reversed' : ''}${hold > 0.01 ? ` · holds last frame ${hold.toFixed(2)} s` : ''}`;
}
// track buttons
$$('.track .tb').forEach((b) => b.onclick = () => { const k = b.closest('.track').dataset.k; S.tracks[k][b.dataset.t] = !S.tracks[k][b.dataset.t]; render(); save(); });
document.addEventListener('keydown', (e) => {
  if (['INPUT', 'SELECT', 'TEXTAREA'].includes(document.activeElement.tagName) || !$('#modal').hidden) return;
  const ctrl = e.ctrlKey || e.metaKey, key = e.key.length === 1 ? e.key.toLowerCase() : e.key;
  if (ctrl) {
    const acts = {z: () => e.shiftKey ? doRedo() : doUndo(), y: doRedo, c: copySel, x: cutSel, v: paste, d: duplicate};
    if (acts[key]) { e.preventDefault(); acts[key](); syncFields(); }
    return;
  }
  const L = S.layers[S.sel], n = e.shiftKey ? 10 : 1;
  if (e.altKey && (key === 'ArrowLeft' || key === 'ArrowRight')) { e.preventDefault(); step(key === 'ArrowLeft' ? -1 : 1); return; }
  const move = (fn) => () => { if (!S.tracks[S.sel].lock) { fn(); S.edited = true; } };
  const keys = {ArrowLeft: move(() => L.x -= n), ArrowRight: move(() => L.x += n), ArrowUp: move(() => L.y -= n), ArrowDown: move(() => L.y += n),
    ' ': togglePlay, k: togglePlay, j: () => seek(S.time - 1), l: () => seek(S.time + 1),
    s: () => split(e.shiftKey ? KINDS : [S.selClip?.k || S.sel]), r: reverseSel, Delete: () => deleteSel(e.shiftKey), Backspace: () => deleteSel(e.shiftKey),
    ',': () => $('#cf-m').click(), '.': () => $('#cf-p').click(), '[': () => $('#cf-trimin').click(), ']': () => $('#cf-trimout').click(),
    Home: () => seek(0), End: () => seek(total()), Escape: () => { S.selClip = null; },
    m: () => { S.tracks[S.sel].mute = !S.tracks[S.sel].mute; }, h: () => { S.tracks[S.sel].hide = !S.tracks[S.sel].hide; },
    '=': () => setZoom(S.zoom * 1.5), '+': () => setZoom(S.zoom * 1.5), '-': () => setZoom(S.zoom / 1.5),
    Tab: () => { S.sel = S.sel === 'target' ? 'influencer' : 'target'; }};
  if (!keys[key]) return;
  e.preventDefault(); keys[key](); render(); save();
});

// ---------------- timeline ----------------
let full = [0, 10], tlDrag = null;
const peaks = {target: null, influencer: null};
function lane() { return $('#lane-t'); }
function span() { return (full[1] - full[0]) / S.zoom; }
function xOf(t) { return (t - S.view0) / span() * lane().clientWidth; }
function tOf(px) { return S.view0 + px / lane().clientWidth * span(); }
function computeFull() { const b = Math.max(total(), 1) * 1.08 + 1; full = [-b * 0.01, b]; }
function clampView() { S.view0 = clamp(S.view0, full[0], full[1] - span()); }
function setZoom(z, anchorT) {
  const W = lane().clientWidth, anchor = anchorT ?? S.time;
  const ax = clamp(xOf(anchor), 0, W) / W;
  S.zoom = clamp(z, 1, 400); S.view0 = anchor - ax * span(); clampView();
  $('#zoom').value = Math.round(Math.log(S.zoom) / Math.log(400) * 100);
  drawTimeline(); save();
}
$('#zoom').oninput = () => setZoom(Math.pow(400, $('#zoom').value / 100));
$('#zoom-in').onclick = () => setZoom(S.zoom * 1.5);
$('#zoom-out').onclick = () => setZoom(S.zoom / 1.5);
$('#zoom-fit').onclick = () => setZoom(1);
$('#snap').onclick = () => { S.snap = !S.snap; $('#snap').classList.toggle('on', S.snap); save(); };
$('#timeline').addEventListener('wheel', (e) => {
  if (e.target.closest('.thead')) return;
  e.preventDefault();
  if (e.ctrlKey || e.metaKey) setZoom(S.zoom * (e.deltaY < 0 ? 1.25 : 0.8), tOf(lanePx(e)));
  else { S.view0 += (e.deltaX || e.deltaY) / lane().clientWidth * span(); clampView(); drawTimeline(); }
}, {passive: false});
function followPlayhead(jump) {
  if (S.zoom <= 1.001 || tlDrag) return;
  const x = xOf(S.time), W = lane().clientWidth;
  if (x > W * 0.92 || x < 0) { S.view0 = S.time - span() * (jump ? 0.5 : 0.1); clampView(); drawTimeline(); }
}
function drawWave(k) {
  const c = $(k === 'target' ? '#wave-t' : '#wave-i'), W = c.clientWidth, H = c.clientHeight, dpr = window.devicePixelRatio || 1;
  if (c.width !== Math.round(W * dpr) || c.height !== Math.round(H * dpr)) { c.width = Math.round(W * dpr); c.height = Math.round(H * dpr); }
  const g = c.getContext('2d'); g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, W, H);
  const p = peaks[k]; if (!p || !p.peaks.length) return;
  g.fillStyle = k === 'target' ? 'rgba(200,225,255,.5)' : 'rgba(235,215,255,.55)';
  const mid = H / 2 + 4, amp = H / 2 - 8;
  for (let x = 0; x < W; x++) {
    const t = tOf(x + 0.5), s = srcTime(k, t); if (!s || s.t > durOf(k)) continue;
    const a = s.t, b = a + span() / W;
    let m = 0; for (let i = Math.max(0, Math.floor(a * p.rate)), e = Math.min(p.peaks.length - 1, Math.ceil(b * p.rate)); i <= e; i++) if (p.peaks[i] > m) m = p.peaks[i];
    const h = Math.max(0.6, m * amp); g.fillRect(x, mid - h, 1, h * 2);
  }
}
async function loadPeaks(k) {
  peaks[k] = null; const id = S.src[k]?.id; if (!id) return;
  try { const p = await api('/api/media/peaks?id=' + id); if (S.src[k]?.id === id) { peaks[k] = p; drawTimeline(); } } catch {}
}
function drawClips(k) {
  const ln = $(k === 'target' ? '#lane-t' : '#lane-i');
  ln.querySelectorAll('.clip').forEach((el) => el.remove());
  if (!S.src[k]) return;
  const W = ln.clientWidth, d = durOf(k);
  for (const c of S.clips[k]) {
    const x0 = xOf(c.start), x1 = xOf(endOf(c));
    if (x1 < -20 || x0 > W + 20) continue;
    const el = document.createElement('div');
    el.className = `clip ${k === 'target' ? 't' : 'i'}${S.selClip?.id === c.id && S.selClip.k === k ? ' sel' : ''}${c.rev ? ' rev' : ''}`;
    el.dataset.id = c.id; el.style.left = x0 + 'px'; el.style.width = Math.max(3, x1 - x0) + 'px';
    const hold = Math.max(0, c.out - d);
    if (hold > 0.01) { const h = document.createElement('span'); h.className = 'hold' + (c.rev ? ' first' : ''); h.style.width = (hold / len(c) * 100) + '%'; h.title = 'Last frame held'; el.appendChild(h); }
    const em = document.createElement('em'); em.textContent = c.rev ? `◀ ${fmtT2(c.out)}–${fmtT2(c.in)}` : `${fmtT2(c.in)}–${fmtT2(c.out)}`; em.style.left = Math.max(10, -x0 + 10) + 'px'; el.appendChild(em);
    for (const side of ['in', 'out']) { const t = document.createElement('i'); t.className = 'trim ' + side; t.dataset.side = side; el.appendChild(t); }
    ln.insertBefore(el, ln.firstChild);
  }
}
function drawTimeline() {
  if (!tlDrag) computeFull();
  clampView();
  const W = lane().clientWidth || 1, sp = span();
  const stepT = [0.1, 0.25, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600].find((s) => sp / s <= Math.max(4, W / 80)) || 1200;
  const ruler = $('#ruler'); ruler.textContent = '';
  for (let t = Math.ceil(S.view0 / stepT) * stepT; t <= S.view0 + sp; t += stepT) {
    const tick = document.createElement('span'); tick.style.left = xOf(t) + 'px';
    tick.textContent = stepT < 1 ? fmtT2(t) : fmtT(t).replace(/\.0$/, ''); ruler.appendChild(tick);
  }
  KINDS.forEach((k) => { drawClips(k); drawWave(k); });
  $('#cut').textContent = total() ? `Video length ${fmtT2(total())}` : '';
  syncFields(); placePlayhead(S.time); showTime();
}
function placePlayhead(t) {
  const x = xOf(t), ph = $('#playhead');
  ph.style.left = (lane().offsetLeft + x - 1) + 'px';
  ph.hidden = !total() || x < -1 || x > lane().clientWidth + 1;
}
function lanePx(e) { return e.clientX - lane().getBoundingClientRect().left; }
function snapPoints(exceptId) { const pts = [0, S.time]; KINDS.forEach((k) => S.clips[k].forEach((c) => { if (c.id !== exceptId) pts.push(c.start, endOf(c)); })); return pts; }
function snapT(t, pts, e) {
  const line = $('#snapline'); line.hidden = true;
  if (!S.snap || e.altKey) return t;
  const thr = 7 / lane().clientWidth * span();
  let best = null; for (const p of pts) { const d = Math.abs(p - t); if (d < thr && (best == null || d < Math.abs(best - t))) best = p; }
  if (best == null) return t;
  line.hidden = false; line.style.left = (lane().offsetLeft + xOf(best)) + 'px'; return best;
}
$('#timeline').addEventListener('pointerdown', (e) => {
  if (e.target.closest('.thead')) return;
  const clipEl = e.target.closest('.clip'), t0 = tOf(lanePx(e));
  if (clipEl) {
    const k = clipEl.closest('.lane').dataset.k, c = S.clips[k].find((x) => x.id === +clipEl.dataset.id);
    S.selClip = {k, id: c.id}; S.sel = k;
    const side = e.target.closest('.trim')?.dataset.side;
    if (S.tracks[k].lock) { tlDrag = {mode: 'seek'}; seek(t0); }
    else { pushUndo(); tlDrag = {mode: side || 'move', k, c, t0, orig: {...c}, pts: snapPoints(c.id), changed: false}; }
  } else if (e.target.closest('.playhead b') || e.target.closest('#ruler') || e.target.closest('.lane')) {
    if (e.target.closest('.lane') && !e.target.closest('#ruler')) S.selClip = null;
    tlDrag = {mode: 'seek'}; seek(t0);
  } else return;
  $('#timeline').setPointerCapture(e.pointerId); render(); e.preventDefault();
});
$('#timeline').addEventListener('pointermove', (e) => {
  if (!tlDrag) return;
  const raw = tOf(lanePx(e));
  if (tlDrag.mode === 'seek') { seek(raw); return; }
  const {k, c, orig, t0, pts} = tlDrag, dt = raw - t0, others = S.clips[k].filter((x) => x.id !== c.id);
  const prevEnd = Math.max(0, ...others.filter((x) => endOf(x) <= orig.start + 1e-3).map(endOf));
  const nextStart = Math.min(Infinity, ...others.filter((x) => x.start >= endOf(orig) - 1e-3).map((x) => x.start));
  if (Math.abs(dt) > 1e-4) tlDrag.changed = true;
  if (tlDrag.mode === 'move') {
    let st = orig.start + dt; const s1 = snapT(st, pts, e);
    if (s1 !== st) st = s1; else st = snapT(st + len(orig), pts, e) - len(orig);
    c.start = Math.max(0, st);
  } else if (tlDrag.mode === 'in') {        // trim / extend the start; the end stays put
    let st = snapT(orig.start + dt, pts, e);
    const earliest = orig.rev ? orig.start - Math.max(0, durOf(k) + 3600 - orig.out) : orig.start - orig.in;
    st = clamp(st, Math.max(prevEnd, earliest), endOf(orig) - 0.05);
    if (orig.rev) c.out = orig.out - (st - orig.start); else c.in = orig.in + (st - orig.start);
    c.start = st;
  } else if (tlDrag.mode === 'out') {       // trim / extend the end; past the clip's end the last frame is held
    let en = snapT(endOf(orig) + dt, pts, e);
    en = clamp(en, orig.start + 0.05, orig.rev ? Math.min(nextStart, orig.start + orig.out) : nextStart);
    if (orig.rev) c.in = orig.out - (en - orig.start); else c.out = orig.in + (en - orig.start);
  }
  if (tlDrag.mode === 'move') seek(c.start); else seek(tlDrag.mode === 'in' ? c.start : endOf(c) - 0.01);
  drawTimeline();
});
$('#timeline').addEventListener('pointerup', () => {
  if (!tlDrag) return;
  const d = tlDrag; tlDrag = null; $('#snapline').hidden = true;
  if (d.mode !== 'seek') { if (!d.changed) undo.pop(); else if (d.mode === 'move') fixOverlap(d.k, d.c); }
  changed();
});
new ResizeObserver(() => drawTimeline()).observe($('#timeline'));

// ---------------- render ----------------
let job = null;
$('#render').onclick = async () => {
  const r2 = (L, k) => ({x: Math.round(L.x), y: Math.round(L.y), w: Math.round(L.w), h: Math.round(L.h), fit: L.fit, px: +L.px.toFixed(4), py: +L.py.toFixed(4), border: L.border || 0, hidden: !!S.tracks[k].hide});
  try {
    playingNow = false; tv.pause(); iv.pause();
    const {id} = await api('/api/compose', {target: S.src.target.id, influencer: S.src.influencer.id, canvas: S.canvas,
      layers: {target: r2(S.layers.target, 'target'), influencer: r2(S.layers.influencer, 'influencer')}, order: S.order,
      clips: Object.fromEntries(KINDS.map((k) => [k, S.clips[k].map((c) => ({in: +c.in.toFixed(3), out: +c.out.toFixed(3), start: +c.start.toFixed(3), rev: !!c.rev}))])),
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
    $('#job-watch').onclick = () => { playingNow = false; tv.pause(); iv.pause(); $('#modal-title').textContent = j.files[0].split(/[\\/]/).pop(); $('#modal-video').src = `/audio/${id}/0`; $('#modal').hidden = false; $('#modal-video').play().catch(() => {}); };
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
    for (const k of ['canvas', 'preset', 'edited', 'layers', 'order', 'clips', 'nextId', 'time', 'vol', 'duck', 'output', 'category', 'tracks', 'zoom', 'view0', 'snap']) if (saved[k] !== undefined) S[k] = saved[k];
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
    if (p) { try { loadSource(k, await api('/api/media/register', {path: p})); } catch { S.clips[k] = []; } }
    else S.clips[k] = [];
  }
  requestAnimationFrame(frame);
})();
