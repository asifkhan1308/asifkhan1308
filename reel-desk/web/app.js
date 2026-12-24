'use strict';
/* Reel Desk editor. Vanilla JS, no dependencies, talks only to the local service. */
const $ = id => document.getElementById(id);
const h = (tag, props = {}, ...kids) => {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === 'class') n.className = v;
    else if (k === 'text') n.textContent = v;
    else if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
    else if (k === 'dataset') Object.assign(n.dataset, v);
    else if (v === true) n.setAttribute(k, '');
    else if (v !== false && v != null) n.setAttribute(k, v);
  }
  for (const k of kids.flat()) if (k != null) n.append(k.nodeType ? k : document.createTextNode(k));
  return n;
};
const S = {state: null, doc: null, a: null, clips: [], settings: null, transcript: null, sel: null, view: [0, 1],
  jobs: [], seenDone: new Set(), bootAt: Date.now(), mode: 'signals', picked: null, saveTimer: null, trDirty: false, stopAt: null, fps: 30};
const KIND = {VOICE: 2, STEADY: 1};

// ---------- utilities ----------
const fmt = (t, cs = true) => {
  if (!Number.isFinite(t)) return '–';
  const neg = t < 0; t = Math.abs(t);
  const hrs = Math.floor(t / 3600), m = Math.floor(t % 3600 / 60), s = t % 60;
  const ss = cs ? s.toFixed(2).padStart(5, '0') : String(Math.floor(s)).padStart(2, '0');
  return (neg ? '−' : '') + (hrs ? hrs + ':' + String(m).padStart(2, '0') : m) + ':' + ss;
};
const parseTime = v => {
  v = String(v).trim().replace(',', '.');
  if (!v) return NaN;
  const parts = v.split(':').map(Number);
  if (parts.some(x => !Number.isFinite(x))) return NaN;
  return parts.reduce((acc, x) => acc * 60 + x, 0);
};
const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
const dur = () => S.doc ? S.doc.source.meta.duration : 0;
const selClip = () => S.clips.find(c => c.id === S.sel) || null;
let toastTimer;
function toast(msg, error = false, ms = 4200) {
  const t = $('toast'); t.textContent = msg; t.className = error ? 'error' : ''; t.hidden = false;
  clearTimeout(toastTimer); toastTimer = setTimeout(() => { t.hidden = true; }, error ? Math.max(ms, 7000) : ms);
}
async function api(path, body, method) {
  const opt = {method: method || (body === undefined ? 'GET' : 'POST'), headers: {'X-Reel-Desk': '1'}};
  if (body !== undefined) { opt.headers['Content-Type'] = 'application/json'; opt.body = JSON.stringify(body); }
  let r;
  try { r = await fetch(path, opt); } catch { throw Error('Reel Desk is not running. Start it again from its launcher.'); }
  const j = await r.json().catch(() => null);
  if (!r.ok || !j || j.error) throw Error(j && j.error || `Local service error (${r.status}).`);
  return j;
}
function upload(path, file, onprogress) {
  return new Promise((resolve, reject) => {
    const x = new XMLHttpRequest();
    x.open('POST', path);
    x.setRequestHeader('X-Reel-Desk', '1');
    x.setRequestHeader('X-Filename', encodeURIComponent(file.name));
    x.setRequestHeader('Content-Type', 'application/octet-stream');
    x.upload.onprogress = e => e.lengthComputable && onprogress && onprogress(e.loaded / e.total);
    x.onload = () => { let j = null; try { j = JSON.parse(x.responseText); } catch {}
      if (x.status >= 200 && x.status < 300 && j && !j.error) resolve(j); else reject(Error(j && j.error || `Import failed (${x.status}).`)); };
    x.onerror = () => reject(Error('Reel Desk is not running, or the import was interrupted.'));
    x.send(file);
  });
}
async function guard(fn) { try { return await fn(); } catch (e) { toast(e.message || String(e), true); } }

// ---------- boot ----------
async function boot() {
  wireStatic();
  guard(async () => {
    const hl = await api('/api/health');
    if (hl.problems && hl.problems.length) {
      const s = $('setup'); s.hidden = false;
      s.replaceChildren(h('b', {text: 'Setup needed before exporting'}), h('ul', {}, hl.problems.map(p => h('li', {text: p}))),
        h('small', {}, (navigator.userAgent.includes('Windows') ? 'Windows: close Reel Desk, double-click Install-FFmpeg.bat in the app folder (it asks first), then start Reel Desk again. ' :
          navigator.userAgent.includes('Mac') ? 'macOS: run “brew install ffmpeg” in Terminal, then restart Reel Desk. ' : 'Install FFmpeg with your package manager, then restart Reel Desk. '),
          h('a', {href: '/guide#trouble', target: '_blank', rel: 'noopener', text: 'Step-by-step help'})));
    }
  });
  await refreshState();
  const m = location.hash.match(/^#p=([0-9a-f]{32})$/);
  if (m) await openProject(m[1]); else showWelcome();
  setInterval(pollJobs, 900);
}
async function refreshState() {
  S.state = await guard(() => api('/api/state'));
  if (!S.state) return;
  const list = S.state.projects;
  $('recentWrap').hidden = !list.length;
  const row = p => h('div', {class: 'item'},
    h('div', {class: 'grow'}, h('b', {text: p.name}), h('div', {class: 'faint', text: `${fmt(p.duration, false)} source · ${p.clips} clips · ${p.outputs} exports · ${new Date(p.updated * 1000).toLocaleString()}` + (p.source_ok ? '' : ' · source copy missing')})),
    h('button', {class: 'btn small', text: 'Open', disabled: !p.source_ok, onclick: () => { $('dlgProjects').close(); openProject(p.id); }}),
    h('button', {class: 'btn small danger', text: 'Delete', onclick: () => deleteProject(p)}));
  $('recent').replaceChildren(...list.slice(0, 6).map(row));
  $('pList').replaceChildren(...(list.length ? list.map(row) : [h('p', {class: 'dim', text: 'No projects yet.'})]));
  $('wsPath').textContent = 'Workspace: ' + S.state.workspace;
  brandSummary();
  whisperUI();
}
function showWelcome() {
  $('welcome').hidden = false; $('editor').hidden = true; $('pname').hidden = true; $('saveState').textContent = '';
  S.doc = null; history.replaceState(null, '', '/');
  $('video').removeAttribute('src'); $('video').load();
}
async function deleteProject(p) {
  if (!confirm(`Delete “${p.name}”? This removes its clips, its exports and the imported copy of the source from the workspace. Your original file is not touched.`)) return;
  await guard(async () => { await api(`/api/project/${p.id}/delete`, {}); if (S.doc && S.doc.id === p.id) showWelcome(); await refreshState(); toast('Project deleted.'); });
}

// ---------- import ----------
async function importFile(file) {
  if (!file) return;
  $('upload').hidden = false; $('upBar').style.width = '0';
  $('upText').textContent = `Copying ${file.name} into the workspace…`;
  try {
    const doc = await upload('/api/source', file, p => { $('upBar').style.width = (p * 100).toFixed(1) + '%';
      $('upText').textContent = p < 1 ? `Copying ${file.name} · ${(p * 100).toFixed(0)}%` : 'Reading video details…'; });
    $('dlgProjects').close();
    await openProject(doc.id, doc);
    toast('Imported. Measuring audio and scene changes in the background.');
  } catch (e) { toast(e.message, true); }
  finally { $('upload').hidden = true; $('file').value = ''; }
}

// ---------- project ----------
async function openProject(id, preloaded) {
  const doc = preloaded || await guard(() => api('/api/project/' + id));
  if (!doc) return showWelcome();
  S.doc = doc; S.a = doc.analysis_data; S.clips = doc.clips; S.settings = doc.settings; S.transcript = doc.transcript;
  S.sel = S.clips[0] ? S.clips[0].id : null; S.picked = null; S.trAnchor = null; S.trDirty = false;
  S.fps = doc.source.meta.fps || 30;
  S.view = [0, dur()];
  history.replaceState(null, '', '#p=' + doc.id);
  $('welcome').hidden = true; $('editor').hidden = false; $('pname').hidden = false; $('pname').value = doc.name;
  document.title = doc.name + ' · Reel Desk';
  const v = $('video'); v.src = doc.preview_url;
  v.onerror = () => toast('This browser cannot preview the source codec. You can still suggest, trim by numbers and render.', true);
  $('saveState').textContent = 'Saved';
  syncOutputForm(); renderClips(); renderTranscript(); renderOutputs(); updateAna();
  requestAnimationFrame(() => { sizeCanvases(); drawTimeline(); drawOverlay(); });
}
function saveSoon(extra = {}) {
  if (!S.doc) return;
  $('saveState').textContent = 'Saving…';
  clearTimeout(S.saveTimer);
  S.saveTimer = setTimeout(() => saveNow(extra), 500);
}
async function saveNow(extra = {}) {
  if (!S.doc) return;
  clearTimeout(S.saveTimer);
  const body = {clips: S.clips, settings: S.settings, name: $('pname').value.trim() || S.doc.name, ...extra};
  if (S.trDirty) body.transcript = S.transcript;
  try {
    const r = await api('/api/project/' + S.doc.id, body);
    S.trDirty = false;
    // keep server-assigned ids for new clips
    r.clips.forEach((c, i) => { if (S.clips[i] && S.clips[i].id !== c.id) { if (S.sel === S.clips[i].id) S.sel = c.id; S.clips[i].id = c.id; } });
    $('saveState').textContent = 'Saved';
  } catch (e) { $('saveState').textContent = 'Not saved'; toast(e.message, true); }
}
const newId = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2, '0')).join('');

// ---------- clips ----------
function clipNo(c) { return S.clips.indexOf(c) + 1; }
function select(id, seek = true) {
  S.sel = id; const c = selClip();
  if (c && seek) $('video').currentTime = c.start;
  renderClips(); drawTimeline(); drawOverlay();
  const card = document.querySelector(`.clip[data-id="${id}"]`); if (card) card.scrollIntoView({block: 'nearest'});
}
function setEdge(c, key, t) {
  t = clamp(Math.round(t * 1000) / 1000, 0, dur());
  if (key === 'start') c.start = Math.min(t, c.end - 0.1); else c.end = Math.max(t, c.start + 0.1);
  c.start = clamp(c.start, 0, dur()); c.end = clamp(c.end, 0, dur());
}
function addClip(start, end, extra = {}) {
  const c = {id: newId(), start: +start.toFixed(3), end: +Math.min(dur(), end).toFixed(3), label: '', reason: 'Manual clip', method: 'manual',
    keep: true, focus_x: .5, focus_y: .5, title: '', score: null, ...extra};
  S.clips.push(c); select(c.id, false); saveSoon(); return c;
}
function renderClips() {
  const box = $('clips'); const keep = S.clips.filter(c => c.keep).length;
  $('cClips').textContent = S.clips.length ? `${keep}/${S.clips.length}` : '';
  $('clipsEmpty').hidden = S.clips.length > 0;
  $('keptNote').textContent = S.clips.length ? `${keep} kept of ${S.clips.length}` : '';
  box.replaceChildren(...S.clips.map((c, i) => clipCard(c, i)));
  $('sAdd').hidden = !S.clips.length; $('sGo').textContent = S.clips.length ? 'Replace with suggestions' : 'Suggest';
  renderPlan();
}
function clipCard(c, i) {
  const sel = c.id === S.sel;
  const timeInput = (key) => {
    const inp = h('input', {type: 'text', class: 'mono', value: fmt(c[key]), 'aria-label': key === 'start' ? 'In point' : 'Out point'});
    inp.addEventListener('change', () => { const t = parseTime(inp.value); if (Number.isFinite(t)) { setEdge(c, key, t); saveSoon(); } renderClips(); drawTimeline(); });
    return h('label', {class: 'field'}, h('span', {text: key === 'start' ? 'In' : 'Out'}), inp);
  };
  const label = h('input', {type: 'text', class: 'label grow', value: c.label, placeholder: `Clip ${i + 1}`, maxlength: 80, 'aria-label': 'Clip name'});
  label.addEventListener('input', () => { c.label = label.value; saveSoon(); });
  const keep = h('input', {type: 'checkbox', checked: c.keep, 'aria-label': 'Keep this clip'});
  keep.addEventListener('change', () => { c.keep = keep.checked; saveSoon(); renderClips(); drawTimeline(); });
  const card = h('div', {class: 'clip' + (sel ? ' sel' : '') + (c.keep ? '' : ' off'), dataset: {id: c.id}},
    h('div', {class: 'head'}, h('span', {class: 'num', text: i + 1}), label,
      c.score != null ? h('span', {class: 'pill hot', title: 'Rank score from the measurements below', text: c.score}) : null,
      h('label', {class: 'pill', title: 'Kept clips are rendered'}, keep, ' Keep')),
    h('div', {class: 'mono dim', text: `${fmt(c.start)} → ${fmt(c.end)} · ${(c.end - c.start).toFixed(2)} s`}),
    c.reason ? h('div', {class: 'reason', text: c.reason}) : null);
  if (sel) {
    const title = h('input', {type: 'text', value: c.title, maxlength: 100, placeholder: 'Optional on-screen title'});
    title.addEventListener('input', () => { c.title = title.value.replace(/[\x00-\x1f]/g, ''); saveSoon(); });
    const fx = h('input', {type: 'range', min: 0, max: 1, step: .01, value: c.focus_x, 'aria-label': 'Horizontal framing'});
    const fy = h('input', {type: 'range', min: 0, max: 1, step: .01, value: c.focus_y, 'aria-label': 'Vertical framing'});
    fx.addEventListener('input', () => { c.focus_x = +fx.value; drawOverlay(); saveSoon(); });
    fy.addEventListener('input', () => { c.focus_y = +fy.value; drawOverlay(); saveSoon(); });
    const nudge = (key, d) => h('button', {class: 'btn small', text: (d > 0 ? '+' : '−') + Math.abs(d), title: `Nudge ${key === 'start' ? 'in' : 'out'} by ${d} s`,
      onclick: e => { e.stopPropagation(); setEdge(c, key, c[key] + d); saveSoon(); renderClips(); drawTimeline(); }});
    card.append(h('div', {class: 'details'},
      h('div', {class: 'times'}, timeInput('start'), timeInput('end'),
        h('button', {class: 'btn small', text: 'Play', onclick: e => { e.stopPropagation(); playClip(); }})),
      h('div', {class: 'row'}, h('span', {class: 'faint', text: 'In'}), nudge('start', -.1), nudge('start', .1), h('span', {class: 'faint', text: ' Out'}), nudge('end', -.1), nudge('end', .1),
        h('span', {class: 'grow'}),
        h('button', {class: 'btn small icon', text: '↑', title: 'Move up', 'aria-label': 'Move up', disabled: i === 0, onclick: e => { e.stopPropagation(); move(c, -1); }}),
        h('button', {class: 'btn small icon', text: '↓', title: 'Move down', 'aria-label': 'Move down', disabled: i === S.clips.length - 1, onclick: e => { e.stopPropagation(); move(c, 1); }}),
        h('button', {class: 'btn small danger', text: 'Remove', onclick: e => { e.stopPropagation(); removeClip(c); }})),
      h('label', {class: 'field'}, h('span', {text: 'Title'}), title),
      h('div', {class: 'grid2'}, h('label', {class: 'field'}, h('span', {text: 'Framing ←→'}), fx), h('label', {class: 'field'}, h('span', {text: 'Framing ↑↓'}), fy))));
  }
  card.addEventListener('click', e => { if (!sel && !e.target.closest('input,button,label')) select(c.id); });
  return card;
}
function move(c, d) { const i = S.clips.indexOf(c); S.clips.splice(i, 1); S.clips.splice(i + d, 0, c); saveSoon(); renderClips(); drawTimeline(); }
function removeClip(c) {
  const i = S.clips.indexOf(c); S.clips.splice(i, 1);
  S.sel = S.clips.length ? S.clips[Math.min(i, S.clips.length - 1)].id : null;
  saveSoon(); renderClips(); drawTimeline(); drawOverlay();
}
async function suggest(add) {
  const target = +$('sTarget').value, count = +$('sCount').value, query = $('sQuery').value;
  if (!(target >= 1 && target <= 180) || !(count >= 1 && count <= 20)) return toast('Length 1–180 s and 1–20 clips.', true);
  if (!add && S.clips.some(c => c.title || c.label || c.method === 'manual') &&
      !confirm('Replace the current clip list? Clips you named, titled or added by hand will be removed. Use “Add to list” to keep them.')) return;
  await guard(async () => {
    $('sGo').disabled = true;
    const r = await api(`/api/project/${S.doc.id}/suggest`, {mode: S.mode, target, count, query});
    S.clips = add ? S.clips.concat(r.clips) : r.clips;
    S.sel = r.clips[0] && r.clips[0].id;
    saveSoon(); renderClips(); drawTimeline(); drawOverlay();
    if (S.sel) $('video').currentTime = selClip().start;
    toast(`${r.clips.length} range${r.clips.length === 1 ? '' : 's'} suggested. Strongest first.`);
  });
  $('sGo').disabled = false;
}
function setMode(m) {
  S.mode = m;
  document.querySelectorAll('#mode button').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.v === m)));
  $('sQueryWrap').hidden = m !== 'transcript';
  $('modeNote').textContent = {
    signals: 'Ranks windows by measured voice-like audio, loudness and visual cuts, then snaps edges to pauses and scene cuts. No speech recognition.',
    transcript: 'Uses your transcript: ranges start and end on sentence boundaries, ranked by speaking density, keyword matches and voice-like audio.',
    even: 'Spreads ranges evenly across the video. Not ranked; a quick starting grid.'}[m];
}

// ---------- playback ----------
const video = () => $('video');
function playClip() {
  const c = selClip(); if (!c) return toast('Select a clip first.', true);
  const v = video(); v.currentTime = c.start; S.stopAt = c.end;
  v.play().catch(() => toast('This browser cannot play the source codec.', true));
}
function togglePlay() { const v = video(); if (v.paused) { S.stopAt = null; v.play().catch(() => {}); } else v.pause(); }
function seek(t) { video().currentTime = clamp(t, 0, dur()); }
function tick() {
  const v = video();
  if (S.doc) {
    if (S.stopAt != null && v.currentTime >= S.stopAt) { v.pause(); S.stopAt = null; }
    $('tTime').textContent = `${fmt(v.currentTime)} / ${fmt(dur())}`;
    $('tPlay').textContent = v.paused ? '▶' : '❚❚'; $('tPlay').setAttribute('aria-label', v.paused ? 'Play' : 'Pause');
    if (!v.paused || tick.last !== v.currentTime) { followView(v.currentTime); drawTimeline(); highlightLine(v.currentTime); }
    tick.last = v.currentTime;
  }
  requestAnimationFrame(tick);
}
function followView(t) {
  const [a, b] = S.view, w = b - a;
  if (w >= dur() - 1e-6) return;
  if (t < a || t > b) { const na = clamp(t - w * .1, 0, dur() - w); S.view = [na, na + w]; }
}

// ---------- timeline ----------
const TL = {drag: null, H: 118};
function sizeCanvases() {
  for (const id of ['tl', 'overlay']) {
    const c = $(id), r = c.getBoundingClientRect(), d = window.devicePixelRatio || 1;
    c.width = Math.max(1, Math.round(r.width * d)); c.height = Math.max(1, Math.round(r.height * d));
  }
}
const tx = (t, W) => (t - S.view[0]) / (S.view[1] - S.view[0]) * W;
const xt = (x, W) => S.view[0] + x / W * (S.view[1] - S.view[0]);
function drawTimeline() {
  const cv = $('tl'); if (!cv || !S.doc) return;
  const d = window.devicePixelRatio || 1, W = cv.width / d, H = cv.height / d, g = cv.getContext('2d');
  g.setTransform(d, 0, 0, d, 0, 0); g.clearRect(0, 0, W, H);
  const ruler = 16, wave = [ruler + 4, 58], lane = [78, 30];
  // ruler
  const span = S.view[1] - S.view[0];
  const steps = [0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800];
  const step = steps.find(s => span / s < W / 70) || 3600;
  g.fillStyle = '#6f6d78'; g.font = '10.5px system-ui'; g.textBaseline = 'top';
  for (let t = Math.ceil(S.view[0] / step) * step; t <= S.view[1]; t += step) {
    const x = tx(t, W); g.fillRect(x, 0, 1, 5); g.fillText(fmt(t, step < 1), x + 3, 2);
  }
  // levels
  const a = S.a;
  if (a && a.level) {
    const B = a.bin, i0 = Math.max(0, Math.floor(S.view[0] / B)), i1 = Math.min(a.level.length, Math.ceil(S.view[1] / B));
    const bw = Math.max(1, W / ((S.view[1] - S.view[0]) / B));
    for (let i = i0; i < i1; i++) {
      const lv = a.level[i], k = a.kind[i]; if (!lv) continue;
      const hgt = Math.max(1.5, lv * wave[1]);
      g.fillStyle = k === KIND.VOICE ? '#ff7a3d' : k === KIND.STEADY ? '#5b6b8c' : '#34343c';
      g.fillRect(tx(i * B, W), wave[0] + (wave[1] - hgt) / 2, Math.max(1, bw - (bw > 3 ? 1 : 0)), hgt);
    }
    g.fillStyle = '#ffffffd0';
    for (const s of a.scenes) { const x = tx(s, W); if (x >= 0 && x <= W) g.fillRect(x, wave[0] - 2, 1, wave[1] + 4); }
  } else {
    g.fillStyle = '#26262c'; g.fillRect(0, wave[0], W, wave[1]);
    g.fillStyle = '#a9a7b2'; g.textBaseline = 'middle'; g.fillText(S.doc.analysis === 'error' ? 'Analysis failed; suggestions can still use Even or Transcript.' : 'Measuring audio and scene changes…', 10, wave[0] + wave[1] / 2);
  }
  // transcript ticks
  if (S.transcript) {
    g.fillStyle = '#ffffff22';
    for (const c of S.transcript) { if (c.end < S.view[0] || c.start > S.view[1]) continue; g.fillRect(tx(c.start, W), lane[0] - 5, Math.max(1, tx(c.end, W) - tx(c.start, W) - 1), 3); }
  }
  // clips
  g.textBaseline = 'middle'; g.font = '600 11px system-ui';
  S.clips.forEach((c, i) => {
    const x0 = tx(c.start, W), x1 = tx(c.end, W); if (x1 < 0 || x0 > W) return;
    const sel = c.id === S.sel;
    g.fillStyle = sel ? '#ff7a3d55' : c.keep ? '#ff7a3d26' : '#ffffff10';
    g.strokeStyle = sel ? '#ff7a3d' : c.keep ? '#ff7a3d99' : '#ffffff40'; g.lineWidth = sel ? 2 : 1;
    roundRect(g, x0, lane[0], Math.max(2, x1 - x0), lane[1], 5); g.fill(); g.stroke();
    if (x1 - x0 > 16) { g.fillStyle = sel ? '#fff' : '#ffc9a8'; g.fillText(String(i + 1), x0 + 6, lane[0] + lane[1] / 2); }
    if (sel) { g.fillStyle = '#ff7a3d'; g.fillRect(x0 - 3, lane[0] - 2, 6, lane[1] + 4); g.fillRect(x1 - 3, lane[0] - 2, 6, lane[1] + 4); }
  });
  // playhead
  const px = tx(video().currentTime || 0, W);
  g.fillStyle = '#fff'; g.fillRect(px - .5, 0, 1.5, H);
  g.beginPath(); g.moveTo(px - 5, 0); g.lineTo(px + 5, 0); g.lineTo(px, 6); g.fill();
}
function roundRect(g, x, y, w, hh, r) { g.beginPath(); g.moveTo(x + r, y); g.arcTo(x + w, y, x + w, y + hh, r); g.arcTo(x + w, y + hh, x, y + hh, r); g.arcTo(x, y + hh, x, y, r); g.arcTo(x, y, x + w, y, r); g.closePath(); }
function snapPoints() {
  const pts = [];
  if (S.a) { S.a.pauses.forEach(p => pts.push(p[0], p[1])); pts.push(...S.a.scenes); }
  if (S.transcript) S.transcript.forEach(c => pts.push(c.start, c.end));
  return pts;
}
function wireTimeline() {
  const cv = $('tl');
  cv.addEventListener('pointerdown', e => {
    if (!S.doc) return;
    const r = cv.getBoundingClientRect(), x = e.clientX - r.left, y = e.clientY - r.top, W = r.width, t = xt(x, W);
    const hitEdge = () => { for (const c of [selClip(), ...S.clips].filter(Boolean)) for (const k of ['start', 'end']) if (Math.abs(tx(c[k], W) - x) <= 7 && y >= 70) return [c, k]; return null; };
    const edge = hitEdge();
    if (edge) { TL.drag = {clip: edge[0], key: edge[1]}; if (S.sel !== edge[0].id) select(edge[0].id, false); cv.setPointerCapture(e.pointerId); return; }
    const inClip = y >= 74 ? S.clips.find(c => t >= c.start && t <= c.end) : null;
    if (inClip && inClip.id !== S.sel) select(inClip.id, false);
    seek(t); TL.drag = {scrub: true}; cv.setPointerCapture(e.pointerId);
  });
  cv.addEventListener('pointermove', e => {
    const r = cv.getBoundingClientRect(), x = e.clientX - r.left, W = r.width;
    if (!TL.drag) {
      const near = S.clips.some(c => ['start', 'end'].some(k => Math.abs(tx(c[k], W) - x) <= 7)) && (e.clientY - r.top) >= 70;
      cv.style.cursor = near ? 'ew-resize' : 'pointer'; return;
    }
    let t = clamp(xt(x, W), 0, dur());
    if (TL.drag.scrub) return seek(t);
    if (!e.altKey) { const px = 7 * (S.view[1] - S.view[0]) / W; let best = null; for (const p of snapPoints()) if (Math.abs(p - t) < px && (best == null || Math.abs(p - t) < Math.abs(best - t))) best = p; if (best != null) t = best; }
    setEdge(TL.drag.clip, TL.drag.key, t); seek(TL.drag.clip[TL.drag.key]); drawTimeline();
  });
  const end = () => { if (TL.drag && TL.drag.clip) { saveSoon(); renderClips(); } TL.drag = null; };
  cv.addEventListener('pointerup', end); cv.addEventListener('pointercancel', end);
  cv.addEventListener('wheel', e => {
    if (!S.doc) return;
    e.preventDefault();
    const r = cv.getBoundingClientRect(), W = r.width, t = xt(e.clientX - r.left, W);
    let [a, b] = S.view;
    if (e.ctrlKey || e.metaKey) {
      const f = Math.exp(e.deltaY * .002), w = clamp((b - a) * f, Math.min(dur(), 2), dur());
      a = clamp(t - (t - a) * w / (b - a), 0, dur() - w); b = a + w;
    } else {
      const shift = (e.deltaX || e.deltaY) / W * (b - a); a = clamp(a + shift, 0, dur() - (b - a)); b = a + (S.view[1] - S.view[0]);
    }
    S.view = [a, b]; drawTimeline();
  }, {passive: false});
}

// ---------- framing overlay ----------
const OV = {drag: null};
function videoRect() {
  const v = video(), cv = $('overlay'), r = cv.getBoundingClientRect();
  const vw = v.videoWidth, vh = v.videoHeight; if (!vw || !vh) return null;
  const s = Math.min(r.width / vw, r.height / vh);
  return {x: (r.width - vw * s) / 2, y: (r.height - vh * s) / 2, w: vw * s, h: vh * s, vw, vh};
}
function cropRect() {
  const c = selClip(), R = videoRect(); if (!c || !R || !S.settings) return null;
  const [aw, ah] = S.settings.aspects[0].split(':').map(Number);
  const target = aw / ah, src = R.vw / R.vh;
  let cw = R.w, ch = R.h;
  if (src > target) cw = R.h * target; else ch = R.w / target;
  return {R, c, x: R.x + (R.w - cw) * c.focus_x, y: R.y + (R.h - ch) * c.focus_y, w: cw, h: ch};
}
function drawOverlay() {
  const cv = $('overlay'); if (!cv || !S.doc) return;
  const d = window.devicePixelRatio || 1, W = cv.width / d, H = cv.height / d, g = cv.getContext('2d');
  g.setTransform(d, 0, 0, d, 0, 0); g.clearRect(0, 0, W, H);
  const k = cropRect(); const show = !!k;
  $('frameHint').hidden = !show; cv.style.pointerEvents = show && S.settings.fit === 'crop' ? 'auto' : 'none';
  if (!show) return;
  if (S.settings.fit === 'blur') {
    $('frameHint').textContent = `Whole frame fits inside a blurred ${S.settings.aspects[0]} backdrop`;
    g.strokeStyle = '#ff7a3d'; g.lineWidth = 2; g.strokeRect(k.R.x + 1, k.R.y + 1, k.R.w - 2, k.R.h - 2); return;
  }
  $('frameHint').textContent = `Drag the bright ${S.settings.aspects[0]} frame to choose what stays in the shot`;
  g.fillStyle = '#000000a8';
  g.fillRect(k.R.x, k.R.y, k.R.w, k.y - k.R.y); g.fillRect(k.R.x, k.y + k.h, k.R.w, k.R.y + k.R.h - k.y - k.h);
  g.fillRect(k.R.x, k.y, k.x - k.R.x, k.h); g.fillRect(k.x + k.w, k.y, k.R.x + k.R.w - k.x - k.w, k.h);
  g.strokeStyle = '#ff7a3d'; g.lineWidth = 2; g.strokeRect(k.x + 1, k.y + 1, k.w - 2, k.h - 2);
  g.strokeStyle = '#ffffff40'; g.lineWidth = 1;
  for (const f of [1 / 3, 2 / 3]) { g.beginPath(); g.moveTo(k.x + k.w * f, k.y); g.lineTo(k.x + k.w * f, k.y + k.h); g.moveTo(k.x, k.y + k.h * f); g.lineTo(k.x + k.w, k.y + k.h * f); g.stroke(); }
}
function wireOverlay() {
  const cv = $('overlay');
  cv.addEventListener('pointerdown', e => {
    const k = cropRect(); if (!k) return;
    OV.drag = {x: e.clientX, y: e.clientY, fx: k.c.focus_x, fy: k.c.focus_y, k}; cv.classList.add('dragging'); cv.setPointerCapture(e.pointerId);
  });
  cv.addEventListener('pointermove', e => {
    if (!OV.drag) return; const {k} = OV.drag, c = k.c;
    const sx = k.R.w - k.w, sy = k.R.h - k.h;
    if (sx > 1) c.focus_x = +clamp(OV.drag.fx + (e.clientX - OV.drag.x) / sx, 0, 1).toFixed(3);
    if (sy > 1) c.focus_y = +clamp(OV.drag.fy + (e.clientY - OV.drag.y) / sy, 0, 1).toFixed(3);
    drawOverlay();
  });
  const end = () => { if (OV.drag) { OV.drag = null; cv.classList.remove('dragging'); saveSoon(); renderClips(); } };
  cv.addEventListener('pointerup', end); cv.addEventListener('pointercancel', end);
}

// ---------- transcript ----------
function renderTranscript() {
  const tr = S.transcript || [];
  $('cLines').textContent = tr.length ? tr.length : '';
  $('trEmpty').hidden = tr.length > 0;
  $('trName').textContent = S.doc && S.doc.transcript_name ? S.doc.transcript_name : '';
  for (const [id, ext] of [['trSrt', 'srt'], ['trVtt', 'vtt']]) { $(id).hidden = !tr.length; $(id).href = S.doc ? `/api/project/${S.doc.id}/transcript.${ext}` : '#'; }
  const q = $('trSearch').value.trim().toLowerCase();
  let hits = 0;
  const box = $('lines'); box.replaceChildren();
  const frag = document.createDocumentFragment();
  tr.forEach((c, i) => {
    const hit = q && c.text.toLowerCase().includes(q); if (hit) hits++;
    const picked = S.picked && i >= S.picked[0] && i <= S.picked[1];
    const x = h('span', {class: 'x'});
    if (hit) { const lo = c.text.toLowerCase(); let p = 0, j; while ((j = lo.indexOf(q, p)) >= 0) { x.append(c.text.slice(p, j), h('mark', {text: c.text.slice(j, j + q.length)})); p = j + q.length; } x.append(c.text.slice(p)); }
    else x.textContent = c.text;
    frag.append(h('div', {class: 'line' + (hit ? ' hit' : '') + (picked ? ' picked' : ''), dataset: {i}}, h('span', {class: 't mono', text: fmt(c.start)}), x));
  });
  box.append(frag);
  $('trHits').textContent = q ? `${hits} match${hits === 1 ? '' : 'es'}` : '';
  const pb = $('trPickBar'); pb.hidden = !S.picked;
  if (S.picked) { const a = tr[S.picked[0]], b = tr[S.picked[1]]; $('trPickText').textContent = `${S.picked[1] - S.picked[0] + 1} lines · ${fmt(a.start)} → ${fmt(b.end)} · ${(b.end - a.start).toFixed(1)} s`; }
}
function wireTranscript() {
  const box = $('lines');
  box.addEventListener('click', e => {
    const ln = e.target.closest('.line'); if (!ln || e.target.isContentEditable) return;
    const i = +ln.dataset.i, c = S.transcript[i];
    if (e.shiftKey) {  // select from the last plain-clicked line (or extend the current passage) to this one
      const a = S.picked ? (i < S.picked[0] ? S.picked[1] : S.picked[0]) : (S.trAnchor ?? i);
      S.picked = [Math.min(a, i), Math.max(a, i)];
      getSelection().removeAllRanges();
    } else { S.picked = null; S.trAnchor = i; seek(c.start); }
    renderTranscript();
  });
  box.addEventListener('dblclick', e => {
    const ln = e.target.closest('.line'); if (!ln) return;
    const x = ln.querySelector('.x'), i = +ln.dataset.i;
    x.textContent = S.transcript[i].text; x.contentEditable = 'true'; x.focus();
    const done = () => { x.contentEditable = 'false'; const t = x.textContent.replace(/\s+/g, ' ').trim();
      if (t && t !== S.transcript[i].text) { S.transcript[i].text = t; S.trDirty = true; saveSoon(); toast('Transcript line updated. Captions will use the correction.'); } renderTranscript(); };
    x.addEventListener('blur', done, {once: true});
    x.addEventListener('keydown', k => { if (k.key === 'Enter') { k.preventDefault(); x.blur(); } if (k.key === 'Escape') { x.textContent = S.transcript[i].text; x.blur(); } });
  });
  $('trSearch').addEventListener('input', renderTranscript);
  $('trMake').onclick = () => { const a = S.transcript[S.picked[0]], b = S.transcript[S.picked[1]];
    addClip(Math.max(0, a.start - .1), Math.min(dur(), b.end + .2), {reason: 'From transcript: “' + a.text.slice(0, 80) + (a.text.length > 80 ? '…' : '') + '”', method: 'transcript'});
    S.picked = null; renderTranscript(); renderClips(); drawTimeline(); tab('clips'); toast('Clip created from the selected lines.'); };
  $('trClear').onclick = () => { S.picked = null; renderTranscript(); };
  $('trFile').addEventListener('change', async () => {
    const f = $('trFile').files[0]; if (!f) return;
    await guard(async () => { await saveNow(); const r = await upload(`/api/project/${S.doc.id}/transcript`, f);
      S.transcript = r.transcript; S.doc.transcript_name = r.transcript_name; S.trDirty = false; renderTranscript(); drawTimeline();
      toast(`${r.transcript.length} transcript lines imported.`); setMode('transcript'); });
    $('trFile').value = '';
  });
}
function highlightLine(t) {
  if (!S.transcript || $('pane-transcript').hidden) return;
  const tr = S.transcript; let lo = 0, hi = tr.length - 1, f = -1;
  while (lo <= hi) { const m = (lo + hi) >> 1; if (tr[m].start <= t) { f = m; lo = m + 1; } else hi = m - 1; }
  if (f === highlightLine.last) return; highlightLine.last = f;
  document.querySelectorAll('.line.now').forEach(n => n.classList.remove('now'));
  const n = document.querySelector(`.line[data-i="${f}"]`); if (n) { n.classList.add('now'); if (!video().paused) n.scrollIntoView({block: 'nearest'}); }
}
function whisperUI() {
  const w = S.state && S.state.transcribe; if (!w) return;
  $('wState').textContent = w.available ? 'enabled' : 'not installed'; $('wState').className = 'pill ' + (w.available ? 'ok' : '');
  $('wOff').hidden = w.available; $('wOn').hidden = !w.available;
  if (!w.available) return;
  const cur = $('wModel').value || 'base';
  $('wModel').replaceChildren(...Object.entries(w.models).map(([n, m]) => h('option', {value: n, text: `${n} · ${m.size} · ${m.note}${m.ready ? ' · ready' : ''}`})));
  $('wModel').value = cur;
  if (!$('wLang').options.length) $('wLang').replaceChildren(...w.languages.map(l => h('option', {value: l, text: l === 'auto' ? 'Detect automatically' : l})));
  const ready = w.models[$('wModel').value] && w.models[$('wModel').value].ready;
  $('wDownload').hidden = ready; $('wRun').disabled = !ready;
  $('wNote').textContent = ready ? 'Runs offline on this computer.' : `One-time download (${w.models[$('wModel').value].size}) from the model's public host.`;
}

// ---------- output settings ----------
function syncOutputForm() {
  const s = S.settings; if (!s) return;
  document.querySelectorAll('#oAspects input').forEach(i => { i.checked = s.aspects.includes(i.value); });
  $('oQuality').value = String(s.quality); $('oFit').value = s.fit; $('oPreset').value = s.preset; $('oAudio').value = s.audio;
  $('oCap').value = s.caption_mode; $('oCapStyle').value = s.caption_style; $('oCapPos').value = s.caption_position;
  $('oCapSize').value = s.caption_size; $('oCapSizeV').textContent = Math.round(s.caption_size * 100) + '%';
  $('oBrand').checked = s.use_brand; $('eSafe').checked = s.safe_zone;
  const capOn = s.caption_mode !== 'off';
  ['oCapStyle', 'oCapPos', 'oCapSize'].forEach(id => { $(id).disabled = !capOn || s.caption_mode === 'sidecar'; });
  $('capNote').textContent = capOn && !(S.transcript && S.transcript.length) ? 'Captions need a transcript: import one on the Transcript tab.' : 'Captions come from the project transcript and are re-timed to each clip automatically.';
  $('capNote').className = capOn && !(S.transcript && S.transcript.length) ? '' : 'faint';
  renderPlan();
}
function readOutputForm() {
  const s = S.settings;
  const aspects = [...document.querySelectorAll('#oAspects input:checked')].map(i => i.value);
  if (!aspects.length) { toast('Pick at least one format.', true); syncOutputForm(); return; }
  Object.assign(s, {aspects, quality: +$('oQuality').value, fit: $('oFit').value, preset: $('oPreset').value, audio: $('oAudio').value,
    caption_mode: $('oCap').value, caption_style: $('oCapStyle').value, caption_position: $('oCapPos').value,
    caption_size: +(+$('oCapSize').value).toFixed(1), use_brand: $('oBrand').checked, safe_zone: $('eSafe').checked});
  syncOutputForm(); saveSoon(); drawOverlay(); renderOutputs();
}
function renderPlan() {
  if (!S.settings) return;
  const n = S.clips.filter(c => c.keep).length, f = S.settings.aspects.length;
  $('rPlan').textContent = `${n} kept × ${f} format${f === 1 ? '' : 's'} = ${n * f} file${n * f === 1 ? '' : 's'} · ${S.settings.quality}p`;
  $('rKept').disabled = !n; $('rSel').disabled = !selClip();
}
function brandSummary() {
  const b = S.state && S.state.brand; if (!b) return;
  $('brandSummary').textContent = `${b.name} · accent #${b.accent} · ${b.logo ? 'logo ' + b.logo_corner : 'no logo'} · ${b.font ? b.font_name : 'system font'}`;
}

// ---------- exports & jobs ----------
async function render(ids) {
  await saveNow();
  await guard(async () => { const r = await api(`/api/project/${S.doc.id}/render`, {clip_ids: ids});
    toast(`${r.jobs.length} render${r.jobs.length === 1 ? '' : 's'} queued.`); tab('exports'); pollJobs(true); });
}
async function pollJobs(force) {
  if (!S.doc && !force && !pollJobs.models) return;
  const active = S.jobs.some(j => j.status === 'queued' || j.status === 'running');
  pollJobs.n = (pollJobs.n || 0) + 1;
  if (!active && !force && pollJobs.n % 4) return;
  let r; try { r = await api('/api/jobs'); } catch { return; }
  const mine = r.jobs.filter(j => S.doc && j.project === S.doc.id || j.project === 'models');
  let reload = false;
  for (const j of mine) {
    if (j.status !== 'queued' && j.status !== 'running' && !S.seenDone.has(j.id)) {
      S.seenDone.add(j.id);
      const fresh = j.created * 1000 > S.bootAt - 1000 || S.jobs.some(o => o.id === j.id && (o.status === 'queued' || o.status === 'running'));
      if (fresh) {
        reload = true;
        if (j.status === 'error') toast(`${j.label}: ${j.error}`, true);
        else if (j.kind === 'analysis' && j.status === 'done') toast('Analysis ready. Signals suggestions are available.');
        else if (j.kind === 'transcribe' && j.status === 'done') toast(`Transcribed ${j.result.lines} lines (${j.result.language}).`);
        else if (j.kind === 'download' && j.status === 'done') { toast('Speech model downloaded.'); refreshState(); }
      }
    }
  }
  S.jobs = mine;
  renderQueue();
  if (reload && S.doc) {
    const doc = await guard(() => api('/api/project/' + S.doc.id)); if (!doc) return;
    S.doc.outputs = doc.outputs; S.doc.analysis = doc.analysis; S.a = doc.analysis_data;
    if (doc.transcript && (!S.transcript || doc.transcript_name !== S.doc.transcript_name)) { S.transcript = doc.transcript; S.doc.transcript_name = doc.transcript_name; renderTranscript(); }
    renderOutputs(); updateAna(); drawTimeline();
  }
}
function updateAna() {
  if (!S.doc) return;
  const job = S.jobs.find(j => j.kind === 'analysis' && (j.status === 'running' || j.status === 'queued'));
  $('anaState').textContent = S.a ? `${S.a.pauses.length} pauses · ${S.a.scenes.length} scene cuts measured` : job ? `measuring… ${Math.round(job.progress * 100)}%` : S.doc.analysis === 'error' ? 'analysis failed' : '';
}
function renderQueue() {
  const live = S.jobs.filter(j => j.status === 'queued' || j.status === 'running' || j.status === 'error' && j.kind === 'render' || j.status === 'cancelled' && j.kind === 'render');
  const recent = live.slice(-12);
  $('queue').replaceChildren(...recent.map(j => h('div', {class: 'job'},
    h('div', {class: 'row'}, h('b', {text: j.label}), h('span', {class: 'grow'}),
      h('span', {class: 'pill ' + (j.status === 'error' ? 'bad' : j.status === 'running' ? 'hot' : ''), text: j.status === 'running' ? Math.round(j.progress * 100) + '%' : j.status}),
      (j.status === 'queued' || j.status === 'running') ? h('button', {class: 'btn small', text: 'Cancel', onclick: () => guard(async () => { await api(`/api/jobs/${j.id}/cancel`, {}); pollJobs(true); })}) : null),
    (j.status === 'running' || j.status === 'queued') ? h('div', {class: 'progress'}, h('i', {style: `width:${j.progress * 100}%`})) : null,
    j.error ? h('small', {class: 'dim', text: j.error}) : null)));
  const run = S.jobs.filter(j => j.status === 'running' || j.status === 'queued');
  $('jobPill').hidden = !run.length;
  if (run.length) { const cur = run.find(j => j.status === 'running') || run[0];
    $('jobText').textContent = run.length > 1 ? `${cur.label} (+${run.length - 1})` : cur.label; $('jobBar').style.width = cur.progress * 100 + '%'; }
  updateAna();
}
function renderOutputs() {
  const outs = (S.doc && S.doc.outputs) || [];
  $('cOuts').textContent = outs.length || '';
  $('outsEmpty').hidden = outs.length > 0; $('expBar').hidden = !outs.length;
  if (S.doc) { $('eZip').href = `/api/project/${S.doc.id}/export.zip`; $('eCsv').href = `/api/project/${S.doc.id}/report.csv`; $('eJson').href = `/api/project/${S.doc.id}/report.json`; }
  const safe = S.settings && S.settings.safe_zone;
  $('outs').replaceChildren(...outs.slice().reverse().map(o => {
    const n = S.clips.findIndex(c => c.id === o.clip_id) + 1;
    const v = h('video', {src: o.url, controls: true, preload: 'metadata', playsinline: true});
    const frame = h('div', {class: 'frame'}, v);
    if (safe && o.aspect !== '16:9') frame.append(h('div', {class: 'safe', title: 'Approximate areas platform buttons and captions cover'}, h('i', {style: 'top:0;height:9%'}), h('i', {style: 'bottom:0;height:20%'}), h('i', {class: 'r'})));
    return h('div', {class: 'out'}, frame,
      h('div', {class: 'name', text: o.filename}),
      h('div', {class: 'faint mono', style: 'font-size:12px', text: `${n ? 'Clip ' + n + ' · ' : ''}${o.width}×${o.height} · ${o.duration.toFixed(2)} s · ${(o.bytes / 1048576).toFixed(1)} MB`}),
      h('div', {class: 'faint', style: 'font-size:11.5px', title: 'Checked after rendering', text: '✓ ' + o.verified.join(' · ')}),
      h('div', {class: 'row'},
        h('a', {class: 'btn small primary', href: o.url + '?download=1&name=' + encodeURIComponent(o.filename), download: o.filename, text: 'MP4'}),
        o.srt_url ? h('a', {class: 'btn small', href: o.srt_url + '?download=1&name=' + encodeURIComponent(o.filename.replace(/\.mp4$/, '.srt')), text: 'SRT'}) : null,
        h('span', {class: 'grow'}),
        h('button', {class: 'btn small danger', text: 'Delete', onclick: () => guard(async () => {
          if (!confirm('Delete this export from the workspace?')) return;
          await api(`/api/project/${S.doc.id}/delete-output`, {output_id: o.id}); S.doc.outputs = S.doc.outputs.filter(x => x.id !== o.id); renderOutputs(); })})));
  }));
}

// ---------- tabs, dialogs, brand ----------
function tab(name) {
  for (const t of ['clips', 'transcript', 'output', 'exports']) { $('tab-' + t).setAttribute('aria-selected', String(t === name)); $('pane-' + t).hidden = t !== name; }
  if (name === 'transcript') { highlightLine.last = null; highlightLine(video().currentTime); }
}
function openBrand() {
  const b = S.state.brand;
  $('bName').value = b.name; $('bAccent').value = '#' + b.accent; $('bAccentHex').value = '#' + b.accent; $('bCorner').value = b.logo_corner;
  $('bLogo').hidden = !b.logo; if (b.logo) $('bLogo').src = '/media/brand/logo?' + Date.now();
  $('bFont').textContent = b.font ? b.font_name : 'System font'; $('bLogoClear').disabled = !b.logo; $('bFontClear').disabled = !b.font;
  $('dlgBrand').showModal();
}
async function brandFile(kind, file) {
  if (!file) return;
  await guard(async () => { S.state.brand = await upload('/api/brand/' + kind, file); openBrandRefresh(); toast(kind === 'logo' ? 'Logo saved.' : `Font saved: ${S.state.brand.font_name}.`); });
}
function openBrandRefresh() { const keep = $('dlgBrand').open; brandSummary(); if (keep) { $('dlgBrand').close(); openBrand(); } }

// ---------- keyboard ----------
function onKey(e) {
  if (e.target.closest('input,select,textarea,[contenteditable=true]') || document.querySelector('dialog[open]')) {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') { e.preventDefault(); saveNow(); }
    return;
  }
  if (!S.doc) return;
  const c = selClip(), v = video(), k = e.key;
  const step = 1 / (S.fps || 30);
  const act = {
    ' ': () => togglePlay(),
    j: () => seek(v.currentTime - 1), l: () => seek(v.currentTime + 1),
    ArrowLeft: () => seek(v.currentTime - (e.shiftKey ? 5 : step)), ArrowRight: () => seek(v.currentTime + (e.shiftKey ? 5 : step)),
    i: () => { if (!c) return toast('Select a clip, or press N to start one here.', true); setEdge(c, 'start', v.currentTime); saveSoon(); renderClips(); },
    o: () => { if (!c) return toast('Select a clip first.', true); setEdge(c, 'end', v.currentTime); saveSoon(); renderClips(); },
    n: () => addClip(v.currentTime, v.currentTime + (+$('sTarget').value || 30)),
    p: () => playClip(),
    k: () => { if (c) { c.keep = !c.keep; saveSoon(); renderClips(); } },
    Delete: () => c && removeClip(c), Backspace: () => c && removeClip(c),
    ArrowUp: () => { const i = S.clips.indexOf(c); if (i > 0) select(S.clips[i - 1].id); },
    ArrowDown: () => { const i = S.clips.indexOf(c); if (i < S.clips.length - 1) select(S.clips[i + 1].id); },
    r: () => render([]),
    '?': () => $('dlgKeys').showModal(),
  }[k.length === 1 ? k.toLowerCase() : k];
  if (k === 's' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); return saveNow(); }
  if (act && !e.ctrlKey && !e.metaKey && !e.altKey) { e.preventDefault(); act(); drawTimeline(); }
}

// ---------- wiring ----------
function wireStatic() {
  const drop = $('drop');
  $('file').addEventListener('change', () => importFile($('file').files[0]));
  drop.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); $('file').click(); } });
  for (const ev of ['dragenter', 'dragover']) document.addEventListener(ev, e => { e.preventDefault(); drop.classList.add('over'); });
  document.addEventListener('dragleave', e => { if (!e.relatedTarget) drop.classList.remove('over'); });
  document.addEventListener('drop', e => { e.preventDefault(); drop.classList.remove('over'); const f = e.dataTransfer.files[0]; if (f) importFile(f); });
  $('btnProjects').onclick = async () => { await refreshState(); $('dlgProjects').showModal(); };
  $('pNew').onclick = () => { $('dlgProjects').close(); showWelcome(); $('file').click(); };
  $('btnBrand').onclick = openBrand; $('oBrandEdit').onclick = openBrand;
  $('btnKeys').onclick = () => $('dlgKeys').showModal();
  $('btnQuit').onclick = async () => { if (!confirm('Stop Reel Desk? Running renders are cancelled. Projects and exports stay in the workspace.')) return;
    await saveNow(); await api('/api/quit', {}).catch(() => {}); document.body.replaceChildren(h('main', {class: 'welcome'}, h('h1', {text: 'Reel Desk has stopped.'}), h('p', {class: 'dim', text: 'You can close this tab. Start it again from the launcher.'}))); };
  document.querySelectorAll('[data-close]').forEach(b => { b.onclick = () => b.closest('dialog').close(); });
  $('pname').addEventListener('change', () => saveSoon());
  // tabs
  for (const t of ['clips', 'transcript', 'output', 'exports']) $('tab-' + t).onclick = () => tab(t);
  // suggest
  document.querySelectorAll('#mode button').forEach(b => { b.onclick = () => setMode(b.dataset.v); });
  $('sGo').onclick = () => suggest(false); $('sAdd').onclick = () => suggest(true);
  $('sManual').onclick = () => addClip(video().currentTime, video().currentTime + (+$('sTarget').value || 30));
  $('keepAll').onclick = () => { S.clips.forEach(c => { c.keep = true; }); saveSoon(); renderClips(); drawTimeline(); };
  $('dropRejected').onclick = () => { const n = S.clips.filter(c => !c.keep).length; if (!n) return toast('Every clip is kept.');
    S.clips = S.clips.filter(c => c.keep); if (!selClip()) S.sel = S.clips[0] && S.clips[0].id; saveSoon(); renderClips(); drawTimeline(); toast(`${n} clip${n === 1 ? '' : 's'} removed.`); };
  setMode('signals');
  // transport
  $('tPlay').onclick = togglePlay; $('tBack').onclick = () => seek(video().currentTime - 1); $('tFwd').onclick = () => seek(video().currentTime + 1);
  $('tIn').onclick = () => onKey({key: 'i', target: document.body, preventDefault() {}});
  $('tOut').onclick = () => onKey({key: 'o', target: document.body, preventDefault() {}});
  $('tPlayClip').onclick = playClip;
  $('tNew').onclick = () => addClip(video().currentTime, video().currentTime + (+$('sTarget').value || 30));
  video().addEventListener('loadedmetadata', () => { sizeCanvases(); drawOverlay(); drawTimeline(); });
  // output form
  for (const id of ['oQuality', 'oFit', 'oPreset', 'oAudio', 'oCap', 'oCapStyle', 'oCapPos', 'oCapSize', 'oBrand', 'eSafe']) $(id).addEventListener('change', readOutputForm);
  $('oCapSize').addEventListener('input', () => { $('oCapSizeV').textContent = Math.round($('oCapSize').value * 100) + '%'; });
  document.querySelectorAll('#oAspects input').forEach(i => i.addEventListener('change', readOutputForm));
  // exports
  $('rKept').onclick = () => render([]); $('rSel').onclick = () => S.sel && render([S.sel]);
  $('eOpen').onclick = () => guard(async () => { const r = await api('/api/open-outputs', {}); if (!r.ok) toast('Open this folder in your file manager: ' + r.path); });
  // brand
  $('bAccent').addEventListener('input', () => { $('bAccentHex').value = $('bAccent').value; });
  $('bAccentHex').addEventListener('change', () => { if (/^#?[0-9a-f]{6}$/i.test($('bAccentHex').value)) $('bAccent').value = '#' + $('bAccentHex').value.replace('#', ''); });
  $('bLogoFile').addEventListener('change', () => { brandFile('logo', $('bLogoFile').files[0]); $('bLogoFile').value = ''; });
  $('bFontFile').addEventListener('change', () => { brandFile('font', $('bFontFile').files[0]); $('bFontFile').value = ''; });
  $('bLogoClear').onclick = () => guard(async () => { S.state.brand = await api('/api/brand/clear', {what: 'logo'}); openBrandRefresh(); });
  $('bFontClear').onclick = () => guard(async () => { S.state.brand = await api('/api/brand/clear', {what: 'font'}); openBrandRefresh(); });
  $('bSave').onclick = () => guard(async () => {
    S.state.brand = await api('/api/brand', {name: $('bName').value.trim() || 'My brand', accent: $('bAccentHex').value.replace('#', ''), logo_corner: $('bCorner').value});
    brandSummary(); $('dlgBrand').close(); toast('Brand kit saved. Tick “Apply” on the Output tab to use it.'); });
  // whisper
  $('wModel').addEventListener('change', whisperUI);
  $('wDownload').onclick = () => guard(async () => { await api('/api/transcribe/download', {model: $('wModel').value}); pollJobs.models = true; toast('Downloading the speech model…'); pollJobs(true); });
  $('wRun').onclick = () => guard(async () => { if (S.transcript && S.transcript.length && !confirm('Replace the current transcript with a new local transcription?')) return;
    await api(`/api/project/${S.doc.id}/transcribe`, {model: $('wModel').value, language: $('wLang').value}); toast('Transcribing on this computer…'); pollJobs(true); });
  wireTimeline(); wireOverlay(); wireTranscript();
  document.addEventListener('keydown', onKey);
  window.addEventListener('resize', () => { sizeCanvases(); drawTimeline(); drawOverlay(); });
  window.addEventListener('beforeunload', () => { if (S.saveTimer) saveNow(); });
  if ('ResizeObserver' in window) new ResizeObserver(() => { sizeCanvases(); drawTimeline(); drawOverlay(); }).observe($('viewer'));
  requestAnimationFrame(tick);
}
boot();
