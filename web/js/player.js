// Preview player: plays the timeline on a canvas, using one <video>/<audio> element per clip for frames and
// sound. The picture is painted by the same drawFrame() the exporter uses.

import { drawFrame, fitRect, layersAt, mediaLayers } from './compose.js';
import { clipEnd, findTrack, projectDuration, sourceTime, speedOf } from './model.js';
import { levelAt } from './audio.js';
import { clipAt } from './keys.js';
import { maskOf } from './shape.js';
import { eqNodes } from './clean.js';

const PREROLL = 1.0;     // seconds before a clip starts to get its element ready
const DRIFT = 0.25;      // seconds of drift before a playing element is re-synced

export class Player {
  constructor(canvas, store, getProject, { onTime = () => {}, onState = () => {}, maxPreviewWidth = 1280 } = {}) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d', { alpha: false });
    this.store = store;
    this.getProject = getProject;
    this.onTime = onTime;
    this.onState = onState;
    this.maxPreviewWidth = maxPreviewWidth;
    this.time = 0;
    this.playing = false;
    this.els = new Map();       // clipId -> { el, mediaId, kind }
    this.images = new Map();    // mediaId -> ImageBitmap
    this.selectedId = null;
    this.silent = false;        // true while recording a voiceover without the video's sound
    this.duck = new Map();      // clipId -> gain points of the dip under speech
    this.actx = null;           // Web Audio: lets volumes go above 100% and feeds the level meter
    this.analysers = null;
    this.drawQueued = false;
    this._loop = this._loop.bind(this);
  }

  get duration() { return projectDuration(this.getProject()); }

  resize() {
    const { width: W, height: H } = this.getProject().settings;
    const k = Math.min(1, this.maxPreviewWidth / W);
    const w = Math.round(W * k); const h = Math.round(H * k);
    if (this.canvas.width !== w || this.canvas.height !== h) { this.canvas.width = w; this.canvas.height = h; }
    this.scale = k;
    this.requestDraw();
  }

  /** Make sure every clip has its element (and drop elements for deleted clips). Call after edits. */
  async sync() {
    const p = this.getProject();
    const live = new Set(p.clips.map((c) => c.id));
    for (const [id, e] of this.els) if (!live.has(id)) { e.el.pause(); e.el.removeAttribute('src'); e.el.load(); this.els.delete(id); }
    for (const c of p.clips) {
      const m = p.media[c.mediaId];
      if (!m) continue;
      if (m.kind === 'image') {
        if (!this.images.has(m.id)) {
          this.images.set(m.id, null);
          const f = await this.store.get(m.id);
          if (f) { try { this.images.set(m.id, await createImageBitmap(f)); } catch { /* unreadable */ } }
          this.requestDraw();
        }
        continue;
      }
      const have = this.els.get(c.id);
      if (have && have.mediaId === c.mediaId) continue;
      const url = this.urlFor ? await this.urlFor(m) : await this.store.url(m.id);
      if (!url) continue;
      const el = document.createElement(m.kind === 'audio' ? 'audio' : 'video');
      el.preload = 'auto'; el.playsInline = true; el.crossOrigin = 'anonymous';
      el.src = url;
      el.addEventListener('seeked', () => this.requestDraw());
      el.addEventListener('loadeddata', () => { this._park(c.id); this.requestDraw(); });
      const entry = { el, clipId: c.id, mediaId: c.mediaId, kind: m.kind, gain: null };
      this.els.set(c.id, entry);
      this._route(entry);
    }
    this._apply(false);
    this.requestDraw();
  }

  /** Drop every element and make them again (after switching between originals and editing copies). */
  async reload() {
    for (const e of this.els.values()) { e.el.pause(); e.el.removeAttribute('src'); e.el.load(); }
    this.els.clear();
    await this.sync();
  }

  /** Seek an idle element to where its clip would show at the current time (or its first frame). */
  _park(clipId) {
    const p = this.getProject();
    const c = p.clips.find((x) => x.id === clipId);
    const e = this.els.get(clipId);
    if (!c || !e) return;
    const target = Math.min(Math.max(c.in, sourceTime(c, Math.max(c.start, this.time))), c.out - 0.001);
    if (Math.abs(e.el.currentTime - target) > 0.01) e.el.currentTime = target;
  }

  /** Start Web Audio (needs a click or key press first, so it starts from play()). Safe to call again. */
  _audioStart() {
    if (this.actx === false) return;
    try {
      if (!this.actx) {
        const Ctx = globalThis.AudioContext || globalThis.webkitAudioContext;
        if (!Ctx) { this.actx = false; return; }
        this.actx = new Ctx({ latencyHint: 'interactive' });
        const split = this.actx.createChannelSplitter(2);
        this.bus = this.actx.createGain();
        this.bus.connect(this.actx.destination);
        this.bus.connect(split);
        this.analysers = [0, 1].map((i) => {
          const a = this.actx.createAnalyser();
          a.fftSize = 1024;
          split.connect(a, i);
          return a;
        });
        for (const e of this.els.values()) this._route(e);
      }
      if (this.actx.state === 'suspended') this.actx.resume().catch(() => {});
    } catch { this.actx = false; }
  }

  _route(e) {
    if (!this.actx || e.gain) return;
    try {
      const src = this.actx.createMediaElementSource(e.el);
      e.src = src;
      e.gain = this.actx.createGain();
      src.connect(e.gain).connect(this.bus);
      e.el.volume = 1;
      this._eq(e);
    } catch { e.gain = null; }
  }

  /** Put the clip's voice EQ between its sound and its level, so the preview sounds like the export. */
  _eq(e, clip = null) {
    if (!e.src || !e.gain) return;
    const c = clip || this.getProject().clips.find((x) => x.id === e.clipId);
    const preset = c?.clean?.eq || 'none';
    if (e.eqPreset === preset) return;
    try { e.src.disconnect(); } catch { /* not connected */ }
    if (e.eqNodes) { try { e.eqNodes.last.disconnect(); } catch { /* fine */ } }
    e.eqNodes = eqNodes(this.actx, preset);
    if (e.eqNodes) { e.src.connect(e.eqNodes.first); e.eqNodes.last.connect(e.gain); } else e.src.connect(e.gain);
    e.eqPreset = preset;
  }

  /** Call after a clip's EQ changes. */
  applyEq() { for (const e of this.els.values()) this._eq(e); }

  /** Peak level of the left and right channels right now, 0..1 (for the meter), or null without Web Audio. */
  levels() {
    if (!this.analysers) return null;
    return this.analysers.map((a) => {
      const buf = new Float32Array(a.fftSize);
      a.getFloatTimeDomainData(buf);
      let m = 0;
      for (let i = 0; i < buf.length; i++) { const v = Math.abs(buf[i]); if (v > m) m = v; }
      return m;
    });
  }

  /**
   * J/K/L shuttle: dir 1 plays forwards, -1 backwards; pressing the same way again goes faster (1, 2, 4, 8 times),
   * the other way first slows down to a stop. Backwards and above 2x play without sound.
   */
  shuttle(dir) {
    const r = this.playing ? this.rate : 0;
    let next;
    if (!r || Math.sign(r) !== dir) next = r && Math.abs(r) > 1 ? r / 2 : dir;
    else next = Math.max(-8, Math.min(8, r * 2));
    if (r && Math.sign(r) !== dir && Math.abs(r) === 1) { this.pause(); return 0; }
    this._setRate(next);
    if (!this.playing) this.play();
    return this.rate;
  }

  _setRate(rate) {
    this.rate = rate;
    if (this.playing) { this.wall0 = performance.now(); this.t0 = this.time; }
  }

  play() {
    if (this.playing) return;
    this._audioStart();
    if (!this.rate) this.rate = 1;
    if (this.rate > 0 && this.time >= this.duration - 1e-3) this.time = 0;
    if (this.rate < 0 && this.time <= 1e-3) { this.rate = 1; return; }
    this.playing = true;
    this.wall0 = performance.now();
    this.t0 = this.time;
    this.onState(true);
    requestAnimationFrame(this._loop);
  }

  pause() {
    if (!this.playing) return;
    this.playing = false;
    this.rate = 1;
    for (const e of this.els.values()) e.el.pause();
    this.onState(false);
    this._apply(false);
  }

  toggle() { if (this.playing) this.pause(); else this.play(); }

  seek(t) {
    this.time = Math.max(0, Math.min(t, Math.max(0, this.duration)));
    if (this.playing) { this.wall0 = performance.now(); this.t0 = this.time; }
    this._apply(this.playing);
    this.onTime(this.time);
    this.requestDraw();
  }

  /** Put every element in the right state for this.time. */
  _apply(playing) {
    const p = this.getProject();
    const t = this.time;
    // what each picture shows now, including both sides of a transition
    const shown = new Map();
    for (const l of mediaLayers(layersAt(p, t))) if (l.media && l.media.kind === 'video') shown.set(l.clip.id, l.srcTime);
    for (const c of p.clips) {
      const e = this.els.get(c.id);
      if (!e) continue;
      const tr = findTrack(p, c.trackId);
      const inRange = t >= c.start && t < clipEnd(c);
      const audible = Boolean(tr) && !tr.muted && inRange;      // sound plays only inside the clip itself
      const shuttle = playing ? this.rate || 1 : 1;
      const level = audible && !this.silent && shuttle > 0 && shuttle <= 2 ? levelAt(p, c, t - c.start, this.duck.get(c.id)) : 0;
      if (e.gain) {
        e.gain.gain.setTargetAtTime(level, this.actx.currentTime, 0.012);
        e.el.muted = !audible || level <= 0;
      } else {
        e.el.volume = Math.max(0, Math.min(1, level));
        e.el.muted = !audible || !(level > 0);
      }
      const raw = sourceTime(c, t);
      const target = e.kind === 'video' ? shown.get(c.id) : (inRange ? raw : undefined);
      if (target !== undefined) {
        const frozen = Math.abs(target - raw) > 1e-3;           // held first or last frame in a transition
        const rate = speedOf(c) * shuttle;
        if (playing && !frozen && !c.reverse && rate > 0) {
          // browsers play from 1/16 to 16 times speed; the sound keeps its pitch unless the clip says not to
          if (e.el.playbackRate !== Math.min(16, Math.max(0.0625, rate))) e.el.playbackRate = Math.min(16, Math.max(0.0625, rate));
          e.el.preservesPitch = c.keepPitch !== false;
          if (e.el.paused) { e.el.currentTime = target; e.el.play().catch(() => {}); }
          else if (Math.abs(e.el.currentTime - target) > DRIFT * Math.max(1, rate)) e.el.currentTime = target;
        } else {
          if (!e.el.paused) e.el.pause();
          if (Math.abs(e.el.currentTime - target) > 0.01) e.el.currentTime = target;
        }
      } else {
        if (!e.el.paused) e.el.pause();
        const lead = c.start - t;
        const first = c.reverse ? c.out - 0.001 : c.in;
        if (lead > 0 && lead < PREROLL + 2 && Math.abs(e.el.currentTime - first) > 0.05) e.el.currentTime = first;
      }
    }
  }

  _loop() {
    if (!this.playing) return;
    const t = this.t0 + ((performance.now() - this.wall0) / 1000) * (this.rate || 1);
    const d = this.duration;
    if (t <= 0 && this.rate < 0) {
      this.time = 0;
      this.pause();
      this.onTime(0);
      this.draw();
      return;
    }
    if (t >= d) {
      this.time = d;
      this.pause();
      this.onTime(this.time);
      this.draw();
      return;
    }
    this.time = t;
    this._apply(true);
    this.onTime(t);
    this.draw();
    requestAnimationFrame(this._loop);
  }

  requestDraw() {
    if (this.drawQueued) return;
    this.drawQueued = true;
    requestAnimationFrame(() => { this.drawQueued = false; if (!this.playing) this.draw(); });
  }

  draw() {
    const p = this.getProject();
    const ctx = this.ctx;
    const k = this.canvas.width / p.settings.width;
    ctx.setTransform(k, 0, 0, k, 0, 0);
    const res = drawFrame(ctx, p, this.time, (layer) => {
      if (layer.media.kind === 'image') {
        const b = this.images.get(layer.media.id);
        return b ? { source: b, width: b.width, height: b.height } : null;
      }
      const e = this.els.get(layer.clip.id);
      if (!e || e.el.readyState < 2) return null;
      return { source: e.el, width: e.el.videoWidth, height: e.el.videoHeight };
    }, { pixelScale: k });
    this.lastBoxes = res.boxes;
    // outline the selected clip so it can be dragged on the preview
    const sel = this.selectedRect();
    if (sel) {
      ctx.save();
      ctx.strokeStyle = '#ff8a3d';
      ctx.lineWidth = 2 / k;
      ctx.setLineDash([8 / k, 6 / k]);
      const sc = p.clips.find((x) => x.id === this.selectedId);
      const rot = sc && !sc.type ? clipAt(sc, this.time).rotation || 0 : 0;
      let ox = sel.x; let oy = sel.y;
      if (rot) {
        ctx.translate(sel.x + sel.w / 2, sel.y + sel.h / 2);
        ctx.rotate((rot * Math.PI) / 180);
        ox = -sel.w / 2; oy = -sel.h / 2;
      }
      ctx.strokeRect(ox, oy, sel.w, sel.h);
      // the mask's shape, so it can be lined up with what it should show
      const mk = sc && !sc.type ? maskOf(sc) : null;
      if (mk) {
        ctx.setLineDash([]);
        ctx.strokeStyle = 'rgba(255,255,255,.9)';
        ctx.lineWidth = 1.5 / k;
        const cx = ox + mk.x * sel.w; const cy = oy + mk.y * sel.h; const rx = (mk.w * sel.w) / 2; const ry = (mk.h * sel.h) / 2;
        ctx.beginPath();
        if (mk.shape === 'ellipse') ctx.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2);
        else ctx.rect(cx - rx, cy - ry, rx * 2, ry * 2);
        ctx.stroke();
      }
      ctx.restore();
    }
    ctx.setTransform(1, 0, 0, 1, 0, 0);
  }

  /** Rectangle (in project pixels) of the selected clip if it is on screen now. */
  selectedRect() {
    if (!this.selectedId) return null;
    const p = this.getProject();
    const layer = layersAt(p, this.time).find((l) => l.clip.id === this.selectedId);
    if (!layer) return null;
    if (layer.clip.type) return this.lastBoxes?.[layer.clip.id] || null;
    const { width: W, height: H } = p.settings;
    return fitRect(layer.media.width, layer.media.height, W, H, clipAt(layer.clip, this.time));
  }

  /** Snapshot of the current frame as a PNG blob (for thumbnails and "save frame"). */
  async frameBlob() {
    this.draw();
    return new Promise((res) => this.canvas.toBlob(res, 'image/png'));
  }
}
