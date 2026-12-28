// The export dialog: a video (with presets for each site), a GIF, the sound alone, or a still image.
import { recordExport } from './recent.js';
import { exportFinished } from './reviewui.js';
import {
  browserCaps, ENGINES, pickEngine, QUALITIES, runExport, Cancelled, EXPORT_PRESETS, STILL_PRESETS, frameLayout,
  shapeDiffers, exportStill, GIF_MAX_SECONDS, gifSize,
} from './export.js';
import { duckMap } from './audio.js';
import { formatTime } from './model.js';
import { needsServer } from './copies.js';

const $ = (s) => document.querySelector(s);
const AUDIO_FORMATS = { m4a: 'M4A (AAC), small', wav: 'WAV, lossless', mp3: 'MP3 (on the server)' };
const KIND_LINES = {
  video: 'MP4 with H.264 video and AAC sound. Plays everywhere.',
  gif: 'Animated GIF with no sound, looping. Best for a few seconds of motion.',
  audio: 'Every sound on the timeline mixed together, with fades, levels and the dip under speech.',
  still: 'The frame under the playhead, from the original files at full size.',
};

/** Remembered choices, so the next export starts where the last one ended. */
function loadPrefs() { try { return JSON.parse(localStorage.getItem('rcut.export') || '{}') || {}; } catch { return {}; } }
function savePrefs(p) { try { localStorage.setItem('rcut.export', JSON.stringify(p)); } catch { /* private mode */ } }

/** Draw the current preview into a small box the shape of the output, fitted or filled, so the choice is visible. */
export function drawShapePreview(canvas, source, settings, out, fit, background) {
  const box = 120;
  const s = Math.min(box / out.width, box / out.height);
  const w = Math.round(out.width * s); const h = Math.round(out.height * s);
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  const ox = (canvas.width - w) / 2; const oy = (canvas.height - h) / 2;
  ctx.save();
  ctx.beginPath(); ctx.rect(ox, oy, w, h); ctx.clip();
  ctx.fillStyle = background || '#000'; ctx.fillRect(ox, oy, w, h);
  const L = frameLayout(settings, out, fit);
  const k = w / L.width;
  if (source) ctx.drawImage(source, ox + L.dx * k, oy + L.dy * k, L.renderW * k, L.renderH * k);
  ctx.restore();
  ctx.strokeStyle = 'rgba(255,255,255,.55)'; ctx.lineWidth = 1;
  ctx.strokeRect(ox + 0.5, oy + 0.5, w - 1, h - 1);
}

export async function openExport(app) {
  if (!app.project.clips.length) { app.toast('Add some clips to the timeline first'); return; }
  const missing = [...new Set(app.project.clips.filter((c) => c.mediaId).map((c) => c.mediaId))].filter((id) => !app.available.has(id));
  if (missing.length) { app.toast('Some files on the timeline are missing. Import them again first.', 6000); return; }
  const dlg = $('#export-dialog');
  const settings = app.project.settings;
  const caps = await browserCaps(settings, app.serverInfo && (app.user || app.serverInfo.open) ? app.serverInfo : null);
  caps.server = Boolean(app.serverInfo && app.serverInfo.render && (app.user || app.serverInfo.open));
  const serverOnly = app.project.clips.some((c) => needsServer(app.project.media[c.mediaId]));
  if (serverOnly) { caps.browser = false; caps.webcodecs = false; caps.wasm = false; }
  const prefs = { kind: 'video', preset: 'project', fit: 'fit', stillPreset: 'youtube', audio: 'm4a', quality: 'high', gifWidth: 480, gifFps: 12, ...loadPrefs() };
  const st = { ...prefs, caps, serverOnly };
  app._exportState = st;

  const fill = (sel, entries, value) => {
    sel.replaceChildren(...entries.map(([v, label, disabled]) => { const o = new Option(label, v); o.disabled = Boolean(disabled); return o; }));
    if (value !== undefined && [...sel.options].some((o) => o.value === String(value) && !o.disabled)) sel.value = String(value);
  };
  fill($('#ex-preset'), Object.entries(EXPORT_PRESETS).map(([k, v]) => [k, v.label]), st.preset);
  fill($('#ex-still-preset'), Object.entries(STILL_PRESETS).map(([k, v]) => [k, v.label]), st.stillPreset);
  fill($('#ex-quality'), Object.entries(QUALITIES), st.quality);
  const h = settings.height;
  const heights = [h, 2160, 1440, 1080, 720, 480].filter((x, i, a) => x <= h && a.indexOf(x) === i);
  fill($('#ex-size'), heights.map((x) => [x, x === h ? `Full (${settings.width}×${h})` : `${x}p`]));
  fill($('#ex-gif-width'), [320, 480, 640].map((w) => [w, `${w} px wide`]), st.gifWidth);
  fill($('#ex-gif-fps'), [[10, 'Light (10 frames a second)'], [12, 'Balanced (12)'], [15, 'Smooth (15, bigger file)']], st.gifFps);
  fill($('#ex-audio-format'), Object.entries(AUDIO_FORMATS).map(([k, v]) => [k, v, k === 'mp3' && !caps.server]), st.audio);
  $('#ex-name').value = safeName(app.project.name);
  $('#ex-progress').hidden = true;
  $('#ex-result').hidden = true;
  $('#ex-start').disabled = false;

  const sync = () => syncDialog(app);
  $('#ex-kind').onclick = (e) => { const b = e.target.closest('[data-kind]'); if (b) { st.kind = b.dataset.kind; sync(); } };
  $('#ex-fit').onclick = (e) => { const b = e.target.closest('[data-fit]'); if (b) { st.fit = b.dataset.fit; sync(); } };
  for (const id of ['#ex-preset', '#ex-still-preset', '#ex-audio-format', '#ex-gif-width', '#ex-gif-fps', '#ex-engine']) $(id).onchange = sync;
  $('#ex-start').onclick = () => runFromDialog(app);
  $('#ex-cancel').onclick = () => { if (app.exportAbort) app.exportAbort.abort(); else dlg.close(); };
  sync();
  dlg.showModal();
}

/** Show the fields for the chosen kind and preset, the engines that can make it, and what will come out. */
function syncDialog(app) {
  const st = app._exportState;
  const { caps, serverOnly } = st;
  const settings = app.project.settings;
  st.preset = $('#ex-preset').value; st.stillPreset = $('#ex-still-preset').value; st.audio = $('#ex-audio-format').value;
  st.gifWidth = Number($('#ex-gif-width').value); st.gifFps = Number($('#ex-gif-fps').value);
  document.querySelectorAll('#ex-kind [data-kind]').forEach((b) => { const on = b.dataset.kind === st.kind; b.classList.toggle('on', on); b.setAttribute('aria-selected', String(on)); });
  document.querySelectorAll('#export-dialog [data-for]').forEach((el) => { el.hidden = !el.dataset.for.split(' ').includes(st.kind); });
  document.querySelectorAll('#ex-also input').forEach((i) => i.closest('label').classList.toggle('same', i.value === st.preset));
  $('#ex-size-wrap').hidden = st.kind !== 'video' || st.preset !== 'project';
  // which engines can make this kind
  const can = {
    video: { browser: caps.webcodecs, server: caps.server, wasm: caps.wasm && !serverOnly },
    gif: { browser: caps.webcodecs, server: caps.server },
    audio: { browser: !serverOnly && st.audio !== 'mp3' && (st.audio === 'wav' || caps.webcodecs), server: caps.server },
    still: {},
  }[st.kind];
  st.can = can;
  const keep = $('#ex-engine').value;
  const sel = $('#ex-engine');
  sel.replaceChildren(new Option('Automatic (best available)', 'auto'),
    ...Object.keys(can).map((k) => { const o = new Option(ENGINES[k] + (can[k] ? '' : ' (not available)'), k); o.disabled = !can[k]; return o; }));
  if ([...sel.options].some((o) => o.value === keep && !o.disabled)) sel.value = keep;
  // a different shape: fit or fill, with a preview of the current frame
  const out = shapeOut(st, settings);
  const differs = Boolean(out) && shapeDiffers(settings, out);
  $('#ex-shape').hidden = !differs;
  if (differs) {
    document.querySelectorAll('#ex-fit [data-fit]').forEach((b) => { const on = b.dataset.fit === st.fit; b.classList.toggle('on', on); b.setAttribute('aria-checked', String(on)); });
    drawShapePreview($('#ex-shape-preview'), app.player.canvas, settings, out, st.fit, settings.background);
  }
  const dur = app.duration();
  let note = '';
  if (st.kind === 'gif' && dur > GIF_MAX_SECONDS) note = `GIFs can be up to ${GIF_MAX_SECONDS} seconds and this video is ${Math.ceil(dur)}. Export an MP4, or make it shorter.`;
  else if (st.kind === 'gif') { const g = gifSize(settings, st.gifWidth); note = `${g.width}×${g.height}, about ${Math.max(1, Math.round((g.width * g.height * dur * st.gifFps) / 9e5))} MB.`; }
  else if (st.kind === 'still') note = `The frame at ${formatTime(app.state.time, settings.fps)}. Move the playhead to pick another moment.`;
  else if (serverOnly) note = 'Some clips use files this browser can\'t read, so your server makes it from the originals.';
  else if (st.kind === 'video') note = caps.webcodecs ? 'Exports run on your computer, so nothing is uploaded.' : caps.server ? 'This browser has no fast video encoder, so the server will render it.' : 'This browser has no fast video encoder. Compatibility mode works but is slow.';
  $('#ex-note').textContent = note;
  $('#ex-format').textContent = KIND_LINES[st.kind];
  $('#ex-start').textContent = { video: 'Export video', gif: 'Make GIF', audio: 'Export sound', still: 'Save picture' }[st.kind];
  $('#ex-start').disabled = (st.kind === 'gif' && dur > GIF_MAX_SECONDS) || (st.kind !== 'still' && !Object.values(can).some(Boolean));
  savePrefs({ kind: st.kind, preset: st.preset, fit: st.fit, stillPreset: st.stillPreset, audio: st.audio, quality: $('#ex-quality').value, gifWidth: st.gifWidth, gifFps: st.gifFps });
}

/** The output frame a video or still preset asks for, or null for the project's own shape. */
function shapeOut(st, settings) {
  if (st.kind === 'video' && st.preset !== 'project') { const pr = EXPORT_PRESETS[st.preset]; return { width: pr.width, height: pr.height }; }
  if (st.kind === 'still' && STILL_PRESETS[st.stillPreset]?.width) { const pr = STILL_PRESETS[st.stillPreset]; return { width: pr.width, height: pr.height }; }
  return null;
}

async function runFromDialog(app) {
  const st = app._exportState;
  const name = $('#ex-name').value || 'video';
  const bar = $('#ex-bar'); const stage = $('#ex-stage');
  app.player.pause();
  $('#ex-progress').hidden = false; $('#ex-result').hidden = true; $('#ex-start').disabled = true;
  app.exportAbort = new AbortController();
  const t0 = performance.now();
  const onProgress = ({ stage: s, progress, eta }) => {
    bar.value = Math.max(0, Math.min(1, progress || 0));
    stage.textContent = `${s}${eta ? ` · about ${Math.ceil(eta)} s left` : ''}`;
  };
  try {
    let blob; let ext; let engine = 'browser';
    if (st.kind === 'still') {
      onProgress({ stage: 'Drawing the frame', progress: 0.3 });
      blob = await exportStill(app.project, app.getFile, app.state.time, { preset: st.stillPreset, fit: st.fit, fallback: () => app.player.frameBlob() });
      ext = blob.type === 'image/jpeg' ? 'jpg' : 'png';
    } else {
      engine = pickEngine(st.can, $('#ex-engine').value, { duration: app.duration(), height: Number($('#ex-size').value) || 1080 });
      const job = structuredClone(app.project);
      const pr = EXPORT_PRESETS[st.preset];
      const opts = {
        kind: st.kind, ducks: duckMap(job, app.peaksOf), signal: app.exportAbort.signal, onProgress,
        quality: st.kind === 'video' ? (pr?.quality || $('#ex-quality').value) : 'high',
        maxHeight: st.kind === 'video' && st.preset === 'project' ? Number($('#ex-size').value) : null,
        frame: st.kind === 'video' && st.preset !== 'project' ? { width: pr.width, height: pr.height, fit: st.fit } : null,
        gif: { width: st.gifWidth, fps: st.gifFps },
        format: st.audio,
      };
      blob = await runExport(engine, job, app.getFile, app.api, opts);
      ext = st.kind === 'video' ? 'mp4' : st.kind === 'gif' ? 'gif' : st.audio;
      for (const [id, m] of Object.entries(job.media)) if (m.serverId && app.project.media[id]) app.project.media[id].serverId = m.serverId;
    }
    const secs = ((performance.now() - t0) / 1000).toFixed(1);
    const url = URL.createObjectURL(blob);
    const a = $('#ex-download');
    a.href = url; a.download = `${name}.${ext}`;
    a.textContent = `Download ${ext.toUpperCase()}`;
    $('#ex-video').hidden = st.kind !== 'video';
    $('#ex-img').hidden = !(st.kind === 'gif' || st.kind === 'still');
    $('#ex-audio').hidden = st.kind !== 'audio';
    const shown = { video: '#ex-video', gif: '#ex-img', still: '#ex-img', audio: '#ex-audio' }[st.kind];
    $(shown).src = url;
    const size = blob.size > 1048576 ? `${(blob.size / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(blob.size / 1024))} KB`;
    $('#ex-result-text').textContent = `Done in ${secs} s (${size}${st.kind === 'still' ? '' : `, ${ENGINES[engine].toLowerCase()}`}).`;
    $('#ex-result').hidden = false;
    $('#ex-progress').hidden = true;
    recordExport({ file: `${name}.${ext}`, project: app.project.name, projectId: app.project.id, kind: st.kind, size: blob.size });
    exportFinished(app, blob, `${name}.${ext}`);
    a.click();
    app.commit('Export');
    // more shapes of the same video, each cropped to fill its frame
    const extras = st.kind === 'video' ? alsoMake(st.preset) : [];
    const made = [];
    for (const [i, key] of extras.entries()) {
      const pr = EXPORT_PRESETS[key];
      $('#ex-progress').hidden = false;
      const sub = ({ stage: s2, progress, eta }) => onProgress({ stage: `${pr.label} (${i + 1} of ${extras.length}): ${s2}`, progress, eta });
      const extra = await runExport(engine, structuredClone(app.project), app.getFile, app.api, {
        kind: 'video', ducks: duckMap(app.project, app.peaksOf), signal: app.exportAbort.signal, onProgress: sub,
        quality: pr.quality || $('#ex-quality').value, maxHeight: null, frame: { width: pr.width, height: pr.height, fit: 'fill' },
        gif: {}, format: st.audio,
      });
      const file = `${name}-${SHAPE_SUFFIX[key] || key}.mp4`;
      const link = document.createElement('a');
      link.href = URL.createObjectURL(extra); link.download = file;
      document.body.appendChild(link); link.click(); link.remove();
      recordExport({ file, project: app.project.name, projectId: app.project.id, kind: 'video', size: extra.size });
      made.push(file);
    }
    if (made.length) {
      $('#ex-progress').hidden = true;
      $('#ex-result-text').textContent += ` Also saved: ${made.join(', ')}.`;
    }
  } catch (e) {
    if (e instanceof Cancelled || e.name === 'Cancelled') stage.textContent = 'Cancelled';
    else { stage.textContent = `Export failed: ${e.message}`; console.error(e); }
  } finally {
    app.exportAbort = null;
    $('#ex-start').disabled = false;
  }
}

const SHAPE_SUFFIX = { vertical: 'vertical', square: 'square', portrait: 'portrait', youtube: '16x9' };

/** The extra shapes ticked under "Also make", without the one being exported anyway. */
function alsoMake(main) {
  return [...document.querySelectorAll('#ex-also input:checked')].map((x) => x.value).filter((k) => k !== main && EXPORT_PRESETS[k]?.width);
}

function safeName(s) { return (s || 'video').replace(/[^\w\- ]+/g, '').trim().replace(/\s+/g, '-').slice(0, 80) || 'video'; }
