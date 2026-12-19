'use strict';
const $ = (id) => document.getElementById(id);
const token = document.querySelector('meta[name="app-session"]').content;
let state = null;
let connected = false;
let submitting = false;
let initialized = false;
let lastJobs = '';
const pending = new Set();
let filter = 'all';   // 'all', a type key, or 'cat:<name>'
const TYPES = [['all','All'],['video','Videos'],['audio','Audio'],['subtitles','Subtitles'],['transcribe','Transcripts'],['reactions','Reactions']];
const typeOf = (job) => ['react','compose'].includes(job.request.mode) ? 'reactions' : job.request.mode;
const NEW_CAT = '__new__';
function categoryOptions(selected) {
  const cats = state?.categories || [];
  return `<option value="">No category</option>${cats.map((c)=>`<option value="${escapeHtml(c)}" ${c===selected?'selected':''}>${escapeHtml(c)}</option>`).join('')}<option value="${NEW_CAT}">+ New category…</option>`;
}
function askNewCategory() { const name = (prompt('Name for the new category (for example: Shorts, Music, Lessons)') || '').trim(); return name || null; }
function syncFormCategories() {
  const sel = $('category'), current = sel.value;
  const html = categoryOptions(current);
  if (sel.dataset.html !== html) { sel.innerHTML = html; sel.dataset.html = html; sel.value = (state?.categories || []).includes(current) ? current : ''; }
}
function renderCatBar() {
  const jobs = state.jobs, cats = state.categories || [];
  const count = (f) => jobs.filter((j) => matches(j, f)).length;
  if (filter.startsWith('cat:') && !cats.includes(filter.slice(4))) filter = 'all';
  const chip = (f, label, extra='') => `<button class="cat-chip ${filter===f?'on':''}" role="tab" aria-selected="${filter===f}" data-filter="${escapeHtml(f)}">${label} <span>${count(f)}</span></button>${extra}`;
  const typeChips = TYPES.filter(([f]) => f === 'all' || count(f)).map(([f, l]) => chip(f, l)).join('');
  const catChips = cats.map((c) => chip('cat:' + c, '▣ ' + escapeHtml(c), `<button class="cat-edit" data-edit="${escapeHtml(c)}" title="Rename or delete ${escapeHtml(c)}">⋯</button>`)).join('');
  const html = typeChips + (cats.length ? '<span class="cat-sep"></span>' + catChips : '') + '<button class="cat-add" data-add="1">+ Category</button>';
  if ($('cat-bar').dataset.html !== html) { $('cat-bar').innerHTML = html; $('cat-bar').dataset.html = html; }
}
function matches(job, f) { return f === 'all' || (f.startsWith('cat:') ? job.category === f.slice(4) : typeOf(job) === f); }
const escapeHtml = (text) => String(text ?? '').replace(/[&<>"']/g, (c) => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const labels = {running:'Downloading', cancelling:'Cancelling', unavailable:'Unavailable', completed:'Completed', error:'Failed', cancelled:'Cancelled', interrupted:'Interrupted'};

async function api(path, data) {
  const response = await fetch(path, {method: data ? 'POST' : 'GET', headers: {'X-App-Token':token, ...(data ? {'Content-Type':'application/json'} : {})}, ...(data ? {body:JSON.stringify(data)} : {})});
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || 'The request could not be completed.');
  return result;
}
function error(message='') { $('form-error').textContent=message; $('form-error').hidden=!message; }
function active() { return state?.jobs.some((j) => ['running','cancelling'].includes(j.state)); }
function mode() { return document.querySelector('input[name="mode"]:checked').value; }
function syncControls() {
  const current = mode();
  const transcribe = current === 'transcribe';
  const react = current === 'react';
  $('quality').disabled = current !== 'video' && !react;
  $('react-options').hidden = !react;
  ['react-url','layout','size','react-audio','offset'].forEach((id) => { $(id).disabled = !react; });
  $('position').disabled = !react || $('layout').value !== 'pip';
  $('playlist').disabled = react;
  $('subtitle-options').hidden = current !== 'subtitles';
  $('language').disabled = current !== 'subtitles';
  $('transcribe-options').hidden = !transcribe;
  $('speech-language').disabled = $('model').disabled = !transcribe;
  $('url-label').textContent = react ? 'Main clip · YouTube link or file on this computer' : transcribe ? 'YouTube link or file on this computer' : 'YouTube link';
  $('url').placeholder = react ? 'The video you are reacting to: a link, or a path such as C:\\Videos\\clip.mp4' : transcribe ? 'Paste a link, or a file path such as C:\\Videos\\lesson.mp4' : 'Paste a video or playlist link…';
  const ready = state?.health.engine && (transcribe ? state?.health.transcriber : state?.health.ffmpeg);
  $('download').disabled = !connected || submitting || active() || !ready;
  const idle = react ? 'Make reaction video' : transcribe ? 'Start transcription' : 'Start download';
  $('download').innerHTML = `<span>${react ? '◧' : transcribe ? '✎' : '↓'}</span> ${submitting ? 'Starting…' : active() ? 'Job in progress' : idle}`;
}
const models = {base:'Fast', small:'Balanced', 'large-v3-turbo':'Most accurate'};
const layouts = {pip:'Corner', side:'Side by side', stack:'Top and bottom · 9:16'};
const sounds = {duck:'clip ducks under voice', mix:'both full volume', main:'main clip sound', reaction:'reaction sound'};
function describe(request) {
  if (request.mode === 'compose') {
    const c = request.canvas || {};
    return ['Reaction edit', `${Math.round(c.w)}×${Math.round(c.h)}`, request.duck ? 'target ducks under voice' : ''].filter(Boolean).join(' · ');
  }
  if (request.mode === 'react') {
    return ['Reaction video', layouts[request.layout] || 'Corner', sounds[request.audio] || '', request.offset ? `starts at ${request.offset}s` : ''].filter(Boolean).join(' · ');
  }
  if (request.mode === 'transcribe') {
    const local = !/^https?:/i.test(request.url);
    return [`Transcript · ${request.speech_language === 'auto' || !request.speech_language ? 'auto language' : request.speech_language}`, models[request.model] || 'Balanced', local ? 'Local file' : request.playlist ? 'Playlist' : 'Single video'].join(' · ');
  }
  return [request.mode==='subtitles'?`SRT subtitles · ${request.language || 'en'}`:request.mode==='audio'?'MP3 audio':request.quality==='best'?'Best available':`Up to ${request.quality}p`,request.playlist?'Playlist':'Single video'].join(' · ');
}
function speed(bytes) { if (!bytes) return ''; return bytes > 1048576 ? `${(bytes/1048576).toFixed(1)} MB/s` : `${Math.round(bytes/1024)} KB/s`; }
function eta(seconds) { return seconds == null ? '' : seconds > 60 ? `${Math.ceil(seconds/60)} min remaining` : `${Math.ceil(seconds)} sec remaining`; }
function trackName(path) {
  return path.split(/[\\/]/).pop().replace(/\.(mp3|mp4)$/i, '');
}
function listenButtons(job) {
  if (job.request.mode === 'react' || job.request.mode === 'compose') {
    return job.files.map((path, index) => /\.mp4$/i.test(path) ? `<button class="secondary listen" data-action="listen" data-id="${escapeHtml(job.id)}" data-index="${index}" ${connected ? '' : 'disabled'}>▶ Watch</button>` : '').join('');
  }
  if (job.request.mode !== 'audio') return '';
  return job.files.map((path, index) => {
    if (!/\.mp3$/i.test(path)) return '';
    const name = escapeHtml(trackName(path));
    return `<button class="secondary listen" data-action="listen" data-id="${escapeHtml(job.id)}" data-index="${index}" aria-label="Listen to ${name}" ${connected ? '' : 'disabled'}>▶ Listen${job.files.length > 1 ? ' · ' + name : ''}</button>`;
  }).join('');
}

let audio = $('audio');
const playbackStatus = $('playback-status');
function listen(job, index) {
  const source = new URL(`/audio/${encodeURIComponent(job.id)}/${index}`, location.href).href;
  const isVideo = /\.mp4$/i.test(job.files[index]);
  const other = isVideo ? $('audio') : $('video');
  other.pause(); other.hidden = true;
  audio = isVideo ? $('video') : $('audio');
  audio.hidden = false;
  $('player').hidden = false;
  $('track-title').textContent = trackName(job.files[index]);
  if (audio.src !== source || audio.error) {
    playbackStatus.textContent = 'Loading audio…';
    audio.src = source;
  } else if (audio.ended) {
    audio.currentTime = 0;
  }
  audio.play().catch((err) => {
    if (audio.src === source && err.name === 'NotAllowedError') {
      playbackStatus.textContent = 'Press Play in the audio controls.';
    }
  });
  $('player').scrollIntoView({block: 'nearest'});
}
[$('audio'), $('video')].forEach((media) => media.addEventListener('playing', () => { playbackStatus.textContent = ''; }));
[$('audio'), $('video')].forEach((media) => media.addEventListener('error', async () => {
  const audio = media;
  const source = audio.src;
  let message = 'Playback failed. Try opening the MP3 from its folder.';
  try {
    const response = await fetch(source, {method: 'HEAD'});
    if (response.status === 404) message = 'Audio file unavailable. Restore it to its saved folder or download it again.';
    if (response.status === 403) message = 'Reload the app to reconnect the player.';
  } catch { message = 'The local player lost its connection. Reopen the app and try again.'; }
  if (audio.src === source && audio.error) playbackStatus.textContent = message;
}));
function renderJobs() {
  renderCatBar(); syncFormCategories();
  const serialized = JSON.stringify([state.jobs, state.categories, filter]);
  if (serialized === lastJobs) return;
  if (document.activeElement?.matches?.('#jobs select')) return;  // don't close a category menu while it's open
  lastJobs=serialized;
  const expanded = new Set([...document.querySelectorAll('details[open]')].map((el)=>el.dataset.job));
  $('history-count').textContent=state.jobs.length;
  $('library-count').textContent=state.jobs.length;
  if (!state.jobs.length) return;
  const shown = state.jobs.filter((job) => matches(job, filter));
  if (!shown.length) { $('jobs').innerHTML = `<div class="empty"><span class="empty-icon">▣</span><h3>Nothing here yet</h3><p>${filter.startsWith('cat:') ? 'Pick this category on any item below “Category”, or when you start a download.' : 'No items of this type.'}</p></div>`; return; }
  $('jobs').innerHTML=shown.map((job)=>{
    const busy=['running','cancelling'].includes(job.state);
    const details=describe(job.request);
    const transcribing=job.request.mode==='transcribe';
    const percent=job.progress == null ? null : Math.max(0,Math.min(100,job.progress));
    const progress=busy?`<div class="progress-track" role="progressbar" aria-label="Progress" ${percent==null?'':`aria-valuenow="${Math.round(percent)}"`} aria-valuemin="0" aria-valuemax="100"><div class="progress-fill ${percent==null?'indeterminate':''}" data-progress="${percent==null?30:percent}"></div></div>`:'';
    const message=busy?[job.stage,percent==null?'':`${percent.toFixed(0)}%`,speed(job.speed),eta(job.eta)].filter(Boolean).join(' · '):job.message;
    const title=!busy&&job.title==='Connecting to YouTube…'?'YouTube download':job.title;
    return `<article class="job" data-id="${job.id}"><div class="job-top"><span class="job-icon">${job.request.mode==='audio'?'♫':['react','compose'].includes(job.request.mode)?'◧':transcribing?'✎':'▹'}</span><div class="job-info"><h3>${escapeHtml(title)}</h3><div class="job-meta">${escapeHtml(details)}</div><label class="job-cat ${job.category?'set':''}">▣ <select data-cat="${escapeHtml(job.id)}" aria-label="Category" ${connected?'':'disabled'}>${categoryOptions(job.category||'')}</select></label></div><span class="badge ${job.state}">${job.state==='running'&&(transcribing||['react','compose'].includes(job.request.mode))?'Working':labels[job.state]||escapeHtml(job.state)}</span></div>${progress}<div class="job-bottom"><div class="job-message ${job.state==='error'?'error':''}" role="status">${escapeHtml(message)}${job.state==='completed'?` · ${job.files.length} file${job.files.length===1?'':'s'}`:''}</div><div class="job-actions">${listenButtons(job)}${job.state==='running'?`<button class="secondary" data-action="cancel" data-id="${job.id}" ${pending.has(job.id)?'disabled':''}>Cancel</button>`:''}${!busy?`<button class="secondary" data-action="retry" data-id="${job.id}" ${active()||!connected||pending.has(job.id)?'disabled':''}>${job.state==='completed'?(transcribing?'Transcribe again':['react','compose'].includes(job.request.mode)?'Make again':'Download again'):'Retry'}</button>`:''}${job.files.length?`<button class="secondary" data-action="open-folder" data-id="${job.id}" ${!connected||pending.has(job.id)?'disabled':''}>Open folder ↗</button>`:''}</div></div>${job.logs.length?`<details data-job="${job.id}" ${expanded.has(job.id)?'open':''}><summary>Details</summary><pre>${escapeHtml(job.logs.join('\n'))}</pre></details>`:''}</article>`;
  }).join('');
  document.querySelectorAll('[data-progress]').forEach((element)=>{element.style.width=`${element.dataset.progress}%`;});
}
async function refresh() {
  try {
    state=await api('/api/state'); connected=true;
    document.body.classList.remove('offline');
    $('connection').innerHTML='<span class="status-dot"></span> Local connection';
    $('version').textContent=`v${state.version}`;
    if (!initialized) {
      $('output').value=state.settings.output;
      $('quality').value=state.settings.quality;
      $('language').value=state.settings.language || 'en';
      $('speech-language').value=state.settings.speech_language || 'auto';
      $('model').value=state.settings.model || 'small';
      $('playlist').checked=state.settings.playlist;
      $('layout').value=state.settings.layout || 'pip';
      $('position').value=state.settings.position || 'br';
      $('size').value=String(state.settings.size || 30);
      $('react-audio').value=state.settings.audio || 'duck';
      document.querySelector(`input[name="mode"][value="${state.settings.mode}"]`).checked=true;
      initialized=true;
    }
    const missing=[];
    if(!state.health.engine) missing.push('yt-dlp unavailable — run scripts/setup.ps1');
    if(!state.health.ffmpeg) missing.push('FFmpeg unavailable — install it on PATH');
    if(!state.health.javascript) missing.push('JavaScript runtime unavailable — install Node.js or Deno');
    if(!state.health.transcriber) missing.push('Transcriber unavailable — run scripts/setup.ps1');
    $('engine-status').textContent=missing.length?missing.join(' · '):'yt-dlp ready · FFmpeg ready · Transcriber ready';
    renderJobs();
  } catch(e) {
    connected=false; document.body.classList.add('offline');
    $('connection').innerHTML='<span class="status-dot"></span> Connection lost · retrying';
    $('engine-status').textContent='Start the Python app to reconnect. Download status is unavailable.';
    document.querySelectorAll('.job-actions button').forEach((button)=>button.disabled=true);
    lastJobs='';
  }
  syncControls();
}
async function startDownload(request) {
  submitting=true; error(); syncControls();
  try { await api('/api/download',request); await refresh(); }
  catch(e) { error(e.message); }
  finally { submitting=false; syncControls(); }
}
$('download-form').addEventListener('submit',async(event)=>{
  event.preventDefault();
  if ($('download').disabled) return;
  await startDownload({url:$('url').value.trim(), output:$('output').value.trim(), quality:$('quality').value, mode:mode(), playlist:$('playlist').checked, language:$('language').value.trim(), speech_language:$('speech-language').value.trim().toLowerCase() || 'auto', model:$('model').value, category:$('category').value, react_url:$('react-url').value.trim(), layout:$('layout').value, position:$('position').value, size:Number($('size').value), audio:$('react-audio').value, offset:Number($('offset').value) || 0});
});
document.querySelectorAll('input[name="mode"]').forEach((input)=>input.addEventListener('change',syncControls));
$('layout').addEventListener('change',syncControls);
$('paste-react').addEventListener('click',async()=>{
  try { $('react-url').value=await navigator.clipboard.readText(); $('react-url').focus(); error(); }
  catch(e) { error('Clipboard access is unavailable. Paste into the field with Ctrl+V.'); $('react-url').focus(); }
});
$('paste').addEventListener('click',async()=>{
  try { $('url').value=await navigator.clipboard.readText(); $('url').focus(); error(); }
  catch(e) { error('Clipboard access is unavailable. Paste the link into the field with Ctrl+V.'); $('url').focus(); }
});
$('jobs').addEventListener('click',async(event)=>{
  const button=event.target.closest('button[data-action]');
  if(!button||button.disabled) return;
  const {id,action}=button.dataset;
  if (action === 'listen') {
    listen(state.jobs.find((job) => job.id === id), Number(button.dataset.index));
    return;
  }
  pending.add(id); button.disabled=true; error();
  try {
    if(action==='retry') { const job=state.jobs.find((j)=>j.id===id); await startDownload({...job.request, category: job.category || ''}); }
    else { await api(`/api/${action}`,{id}); await refresh(); }
  } catch(e) { error(e.message); }
  finally { pending.delete(id); lastJobs=''; if(state)renderJobs(); }
});
async function poll() { await refresh(); setTimeout(poll,active()?600:2000); }
poll();

$('jobs').addEventListener('change', async (event) => {
  const sel = event.target.closest('select[data-cat]'); if (!sel) return;
  let name = sel.value;
  if (name === NEW_CAT) { name = askNewCategory(); if (name === null) { lastJobs = ''; renderJobs(); return; } }
  try { await api('/api/category', {id: sel.dataset.cat, category: name}); } catch (e) { error(e.message); }
  lastJobs = ''; await refresh();
});
$('category').addEventListener('change', async () => {
  if ($('category').value !== NEW_CAT) return;
  const name = askNewCategory();
  if (!name) { $('category').value = ''; return; }
  try { await api('/api/categories', {action: 'add', name}); await refresh(); $('category').value = state.categories.find((c) => c.toLowerCase() === name.toLowerCase()) || ''; }
  catch (e) { error(e.message); $('category').value = ''; }
});
$('cat-bar').addEventListener('click', async (event) => {
  const b = event.target.closest('button'); if (!b) return;
  try {
    if (b.dataset.filter) { filter = b.dataset.filter; lastJobs = ''; renderJobs(); return; }
    if (b.dataset.add) { const name = askNewCategory(); if (name) await api('/api/categories', {action: 'add', name}); }
    if (b.dataset.edit) {
      const old = b.dataset.edit;
      const name = prompt(`Rename “${old}”. Leave empty and press OK to delete the category (items keep their files and just lose the label).`, old);
      if (name === null) return;
      if (name.trim()) { if (name.trim() !== old) await api('/api/categories', {action: 'rename', name: old, new_name: name.trim()}); if (filter === 'cat:' + old) filter = 'cat:' + name.trim(); }
      else await api('/api/categories', {action: 'delete', name: old});
    }
  } catch (e) { error(e.message); }
  lastJobs = ''; await refresh();
});
