// Screens for titles and captions: the Text and Captions tabs on the left, and their settings on the right.

import { addCaptionsClip, addTextClip, findClip, formatTime, setClipProps, uid } from './model.js';
import {
  ANIMS_IN, ANIMS_OUT, CAPTION_PRESETS, FONTS, TITLE_PRESETS, makeStyle, parseCaptions, toSrt, toVtt, isRtl,
  markKeyWords,
} from './text.js';
import { autoCaptions } from './captions.js';

const $ = (s, r = document) => r.querySelector(s);
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export async function loadFonts() {
  if (!document.fonts?.load) return;
  const jobs = [];
  for (const f of FONTS) {
    for (const w of f.weights) {
      jobs.push(document.fonts.load(`${w} 40px "${f.family}"`, f.rtl ? 'اردو abc' : 'Abc'));
    }
  }
  await Promise.allSettled(jobs);
}

// ---- left panel: Text tab ------------------------------------------------------------------------
export function renderTextTab(app) {
  const grid = $('#text-presets');
  grid.replaceChildren(...Object.entries(TITLE_PRESETS).map(([key, pr]) => {
    const st = makeStyle(pr.style);
    const b = document.createElement('button');
    b.className = 'preset-card';
    b.draggable = true;
    b.title = `Add "${pr.label}" at the playhead (or drag it onto the timeline)`;
    const sample = pr.text.split('\n')[0];
    const box = st.boxOpacity > 0 ? `background:${hexA(st.boxColor, st.boxOpacity)};padding:2px 8px;border-radius:4px;` : '';
    const stroke = st.strokeWidth > 0 ? `-webkit-text-stroke:1px ${st.strokeColor};` : '';
    b.innerHTML = `<span class="preset-sample" dir="auto" style="font-family:'${st.font}';font-weight:${st.weight};color:${st.color};${box}${stroke}${st.caps ? 'text-transform:uppercase;' : ''}letter-spacing:${st.letterSpacing}em">${esc(sample)}</span><span class="preset-label">${esc(pr.label)}</span>`;
    b.addEventListener('click', () => addTitle(app, key));
    b.addEventListener('dragstart', (e) => { e.dataTransfer.setData('application/x-rcut-text', key); e.dataTransfer.effectAllowed = 'copy'; });
    return b;
  }));
}

export function addTitle(app, key, at = null, trackId = null) {
  const pr = TITLE_PRESETS[key] || TITLE_PRESETS.title;
  const { width: W, height: H } = app.project.settings;
  const c = addTextClip(app.project, {
    text: pr.text, style: pr.style, start: at ?? app.state.time, length: 4, trackId,
    x: Math.round((pr.x || 0) * W), y: Math.round((pr.y || 0) * H), animIn: key === 'headline' ? 'pop' : 'rise', animOut: 'fade',
  });
  app.state.selection = new Set([c.id]);
  app.commit('Add title');
  setTimeout(() => { const ta = $('#insp-text'); if (ta) { ta.focus(); ta.select(); } }, 30);
  return c;
}

// ---- left panel: Captions tab --------------------------------------------------------------------
export function renderCaptionsTab(app) {
  const can = Boolean(app.serverInfo && app.serverInfo.captions && (app.user || app.serverInfo.open));
  $('#cap-auto').disabled = !can;
  $('#cap-auto-note').textContent = !app.serverInfo ? 'Automatic captions need the Radixyn Cut server. You can still import a caption file or type captions.'
    : !app.serverInfo.captions ? 'Automatic captions are not set up on this server yet. Import a caption file or type captions.'
      : !(app.user || app.serverInfo.open) ? 'Sign in to make captions automatically.'
        : 'Your sound is uploaded to your server to be transcribed. It is not shared with anyone.';
  const chips = $('#cap-styles');
  if (!chips.childElementCount) {
    chips.replaceChildren(...Object.entries(CAPTION_PRESETS).map(([k, pr]) => {
      const b = document.createElement('button');
      b.className = `chip${k === app.state.capPreset ? ' on' : ''}`;
      b.dataset.preset = k;
      b.textContent = pr.label;
      b.addEventListener('click', () => {
        app.state.capPreset = k;
        chips.querySelectorAll('.chip').forEach((x) => x.classList.toggle('on', x === b));
        const sel = app.selectedClip();
        if (sel && sel.type === 'captions') { applyCaptionPreset(sel, k); app.commit('Caption style'); }
      });
      return b;
    }));
  }
}

function applyCaptionPreset(clip, key) {
  const pr = CAPTION_PRESETS[key];
  clip.style = { ...pr.style };
  clip.wordHighlight = Boolean(pr.words);
  if (pr.mode) clip.wordMode = pr.mode; else delete clip.wordMode;
}

export function bindCaptionsTab(app) {
  $('#cap-auto').addEventListener('click', async () => {
    const btn = $('#cap-auto');
    const bar = $('#cap-progress');
    const stage = $('#cap-stage');
    btn.disabled = true;
    bar.hidden = false;
    try {
      const clip = await autoCaptions(app.project, app.api, app.getFile, {
        language: $('#cap-lang').value, mode: $('#cap-mode').value, preset: app.state.capPreset,
        onProgress: ({ stage: s, progress }) => { stage.textContent = s; bar.querySelector('progress').value = progress; },
      });
      app.state.selection = new Set([clip.id]);
      app.commit('Auto captions');
      app.toast(`Added ${clip.cues.length} captions. Click any line on the right to fix a word.`, 6000);
    } catch (e) {
      app.toast(e.message, 8000);
    } finally {
      btn.disabled = false;
      bar.hidden = true;
      stage.textContent = '';
    }
  });
  $('#cap-import').addEventListener('click', () => $('#cap-file').click());
  $('#cap-file').addEventListener('change', async (e) => {
    const f = e.target.files[0];
    e.target.value = '';
    if (!f) return;
    const cues = parseCaptions(await f.text());
    if (!cues.length) { app.toast('No captions found in that file. Use an SRT or WebVTT file.', 6000); return; }
    const pr = CAPTION_PRESETS[cues.some((c) => isRtl(c.text)) ? 'urdu' : app.state.capPreset];
    const clip = addCaptionsClip(app.project, { cues, style: pr.style, wordHighlight: false });
    app.state.selection = new Set([clip.id]);
    app.commit('Import captions');
    app.toast(`Imported ${cues.length} captions from ${f.name}`);
  });
  $('#cap-empty').addEventListener('click', () => {
    const t = app.state.time;
    const pr = CAPTION_PRESETS[app.state.capPreset];
    const clip = addCaptionsClip(app.project, { cues: [{ id: uid('q'), start: t, end: t + 2, text: 'Type your caption' }],
      style: pr.style, wordHighlight: false, start: t, end: Math.max(t + 10, app.duration()) });
    app.state.selection = new Set([clip.id]);
    app.commit('Add captions');
  });
}

// ---- inspector: titles ---------------------------------------------------------------------------
const fontOptions = (cur) => FONTS.map((f) => `<option value="${f.family}"${f.family === cur ? ' selected' : ''}>${f.label}</option>`).join('');
const opts = (map, cur) => Object.entries(map).map(([k, v]) => `<option value="${k}"${k === cur ? ' selected' : ''}>${v}</option>`).join('');

function styleFields(st, { captions = false } = {}) {
  return `
    <div class="row2">
      <label class="field-col"><span>Font</span><select data-s="font">${fontOptions(st.font)}</select></label>
      <label class="field-col"><span>Size</span><span class="num"><input type="number" data-s="size" min="8" max="400" value="${Math.round(st.size)}"><em>px</em></span></label>
    </div>
    <div class="row-tools">
      <div class="seg mini" role="group" aria-label="Alignment">
        ${['left', 'center', 'right'].map((a) => `<button data-align="${a}" class="${st.align === a ? 'on' : ''}" title="Align ${a}" aria-label="Align ${a}"><svg viewBox="0 0 24 24">${a === 'left' ? '<path d="M4 6h16M4 12h10M4 18h13"/>' : a === 'center' ? '<path d="M4 6h16M7 12h10M5 18h14"/>' : '<path d="M4 6h16M10 12h10M7 18h13"/>'}</svg></button>`).join('')}
      </div>
      <button class="toggle${st.weight >= 600 ? ' on' : ''}" data-t="bold" title="Bold"><b>B</b></button>
      <button class="toggle${st.caps ? ' on' : ''}" data-t="caps" title="Capital letters">Aa</button>
      <label class="swatch" title="Text colour"><input type="color" data-s="color" value="${st.color}"></label>
      ${captions ? `<label class="swatch hl" title="Colour of the word being spoken"><input type="color" data-s="highlight" value="${st.highlight}"></label>` : ''}
    </div>
    <div class="sub">Outline</div>
    <div class="row-mix"><input type="range" data-s="strokeWidth" min="0" max="0.3" step="0.01" value="${st.strokeWidth}" aria-label="Outline thickness"><label class="swatch" title="Outline colour"><input type="color" data-s="strokeColor" value="${st.strokeColor}"></label></div>
    <div class="sub">Background</div>
    <div class="row-mix"><input type="range" data-s="boxOpacity" min="0" max="1" step="0.05" value="${st.boxOpacity}" aria-label="Background strength"><label class="swatch" title="Background colour"><input type="color" data-s="boxColor" value="${st.boxColor}"></label></div>
    <div class="sub">Shadow</div>
    <div class="row-mix"><input type="range" data-s="shadow" min="0" max="1" step="0.05" value="${st.shadow}" aria-label="Shadow strength"><span></span></div>`;
}

function bindStyle(app, clip, box) {
  const st = () => makeStyle(clip.style);
  const set = (patch, commit = false) => {
    setClipProps(app.project, clip.id, { style: patch });
    app.player.requestDraw();
    if (commit) app.commit('Text style');
  };
  box.querySelectorAll('[data-s]').forEach((el) => {
    const k = el.dataset.s;
    const val = () => (el.type === 'range' || el.type === 'number' ? Number(el.value) : el.value);
    el.addEventListener('input', () => set({ [k]: val() }));
    el.addEventListener('change', () => set({ [k]: val() }, true));
  });
  box.querySelectorAll('[data-align]').forEach((b) => b.addEventListener('click', () => set({ align: b.dataset.align }, true)));
  box.querySelector('[data-t="bold"]').addEventListener('click', () => set({ weight: st().weight >= 600 ? 400 : 700 }, true));
  box.querySelector('[data-t="caps"]').addEventListener('click', () => set({ caps: !st().caps }, true));
}

export function textInspector(app, clip, box, pictureFields) {
  const st = makeStyle(clip.style);
  box.innerHTML = `
    <div class="insp-name"><span class="dot" style="background:var(--text-clip)"></span><span>Title</span></div>
    <section class="insp-card">
      <h4>Text</h4>
      <textarea id="insp-text" rows="3" dir="auto" spellcheck="true" aria-label="Title text">${esc(clip.text)}</textarea>
      ${styleFields(st)}
    </section>
    <section class="insp-card">
      <h4>Animation</h4>
      <div class="row2">
        <label class="field-col"><span>In</span><select data-a="animIn">${opts(ANIMS_IN, clip.animIn || 'none')}</select></label>
        <label class="field-col"><span>Out</span><select data-a="animOut">${opts(ANIMS_OUT, clip.animOut || 'none')}</select></label>
      </div>
    </section>
    ${pictureFields}
    <div class="insp-row"><button class="btn small" data-act="split">Split</button><button class="btn small" data-act="dup">Duplicate</button><button class="btn small danger" data-act="del">Delete</button></div>`;
  const ta = box.querySelector('#insp-text');
  ta.addEventListener('input', () => { setClipProps(app.project, clip.id, { text: ta.value }); app.player.requestDraw(); app.timeline.render(); });
  ta.addEventListener('change', () => app.commit('Edit title'));
  ta.addEventListener('keydown', (e) => e.stopPropagation());
  box.querySelectorAll('[data-a]').forEach((s) => s.addEventListener('change', () => {
    setClipProps(app.project, clip.id, { [s.dataset.a]: s.value });
    app.commit('Title animation');
  }));
  bindStyle(app, clip, box);
}

// ---- inspector: captions -------------------------------------------------------------------------
export function captionsInspector(app, clip, box) {
  const st = makeStyle(clip.style);
  const fps = app.project.settings.fps;
  const H = app.project.settings.height;
  box.innerHTML = `
    <div class="insp-name"><span class="dot" style="background:var(--cap-clip)"></span><span>Captions</span><span class="count">${clip.cues.length} lines</span></div>
    <section class="insp-card">
      <h4>Look</h4>
      <div class="chips">${Object.entries(CAPTION_PRESETS).map(([k, pr]) => `<button class="chip" data-preset="${k}">${pr.label}</button>`).join('')}</div>
      ${styleFields(st, { captions: true })}
      <label class="field-col"><span>Show</span><select data-wmode aria-label="How much of each line shows">
        <option value=""${!clip.wordMode ? ' selected' : ''}>The whole line</option>
        <option value="single"${clip.wordMode === 'single' ? ' selected' : ''}>One word at a time</option>
        <option value="karaoke"${clip.wordMode === 'karaoke' ? ' selected' : ''}>The line, colouring words as they're said</option></select></label>
      <label class="check"><input type="checkbox" data-w ${clip.wordHighlight ? 'checked' : ''}> Highlight each word as it is spoken</label>
      <div class="sub">Key words, coloured in every line</div>
      <div class="kw-row"><input type="text" data-kw dir="auto" placeholder="Names, numbers, the point of each line" value="${esc((clip.keyWords || []).join(', '))}" aria-label="Key words, separated by commas">
        <input type="color" data-kwc value="${esc(st.keyColor || st.highlight)}" aria-label="Key word colour" title="Key word colour"></div>
      <div class="sub">Translate with AI</div>
      <div class="kw-row tr-row"><select data-trl aria-label="Translate into">${[['en', 'English'], ['ur', 'Urdu'], ['hi', 'Hindi'], ['ar', 'Arabic']].map(([k, l]) => `<option value="${k}">${l}</option>`).join('')}</select>
        <button class="btn small" data-tr="replace" title="Change these captions into that language">Translate</button><button class="btn small" data-tr="second" title="Keep these and add the translation as a line above">Add as 2nd line</button></div>
      <div class="sub">Height on screen</div>
      <input type="range" data-pos min="${-Math.round(H / 2)}" max="${Math.round(H / 2)}" value="${Math.round(clip.y)}" aria-label="Height on screen">
    </section>
    <section class="insp-card cues-card">
      <h4>Lines <span class="h4-tools"><button data-x="srt" title="Download as an SRT file">SRT</button><button data-x="vtt" title="Download as a WebVTT file">VTT</button></span></h4>
      <div class="cues" id="cue-list"></div>
      <button class="btn small" data-add><svg viewBox="0 0 24 24"><path d="M12 5v14M5 12h14"/></svg>Add a line at the playhead</button>
    </section>
    <div class="insp-row"><button class="btn small" data-act="split">Split</button><button class="btn small" data-act="dup">Duplicate</button><button class="btn small danger" data-act="del">Delete</button></div>`;
  bindStyle(app, clip, box);
  box.querySelectorAll('[data-preset]').forEach((b) => b.addEventListener('click', () => {
    applyCaptionPreset(clip, b.dataset.preset);
    app.commit('Caption style');
  }));
  box.querySelector('[data-w]').addEventListener('change', (e) => { setClipProps(app.project, clip.id, { wordHighlight: e.target.checked }); app.commit('Word highlight'); });
  box.querySelector('[data-wmode]')?.addEventListener('change', (e) => { setClipProps(app.project, clip.id, { wordMode: e.target.value }); app.commit('Caption words'); });
  box.querySelectorAll('[data-tr]').forEach((b) => b.addEventListener('click', async () => {
    const i = app.serverInfo;
    if (!i || !i.ai || !(app.user || i.open)) { app.toast('Translating needs your server with a DeepSeek key.', 6000); return; }
    const busy = app.toast('Translating the captions…', 0);
    busy.classList?.add('busy');
    box.querySelectorAll('[data-tr]').forEach((x) => { x.disabled = true; });
    try {
      const { translateCaptions } = await import('./aiedit.js');
      const n = await translateCaptions(app, box.querySelector('[data-trl]').value, b.dataset.tr);
      app.commit('Translate captions');
      app.toast(`Translated ${n} lines. Click any line to fix a word.`, 5000);
    } catch (e) { app.toast(e.message, 7000); } finally { busy.remove?.(); box.querySelectorAll('[data-tr]').forEach((x) => { x.disabled = false; }); }
  }));
  const kw = box.querySelector('[data-kw]');
  kw.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Enter') kw.blur(); });
  kw.addEventListener('change', () => {
    const n = markKeyWords(clip, kw.value.split(',').map((x) => x.trim()).filter(Boolean));
    app.commit('Key words');
    if (kw.value.trim() && !n) app.toast('None of those words are in the captions yet.');
  });
  box.querySelector('[data-kwc]').addEventListener('change', (e) => { clip.style = { ...clip.style, keyColor: e.target.value }; app.commit('Key word colour'); });
  const pos = box.querySelector('[data-pos]');
  pos.addEventListener('input', () => { setClipProps(app.project, clip.id, { y: Number(pos.value) }); app.player.requestDraw(); });
  pos.addEventListener('change', () => app.commit('Caption position'));
  const list = box.querySelector('#cue-list');
  const shift = clip.start - clip.in;   // cue time -> timeline time
  const rows = clip.cues.map((q) => {
    const row = document.createElement('div');
    row.className = 'cue';
    row.dataset.cue = q.id;
    row.innerHTML = `<button class="cue-time" title="Go to this line">${formatTime(q.start + shift, fps, false)}</button>
      <input class="cue-text" dir="auto" value="${esc(q.text)}" aria-label="Caption text">
      <button class="cue-del" title="Delete this line" aria-label="Delete line"><svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18"/></svg></button>`;
    row.querySelector('.cue-time').addEventListener('click', () => app.seek(q.start + shift + 0.01));
    const inp = row.querySelector('.cue-text');
    inp.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Enter') inp.blur(); });
    inp.addEventListener('input', () => { q.text = inp.value; delete q.words; if (clip.keyWords) markKeyWords(clip, clip.keyWords); app.player.requestDraw(); });
    inp.addEventListener('change', () => app.commit('Edit caption'));
    row.querySelector('.cue-del').addEventListener('click', () => {
      clip.cues = clip.cues.filter((x) => x.id !== q.id);
      app.commit('Delete caption line');
    });
    return row;
  });
  list.replaceChildren(...rows);
  if (!rows.length) list.innerHTML = '<p class="tiny">No lines yet.</p>';
  box.querySelector('[data-add]').addEventListener('click', () => {
    const t = app.state.time - shift;
    const next = clip.cues.find((q) => q.start > t);
    const end = Math.min(t + 2, next ? next.start - 0.05 : t + 2);
    if (clip.cues.some((q) => t >= q.start && t < q.end) || end - t < 0.3) { app.toast('Move the playhead to a gap between lines first'); return; }
    clip.cues.push({ id: uid('q'), start: t, end, text: 'New line' });
    clip.cues.sort((a, b) => a.start - b.start);
    if (t + shift < clip.start) { clip.in -= clip.start - (t + shift); clip.start = t + shift; }
    if (end > clip.out) clip.out = end;
    app.commit('Add caption line');
  });
  box.querySelectorAll('[data-x]').forEach((b) => b.addEventListener('click', () => {
    const cues = clip.cues.filter((q) => q.end > clip.in && q.start < clip.out)
      .map((q) => ({ ...q, start: Math.max(q.start, clip.in) + shift, end: Math.min(q.end, clip.out) + shift }));
    const body = b.dataset.x === 'srt' ? toSrt(cues) : toVtt(cues);
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([body], { type: 'text/plain;charset=utf-8' }));
    a.download = `${(app.project.name || 'captions').replace(/[^\w\- ]+/g, '').trim() || 'captions'}.${b.dataset.x}`;
    a.click();
  }));
}

/** Highlight the caption line under the playhead in the open list. */
export function markCurrentCue(app) {
  const c = app.selectedClip();
  if (!c || c.type !== 'captions') return;
  const st = c.in + (app.state.time - c.start);
  document.querySelectorAll('#cue-list .cue').forEach((row) => {
    const q = c.cues.find((x) => x.id === row.dataset.cue);
    row.classList.toggle('now', Boolean(q) && st >= q.start && st < q.end);
  });
}

function hexA(hex, a) {
  const n = parseInt(String(hex).replace('#', ''), 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
}

export { findClip };
