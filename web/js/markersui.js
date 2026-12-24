// Markers: notes pinned to moments on the timeline. M adds one at the playhead; they show as flags on the ruler
// and as a list in the Project panel, and can be copied as YouTube chapters.
import { MARKER_COLORS, addMarker, formatTime, markerNear, removeMarker, setMarker } from './model.js';

const $ = (s) => document.querySelector(s);

/** "1:05" or "1:02:05", the way YouTube writes chapter times. */
export function chapterTime(t) {
  const s = Math.floor(t + 1e-6);
  const h = Math.floor(s / 3600); const m = Math.floor((s % 3600) / 60); const sec = s % 60;
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}` : `${m}:${String(sec).padStart(2, '0')}`;
}

/**
 * Markers as a YouTube chapter list. YouTube wants the first chapter at 0:00, at least three chapters and each at
 * least 10 seconds long; `problems` says which of those the list misses.
 */
export function youtubeChapters(p, duration) {
  const ms = (p.markers || []).filter((m) => m.t < duration - 0.5);
  const list = ms.map((m, i) => ({ t: Math.floor(m.t), title: m.note.trim() || `Chapter ${i + 1}` }));
  if (!list.length || list[0].t > 0) list.unshift({ t: 0, title: 'Intro' });
  const problems = [];
  if (list.length < 3) problems.push('YouTube needs at least three chapters');
  for (let i = 0; i < list.length; i++) {
    const end = i + 1 < list.length ? list[i + 1].t : duration;
    if (end - list[i].t < 10) { problems.push('each chapter has to be at least 10 seconds long'); break; }
  }
  return { text: list.map((c) => `${chapterTime(c.t)} ${c.title}`).join('\n'), problems };
}

export function installMarkers(app) {
  app.addMarkerHere = () => {
    const m = addMarker(app.project, app.state.time);
    app.state.marker = m.id;
    app.commit('Add marker');
    app.toast(`Marker added at ${formatTime(m.t, app.project.settings.fps)}. Give it a note in the Project panel.`);
    return m;
  };
  app.jumpMarker = (dir) => {
    const m = markerNear(app.project, app.state.time, dir);
    if (!m) { app.toast(dir > 0 ? 'No more markers after the playhead' : 'No markers before the playhead'); return; }
    app.state.marker = m.id;
    app.seek(m.t);
    app.timeline.render();
  };
  app.selectMarker = (id) => {
    app.state.marker = id;
    if (app.state.selection.size) app.select([]);
    renderMarkers(app);
    $(`#markers-list [data-mk="${id}"] input`)?.focus?.();
  };
  $('#btn-add-marker')?.addEventListener('click', () => app.addMarkerHere());
  $('#btn-chapters')?.addEventListener('click', async () => {
    const { text, problems } = youtubeChapters(app.project, app.duration());
    try { await navigator.clipboard.writeText(text); } catch { /* shown below anyway */ }
    app.toast(problems.length ? `Copied. Before posting: ${problems.join(', and ')}.` : 'Chapters copied. Paste them into the video description.', 6000);
  });
}

export function renderMarkers(app) {
  const box = $('#markers-list');
  if (!box) return;
  const p = app.project;
  const fps = p.settings.fps;
  const ms = p.markers || [];
  $('#btn-chapters').hidden = !ms.length;
  if (!ms.length) {
    box.innerHTML = '<p class="card-hint">Press M while playing to pin a note to that moment, like a beat, a mistake to fix or a chapter.</p>';
    return;
  }
  box.replaceChildren(...ms.map((m) => {
    const row = document.createElement('div');
    row.className = `mk-row${m.id === app.state.marker ? ' on' : ''}`;
    row.dataset.mk = m.id;
    row.innerHTML = `<button class="mk-dot" style="--mk:${m.color}" title="Change colour" aria-label="Change marker colour"></button>
      <button class="mk-time" title="Go to this marker">${formatTime(m.t, fps)}</button>
      <input class="mk-note" maxlength="200" placeholder="Add a note" aria-label="Marker note">
      <button class="icon-btn small mk-del" title="Delete marker" aria-label="Delete marker"><svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18"/></svg></button>`;
    const note = row.querySelector('.mk-note');
    note.value = m.note;
    note.addEventListener('input', () => { setMarker(p, m.id, { note: note.value }); app.timeline.render(); });
    note.addEventListener('change', () => app.commit('Marker note'));
    note.addEventListener('keydown', (e) => { if (e.key === 'Enter') note.blur(); });
    row.querySelector('.mk-time').addEventListener('click', () => { app.state.marker = m.id; app.seek(m.t); app.timeline.render(); renderMarkers(app); });
    row.querySelector('.mk-dot').addEventListener('click', () => {
      setMarker(p, m.id, { color: MARKER_COLORS[(MARKER_COLORS.indexOf(m.color) + 1) % MARKER_COLORS.length] });
      app.commit('Marker colour');
    });
    row.querySelector('.mk-del').addEventListener('click', () => { removeMarker(p, m.id); app.commit('Delete marker'); });
    return row;
  }));
}
