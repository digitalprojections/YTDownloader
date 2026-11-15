'use strict';
const $ = (id) => document.getElementById(id);
const token = document.querySelector('meta[name="app-session"]').content;
let state = null;
let connected = false;
let submitting = false;
let initialized = false;
let lastJobs = '';
const pending = new Set();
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
  $('quality').disabled = current !== 'video';
  $('subtitle-options').hidden = current !== 'subtitles';
  $('language').disabled = current !== 'subtitles';
  $('transcribe-options').hidden = !transcribe;
  $('speech-language').disabled = $('model').disabled = !transcribe;
  $('url-label').textContent = transcribe ? 'YouTube link or file on this computer' : 'YouTube link';
  $('url').placeholder = transcribe ? 'Paste a link, or a file path such as C:\\Videos\\lesson.mp4' : 'Paste a video or playlist link…';
  const ready = state?.health.engine && (transcribe ? state?.health.transcriber : state?.health.ffmpeg);
  $('download').disabled = !connected || submitting || active() || !ready;
  const idle = transcribe ? 'Start transcription' : 'Start download';
  $('download').innerHTML = `<span>${transcribe ? '✎' : '↓'}</span> ${submitting ? 'Starting…' : active() ? 'Job in progress' : idle}`;
}
const models = {base:'Fast', small:'Balanced', 'large-v3-turbo':'Most accurate'};
function describe(request) {
  if (request.mode === 'transcribe') {
    const local = !/^https?:/i.test(request.url);
    return [`Transcript · ${request.speech_language === 'auto' || !request.speech_language ? 'auto language' : request.speech_language}`, models[request.model] || 'Balanced', local ? 'Local file' : request.playlist ? 'Playlist' : 'Single video'].join(' · ');
  }
  return [request.mode==='subtitles'?`SRT subtitles · ${request.language || 'en'}`:request.mode==='audio'?'MP3 audio':request.quality==='best'?'Best available':`Up to ${request.quality}p`,request.playlist?'Playlist':'Single video'].join(' · ');
}
function speed(bytes) { if (!bytes) return ''; return bytes > 1048576 ? `${(bytes/1048576).toFixed(1)} MB/s` : `${Math.round(bytes/1024)} KB/s`; }
function eta(seconds) { return seconds == null ? '' : seconds > 60 ? `${Math.ceil(seconds/60)} min remaining` : `${Math.ceil(seconds)} sec remaining`; }
function trackName(path) {
  return path.split(/[\\/]/).pop().replace(/\.mp3$/i, '');
}
function listenButtons(job) {
  if (job.request.mode !== 'audio') return '';
  return job.files.map((path, index) => {
    if (!/\.mp3$/i.test(path)) return '';
    const name = escapeHtml(trackName(path));
    return `<button class="secondary listen" data-action="listen" data-id="${escapeHtml(job.id)}" data-index="${index}" aria-label="Listen to ${name}" ${connected ? '' : 'disabled'}>▶ Listen${job.files.length > 1 ? ' · ' + name : ''}</button>`;
  }).join('');
}

const audio = $('audio');
const playbackStatus = $('playback-status');
function listen(job, index) {
  const source = new URL(`/audio/${encodeURIComponent(job.id)}/${index}`, location.href).href;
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
audio.addEventListener('playing', () => { playbackStatus.textContent = ''; });
audio.addEventListener('error', async () => {
  const source = audio.src;
  let message = 'Playback failed. Try opening the MP3 from its folder.';
  try {
    const response = await fetch(source, {method: 'HEAD'});
    if (response.status === 404) message = 'Audio file unavailable. Restore it to its saved folder or download it again.';
    if (response.status === 403) message = 'Reload the app to reconnect the player.';
  } catch { message = 'The local player lost its connection. Reopen the app and try again.'; }
  if (audio.src === source && audio.error) playbackStatus.textContent = message;
});
function renderJobs() {
  const serialized = JSON.stringify(state.jobs);
  if (serialized === lastJobs) return;
  lastJobs=serialized;
  const expanded = new Set([...document.querySelectorAll('details[open]')].map((el)=>el.dataset.job));
  $('history-count').textContent=state.jobs.length;
  $('library-count').textContent=state.jobs.length;
  if (!state.jobs.length) return;
  $('jobs').innerHTML=state.jobs.map((job)=>{
    const busy=['running','cancelling'].includes(job.state);
    const details=describe(job.request);
    const transcribing=job.request.mode==='transcribe';
    const percent=job.progress == null ? null : Math.max(0,Math.min(100,job.progress));
    const progress=busy?`<div class="progress-track" role="progressbar" aria-label="Progress" ${percent==null?'':`aria-valuenow="${Math.round(percent)}"`} aria-valuemin="0" aria-valuemax="100"><div class="progress-fill ${percent==null?'indeterminate':''}" data-progress="${percent==null?30:percent}"></div></div>`:'';
    const message=busy?[job.stage,percent==null?'':`${percent.toFixed(0)}%`,speed(job.speed),eta(job.eta)].filter(Boolean).join(' · '):job.message;
    const title=!busy&&job.title==='Connecting to YouTube…'?'YouTube download':job.title;
    return `<article class="job" data-id="${job.id}"><div class="job-top"><span class="job-icon">${job.request.mode==='audio'?'♫':transcribing?'✎':'▹'}</span><div class="job-info"><h3>${escapeHtml(title)}</h3><div class="job-meta">${escapeHtml(details)}</div></div><span class="badge ${job.state}">${job.state==='running'&&transcribing?'Working':labels[job.state]||escapeHtml(job.state)}</span></div>${progress}<div class="job-bottom"><div class="job-message ${job.state==='error'?'error':''}" role="status">${escapeHtml(message)}${job.state==='completed'?` · ${job.files.length} file${job.files.length===1?'':'s'}`:''}</div><div class="job-actions">${listenButtons(job)}${job.state==='running'?`<button class="secondary" data-action="cancel" data-id="${job.id}" ${pending.has(job.id)?'disabled':''}>Cancel</button>`:''}${!busy?`<button class="secondary" data-action="retry" data-id="${job.id}" ${active()||!connected||pending.has(job.id)?'disabled':''}>${job.state==='completed'?(transcribing?'Transcribe again':'Download again'):'Retry'}</button>`:''}${job.files.length?`<button class="secondary" data-action="open-folder" data-id="${job.id}" ${!connected||pending.has(job.id)?'disabled':''}>Open folder ↗</button>`:''}</div></div>${job.logs.length?`<details data-job="${job.id}" ${expanded.has(job.id)?'open':''}><summary>Details</summary><pre>${escapeHtml(job.logs.join('\n'))}</pre></details>`:''}</article>`;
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
  await startDownload({url:$('url').value.trim(), output:$('output').value.trim(), quality:$('quality').value, mode:mode(), playlist:$('playlist').checked, language:$('language').value.trim(), speech_language:$('speech-language').value.trim().toLowerCase() || 'auto', model:$('model').value});
});
document.querySelectorAll('input[name="mode"]').forEach((input)=>input.addEventListener('change',syncControls));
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
    if(action==='retry') await startDownload(state.jobs.find((job)=>job.id===id).request);
    else { await api(`/api/${action}`,{id}); await refresh(); }
  } catch(e) { error(e.message); }
  finally { pending.delete(id); lastJobs=''; if(state)renderJobs(); }
});
async function poll() { await refresh(); setTimeout(poll,active()?600:2000); }
poll();
