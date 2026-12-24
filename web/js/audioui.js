// Screens for sound: the Sound card in the clip settings, the level meter, and recording a voiceover.

import { addClip, addTrack, clipLength, findClip, isFree, setClipProps, trackClips } from './model.js';
import { DUCK_DEFAULT, SOUND_TYPES, audible, soundType } from './audio.js';


// ---- clip settings: Sound card ---------------------------------------------------------------------
const slider = (label, attrs, value, { min, max, step = 1, unit = '' }) => `
  <label class="field"><span>${label}</span>
    <input type="range" ${attrs} min="${min}" max="${max}" step="${step}" value="${value}" aria-label="${label}">
    <span class="num"><input type="number" ${attrs} min="${min}" max="${max}" step="${step}" value="${value}" aria-label="${label} value"><em>${unit}</em></span></label>`;

export function soundCardHtml(app, c) {
  const p = app.project;
  const type = soundType(p, c);
  const chips = Object.entries(SOUND_TYPES).map(([k, l]) => `<button class="chip${k === type ? ' on' : ''}" data-snd="${k}">${l}</button>`).join('');
  const len = clipLength(c);
  const fadeMax = Math.max(0.1, Math.min(10, Math.floor(len * 10) / 10));
  let duckHtml = '';
  if (type !== 'voice') {
    const on = Boolean(c.duck?.on);
    const amount = Math.round(c.duck?.amount ?? DUCK_DEFAULT.amount);
    const hasVoice = p.clips.some((x) => x.id !== c.id && audible(p, x) && soundType(p, x) === 'voice');
    const heard = on && app.ducks?.has(c.id);
    const note = !hasVoice ? 'Add a voice clip (a video with speech or a recording) and this sound will get quieter while it plays.'
      : on && !heard ? (app.peaksPending?.() ? 'Listening to your voice clips…' : 'No speech found under this clip yet.')
        : 'Gets quieter while someone speaks, then comes back up smoothly.';
    duckHtml = `<div class="duck-row"><span>Lower under voice</span><label class="switch" title="Make this sound quieter while someone speaks"><input type="checkbox" data-sndact="duck"${on ? ' checked' : ''}><span></span></label></div>
      ${on ? slider('Lower by', 'data-duck="amount"', amount, { min: 3, max: 30, unit: 'dB' }) : ''}
      <p class="card-hint">${note}</p>`;
  }
  return `<section class="insp-card" data-card="sound"><h4>Sound <button data-sndact="reset" title="Full volume, no fades, no dip">Reset</button></h4>
    <div class="chips snd-chips" role="group" aria-label="Kind of sound">${chips}</div>
    ${slider('Volume', 'data-k="volume"', Math.round(c.volume * 100), { min: 0, max: 200, unit: '%' })}
    ${slider('Fade in', 'data-k="audioFadeIn"', c.audioFadeIn || 0, { min: 0, max: fadeMax, step: 0.1, unit: 's' })}
    ${slider('Fade out', 'data-k="audioFadeOut"', c.audioFadeOut || 0, { min: 0, max: fadeMax, step: 0.1, unit: 's' })}
    ${duckHtml}
  </section>`;
}

export function bindSoundCard(app, box, c, rebuild) {
  const p = app.project;
  box.querySelectorAll('[data-snd]').forEach((b) => b.addEventListener('click', () => {
    setClipProps(p, c.id, { soundType: b.dataset.snd });
    if (b.dataset.snd === 'voice') setClipProps(p, c.id, { duck: null });
    app.commit('Kind of sound');
    rebuild();
  }));
  box.querySelectorAll('input[data-duck]').forEach((inp) => {
    inp.addEventListener('input', () => {
      setClipProps(p, c.id, { duck: { amount: Number(inp.value) } });
      box.querySelectorAll('input[data-duck]').forEach((o) => { if (o !== inp) o.value = inp.value; });
      app.refreshSound();
    });
    inp.addEventListener('change', () => app.commit('Change dip'));
  });
  box.querySelectorAll('[data-sndact]').forEach((el) => el.addEventListener(el.type === 'checkbox' ? 'change' : 'click', () => {
    const a = el.dataset.sndact;
    if (a === 'duck') setClipProps(p, c.id, { duck: el.checked ? { amount: c.duck?.amount ?? DUCK_DEFAULT.amount } : null });
    if (a === 'reset') setClipProps(p, c.id, { volume: 1, audioFadeIn: 0, audioFadeOut: 0, duck: null });
    app.commit(a === 'duck' ? 'Lower under voice' : 'Reset sound');
    rebuild();
  }));
}

// ---- level meter ----------------------------------------------------------------------------------------
/** Two thin bars by the transport showing how loud the preview (or the microphone while recording) is. */
export class Meter {
  constructor(root, read) {
    this.root = root;
    this.bars = [...root.querySelectorAll('i')];
    this.read = read;
    this.hold = [0, 0];
    this._tick = this._tick.bind(this);
    this.running = false;
  }

  start() { if (!this.running) { this.running = true; requestAnimationFrame(this._tick); } }
  stop() { this.running = false; this.bars.forEach((b) => { b.style.transform = 'scaleX(0)'; b.classList.remove('hot'); }); }

  _tick() {
    if (!this.running) return;
    const lv = this.read();
    if (lv) {
      lv.slice(0, 2).forEach((v, i) => {
        const db = 20 * Math.log10(Math.max(1e-5, v));
        const x = Math.max(0, Math.min(1, (db + 60) / 60));       // -60 dB .. 0 dB
        this.hold[i] = Math.max(x, this.hold[i] - 0.02);
        this.bars[i].style.transform = `scaleX(${this.hold[i].toFixed(3)})`;
        this.bars[i].classList.toggle('hot', db > -3);
      });
    }
    requestAnimationFrame(this._tick);
  }
}

// ---- recording a voiceover --------------------------------------------------------------------------------
export function pickMime() {
  const MR = globalThis.MediaRecorder;
  if (!MR) return null;
  for (const t of ['audio/webm;codecs=opus', 'audio/mp4;codecs=mp4a.40.2', 'audio/mp4', 'audio/ogg;codecs=opus', 'audio/webm']) {
    if (MR.isTypeSupported?.(t)) return t;
  }
  return '';
}

/** A free audio track at [start, start + len), preferring one named Voiceover; makes one if needed. */
export function voiceTrack(p, start, len = 1) {
  const audio = p.tracks.filter((t) => t.kind === 'audio' && !t.locked);
  const named = audio.filter((t) => /^voiceover/i.test(t.name));
  for (const t of [...named, ...audio.filter((t) => !named.includes(t) && !trackClips(p, t.id).length)]) {
    if (isFree(p, t.id, start, start + len)) return t;
  }
  const t = addTrack(p, 'audio');
  t.name = named.length ? `Voiceover ${named.length + 1}` : 'Voiceover';
  return t;
}

export class VoiceRecorder {
  constructor(app) {
    this.app = app;
    this.state = 'idle';            // idle | counting | recording | saving
    this.stream = null;
  }

  get supported() { return Boolean(navigator.mediaDevices?.getUserMedia) && pickMime() !== null; }

  /** Open the microphone, count down 3-2-1, then record while the timeline plays from the playhead. */
  async start({ withSound = false } = {}) {
    if (this.state !== 'idle') return;
    if (!this.supported) { this.app.toast('This browser can’t record sound. Try Chrome, Edge, Firefox or Safari.'); return; }
    const app = this.app;
    try {
      this.stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
    } catch (e) {
      app.toast(e && e.name === 'NotAllowedError'
        ? 'The browser blocked the microphone. Allow it with the icon in the address bar, then try again.'
        : 'No microphone was found. Plug one in and try again.', 7000);
      return;
    }
    app.player.pause();
    this._micMeter();
    this.state = 'counting';
    app.onRecordState?.('counting');
    for (const n of [3, 2, 1]) {
      app.onRecordState?.('counting', n);
      await new Promise((r) => setTimeout(r, 700));
      if (this.state !== 'counting') return;      // cancelled
    }
    const mime = pickMime();
    this.chunks = [];
    this.rec = new MediaRecorder(this.stream, mime ? { mimeType: mime, audioBitsPerSecond: 128000 } : undefined);
    this.rec.ondataavailable = (e) => { if (e.data && e.data.size) this.chunks.push(e.data); };
    this.rec.onstart = () => {
      // the recording lines up with the timeline from the moment it really starts
      this.at = app.state.time;
      app.player.silent = !withSound;
      if (this.at < app.duration() - 0.05) app.player.play();   // past the end there is nothing to play along to
    };
    this.done = new Promise((r) => { this.rec.onstop = r; });
    this.state = 'recording';
    app.onRecordState?.('recording');
    this.rec.start(1000);
  }

  cancel() {
    if (this.state === 'counting') { this.state = 'idle'; this._close(); this.app.onRecordState?.('idle'); }
  }

  /** Stop, put the recording on the timeline where it started, and select it. Returns the new clip. */
  async stop() {
    if (this.state === 'counting') { this.cancel(); return null; }
    if (this.state !== 'recording') return null;
    const app = this.app;
    this.state = 'saving';
    app.onRecordState?.('saving');
    this.rec.stop();
    await this.done;
    app.player.pause();
    app.player.silent = false;
    this._close();
    const type = (this.rec.mimeType || this.chunks[0]?.type || 'audio/webm').split(';')[0];
    const ext = type.includes('mp4') ? 'm4a' : type.includes('ogg') ? 'ogg' : 'webm';
    const n = Object.values(app.project.media).filter((m) => m.voiceover).length + 1;
    const file = new File(this.chunks, `Voiceover ${n}.${ext}`, { type });
    this.state = 'idle';
    app.onRecordState?.('idle');
    if (!file.size) { app.toast('Nothing was recorded.'); return null; }
    const [id] = await app.importFiles([file], { quiet: true });
    if (!id) return null;
    const p = app.project;
    p.media[id].voiceover = true;
    const len = p.media[id].duration || 1;
    const track = voiceTrack(p, this.at, len);
    const clip = addClip(p, { mediaId: id, trackId: track.id, start: this.at });
    if (clip) {
      app.state.selection = new Set([clip.id]);
      app.commit('Record voiceover');
      app.toast(`Voiceover added to ${track.name}. Music set to “Lower under voice” will dip under it.`);
    }
    return clip ? findClip(p, clip.id) : null;
  }

  _micMeter() {
    try {
      const Ctx = globalThis.AudioContext || globalThis.webkitAudioContext;
      if (!Ctx) return;
      this.mctx = new Ctx();
      const src = this.mctx.createMediaStreamSource(this.stream);
      this.manalyser = this.mctx.createAnalyser();
      this.manalyser.fftSize = 1024;
      src.connect(this.manalyser);
    } catch { this.mctx = null; }
  }

  /** Microphone level 0..1 for the meter (both bars), or null. */
  levels() {
    if (!this.manalyser) return null;
    const buf = new Float32Array(this.manalyser.fftSize);
    this.manalyser.getFloatTimeDomainData(buf);
    let m = 0;
    for (let i = 0; i < buf.length; i++) { const v = Math.abs(buf[i]); if (v > m) m = v; }
    return [m, m];
  }

  _close() {
    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = null;
    this.mctx?.close?.().catch(() => {});
    this.mctx = null; this.manalyser = null;
  }
}
