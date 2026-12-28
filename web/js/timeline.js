// The timeline screen: ruler, track headers, clips, playhead. Edits go through model.js; this file only turns
// pointer and drop events into those edits.

import {
  clipEnd, clipLength, findClip, findTrack, formatTime, moveClip, snapTime, splitClip, trackKindFor, trimClip,
  addClip, removeTrack, clipKind, isGenerated,
} from './model.js';
import { addTitle } from './textui.js';
import { cutMarks } from './fxui.js';
import { hasFx } from './effects.js';
import { setTransition, setTrackVolume, timeOfSource, speedOf, rippleTrim, rollEdit, slipClip, slideClip, nextAdjacent, setMarker } from './model.js';
import { waveBars, gainAt, soundFade } from './audio.js';
import { keyTimes, hasKeys } from './keys.js';
import { clipBeats } from './smart.js';
import { timelineBeats } from './smartui.js';

export const HEAD_W = 184;
export const ROW_H = { video: 58, audio: 56 };

/** Seconds between labelled ruler ticks for a zoom level, so labels sit about 90 px apart. */
export function rulerStep(pps) {
  const steps = [1 / 30, 0.1, 0.25, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 1800, 3600];
  return steps.find((s) => s * pps >= 90) || 3600;
}

const el = (tag, cls, attrs = {}) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'text') e.textContent = v;
    else if (k === 'html') e.innerHTML = v;
    else e.setAttribute(k, v);
  }
  return e;
};

const ICON = {
  eye: '<svg viewBox="0 0 24 24"><path d="M1 12s4-7 11-7 11 7 11 7-4 7-11 7S1 12 1 12z"/><circle cx="12" cy="12" r="3"/></svg>',
  eyeOff: '<svg viewBox="0 0 24 24"><path d="M3 3l18 18M10.6 6.1A10 10 0 0 1 12 6c7 0 11 6 11 6a17 17 0 0 1-3.3 3.9M6.3 6.3C3 8.3 1 12 1 12s4 7 11 7a10 10 0 0 0 5.2-1.4"/></svg>',
  sound: '<svg viewBox="0 0 24 24"><path d="M11 5L6 9H2v6h4l5 4V5zM15.5 8.5a5 5 0 0 1 0 7M19 5a10 10 0 0 1 0 14"/></svg>',
  mute: '<svg viewBox="0 0 24 24"><path d="M11 5L6 9H2v6h4l5 4V5zM23 9l-6 6M17 9l6 6"/></svg>',
  lock: '<svg viewBox="0 0 24 24"><rect x="4" y="11" width="16" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/></svg>',
  unlock: '<svg viewBox="0 0 24 24"><rect x="4" y="11" width="16" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 7.5-2"/></svg>',
  transition: '<svg viewBox="0 0 24 24"><path d="M4 5l8 7-8 7zM20 5l-8 7 8 7z"/></svg>',
  plus: '<svg viewBox="0 0 24 24"><path d="M12 5v14M5 12h14"/></svg>',
  fx: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 3l1.8 4.6L18.5 9l-4.7 1.4L12 15l-1.8-4.6L5.5 9l4.7-1.4z"/></svg>',
  trash: '<svg viewBox="0 0 24 24"><path d="M3 6h18M8 6V4h8v2M6 6l1 14h10l1-14"/></svg>',
};

export class Timeline {
  constructor(root, app) {
    this.root = root;
    this.app = app;
    this.heads = root.querySelector('.tl-heads');
    this.scroll = root.querySelector('.tl-scroll');
    this.canvas = root.querySelector('.tl-canvas');
    this.ruler = root.querySelector('.tl-ruler');
    this.rows = root.querySelector('.tl-rows');
    this.playhead = root.querySelector('.tl-playhead');
    this.snapLine = root.querySelector('.tl-snapline');
    this.drag = null;
    this._bind();
  }

  get p() { return this.app.project; }
  get pps() { return this.app.state.pps; }
  t2x(t) { return t * this.pps; }
  x2t(x) { return Math.max(0, x / this.pps); }

  /** Timeline time under a pointer event. */
  timeAt(ev) {
    const r = this.canvas.getBoundingClientRect();
    return this.x2t(ev.clientX - r.left);
  }

  render() {
    const p = this.p;
    const total = Math.max(this.app.duration() + 30, (this.scroll.clientWidth || 800) / this.pps);
    this.canvas.style.width = `${Math.ceil(this.t2x(total))}px`;
    this._renderRuler(total);
    this.heads.replaceChildren(el('div', 'tl-head-spacer'));
    this.rows.replaceChildren();
    for (const tr of p.tracks) {
      this.heads.appendChild(this._head(tr));
      this.rows.appendChild(this._row(tr));
    }
    this.updatePlayhead();
  }

  _renderRuler(total) {
    const step = rulerStep(this.pps);
    const fps = this.p.settings.fps;
    const frag = document.createDocumentFragment();
    const minor = step / 5;
    for (let t = 0; t <= total; t += minor) {
      const i = Math.round(t / minor);
      const major = i % 5 === 0;
      const tick = el('div', major ? 'tick major' : 'tick');
      tick.style.left = `${this.t2x(t)}px`;
      if (major) tick.appendChild(el('span', '', { text: formatTime(t, fps, step < 1) }));
      frag.appendChild(tick);
    }
    // markers: a flag on the ruler and a thin line down through the tracks
    for (const m of this.p.markers || []) {
      const f = el('div', `tl-marker${m.id === this.app.state.marker ? ' on' : ''}`, { title: `${formatTime(m.t, fps)}${m.note ? `  ${m.note}` : ''}` });
      f.dataset.marker = m.id;
      f.style.left = `${this.t2x(m.t)}px`;
      f.style.setProperty('--mk', m.color);
      if (m.note) f.appendChild(el('span', 'tl-marker-note', { text: m.note }));
      frag.appendChild(f);
    }
    this.ruler.replaceChildren(frag);
    this.canvas.querySelectorAll('.tl-marker-line').forEach((x) => x.remove());
    for (const m of this.p.markers || []) {
      const line = el('div', 'tl-marker-line');
      line.style.left = `${this.t2x(m.t)}px`;
      line.style.setProperty('--mk', m.color);
      this.canvas.appendChild(line);
    }
  }

  _head(tr) {
    const h = el('div', `tl-head kind-${tr.kind}${tr.locked ? ' locked' : ''}`);
    h.style.height = `${ROW_H[tr.kind]}px`;
    h.appendChild(el('span', 'tl-head-name', { text: tr.name, title: tr.name }));
    const btns = el('div', 'tl-head-btns');
    const btn = (icon, title, on, fn) => {
      const b = el('button', `icon-btn small${on ? ' on' : ''}`, { title, 'aria-label': title, html: icon });
      b.addEventListener('click', (e) => { e.stopPropagation(); fn(); });
      btns.appendChild(b);
    };
    if (tr.kind === 'video') btn(tr.hidden ? ICON.eyeOff : ICON.eye, tr.hidden ? 'Show track' : 'Hide track', tr.hidden, () => this._toggle(tr, 'hidden'));
    btn(tr.muted ? ICON.mute : ICON.sound, tr.muted ? 'Unmute track' : 'Mute track', tr.muted, () => this._toggle(tr, 'muted'));
    btn(tr.locked ? ICON.lock : ICON.unlock, tr.locked ? 'Unlock track' : 'Lock track', tr.locked, () => this._toggle(tr, 'locked'));
    btn(ICON.trash, 'Delete track', false, () => {
      if (removeTrack(this.p, tr.id)) this.app.commit('Delete track');
      else this.app.toast('A project keeps at least one video and one audio track');
    });
    h.appendChild(btns);
    if (tr.kind === 'audio') {
      const v = Math.round((tr.volume ?? 1) * 100);
      const vol = el('input', 'tl-head-vol', { type: 'range', min: '0', max: '200', step: '1', value: String(v),
        title: `Track volume ${v}%`, 'aria-label': `${tr.name} volume` });
      vol.addEventListener('pointerdown', (e) => e.stopPropagation());
      vol.addEventListener('input', () => {
        setTrackVolume(this.p, tr.id, Number(vol.value) / 100);
        vol.title = `Track volume ${vol.value}%`;
        this.app.player?._apply?.(this.app.player.playing);
      });
      vol.addEventListener('change', () => this.app.commit('Track volume'));
      vol.addEventListener('dblclick', () => { setTrackVolume(this.p, tr.id, 1); this.app.commit('Track volume'); });
      h.appendChild(vol);
    }
    return h;
  }

  _toggle(tr, key) {
    tr[key] = !tr[key];
    this.app.commit(`${key} track`);
  }

  _row(tr) {
    const row = el('div', `tl-row kind-${tr.kind}${tr.locked ? ' locked' : ''}${tr.hidden ? ' hidden-track' : ''}`, { 'data-track': tr.id });
    row.style.height = `${ROW_H[tr.kind]}px`;
    for (const c of this.p.clips) {
      if (c.trackId === tr.id) row.appendChild(this._clip(c, tr));
    }
    if (tr.kind === 'video' && !tr.locked) {
      const sel = this.app.state.selection;
      for (const m of cutMarks(this.p, tr.id, this.pps)) {
        if (m.kind === 'transition') {
          const b = el('button', `tr-mark${sel.has(m.clipId) && sel.size === 1 ? ' on' : ''}`, { 'data-cut': m.clipId, title: `${m.label}. Click to change it.`, 'aria-label': m.label, html: ICON.transition });
          b.style.left = `${m.left}px`;
          b.style.width = `${m.width}px`;
          row.appendChild(b);
        } else {
          const b = el('button', 'cut-add', { 'data-cut-add': m.clipId, title: 'Add a cross dissolve here', 'aria-label': 'Add a transition', html: ICON.plus });
          b.style.left = `${m.left}px`;
          row.appendChild(b);
        }
      }
    }
    return row;
  }

  _clip(c, tr) {
    const kind = clipKind(this.p, c);
    const m = isGenerated(c) ? null : (this.p.media[c.mediaId] || { name: 'missing', kind: 'video' });
    const sel = this.app.state.selection.has(c.id);
    const missing = m && !this.app.hasFile(c.mediaId);
    const off = kind === 'video' && c.opacity === 0;
    const d = el('div', `clip kind-${kind}${sel ? ' selected' : ''}${missing ? ' missing' : ''}${off ? ' off-screen' : ''}`, { 'data-clip': c.id });
    if (off) d.title = 'Hidden: another camera is on screen here. Its sound still plays.';
    d.style.left = `${this.t2x(c.start)}px`;
    d.style.width = `${Math.max(2, this.t2x(clipLength(c)))}px`;
    let name;
    if (kind === 'text') {
      name = (c.text || 'Title').replace(/\s+/g, ' ');
      d.appendChild(el('div', 'clip-glyph', { text: 'T' }));
    } else if (kind === 'captions') {
      name = `Captions · ${c.cues.length} lines`;
      const strip = el('div', 'cue-strip');
      for (const q of c.cues) {
        if (q.end <= c.in || q.start >= c.out) continue;
        const b = el('span', 'cue-block');
        b.style.left = `${this.t2x(Math.max(q.start, c.in) - c.in)}px`;
        b.style.width = `${Math.max(1, this.t2x(Math.min(q.end, c.out) - Math.max(q.start, c.in)) - 1)}px`;
        b.title = q.text;
        strip.appendChild(b);
      }
      d.appendChild(strip);
    } else {
      name = missing ? `${m.name} (file missing)` : m.name;
      const poster = this.app.poster(c.mediaId);
      if (poster && kind !== 'audio') {
        const strip = el('div', 'clip-strip');
        strip.style.backgroundImage = `url(${poster})`;
        d.appendChild(strip);
      }
      if (kind === 'audio' || (kind === 'video' && m.hasAudio)) d.appendChild(this._wave(c, kind));
      if (hasFx(c)) d.appendChild(el('span', 'clip-fx', { html: ICON.fx, title: 'Has effects' }));
      if (hasKeys(c)) {
        // keyframes: small diamonds along the bottom, shown in full on the selected clip
        const strip = el('div', `kf-strip${sel ? ' sel' : ''}`);
        for (const t of keyTimes(c)) {
          const at = timeOfSource(c, t);
          const k = el('button', 'kf-mark', { 'data-kf-time': String(at), title: 'Keyframe: click to go here', 'aria-label': 'Go to keyframe' });
          k.style.left = `${this.t2x(at - c.start)}px`;
          strip.appendChild(k);
        }
        d.appendChild(strip);
      }
      const fi = kind === 'audio' ? c.audioFadeIn : c.fadeIn;
      const fo = kind === 'audio' ? c.audioFadeOut : c.fadeOut;
      if (fi > 0) { const f = el('div', 'fade-in'); f.style.width = `${this.t2x(fi)}px`; d.appendChild(f); }
      if (fo > 0) { const f = el('div', 'fade-out'); f.style.width = `${this.t2x(fo)}px`; d.appendChild(f); }
      if (m.beats) {
        const ticks = el('div', 'beat-strip');
        for (const t of clipBeats(c, m.beats)) { const b = el('i'); b.style.left = `${this.t2x(t - c.start)}px`; ticks.appendChild(b); }
        d.appendChild(ticks);
      }
      if (c.duck?.on) d.appendChild(el('span', 'clip-duck', { text: 'Dips under voice', title: 'This sound gets quieter while someone speaks' }));
    }
    const label = el('div', 'clip-label');
    label.appendChild(el('span', 'clip-name', { text: name, dir: 'auto' }));
    if (!isGenerated(c) && (speedOf(c) !== 1 || c.reverse)) {
      const v = speedOf(c);
      label.appendChild(el('span', 'clip-speed', { text: `${c.reverse ? '◀ ' : ''}${v === 1 ? '' : `${+v.toFixed(2)}×`}`.trim(), title: `${c.reverse ? 'Plays backwards' : ''}${c.reverse && v !== 1 ? ', ' : ''}${v !== 1 ? `${+v.toFixed(2)} times normal speed` : ''}` }));
    }
    label.appendChild(el('span', 'clip-dur', { text: formatTime(clipLength(c), this.p.settings.fps, false) }));
    d.appendChild(label);
    if (!tr.locked) {
      d.appendChild(el('div', 'clip-handle left', { 'data-edge': 'in', title: 'Drag to trim the start' }));
      d.appendChild(el('div', 'clip-handle right', { 'data-edge': 'out', title: 'Drag to trim the end' }));
    }
    return d;
  }

  /** The clip's sound as a waveform (a soft placeholder until the file's waveform is ready), with its level line. */
  _wave(c, kind) {
    const pk = this.app.peaksOf?.(c.mediaId);
    if (!pk) return el('div', 'clip-wave pending');
    // drawn waveforms are kept and reused until something that changes them does (zoom, trim, level, dip)
    const duck = this.app.ducks?.get(c.id) || null;
    const key = [c.id, c.mediaId, c.in, c.out, this.pps, c.volume, c.audioFadeIn || 0, c.audioFadeOut || 0, kind,
      globalThis.devicePixelRatio || 1, duck ? duck.length : 0, duck ? duck[Math.floor(duck.length / 2)]?.join(':') : ''].join('|');
    this._waves = this._waves || new Map();
    const hit = this._waves.get(key);
    if (hit && hit.pk === pk) { this._waves.delete(key); this._waves.set(key, hit); return hit.cv; }
    const cv = this._drawWave(c, kind, pk, duck);
    this._waves.set(key, { cv, pk });
    if (this._waves.size > 600) this._waves.delete(this._waves.keys().next().value);
    return cv;
  }

  _drawWave(c, kind, pk, duck) {
    const cssW = Math.max(1, Math.round(this.t2x(clipLength(c))));
    const cssH = kind === 'audio' ? ROW_H.audio - 6 - 20 - 3 : 12;
    const dpr = Math.min(2, globalThis.devicePixelRatio || 1);
    const w = Math.min(8192, Math.round(cssW * dpr)); const h = Math.round(cssH * dpr);
    const cv = el('canvas', 'clip-wave');
    cv.width = w; cv.height = h;
    const g = cv.getContext?.('2d');
    if (!g || !g.fillRect) return cv;
    const step = Math.max(1, Math.round(2 * dpr));
    const bars = waveBars(pk, c.in, c.out, Math.floor(w / step));
    if (c.reverse) bars.reverse();
    const len = clipLength(c);
    g.fillStyle = 'rgba(255,255,255,0.82)';
    for (let i = 0; i < bars.length; i++) {
      // bars follow the level the clip actually plays at, so fades and dips are visible
      const t = (i + 0.5) / bars.length * len;
      const lvl = Math.min(1, c.volume) * soundFade(c, t) * gainAt(duck, t);
      const v = Math.max(dpr / h, bars[i] * lvl);
      const bh = kind === 'audio' ? v * h : v * h;
      const y = kind === 'audio' ? (h - bh) / 2 : h - bh;
      g.fillRect(i * step, y, Math.max(1, step - dpr), bh);
    }
    if (duck && kind === 'audio' && g.beginPath) {
      g.strokeStyle = 'rgba(255, 214, 120, 0.95)';
      g.lineWidth = dpr;
      g.beginPath();
      for (let i = 0; i < duck.length; i++) {
        const x = (duck[i][0] / len) * w; const y = (1 - duck[i][1]) * (h - 2 * dpr) + dpr;
        if (i) g.lineTo(x, y); else g.moveTo(x, y);
      }
      g.stroke();
    }
    return cv;
  }

  updatePlayhead() {
    this.playhead.style.transform = `translateX(${this.t2x(this.app.state.time)}px)`;
  }

  /** Keep the playhead in view while playing. */
  follow() {
    const x = this.t2x(this.app.state.time);
    const s = this.scroll;
    if (x < s.scrollLeft || x > s.scrollLeft + s.clientWidth - 40) s.scrollLeft = Math.max(0, x - 80);
  }

  zoomAt(factor, clientX = null) {
    const s = this.scroll;
    const r = s.getBoundingClientRect();
    const px = clientX === null ? s.clientWidth / 2 : clientX - r.left;
    const tAt = (s.scrollLeft + px) / this.pps;
    this.app.state.pps = Math.min(600, Math.max(2, this.pps * factor));
    this.render();
    s.scrollLeft = Math.max(0, tAt * this.pps - px);
    this.app.onZoom?.();
  }

  zoomToFit() {
    const d = Math.max(5, this.app.duration());
    this.app.state.pps = Math.min(600, Math.max(2, (this.scroll.clientWidth - 40) / d));
    this.render();
    this.scroll.scrollLeft = 0;
    this.app.onZoom?.();
  }

  // ---- pointer editing ------------------------------------------------------------------------
  _snap(t, ignoreId) {
    if (!this.app.state.snap) return { t, snapped: false };
    const s = snapTime(this.p, t, 8 / this.pps, { ignoreId, extra: [this.app.state.time, ...timelineBeats(this.p)] });
    return { t: s, snapped: s !== t };
  }

  _showSnap(t, on) {
    this.snapLine.style.display = on ? 'block' : 'none';
    if (on) this.snapLine.style.transform = `translateX(${this.t2x(t)}px)`;
  }

  _bind() {
    this.scroll.addEventListener('pointerdown', (e) => this._down(e));
    window.addEventListener('pointermove', (e) => this._move(e));
    window.addEventListener('pointerup', (e) => this._up(e));
    this.scroll.addEventListener('wheel', (e) => {
      if (e.ctrlKey || e.metaKey) { e.preventDefault(); this.zoomAt(e.deltaY < 0 ? 1.2 : 1 / 1.2, e.clientX); }
    }, { passive: false });
    this.scroll.addEventListener('scroll', () => { this.heads.scrollTop = this.scroll.scrollTop; });
    // drops from the media bin (or straight from the desktop)
    this.scroll.addEventListener('dragover', (e) => {
      e.preventDefault();
      const row = e.target.closest('.tl-row');
      this.rows.querySelectorAll('.drop-target').forEach((r) => r.classList.remove('drop-target'));
      if (row) row.classList.add('drop-target');
    });
    this.scroll.addEventListener('dragleave', () => this.rows.querySelectorAll('.drop-target').forEach((r) => r.classList.remove('drop-target')));
    this.scroll.addEventListener('drop', (e) => this._drop(e));
  }

  async _drop(e) {
    e.preventDefault();
    this.rows.querySelectorAll('.drop-target').forEach((r) => r.classList.remove('drop-target'));
    const row = e.target.closest('.tl-row');
    const t = this._snap(this.timeAt(e)).t;
    let ids = [];
    const textKey = e.dataTransfer.getData('application/x-rcut-text');
    if (textKey) {
      const tr = row ? findTrack(this.p, row.dataset.track) : null;
      addTitle(this.app, textKey, t, tr && tr.kind === 'video' && !tr.locked ? tr.id : null);
      return;
    }
    const mediaId = e.dataTransfer.getData('application/x-rcut-media');
    if (mediaId) ids = [mediaId];
    else if (e.dataTransfer.files && e.dataTransfer.files.length) ids = await this.app.importFiles([...e.dataTransfer.files]);
    let at = t;
    for (const id of ids) {
      const m = this.p.media[id];
      if (!m) continue;
      let trackId = row ? row.dataset.track : null;
      const tr = trackId ? findTrack(this.p, trackId) : null;
      if (!tr || tr.kind !== trackKindFor(m.kind) || tr.locked) trackId = null;
      const c = addClip(this.p, { mediaId: id, trackId, start: at });
      if (c) at = clipEnd(c);
    }
    if (ids.length) this.app.commit('Add clip');
  }

  _down(e) {
    if (e.button !== 0) return;
    const kf = e.target.closest('[data-kf-time]');
    if (kf) {
      e.stopPropagation(); e.preventDefault();
      const id = kf.closest('.clip')?.dataset.clip;
      if (id && !this.app.state.selection.has(id)) this.app.select([id]);
      this.app.seek(Number(kf.dataset.kfTime));
      this.app._inspClip = null;
      this.app._renderInspector();
      return;
    }
    const flag = e.target.closest('[data-marker]');
    if (flag) {
      e.stopPropagation(); e.preventDefault();
      const m = (this.p.markers || []).find((x) => x.id === flag.dataset.marker);
      if (!m) return;
      this.app.selectMarker?.(m.id);
      this.app.seek(m.t);
      this.drag = { kind: 'marker', id: m.id, x0: e.clientX, t0: this.timeAt(e), m0: m.t, moved: false };
      this.scroll.setPointerCapture?.(e.pointerId);
      return;
    }
    const mark = e.target.closest('[data-cut], [data-cut-add]');
    if (mark) {
      e.stopPropagation();
      e.preventDefault();
      const id = mark.dataset.cut || mark.dataset.cutAdd;
      this.app.state.selection = new Set([id]);
      if (mark.dataset.cutAdd) {
        setTransition(this.p, id, 'fade', 0.6);
        this.app.commit('Add transition');
      } else this.app.changed({ light: true });
      this.app.revealCard?.('transition');
      return;
    }
    const clipEl = e.target.closest('.clip');
    const t = this.timeAt(e);
    const tool = this.app.state.tool;
    if (clipEl) {
      const c = findClip(this.p, clipEl.dataset.clip);
      const tr = c && findTrack(this.p, c.trackId);
      if (!c) return;
      if (tool === 'razor') {
        if (tr.locked) return;
        const at = this._snap(t, c.id).t;
        if (splitClip(this.p, c.id, at)) this.app.commit('Split');
        return;
      }
      if (e.shiftKey || e.ctrlKey || e.metaKey) this.app.toggleSelect(c.id);
      else if (!this.app.state.selection.has(c.id)) this.app.select([c.id]);
      if (tr.locked) return;
      const edge = e.target.dataset.edge || null;
      // the edit tools: ripple and roll work on edges, slip and slide on the clip's body
      let kind = edge ? 'trim' : 'move';
      let other = null;
      if (edge && (tool === 'ripple' || e.altKey)) kind = 'ripple';
      else if (edge && tool === 'roll') {
        other = edge === 'out' ? nextAdjacent(this.p, c)
          : this.p.clips.find((x) => x.id !== c.id && x.trackId === c.trackId && Math.abs(clipEnd(x) - c.start) < 1e-3);
        if (other) kind = 'roll';
      } else if (!edge && tool === 'slip' && !isGenerated(c)) kind = 'slip';
      else if (!edge && tool === 'slide') kind = 'slide';
      // everything on the track as it was, so each move starts from the same place and limits stay predictable
      const snap = new Map(this.p.clips.filter((x) => x.trackId === c.trackId).map((x) => [x.id, { start: x.start, in: x.in, out: x.out }]));
      this.drag = { kind, edge, id: c.id, other: other && other.id, x0: e.clientX, t0: t, start0: c.start,
        in0: c.in, out0: c.out, track0: c.trackId, moved: false, snap };
      this.scroll.setPointerCapture?.(e.pointerId);
      e.preventDefault();
      return;
    }
    // empty space or ruler: move the playhead and scrub
    if (!e.shiftKey) this.app.select([]);
    this.drag = { kind: 'scrub' };
    this.app.seek(t);
    e.preventDefault();
  }

  /** A small label over a clip while slipping it (null hides it). */
  _hint(c, text) {
    let h = this.root.querySelector('.tl-hint');
    if (!c) { h?.remove(); return; }
    if (!h) { h = el('div', 'tl-hint'); this.root.appendChild(h); }
    h.textContent = text;
    const node = this.root.querySelector(`[data-clip="${c.id}"]`);
    const r = node?.getBoundingClientRect?.(); const R = this.root.getBoundingClientRect();
    if (r) { h.style.left = `${r.left - R.left + 6}px`; h.style.top = `${r.top - R.top - 26}px`; }
  }

  _move(e) {
    const d = this.drag;
    if (!d) return;
    const t = this.timeAt(e);
    if (d.kind === 'scrub') { this.app.seek(this._snap(t).t); return; }
    if (d.kind === 'marker') {
      if (Math.abs(e.clientX - d.x0) < 3 && !d.moved) return;
      d.moved = true;
      const s = this._snap(d.m0 + (t - d.t0));
      setMarker(this.p, d.id, { t: s.t });
      this._showSnap(s.t, s.snapped);
      this.app.seek(s.t);
      this.app.changed({ light: true });
      return;
    }
    const c = findClip(this.p, d.id);
    if (!c) return;
    if (Math.abs(e.clientX - d.x0) < 3 && !d.moved) return;
    d.moved = true;
    if (['ripple', 'roll', 'slip', 'slide'].includes(d.kind)) {
      for (const x of this.p.clips) { const o = d.snap.get(x.id); if (o) Object.assign(x, o); }
      const dt = t - d.t0;
      const edgeT0 = d.edge === 'in' ? d.start0 : d.start0 + clipLength(c);
      let at = null;
      if (d.kind === 'ripple') { const s = this._snap(edgeT0 + dt, c.id); rippleTrim(this.p, c.id, d.edge, s.t); at = s.snapped ? s.t : null; }
      if (d.kind === 'roll') {
        const [a, b] = d.edge === 'out' ? [c.id, d.other] : [d.other, c.id];
        const s = this._snap(edgeT0 + dt, c.id);
        const cut = rollEdit(this.p, a, b, s.t);
        at = s.snapped && Math.abs(cut - s.t) < 1e-6 ? s.t : null;
        this.app.seek(cut);
      }
      if (d.kind === 'slip') {
        slipClip(this.p, c.id, -dt);           // drag right: the footage moves right, so earlier frames show
        this._hint(c, `Starts at ${formatTime(c.reverse ? c.out : c.in, this.p.settings.fps)} of the footage`);
      }
      if (d.kind === 'slide') { const s = this._snap(d.start0 + dt, c.id); slideClip(this.p, c.id, s.t); at = s.snapped && Math.abs(c.start - s.t) < 1e-6 ? s.t : null; }
      this._showSnap(at ?? 0, at !== null);
      this.app.changed({ light: true });
      return;
    }
    if (d.kind === 'trim') {
      // restore, then trim from the original edges so clamping is predictable
      c.start = d.start0; c.in = d.in0; c.out = d.out0;
      const edgeT0 = d.edge === 'in' ? d.start0 : d.start0 + (d.out0 - d.in0);
      const s = this._snap(edgeT0 + (t - d.t0), c.id);
      trimClip(this.p, c.id, d.edge, s.t);
      this._showSnap(s.t, s.snapped);
    } else {
      let start = d.start0 + (t - d.t0);
      // snap either edge, whichever is closer to a snap point
      const sA = this._snap(start, c.id);
      const sB = this._snap(start + clipLength(c), c.id);
      let snapAt = null;
      if (sA.snapped && (!sB.snapped || Math.abs(sA.t - start) <= Math.abs(sB.t - start - clipLength(c)))) { start = sA.t; snapAt = sA.t; }
      else if (sB.snapped) { start = sB.t - clipLength(c); snapAt = sB.t; }
      const hit = document.elementFromPoint ? document.elementFromPoint(e.clientX, e.clientY) : null;
      const rowEl = hit && hit.closest ? hit.closest('.tl-row') : null;
      let trackId = d.track0;
      if (rowEl) {
        const tr = findTrack(this.p, rowEl.dataset.track);
        if (tr && !tr.locked && tr.kind === trackKindFor(clipKind(this.p, c))) trackId = tr.id;
      }
      c.start = d.start0; c.trackId = d.track0;
      moveClip(this.p, c.id, start, trackId);
      this._showSnap(snapAt ?? 0, snapAt !== null);
    }
    this.app.changed({ light: true });
  }

  _up() {
    const d = this.drag;
    this.drag = null;
    this._showSnap(0, false);
    this._hint(null);
    if (!d || d.kind === 'scrub') return;
    const names = { trim: 'Trim', move: 'Move', ripple: 'Ripple trim', roll: 'Roll edit', slip: 'Slip', slide: 'Slide', marker: 'Move marker' };
    if (d.moved) this.app.commit(names[d.kind] || 'Edit');
  }
}
