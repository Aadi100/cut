// Radixyn Cut: the editor screen. Wires the model, timeline, preview player, media store and exporters.

import {
  addClip, addMedia, addTrack, clipEnd, createProject, deleteClips, findClip, formatTime, normalize, PRESETS,
  FPS_CHOICES, projectDuration, removeMedia, rippleDelete, setClipProps, splitAll, splitClip, trackEnd,
  trackKindFor, validate, toFrame, findTrack, uid, isFree, nextFreeStart, clipLength, sourceTime, timeOfSource,
} from './model.js';
import { fillScale } from './compose.js';
import { bindScript, markScriptNow, renderScript } from './script.js';
import { bindStock } from './stock.js';
import { bindReviews } from './reviewui.js';
import { bindPalette } from './palette.js';
import { bindHistory } from './historyui.js';
import { makeSample } from './sample.js';
import { ANIM_PROPS, EASES, MOTIONS, applyMotion, clearKeys, hasKeys, isAnimated, keyAt, keyTimes, setEaseAt, setKey, toggleKey, valueAt } from './keys.js';
import { Timeline } from './timeline.js';
import { Player } from './player.js';
import { MediaStore, probe, kindOf } from './media.js';
import { Api } from './server.js';
import { PREVIEW_SIZES, makeCopy, needsServer, previewUrl, serverCopies } from './copies.js';
import { isHeavy } from './media.js';
import { smartCardHtml, bindSmartCard } from './smartui.js';
import { startBrand, renderBrandTab, renderTemplates } from './brandui.js';
import { soundCardHtml, bindSoundCard, Meter, VoiceRecorder } from './audioui.js';
import { duckMap } from './audio.js';
import { computePeaks } from './media.js';
import { renderEffectsTab, renderLooks, transitionCardHtml, effectsCardHtml, bindFxCards } from './fxui.js';
import { loadFonts, renderTextTab, renderCaptionsTab, bindCaptionsTab, textInspector, captionsInspector, markCurrentCue, addTitle } from './textui.js';
import { bindSpeedCard, speedCardHtml } from './speedui.js';
import { bindShapeCards, shapeCardHtml } from './shapeui.js';
import { installMarkers, renderMarkers } from './markersui.js';
import { openExport } from './exportui.js';
import { Cloud, openProjects } from './cloud.js';
import { AskBar, ASK_HTML } from './aiui.js';
import { bindCleanCard, bindLoudness, cleanCardHtml, fillLoudness } from './cleanui.js';

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const LS_PROJECT = 'rcut.project';
const TEMPLATES = {
  youtube: { name: 'YouTube video', width: 1920, height: 1080 },
  shorts: { name: 'Short', width: 1080, height: 1920 },
  square: { name: 'Square post', width: 1080, height: 1080 },
};
/** A new empty project with a known id (the dashboard makes the id), optionally in a template's frame size. */
function freshProject(id, template) {
  const t = TEMPLATES[template];
  const p = createProject(t ? { name: t.name, width: t.width, height: t.height } : {});
  p.id = id;
  return p;
}
const ICONS = {
  video: '<svg viewBox="0 0 24 24"><rect x="3" y="6" width="13" height="12" rx="2"/><path d="M16 10l5-3v10l-5-3"/></svg>',
  image: '<svg viewBox="0 0 24 24"><rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="9" cy="10" r="2"/><path d="M21 16l-5-5-9 9"/></svg>',
  audio: '<svg viewBox="0 0 24 24"><path d="M9 18V5l11-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="17" cy="16" r="3"/></svg>',
  close: '<svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18"/></svg>',
  info: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="M12 11v5M12 8h.01"/></svg>',
};
const KIND_COLOR = { video: 'var(--video)', image: 'var(--image)', audio: 'var(--audio)', text: 'var(--text-clip)', captions: 'var(--cap-clip)' };
const MAX_HISTORY = 150;

class App {
  constructor() {
    this.store = new MediaStore();
    this.api = new Api('');
    this.state = { time: 0, selection: new Set(), tool: 'select', snap: true, pps: 60, filter: 'all', capPreset: 'clean', tab: 'media' };
    this.undoStack = [];
    this.redoStack = [];
    this.undoLabels = [];   // what each undo step undoes, kept beside undoStack
    this.redoLabels = [];
    this.available = new Set();     // media ids whose file is present in this browser
    this.peaks = new Map();         // media id -> waveform data
    this.copyJobs = new Map();      // media id -> { progress } while an editing copy is being made
    this.probeCopy = probe;
    this.probeFile = probe;
    this.ducks = new Map();         // clip id -> dip under speech (gain points)
    this._peakQueue = [];
    this.serverInfo = null;
    this.user = null;
    this.cloud = new Cloud(this);
  }

  async start() {
    await this.store.init();
    await loadFonts();
    await startBrand(this);
    // /app/editor?project=<id> opens that project (from the server when it's there, else a fresh one with that id)
    const params = new URLSearchParams(window.location.search);
    const local = this._loadLocal();
    const want = (params.get('project') || '').slice(0, 80);
    this.wantProject = want && (!local || local.id !== want) ? want : null;
    this.project = this.wantProject ? freshProject(want, params.get('template')) : (local || createProject());
    this.saved = JSON.stringify(this.project);
    for (const id of Object.keys(this.project.media)) if (await this.store.get(id)) this.available.add(id);

    this.state.useCopies = localStorage.getItem('rcut.copies') !== '0';
    this.state.previewSize = PREVIEW_SIZES[localStorage.getItem('rcut.preview')] ? localStorage.getItem('rcut.preview') : 'good';
    this.player = new Player($('#preview'), this.store, () => this.project, {
      maxPreviewWidth: PREVIEW_SIZES[this.state.previewSize].width,
      onTime: (t) => { this.state.time = t; this._time(); this.timeline.updatePlayhead(); if (this.player.playing) this.timeline.follow(); markCurrentCue(this); markScriptNow(this); this._syncAnimFields(); },
      onState: (playing) => { $('#btn-play').classList.toggle('playing', playing); $('#btn-play').title = playing ? 'Pause (Space)' : 'Play (Space)'; },
    });
    this.player.urlFor = (m) => previewUrl(this, m);
    this.timeline = new Timeline($('#timeline'), this);
    this._bindUi();
    this._fillSettings();
    this.changed();
    this.player.resize();
    await this.player.sync();
    this.timeline.zoomToFit();
    this.ensurePeaks();

    this.serverInfo = await this.api.info();
    if (this.serverInfo) {
      const me = await this.api.me();
      this.user = me && me.user ? me.user : null;
    }
    this._renderAccount();
    renderCaptionsTab(this);
    if (this.wantProject) await this._openWanted(local);
    if (this.cloud.on) { await this.cloud.checkNewer(); this.cloud.schedule(); }
    if (params.get('ask')) this.askBar.focus(params.get('say') ? params.get('say').slice(0, 300) : undefined);
    const missing = Object.keys(this.project.media).filter((id) => !this.available.has(id));
    if (missing.length) this.toast(`${missing.length} file(s) need importing again. Import the same files and they reconnect.`);
  }

  /** Open the project named in the address: keep what was open here safe on the server, then load the wanted one. */
  async _openWanted(local) {
    if (!this.cloud.on) return;
    if (local && local.clips.length) {
      try { const r = await this.api.saveProject(local, { rev: this.cloud.rev(local.id) }); this.cloud.setRev(local.id, r.rev); } catch { /* the server keeps its last save */ }
    }
    try { await this.cloud.open(this.wantProject); }
    catch (e) { if (e.status !== 404) this.toast(`Couldn't open that project: ${e.message}`, 6000); }
  }

  // ---- project state ------------------------------------------------------------------------
  duration() { return projectDuration(this.project); }
  hasFile(id) { return this.available.has(id); }
  poster(id) { return this.project.media[id]?.poster || null; }
  peaksOf = (id) => this.peaks.get(id) || null;
  peaksPending() { return this._peakQueue.length > 0 || Boolean(this._peakBusy); }

  /** Work out the waveform of every file with sound that doesn't have one yet (one file at a time). */
  ensurePeaks() {
    for (const m of Object.values(this.project.media)) {
      const sound = m.kind === 'audio' || (m.kind === 'video' && m.hasAudio);
      if (m.needsCopy) continue;
      if (sound && this.available.has(m.id) && !this.peaks.has(m.id) && !this._peakQueue.includes(m.id) && this._peakBusy !== m.id) this._peakQueue.push(m.id);
    }
    if (!this._peakBusy) this._nextPeaks();
  }

  async _nextPeaks() {
    const id = this._peakQueue.shift();
    if (!id) { this._peakBusy = null; return; }
    this._peakBusy = id;
    try {
      let pk = await this.store.getPeaks(id);
      if (!pk) {
        const m = this.project.media[id];
        const file = needsServer(m) ? null : await this.store.get(id);
        pk = file ? await computePeaks(file) : null;
        if (!pk && m?.copy) { const copy = await this.store.getCopy(id); pk = copy ? await computePeaks(copy) : null; }
        if (pk) await this.store.putPeaks(id, pk);
      }
      this.peaks.set(id, pk || { rate: 100, duration: 0, peak: new Uint8Array(0), rms: new Uint8Array(0) });
    } catch { /* leave the soft placeholder */ }
    this.refreshSound();
    if (this.selectedClip()?.mediaId === id || this._peakQueue.length === 0) this._renderInspector();
    this._nextPeaks();
  }

  /** Recompute the dips under speech and redraw what shows sound levels. */
  refreshSound() {
    this.ducks = duckMap(this.project, this.peaksOf);
    if (this.player) this.player.duck = this.ducks;
    this.timeline?.render();
    this.player?._apply(this.player.playing);
  }
  getFile = (id) => this.store.get(id);

  /** Something changed but isn't an undo step yet (dragging). light = skip the heavy refresh. */
  changed({ light = false } = {}) {
    this.ducks = duckMap(this.project, this.peaksOf);
    if (this.player) this.player.duck = this.ducks;
    this.timeline.render();
    if (!light) { this._renderBin(); this._renderInspector(); this.player.sync(); this._syncCopiesToggle(); }
    else this._renderInspector();
    if (this.state.tab === 'effects') renderLooks(this);
    if (this.state.tab === 'script' && !light) renderScript(this);
    this.player.selectedId = this.state.selection.size === 1 ? [...this.state.selection][0] : null;
    this.player.applyEq?.();
    this.player.requestDraw();
    this._time();
    const empty = !this.project.clips.length;
    $('#preview-empty').hidden = !empty;
    $('#tl-empty').classList.toggle('show', empty);
    const s = this.project.settings;
    $('#preview-meta').textContent = `${s.width} × ${s.height} · ${s.fps} fps`;
    $('#btn-undo').disabled = !this.undoStack.length;
    $('#btn-redo').disabled = !this.redoStack.length;
  }

  /** Record an undo step and save. */
  commit(label = 'Edit') {
    const now = JSON.stringify(this.project);
    if (now !== this.saved) {
      this.pushUndo(label);
      this.redoStack = []; this.redoLabels = [];
      this.saved = now;
      this._saveLocalSoon();
    }
    for (const id of [...this.state.selection]) if (!findClip(this.project, id)) this.state.selection.delete(id);
    this.lastLabel = label;
    this.changed();
  }

  /** Keep the current state as an undo step called `label` (what undoing it takes back). */
  pushUndo(label = 'Edit') {
    this.undoStack.push(this.saved);
    this.undoLabels.push(label);
    while (this.undoLabels.length > this.undoStack.length) this.undoLabels.shift();
    while (this.undoLabels.length < this.undoStack.length) this.undoLabels.unshift('Edit');
    if (this.undoStack.length > MAX_HISTORY) { this.undoStack.shift(); this.undoLabels.shift(); }
  }

  undo() {
    if (!this.undoStack.length) return;
    this.redoStack.push(this.saved);
    this.redoLabels.push(this.undoLabels.length >= this.undoStack.length ? this.undoLabels.pop() : 'Edit');
    this.saved = this.undoStack.pop();
    this.project = JSON.parse(this.saved);
    this._afterHistory();
  }

  redo() {
    if (!this.redoStack.length) return;
    this.undoStack.push(this.saved);
    this.undoLabels.push(this.redoLabels.pop() || 'Edit');
    this.saved = this.redoStack.pop();
    this.project = JSON.parse(this.saved);
    this._afterHistory();
  }

  _afterHistory() {
    for (const id of [...this.state.selection]) if (!findClip(this.project, id)) this.state.selection.delete(id);
    this._fillSettings();
    this.player.resize();
    this._saveLocalSoon();
    this.changed();
  }

  _loadLocal() {
    try {
      const raw = localStorage.getItem(LS_PROJECT);
      if (!raw) return null;
      const p = normalize(JSON.parse(raw));
      return validate(p).length ? null : p;
    } catch { return null; }
  }

  _saveLocalSoon() {
    clearTimeout(this._saveT);
    this._saveT = setTimeout(() => {
      try { localStorage.setItem(LS_PROJECT, this.saved); if (!this.cloud?.on) $('#save-state').textContent = 'Saved in this browser'; }
      catch { $('#save-state').textContent = 'Not saved: browser storage is full'; }
    }, 400);
    $('#save-state').textContent = 'Saving…';
    this.cloud?.schedule();
  }

  // ---- selection and playhead ---------------------------------------------------------------
  select(ids) { this.state.selection = new Set(ids); this.changed({ light: true }); }
  toggleSelect(id) {
    if (this.state.selection.has(id)) this.state.selection.delete(id); else this.state.selection.add(id);
    this.changed({ light: true });
  }
  seek(t) { this.player.seek(toFrame(t, this.project.settings.fps)); }
  /** Scroll the clip settings to one of its cards (e.g. 'transition') and flash it. */
  revealCard(name) {
    const card = document.querySelector(`#inspector-body [data-card="${name}"]`);
    if (!card) return;
    card.scrollIntoView?.({ block: 'nearest', behavior: 'smooth' });
    card.classList.remove('flash');
    void card.offsetWidth;
    card.classList.add('flash');
  }

  selectedClip() { return this.state.selection.size === 1 ? findClip(this.project, [...this.state.selection][0]) : null; }

  // ---- import ---------------------------------------------------------------------------------
  /** Import files into the bin. Returns the media ids (re-linked or new). */
  onCopyProgress(id, p) {
    const bar = document.querySelector(`.bin-item[data-media="${id}"] .bin-copy progress`);
    if (bar) bar.value = p; else this._renderBin();
  }

  async importFiles(files, { quiet = false, busyText = null, commit = true } = {}) {
    const ids = [];
    const busy = this.toast(busyText || (quiet ? 'Saving the recording…' : `Importing ${files.length === 1 ? files[0].name : `${files.length} files`}…`), 0);
    busy.classList.add('busy');
    for (const file of files) {
      if (!kindOf(file)) { this.toast(`Skipped "${file.name}": not a video, picture or sound file`); continue; }
      // re-link a missing file by name and size
      const existing = Object.values(this.project.media).find((m) => m.name === file.name && m.size === file.size);
      if (existing) {
        await this.store.put(existing.id, file);
        this.available.add(existing.id);
        ids.push(existing.id);
        continue;
      }
      try {
        const info = await this.probeFile(file);
        const m = addMedia(this.project, { ...info, name: file.name, size: file.size, mime: file.type });
        m.poster = info.poster;
        await this.store.put(m.id, file);
        this.available.add(m.id);
        ids.push(m.id);
      } catch (e) {
        if (kindOf(file) === 'video' && serverCopies(this)) {
          // the browser can't play it, but the server can make a light copy to edit with
          const m = addMedia(this.project, { kind: 'video', name: file.name, size: file.size, mime: file.type, duration: 0, width: 0, height: 0, hasAudio: true });
          m.needsCopy = true;
          m.playable = false;
          await this.store.put(m.id, file);
          this.available.add(m.id);
          ids.push(m.id);
          this.toast(`This browser can't play "${file.name}". Press "Make editing copy" on it and your server will make one you can edit with.`, 8000);
        } else this.toast(e.message, 7000);
      }
    }
    busy.remove();
    if (ids.length) { if (commit) this.commit('Import'); this.ensurePeaks(); }
    return ids;
  }

  /** Put media on the timeline at the playhead (or after the last clip on its track). */
  addToTimeline(mediaId, atPlayhead = true) {
    const m = this.project.media[mediaId];
    if (!m) return;
    if (m.needsCopy) { this.toast('Make the editing copy first: press "Make editing copy" on the file.'); return; }
    const kind = trackKindFor(m.kind);
    const tracks = this.project.tracks.filter((t) => t.kind === kind && !t.locked);
    const main = kind === 'video' ? tracks[tracks.length - 1] : tracks[0];
    const start = atPlayhead ? this.state.time : (main ? trackEnd(this.project, main.id) : 0);
    const c = addClip(this.project, { mediaId, trackId: main ? main.id : null, start });
    if (c) { this.state.selection = new Set([c.id]); this.commit('Add clip'); }
  }

  // ---- edit commands --------------------------------------------------------------------------
  split() {
    const t = this.state.time;
    const sel = [...this.state.selection];
    let n = 0;
    if (sel.length) { for (const id of sel) if (splitClip(this.project, id, t)) n += 1; }
    else n = splitAll(this.project, t).length;
    if (n) this.commit('Split'); else this.toast('Put the playhead over a clip to split it');
  }

  remove(ripple = false) {
    const ids = [...this.state.selection].filter((id) => {
      const c = findClip(this.project, id);
      return c && !findTrack(this.project, c.trackId)?.locked;
    });
    if (!ids.length) return;
    if (ripple) rippleDelete(this.project, ids); else deleteClips(this.project, ids);
    this.state.selection = new Set();
    this.commit(ripple ? 'Ripple delete' : 'Delete');
  }

  duplicate() {
    const c = this.selectedClip();
    if (!c) return;
    const len = clipLength(c);
    const copy = { ...structuredClone(c), id: uid('clp'), start: clipEnd(c) };
    if (!isFree(this.project, c.trackId, copy.start, copy.start + len)) {
      copy.start = nextFreeStart(this.project, c.trackId, copy.start, len);
    }
    this.project.clips.push(copy);
    this.state.selection = new Set([copy.id]);
    this.commit('Duplicate');
  }

  // ---- UI wiring ------------------------------------------------------------------------------
  _bindUi() {
    const fileInput = $('#file-input');
    $('#btn-import').addEventListener('click', () => fileInput.click());
    $('#bin-empty-import')?.addEventListener('click', () => fileInput.click());
    fileInput.addEventListener('change', async () => { await this.importFiles([...fileInput.files]); fileInput.value = ''; });

    // drag files from the desktop anywhere outside the timeline
    window.addEventListener('dragover', (e) => { if (e.dataTransfer?.types?.includes('Files')) e.preventDefault(); });
    window.addEventListener('drop', (e) => {
      if (e.target && e.target.closest && e.target.closest('.tl-scroll')) return;
      if (e.dataTransfer?.files?.length) { e.preventDefault(); this.importFiles([...e.dataTransfer.files]); }
    });

    $('#btn-play').addEventListener('click', () => this.player.toggle());
    $('#btn-start').addEventListener('click', () => this.seek(0));
    $('#btn-end').addEventListener('click', () => this.seek(this.duration()));
    $('#btn-prev').addEventListener('click', () => this.seek(this.state.time - 1 / this.project.settings.fps));
    $('#btn-next').addEventListener('click', () => this.seek(this.state.time + 1 / this.project.settings.fps));
    $('#btn-undo').addEventListener('click', () => this.undo());
    $('#btn-redo').addEventListener('click', () => this.redo());
    $('#btn-split').addEventListener('click', () => this.split());
    $('#btn-delete').addEventListener('click', () => this.remove(false));
    $('#btn-ripple').addEventListener('click', () => this.remove(true));
    $('#btn-zoom-in').addEventListener('click', () => this.timeline.zoomAt(1.4));
    $('#btn-zoom-out').addEventListener('click', () => this.timeline.zoomAt(1 / 1.4));
    $('#btn-zoom-fit').addEventListener('click', () => this.timeline.zoomToFit());
    $('#btn-add-video-track').addEventListener('click', () => { addTrack(this.project, 'video'); this.commit('Add track'); });
    $('#btn-add-audio-track').addEventListener('click', () => { addTrack(this.project, 'audio'); this.commit('Add track'); });
    $$('[data-tool]').forEach((b) => b.addEventListener('click', () => this._setTool(b.dataset.tool)));
    $('#btn-snap').addEventListener('click', () => this._toggleSnap());
    $('#project-name').addEventListener('change', (e) => { this.project.name = e.target.value.trim() || 'Untitled project'; this.commit('Rename'); });
    $('#btn-export').addEventListener('click', () => this.openExport());
    $('#btn-new').addEventListener('click', () => this.newProject());
    $('#btn-open').addEventListener('click', () => $('#project-input').click());
    $('#project-input').addEventListener('change', (e) => this.openProjectFile(e.target.files[0]));
    $('#btn-save-file').addEventListener('click', () => this.saveProjectFile());
    $('#btn-projects').addEventListener('click', () => openProjects(this));
    $('#btn-frame').addEventListener('click', () => this.saveFrame());
    $('#btn-account').addEventListener('click', () => this.openAccount());
    $('#btn-help').addEventListener('click', () => $('#help-dialog').showModal());
    $('#btn-ai').addEventListener('click', () => this.askBar.focus());
    $('#pe-import').addEventListener('click', () => fileInput.click());
    $('#pe-sample')?.addEventListener('click', () => makeSample(this));
    $$('.pe-chips [data-ask]').forEach((b) => b.addEventListener('click', () => this.askBar.focus(b.dataset.ask)));
    $$('dialog [data-close]').forEach((b) => b.addEventListener('click', () => b.closest('dialog').close()));
    $('#menu-btn').addEventListener('click', (e) => { e.stopPropagation(); $('#file-menu').classList.toggle('open'); });
    document.addEventListener('click', () => $('#file-menu').classList.remove('open'));

    $('#preset').addEventListener('change', (e) => {
      const pr = PRESETS[e.target.value];
      if (!pr) return;
      Object.assign(this.project.settings, { width: pr.width, height: pr.height });
      this.player.resize();
      this.commit('Frame size');
    });
    $('#fps').addEventListener('change', (e) => { this.project.settings.fps = Number(e.target.value); this.commit('Frame rate'); });
    $('#bg').addEventListener('change', (e) => { this.project.settings.background = e.target.value; this.commit('Background'); });

    $$('.seg [data-filter]').forEach((b) => b.addEventListener('click', () => {
      this.state.filter = b.dataset.filter;
      $$('.seg [data-filter]').forEach((x) => x.classList.toggle('on', x === b));
      this._renderBin();
    }));
    this._bindSplitter();
    $$('.tabs [data-tab]').forEach((b) => b.addEventListener('click', () => this.showTab(b.dataset.tab)));
    renderTextTab(this);
    renderCaptionsTab(this);
    bindCaptionsTab(this);
    bindScript(this);
    bindStock(this);
    bindReviews(this);
    bindPalette(this);
    bindHistory(this);
    this._bindPreviewDrag();
    this._bindKeys();
    this._bindSound();
    this._bindPreview();
    installMarkers(this);
    bindLoudness(this);
    $('#ask-slot').outerHTML = ASK_HTML;
    this.askBar = new AskBar(this);
    window.addEventListener('resize', () => this.timeline.render());
    window.addEventListener('beforeunload', () => { try { localStorage.setItem(LS_PROJECT, this.saved); } catch { /* full */ } });
  }

  showTab(tab) {
    this.state.tab = tab;
    $$('.tabs [data-tab]').forEach((b) => b.classList.toggle('on', b.dataset.tab === tab));
    $$('.tab-page').forEach((pg) => { pg.hidden = pg.dataset.page !== tab; });
    if (tab === 'captions') renderCaptionsTab(this);
    if (tab === 'script') renderScript(this);
    if (tab === 'effects') renderEffectsTab(this);
    if (tab === 'brand') { renderTemplates(this); renderBrandTab(this); }
  }

  _setTool(tool) {
    this.state.tool = tool;
    $$('[data-tool]').forEach((b) => b.classList.toggle('on', b.dataset.tool === tool));
    const tl = $('#timeline');
    tl.classList.toggle('razor', tool === 'razor');
    for (const t of ['ripple', 'roll', 'slip', 'slide']) tl.classList.toggle(`tool-${t}`, tool === t);
    const tips = { ripple: 'Ripple trim: drag a clip edge. The clips after it follow.', roll: 'Roll: drag the edge where two clips meet to move the cut.',
      slip: 'Slip: drag a clip to choose which part of its footage shows.', slide: 'Slide: drag a clip between its neighbours.' };
    if (tips[tool] && this._lastTip !== tool) { this._lastTip = tool; this.toast(tips[tool]); }
  }

  /** A short note when J or L changes the playing speed (nothing at normal speed). */
  _shuttleNote(rate) {
    if (!rate || rate === 1) return;
    this._shuttleToast?.remove();
    this._shuttleToast = this.toast(rate < 0 ? `Playing backwards${rate < -1 ? ` at ${-rate}×` : ''}` : `Playing at ${rate}×`, 1200);
  }

  _toggleSnap() {
    this.state.snap = !this.state.snap;
    $('#btn-snap').classList.toggle('on', this.state.snap);
  }

  _bindPreview() {
    const sel = $('#preview-size');
    sel.replaceChildren(...Object.entries(PREVIEW_SIZES).map(([k, v]) => new Option(`${v.label} preview`, k)));
    sel.value = this.state.previewSize;
    sel.addEventListener('change', () => {
      this.state.previewSize = sel.value;
      localStorage.setItem('rcut.preview', sel.value);
      this.player.maxPreviewWidth = PREVIEW_SIZES[sel.value].width;
      this.player.resize();
    });
    const box = $('#use-copies');
    box.checked = this.state.useCopies;
    box.addEventListener('change', async () => {
      this.state.useCopies = box.checked;
      localStorage.setItem('rcut.copies', box.checked ? '1' : '0');
      await this.player.reload();
      this._renderBin();
    });
  }

  _syncCopiesToggle() {
    const t = $('#copies-toggle');
    if (t) t.hidden = !Object.values(this.project.media).some((m) => m.copy && !needsServer(m));
  }

  _bindSound() {
    this.recorder = new VoiceRecorder(this);
    this.state.recWithSound = localStorage.getItem('rcut.recSound') === '1';
    const hear = $('#btn-rec-sound');
    const syncHear = () => hear.setAttribute('aria-pressed', String(this.state.recWithSound));
    syncHear();
    hear.addEventListener('click', () => {
      this.state.recWithSound = !this.state.recWithSound;
      localStorage.setItem('rcut.recSound', this.state.recWithSound ? '1' : '0');
      syncHear();
      this.toast(this.state.recWithSound ? 'You will hear the video while recording. Use headphones so it is not recorded too.' : 'The video plays silently while you record.');
    });
    $('#btn-record').addEventListener('click', () => this.toggleRecord());
    this.meter = new Meter($('#meter'), () => (this.recorder.state !== 'idle' ? this.recorder.levels() : this.player.levels()));
    const st = this.player.onState;
    this.player.onState = (playing) => {
      st(playing);
      if (playing) this.meter.start(); else if (this.recorder.state === 'idle') this.meter.stop();   // recording past the end goes on
    };
    this.onRecordState = (state, n) => {
      const btn = $('#btn-record'); const ov = $('#rec-overlay');
      btn.classList.toggle('on', state !== 'idle');
      btn.querySelector('.rec-label').textContent = state === 'idle' ? 'Record voice' : state === 'saving' ? 'Saving…' : 'Stop';
      btn.title = state === 'idle' ? 'Record a voiceover from the playhead (R)' : 'Stop recording (R or Space)';
      btn.disabled = state === 'saving';
      ov.hidden = state === 'idle' || state === 'saving';
      ov.classList.toggle('live', state === 'recording');
      ov.querySelector('.rec-count').textContent = state === 'counting' && n ? String(n) : '';
      if (state === 'counting' || state === 'recording') this.meter.start();
      clearInterval(this._recTimer);
      if (state === 'recording') {
        const t0 = performance.now();
        this._recTimer = setInterval(() => {
          const s = Math.floor((performance.now() - t0) / 1000);
          ov.querySelector('.rec-time').textContent = `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
        }, 250);
      }
      if (state === 'idle' && !this.player.playing) this.meter.stop();
    };
  }

  toggleRecord() {
    if (this.recorder.state === 'idle') this.recorder.start({ withSound: this.state.recWithSound });
    else this.recorder.stop();
  }

  _bindKeys() {
    window.addEventListener('keyup', (e) => { if (e.code === 'KeyK') this._kHeld = false; });
    window.addEventListener('blur', () => { this._kHeld = false; });
    window.addEventListener('keydown', (e) => {
      const tgt = e.target && e.target.closest ? e.target : null;
      if ((tgt && tgt.closest('input, textarea, select, [contenteditable]')) || document.querySelector('dialog[open]')) return;
      const mod = e.ctrlKey || e.metaKey;
      const fps = this.project.settings.fps;
      const k = e.key;
      if (this.recorder && this.recorder.state !== 'idle' && (k === ' ' || k === 'r' || k === 'R' || k === 'Escape')) { e.preventDefault(); this.recorder.stop(); return; }
      if (k === ' ') { e.preventDefault(); this.player.toggle(); }
      else if ((k === 'r' || k === 'R') && !mod) { e.preventDefault(); this.toggleRecord(); }
      else if (mod && k.toLowerCase() === 'z' && !e.shiftKey) { e.preventDefault(); this.undo(); }
      else if (mod && (k.toLowerCase() === 'y' || (k.toLowerCase() === 'z' && e.shiftKey))) { e.preventDefault(); this.redo(); }
      else if (mod && k.toLowerCase() === 'd') { e.preventDefault(); this.duplicate(); }
      else if (mod && k.toLowerCase() === 's') { e.preventDefault(); this.saveProjectFile(); }
      else if (mod && k.toLowerCase() === 'e') { e.preventDefault(); this.openExport(); }
      else if (k === 'Delete' || k === 'Backspace') { e.preventDefault(); this.remove(e.shiftKey); }
      else if (k === 's' || k === 'S') { if (!mod) this.split(); }
      else if (k === 'c' || k === 'C') this._setTool(this.state.tool === 'razor' ? 'select' : 'razor');
      else if (k === 'v' || k === 'V') this._setTool('select');
      else if ((k === 'b' || k === 'B') && !mod) this._setTool(this.state.tool === 'ripple' ? 'select' : 'ripple');
      else if ((k === 'e' || k === 'E') && !mod) this._setTool(this.state.tool === 'roll' ? 'select' : 'roll');
      else if ((k === 'y' || k === 'Y') && !mod) this._setTool(this.state.tool === 'slip' ? 'select' : 'slip');
      else if ((k === 'u' || k === 'U') && !mod) this._setTool(this.state.tool === 'slide' ? 'select' : 'slide');
      else if (e.code === 'KeyM' && !mod) { e.preventDefault(); if (e.shiftKey) this.jumpMarker(1); else if (e.altKey) this.jumpMarker(-1); else this.addMarkerHere(); }
      else if (e.code === 'KeyJ' && !mod) { e.preventDefault(); if (this._kHeld) this.seek(this.state.time - 1 / fps); else this._shuttleNote(this.player.shuttle(-1)); }
      else if (e.code === 'KeyK' && !mod) { e.preventDefault(); this._kHeld = true; this.player.pause(); }
      else if (e.code === 'KeyL' && !mod) { e.preventDefault(); if (this._kHeld) this.seek(this.state.time + 1 / fps); else this._shuttleNote(this.player.shuttle(1)); }
      else if (k === 'n' || k === 'N') this._toggleSnap();
      else if ((k === 't' || k === 'T') && !mod) { e.preventDefault(); addTitle(this, 'title'); }
      else if (k === 'ArrowLeft') { e.preventDefault(); this.seek(this.state.time - (e.shiftKey ? 1 : 1 / fps)); }
      else if (k === 'ArrowRight') { e.preventDefault(); this.seek(this.state.time + (e.shiftKey ? 1 : 1 / fps)); }
      else if (k === 'Home') this.seek(0);
      else if (k === 'End') this.seek(this.duration());
      else if (k === '=' || k === '+') this.timeline.zoomAt(1.4);
      else if (k === '-' || k === '_') this.timeline.zoomAt(1 / 1.4);
      else if (k === '\\') this.timeline.zoomToFit();
      else if (k === 'Escape') this.select([]);
      else if (k === 'a' && mod) { e.preventDefault(); this.select(this.project.clips.map((c) => c.id)); }
    });
  }

  /** Drag the bar above the timeline to give it more or less room. Remembered between visits. */
  _bindSplitter() {
    const bar = $('#splitter');
    const root = document.documentElement;
    const saved = Number(localStorage.getItem('rcut.tlh'));
    if (saved > 120) root.style.setProperty('--tl-h', `${saved}px`);
    let start = null;
    bar.addEventListener('pointerdown', (e) => {
      start = { y: e.clientY, h: $('#timeline').getBoundingClientRect().height };
      bar.classList.add('dragging');
      bar.setPointerCapture(e.pointerId);
    });
    bar.addEventListener('pointermove', (e) => {
      if (!start) return;
      const h = Math.max(140, Math.min(window.innerHeight - 260, start.h + (start.y - e.clientY)));
      root.style.setProperty('--tl-h', `${h}px`);
    });
    bar.addEventListener('pointerup', () => {
      if (!start) return;
      start = null;
      bar.classList.remove('dragging');
      localStorage.setItem('rcut.tlh', String(Math.round($('#timeline').getBoundingClientRect().height)));
      this.timeline.render();
    });
    bar.addEventListener('dblclick', () => { root.style.removeProperty('--tl-h'); localStorage.removeItem('rcut.tlh'); this.timeline.render(); });
  }

  /** Drag the selected clip on the preview to move it (like moving a layer). */
  _bindPreviewDrag() {
    const canvas = $('#preview');
    let drag = null;
    canvas.addEventListener('pointerdown', (e) => {
      const c = this.selectedClip();
      const r = this.player.selectedRect();
      if (!c || !r) return;
      const box = canvas.getBoundingClientRect();
      const k = this.project.settings.width / box.width;
      const px = (e.clientX - box.left) * k; const py = (e.clientY - box.top) * k;
      if (px < r.x || px > r.x + r.w || py < r.y || py > r.y + r.h) return;
      const s0 = this.srcTime(c);
      drag = { id: c.id, x0: e.clientX, y0: e.clientY, cx: valueAt(c, 'x', s0), cy: valueAt(c, 'y', s0), k };
      canvas.setPointerCapture(e.pointerId);
    });
    canvas.addEventListener('pointermove', (e) => {
      if (!drag) return;
      const dc = findClip(this.project, drag.id);
      if (!dc) return;
      this.setAnimProp(dc, 'x', Math.round(drag.cx + (e.clientX - drag.x0) * drag.k));
      this.setAnimProp(dc, 'y', Math.round(drag.cy + (e.clientY - drag.y0) * drag.k));
      this.player.requestDraw();
      this._renderInspector();
    });
    canvas.addEventListener('pointerup', () => { if (drag) { drag = null; this.commit('Move on screen'); } });
  }

  // ---- panels ---------------------------------------------------------------------------------
  _time() {
    const fps = this.project.settings.fps;
    $('#time-now').textContent = formatTime(this.state.time, fps);
    $('#time-total').textContent = formatTime(this.duration(), fps);
  }

  _fillSettings() {
    const s = this.project.settings;
    const preset = Object.entries(PRESETS).find(([, v]) => v.width === s.width && v.height === s.height);
    const sel = $('#preset');
    sel.replaceChildren(...Object.entries(PRESETS).map(([k, v]) => new Option(v.label, k)));
    if (!preset) sel.appendChild(new Option(`Custom ${s.width}×${s.height}`, 'custom'));
    sel.value = preset ? preset[0] : 'custom';
    $('#fps').replaceChildren(...FPS_CHOICES.map((f) => new Option(`${f} fps`, f)));
    $('#fps').value = s.fps;
    $('#bg').value = s.background;
    fillLoudness(this);
    $('#project-name').value = this.project.name;
    $('#preview-wrap').style.aspectRatio = `${s.width} / ${s.height}`;
  }

  _renderBin() {
    const grid = $('#bin');
    const all = Object.values(this.project.media);
    const items = all.filter((m) => this.state.filter === 'all' || m.kind === this.state.filter);
    $('#bin-empty').hidden = all.length > 0;
    const cards = items.map((m) => {
      const card = document.createElement('div');
      card.className = `bin-item kind-${m.kind}${this.available.has(m.id) ? '' : ' missing'}`;
      card.dataset.media = m.id;
      card.draggable = true;
      card.tabIndex = 0;
      card.title = `${m.name}\nDouble-click or press Enter to add at the playhead, or drag onto the timeline`;
      const used = this.project.clips.some((c) => c.mediaId === m.id);
      const thumb = m.poster ? `<img src="${m.poster}" alt="" draggable="false">` : `<div class="ph">${ICONS.audio}</div>`;
      const dur = m.kind === 'image' || !m.duration ? '' : `<span class="bin-dur">${formatTime(m.duration, 30, false)}</span>`;
      const job = this.copyJobs.get(m.id);
      const heavy = isHeavy(m);
      let copyUi = '';
      if (job) copyUi = `<span class="bin-copy busy" title="Making a light copy for smooth editing"><progress max="1" value="${job.progress || 0}"></progress>Making copy</span>`;
      else if (m.needsCopy) copyUi = '<button class="bin-copy need" data-copy title="This browser can\'t play this file. Your server makes a light copy to edit with; the export uses the original.">Make editing copy</button>';
      else if (m.copy) copyUi = `<span class="bin-copy have" title="Edited with a light ${m.copy.height}p copy${this.state.useCopies || needsServer(m) ? '' : ' (turned off in Preview)'}. The export uses the original.">Light copy</span>`;
      else if (heavy) copyUi = '<button class="bin-copy" data-copy title="Make a light 720p copy for smooth editing. The export still uses the original.">Make light copy</button>';
      const res = m.kind === 'video' && Math.min(m.width, m.height) >= 2000 ? '<span class="bin-res">4K</span>' : '';
      card.innerHTML = `<div class="bin-thumb">${thumb}<span class="bin-kind" style="color:${KIND_COLOR[m.kind]}">${ICONS[m.kind]}</span>${dur}${res}${used ? '<span class="bin-used" title="Used on the timeline"></span>' : ''}${copyUi}<button class="bin-del" title="Remove from project" aria-label="Remove ${m.kind}">${ICONS.close}</button></div><span class="bin-name"></span>`;
      card.querySelector('[data-copy]')?.addEventListener('click', (e) => { e.stopPropagation(); makeCopy(this, m.id); });
      card.querySelector('.bin-name').textContent = m.name;
      card.addEventListener('dragstart', (e) => { e.dataTransfer.setData('application/x-rcut-media', m.id); e.dataTransfer.effectAllowed = 'copy'; });
      card.addEventListener('dblclick', () => this.addToTimeline(m.id, true));
      card.addEventListener('keydown', (e) => { if (e.key === 'Enter') this.addToTimeline(m.id, true); });
      card.querySelector('.bin-del').addEventListener('click', async (e) => {
        e.stopPropagation();
        const n = this.project.clips.filter((c) => c.mediaId === m.id).length;
        if (n && !confirm(`Remove "${m.name}" and its ${n} clip(s) from the timeline?`)) return;
        removeMedia(this.project, m.id);
        await this.store.remove(m.id);
        this.available.delete(m.id);
        this.commit('Remove media');
      });
      return card;
    });
    if (all.length && !items.length) {
      const none = document.createElement('p');
      none.className = 'bin-none';
      none.textContent = 'Nothing of this kind yet.';
      cards.push(none);
    }
    grid.replaceChildren(...cards);
  }

  _renderInspector() {
    const box = $('#inspector-body');
    const c = this.selectedClip();
    const kindTitle = c ? ({ text: 'Title', captions: 'Captions' }[c.type] || 'Clip') : null;
    $('#inspector-title').textContent = c ? kindTitle : (this.state.selection.size > 1 ? `${this.state.selection.size} clips` : 'Project');
    $('#project-panel').hidden = Boolean(c) || this.state.selection.size > 1;
    if (!c) { box.replaceChildren(); renderMarkers(this); return; }
    const focused = document.activeElement && box.contains(document.activeElement) && document.activeElement.matches('textarea, .cue-text');
    if (focused && this._inspClip === c.id) return;    // don't rebuild under the user's typing
    this._inspClip = c.id;
    const fps = this.project.settings.fps;
    const field = (label, key, value, { min, max, step = 1, unit = '' } = {}) => `
      <label class="field"><span>${label}</span>
        <input type="range" data-k="${key}" min="${min}" max="${max}" step="${step}" value="${value}" aria-label="${label}">
        <span class="num"><input type="number" data-k="${key}" min="${min}" max="${max}" step="${step}" value="${value}" aria-label="${label} value"><em>${unit}</em></span></label>`;
    const S = this.srcTime(c);
    const v = (prop) => valueAt(c, prop, S);
    // a field that can change over time: the diamond adds or removes a keyframe at the playhead
    const afield = (label, prop, value, opts) => {
      const anim = isAnimated(c, prop);
      const on = Boolean(keyAt(c, prop, S));
      return `<div class="anim-field${anim ? ' animated' : ''}">${field(label, prop, value, opts)}
        <button class="kf${on ? ' on' : ''}${anim ? ' anim' : ''}" data-kf="${prop}" title="${on ? 'Remove the keyframe here' : anim ? 'Add a keyframe here' : 'Animate: add a keyframe here'}" aria-label="Keyframe for ${label}" aria-pressed="${on}"><svg viewBox="0 0 12 12"><path d="M6 1l5 5-5 5-5-5z"/></svg></button></div>`;
    };
    const pictureCard = (withFades) => {
      if (!withFades) {
        return `<section class="insp-card"><h4>Position <button data-act="reset-pic" title="Back to the start position, full size, fully visible">Reset</button></h4>
        ${field('Size', 'scale', Math.round(c.scale * 100), { min: 5, max: 400, unit: '%' })}
        ${field('Horizontal', 'x', Math.round(c.x), { min: -this.project.settings.width, max: this.project.settings.width, unit: 'px' })}
        ${field('Vertical', 'y', Math.round(c.y), { min: -this.project.settings.height, max: this.project.settings.height, unit: 'px' })}
        ${field('Opacity', 'opacity', Math.round(c.opacity * 100), { min: 0, max: 100, unit: '%' })}</section>`;
      }
      const times = keyTimes(c);
      const here = times.some((t) => Math.abs(t - S) < 1 / 240);
      const easeNow = here ? (ANIM_PROPS.map((k) => keyAt(c, k, S)).find(Boolean)?.[2] || 'ease') : null;
      const motions = Object.entries(MOTIONS).map(([k, m]) => `<button class="chip" data-motion="${k}" title="${m.hint}">${m.label}</button>`).join('');
      return `<section class="insp-card" data-card="position"><h4>Position and motion <button data-act="reset-pic" title="Back to the start position, full size, fully visible, no movement">Reset</button></h4>
        ${afield('Size', 'scale', Math.round(v('scale') * 100), { min: 5, max: 400, unit: '%' })}
        ${afield('Horizontal', 'x', Math.round(v('x')), { min: -this.project.settings.width, max: this.project.settings.width, unit: 'px' })}
        ${afield('Vertical', 'y', Math.round(v('y')), { min: -this.project.settings.height, max: this.project.settings.height, unit: 'px' })}
        ${afield('Rotation', 'rotation', Math.round(v('rotation') * 10) / 10, { min: -180, max: 180, step: 0.5, unit: '°' })}
        ${afield('Opacity', 'opacity', Math.round(v('opacity') * 100), { min: 0, max: 100, unit: '%' })}
        <div class="kf-nav">
          <button class="icon-btn small" data-kfnav="-1" title="Previous keyframe" aria-label="Previous keyframe"${times.some((t) => t < S - 1 / 240) ? '' : ' disabled'}><svg viewBox="0 0 24 24"><path d="M15 6l-6 6 6 6"/></svg></button>
          <span class="kf-count">${times.length ? `${times.length} keyframe${times.length === 1 ? '' : 's'}` : 'No movement'}</span>
          <button class="icon-btn small" data-kfnav="1" title="Next keyframe" aria-label="Next keyframe"${times.some((t) => t > S + 1 / 240) ? '' : ' disabled'}><svg viewBox="0 0 24 24"><path d="M9 6l6 6-6 6"/></svg></button>
          ${here ? `<select data-ease title="How the movement starting here speeds up and slows down" aria-label="Movement curve">${Object.entries(EASES).map(([k, l]) => `<option value="${k}"${k === easeNow ? ' selected' : ''}>${l}</option>`).join('')}</select>` : ''}
        </div>
        <div class="sub">One-click motion</div>
        <div class="chips motion-chips">${motions}${hasKeys(c) ? '<button class="chip ghost" data-motion="none" title="Stop all movement, keep how it looks here">Clear</button>' : ''}</div>
        ${field('Fade in', 'fadeIn', c.fadeIn || 0, { min: 0, max: 5, step: 0.1, unit: 's' })}${field('Fade out', 'fadeOut', c.fadeOut || 0, { min: 0, max: 5, step: 0.1, unit: 's' })}
        <div class="insp-row"><button class="btn small" data-act="fit">Fit</button><button class="btn small" data-act="fill">Fill frame</button><button class="btn small" data-act="center">Centre</button></div></section>`;
    };
    if (c.type === 'text') { textInspector(this, c, box, pictureCard(false)); this._bindInspectorFields(box, c, null); return; }
    if (c.type === 'captions') { captionsInspector(this, c, box); this._bindInspectorFields(box, c, null); markCurrentCue(this); return; }
    const m = this.project.media[c.mediaId];
    const visual = m.kind !== 'audio';
    const sound = m.kind === 'audio' || (m.kind === 'video' && m.hasAudio);
    box.innerHTML = `
      <div class="insp-name"><span class="dot" style="background:${KIND_COLOR[m.kind]}"></span><span class="nm"></span></div>
      <dl class="insp-facts">
        <div><dt>Starts</dt><dd>${formatTime(c.start, fps)}</dd></div>
        <div><dt>Length</dt><dd>${formatTime(clipLength(c), fps)}</dd></div>
        <div><dt>Source in</dt><dd>${formatTime(c.in, fps)}</dd></div>
      </dl>
      ${visual ? transitionCardHtml(this.project, c) : ''}
      ${visual ? pictureCard(true) : ''}
      ${visual ? effectsCardHtml(c) : ''}
      ${visual ? shapeCardHtml(this, c) : ''}
      ${speedCardHtml(this, c)}
      ${sound ? soundCardHtml(this, c) : ''}
      ${sound ? cleanCardHtml(this, c) : ''}
      ${smartCardHtml(this, c)}
      <div class="insp-row"><button class="btn small" data-act="split">Split</button><button class="btn small" data-act="dup">Duplicate</button><button class="btn small danger" data-act="del">Delete</button></div>`;
    box.querySelector('.insp-name .nm').textContent = m.name;
    this._bindInspectorFields(box, c, m);
    const rebuild = () => { this._inspClip = null; this._renderInspector(); };
    if (visual) bindFxCards(this, box, c, rebuild);
    if (visual) bindShapeCards(this, box, c, rebuild);
    this._foldCards(box, c);
    bindSpeedCard(this, box, c, rebuild);
    if (sound) bindSoundCard(this, box, c, rebuild);
    if (sound) bindCleanCard(this, box, c, rebuild);
    bindSmartCard(this, box, c, rebuild);
  }

  /**
   * Cards fold to their title so a long inspector stays easy to scan. What the person folded or opened is
   * remembered; until then the less used cards start folded, unless this clip already uses them.
   */
  _foldCards(box, c) {
    if (!this._folds) {
      try { this._folds = JSON.parse(localStorage.getItem('rcut.folds') || 'null'); } catch { this._folds = null; }
      if (!this._folds || typeof this._folds !== 'object') this._folds = {};
    }
    const used = { crop: Boolean(c.crop), mask: Boolean(c.mask), blend: Boolean(c.blend && c.blend !== 'normal'),
      speed: Boolean(c.speed || c.reverse), key: Boolean(c.fx?.key?.on), clean: Boolean(c.clean), smart: false };
    const startFolded = new Set(['crop', 'mask', 'blend', 'speed', 'key', 'smart', 'clean']);
    box.querySelectorAll('.insp-card[data-card]').forEach((card) => {
      const name = card.dataset.card;
      const h = card.querySelector(':scope > h4');
      if (!h) return;
      const folded = used[name] ? false : name in this._folds ? this._folds[name] : startFolded.has(name);
      card.classList.toggle('folded', folded);
      const btn = document.createElement('button');
      btn.className = 'fold';
      btn.type = 'button';
      btn.setAttribute('aria-expanded', String(!folded));
      btn.setAttribute('aria-label', `Show or hide ${h.firstChild?.textContent?.trim() || name}`);
      btn.innerHTML = '<svg viewBox="0 0 12 12"><path d="M3 4.5l3 3 3-3"/></svg>';
      h.prepend(btn);
      const toggle = () => {
        const now = !card.classList.contains('folded');
        card.classList.toggle('folded', now);
        btn.setAttribute('aria-expanded', String(!now));
        this._folds[name] = now;
        try { localStorage.setItem('rcut.folds', JSON.stringify(this._folds)); } catch { /* private mode */ }
      };
      btn.addEventListener('click', (e) => { e.stopPropagation(); toggle(); });
      h.addEventListener('click', (e) => { if (e.target === h) toggle(); });
    });
  }

  _bindInspectorFields(box, c, m) {
    const toModel = (k, v) => (k === 'scale' || k === 'opacity' || k === 'volume' ? v / 100 : v);
    const animOk = !c.type;
    box.querySelectorAll('input[data-k]').forEach((inp) => {
      inp.addEventListener('input', () => {
        const key = inp.dataset.k; const val = toModel(key, Number(inp.value));
        if (animOk && ANIM_PROPS.includes(key)) this.setAnimProp(c, key, val);
        else setClipProps(this.project, c.id, { [key]: val });
        box.querySelectorAll(`input[data-k="${inp.dataset.k}"]`).forEach((o) => { if (o !== inp) o.value = inp.value; });
        this.player.requestDraw();
        this.player._apply(this.player.playing);
      });
      inp.addEventListener('change', () => this.commit('Change clip'));
    });
    box.querySelectorAll('[data-act]').forEach((b) => b.addEventListener('click', () => {
      const a = b.dataset.act;
      const { width: W, height: H } = this.project.settings;
      if (a === 'fit') this.setAnimProp(c, 'scale', 1);
      if (a === 'fill' && m) { this.setAnimProp(c, 'scale', fillScale(m.width, m.height, W, H)); this.setAnimProp(c, 'x', 0); this.setAnimProp(c, 'y', 0); }
      if (a === 'center') { this.setAnimProp(c, 'x', 0); this.setAnimProp(c, 'y', 0); }
      if (a === 'reset-pic') { delete c.keys; c.rotation = 0; setClipProps(this.project, c.id, { x: 0, y: 0, scale: 1, opacity: 1, fadeIn: 0, fadeOut: 0 }); }
      if (a === 'reset-vol') setClipProps(this.project, c.id, { volume: 1 });
      if (a === 'split') { this.split(); return; }
      if (a === 'dup') { this.duplicate(); return; }
      if (a === 'del') { this.remove(false); return; }
      this.commit('Change clip');
    }));
    if (!animOk) return;
    const S = () => this.srcTime(c);
    box.querySelectorAll('[data-kf]').forEach((b) => b.addEventListener('click', () => {
      const prop = b.dataset.kf;
      const added = toggleKey(c, prop, S());
      // the first keyframe of a property also gets one at the clip's start, so there is something to move from
      if (added && (c.keys?.[prop] || []).length === 1 && Math.abs(S() - c.in) > 0.05) setKey(c, prop, c.in, valueAt(c, prop, S()));
      this.commit(added ? 'Add keyframe' : 'Remove keyframe');
    }));
    box.querySelectorAll('[data-kfnav]').forEach((b) => b.addEventListener('click', () => {
      const dir = Number(b.dataset.kfnav); const s = S();
      const times = keyTimes(c).filter((t) => (dir > 0 ? t > s + 1 / 240 : t < s - 1 / 240));
      if (!times.length) return;
      const t = dir > 0 ? times[0] : times[times.length - 1];
      this.seek(timeOfSource(c, t));
      this._inspClip = null; this._renderInspector();
    }));
    box.querySelector('select[data-ease]')?.addEventListener('change', (e) => { setEaseAt(c, S(), e.target.value); this.commit('Change movement'); });
    box.querySelectorAll('[data-motion]').forEach((b) => b.addEventListener('click', () => {
      if (b.dataset.motion === 'none') { for (const k of ANIM_PROPS) clearKeys(c, k, S()); this.commit('Clear movement'); return; }
      applyMotion(c, b.dataset.motion, this.project.settings.width);
      this.commit('Add motion');
      this.seek(c.start);
      this.toast(`${MOTIONS[b.dataset.motion].label} added. Press play to watch it.`);
    }));
  }

  /** Where the playhead is in a clip's source, kept inside the part the clip uses. */
  srcTime(c) { return Math.min(c.out, Math.max(c.in, sourceTime(c, this.state.time))); }

  /** Change size, position, rotation or opacity: on an animated property this sets the keyframe at the playhead. */
  setAnimProp(c, prop, value) {
    if (!c.type && isAnimated(c, prop)) setKey(c, prop, this.srcTime(c), value);
    else if (prop === 'rotation') c.rotation = Math.max(-3600, Math.min(3600, Number(value) || 0));
    else setClipProps(this.project, c.id, { [prop]: value });
  }

  /** While the playhead moves, show an animated clip's values at that moment without rebuilding the panel. */
  _syncAnimFields() {
    const c = this.selectedClip();
    if (!c || c.type || !hasKeys(c)) return;
    const box = $('#inspector-body');
    const S = this.srcTime(c);
    for (const prop of ANIM_PROPS) {
      if (!isAnimated(c, prop)) continue;
      const raw = valueAt(c, prop, S);
      const shown = prop === 'scale' || prop === 'opacity' ? Math.round(raw * 100) : prop === 'rotation' ? Math.round(raw * 10) / 10 : Math.round(raw);
      box.querySelectorAll(`input[data-k="${prop}"]`).forEach((inp) => { if (document.activeElement !== inp) inp.value = shown; });
      const kf = box.querySelector(`[data-kf="${prop}"]`);
      if (kf) { const on = Boolean(keyAt(c, prop, S)); kf.classList.toggle('on', on); kf.setAttribute('aria-pressed', String(on)); }
    }
  }

  // ---- files ----------------------------------------------------------------------------------
  newProject() {
    if (this.project.clips.length && !confirm('Start a new project? The current one stays in your undo history until you close the page; save it to a file first if you need it.')) return;
    this.pushUndo('New project');
    this.project = createProject();
    this.saved = JSON.stringify(this.project);
    this.state.selection = new Set();
    this._afterHistory();
    this.seek(0);
  }

  saveProjectFile() {
    const blob = new Blob([JSON.stringify(this.project, null, 1)], { type: 'application/json' });
    download(blob, `${safeName(this.project.name)}.rcut.json`);
    this.toast('Project saved as a file. Keep your media files too: the project file points to them.');
  }

  async openProjectFile(file) {
    if (!file) return;
    try {
      const p = normalize(JSON.parse(await file.text()));
      const errs = validate(p);
      if (errs.length) throw new Error(errs[0]);
      this.pushUndo('Open project file');
      this.project = p;
      this.saved = JSON.stringify(p);
      this.available = new Set();
      for (const id of Object.keys(p.media)) if (await this.store.get(id)) this.available.add(id);
      this._afterHistory();
      this.ensurePeaks();
      const missing = Object.keys(p.media).length - this.available.size;
      if (missing) this.toast(`${missing} file(s) are not in this browser yet. Import them and they reconnect by name and size.`, 8000);
    } catch (e) { this.toast(`Couldn't open that project: ${e.message}`, 6000); }
    $('#project-input').value = '';
  }

  async saveFrame() {
    const b = await this.player.frameBlob();
    if (b) download(b, `${safeName(this.project.name)}-${formatTime(this.state.time, this.project.settings.fps).replace(/:/g, '-')}.png`);
  }

  // ---- export ---------------------------------------------------------------------------------
  async openExport() { return openExport(this); }

  // ---- account (only when a server is present) -------------------------------------------------
  _renderAccount() {
    $('#btn-projects').hidden = !this.cloud.on;
    const b = $('#btn-account');
    if (!this.serverInfo || this.serverInfo.open) { b.hidden = true; return; }
    b.hidden = false;
    b.textContent = this.user ? (this.user.name || this.user.email) : 'Sign in';
  }

  openAccount() {
    const dlg = $('#account-dialog');
    const form = $('#account-form');
    $('#acc-signed').hidden = !this.user;
    form.hidden = Boolean(this.user);
    if (this.user) $('#acc-who').textContent = `${this.user.email} · ${this.user.effective_plan} plan`;
    $('#acc-error').textContent = '';
    form.onsubmit = async (e) => {
      e.preventDefault();
      const email = $('#acc-email').value.trim(); const pw = $('#acc-password').value;
      try {
        const r = e.submitter && e.submitter.value === 'signup' ? await this.api.signup(email, pw) : await this.api.login(email, pw);
        this.user = r.user;
        this._renderAccount();
        renderCaptionsTab(this);
        dlg.close();
        this.cloud.checkNewer().then(() => this.cloud.schedule());
        this.toast('Signed in. Server exports are now available.');
      } catch (err) { $('#acc-error').textContent = err.message; }
    };
    $('#acc-logout').onclick = async () => { await this.api.logout().catch(() => {}); this.user = null; this._renderAccount(); dlg.close(); };
    dlg.showModal();
  }

  // ---- small helpers --------------------------------------------------------------------------
  toast(msg, ms = 4000) {
    const t = document.createElement('div');
    t.className = 'toast';
    t.textContent = msg;
    $('#toasts').appendChild(t);
    if (ms) setTimeout(() => t.remove(), ms);
    return t;
  }
}

function download(blob, name) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 60000);
}

function safeName(s) { return (s || 'video').replace(/[^\w\- ]+/g, '').trim().replace(/\s+/g, '-').slice(0, 80) || 'video'; }

const app = new App();
window.rcut = app;   // handy for debugging and for the browser smoke test
app.start().catch((e) => { console.error(e); document.body.insertAdjacentHTML('beforeend', `<div class="fatal">Radixyn Cut could not start: ${e.message}</div>`); });
