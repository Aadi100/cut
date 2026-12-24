// Sound: waveform data, sound fades, track volume and music that dips under speech ("ducking").
// Pure functions, shared by the preview, the browser export and the server export (which receives the dip as
// a list of gain points, so every engine plays exactly the same levels).

import { clipEnd, clipLength, findTrack, isGenerated, timeOfSource } from './model.js';

export const PEAK_RATE = 100;                 // waveform values per second of sound (one every 10 ms)
export const DUCK_DEFAULT = { amount: 14, attack: 0.25, release: 0.6 };   // dB lower, seconds to go down, back up
export const SOUND_TYPES = { voice: 'Voice', music: 'Music', effects: 'Effects' };

// ---- waveform data ---------------------------------------------------------------------------------
/**
 * Summarise sound into { rate, duration, peak, rms }: for every 10 ms, the loudest sample and the average
 * loudness, each as 0..255. Feed it chunks of channel data in order with add(); finish() returns the result.
 */
export function peakBuilder(sampleRate, rate = PEAK_RATE) {
  const per = sampleRate / rate;
  const peak = []; const rms = [];
  let pos = 0; let max = 0; let sq = 0; let n = 0; let next = per;
  const flush = () => {
    peak.push(Math.min(255, Math.round(max * 255)));
    rms.push(Math.min(255, Math.round(Math.sqrt(sq / Math.max(1, n)) * 255)));
    max = 0; sq = 0; n = 0;
  };
  return {
    /** channels: array of Float32Array (same length). */
    add(channels) {
      const len = channels[0].length;
      const k = channels.length;
      for (let i = 0; i < len; i++) {
        let v = 0;
        for (let c = 0; c < k; c++) v += channels[c][i];
        v /= k;
        const a = Math.abs(v);
        if (a > max) max = a;
        sq += v * v; n += 1;
        pos += 1;
        if (pos >= next) { flush(); next += per; }
      }
    },
    finish() {
      if (n > 0) flush();
      return { rate, duration: pos / sampleRate, peak: Uint8Array.from(peak), rms: Uint8Array.from(rms) };
    },
  };
}

/** Pack waveform data into bytes for storage, and back. */
export function packPeaks(pk) {
  const n = pk.peak.length;
  const buf = new ArrayBuffer(8 + 2 * n);
  const head = new Float32Array(buf, 0, 2);
  head[0] = pk.rate; head[1] = pk.duration;
  new Uint8Array(buf, 8, n).set(pk.peak);
  new Uint8Array(buf, 8 + n, n).set(pk.rms);
  return buf;
}
export function unpackPeaks(buf) {
  const head = new Float32Array(buf, 0, 2);
  const n = (buf.byteLength - 8) / 2;
  return { rate: head[0], duration: head[1], peak: new Uint8Array(buf.slice(8, 8 + n)), rms: new Uint8Array(buf.slice(8 + n)) };
}

/** Bars to draw for a clip: `count` values 0..1 covering source time a..b (the loudest value in each bar). */
export function waveBars(pk, a, b, count) {
  const out = new Float32Array(Math.max(0, count));
  if (!pk || !count) return out;
  const n = pk.peak.length;
  for (let i = 0; i < count; i++) {
    const s = Math.floor((a + (b - a) * (i / count)) * pk.rate);
    const e = Math.max(s + 1, Math.floor((a + (b - a) * ((i + 1) / count)) * pk.rate));
    let m = 0;
    for (let j = Math.max(0, s); j < Math.min(n, e); j++) if (pk.peak[j] > m) m = pk.peak[j];
    out[i] = m / 255;
  }
  return out;
}

// ---- what kind of sound a clip is -----------------------------------------------------------------
/** Voice, music or effects. Videos and recordings count as voice, sound files as music, unless the user says. */
export function soundType(p, c) {
  if (c.soundType && SOUND_TYPES[c.soundType]) return c.soundType;
  const m = p.media[c.mediaId];
  if (m?.voiceover) return 'voice';
  return m?.kind === 'audio' ? 'music' : 'voice';
}

export function trackVolume(track) { return track && Number.isFinite(track.volume) ? Math.min(2, Math.max(0, track.volume)) : 1; }

/** Does this clip make sound in the mix? */
export function audible(p, c) {
  if (isGenerated(c)) return false;
  const m = p.media[c.mediaId];
  const tr = findTrack(p, c.trackId);
  if (!m || !tr || tr.muted || m.kind === 'image') return false;
  if (m.kind === 'video' && !m.hasAudio) return false;
  return c.volume > 0 && trackVolume(tr) > 0;
}

// ---- finding speech ----------------------------------------------------------------------------------
function percentile(arr, q) {
  if (!arr.length) return 0;
  const s = Array.from(arr).sort((x, y) => x - y);
  return s[Math.min(s.length - 1, Math.floor(q * (s.length - 1)))];
}

/**
 * Stretches of a sound (source seconds between a and b) that are clearly louder than its quiet parts: where
 * someone is talking in a voice clip. Short gaps (breaths, pauses between words) are bridged.
 */
const regionCache = new WeakMap();
export function activeRegions(pk, a, b, opts = {}) {
  if (!pk) return [];
  let m = regionCache.get(pk);
  if (!m) { m = new Map(); regionCache.set(pk, m); }
  const key = `${a}|${b}|${opts.gap ?? ''}|${opts.min ?? ''}`;
  if (!m.has(key)) {
    if (m.size > 200) m.clear();
    m.set(key, findRegions(pk, a, b, opts));
  }
  return m.get(key).map((r) => [...r]);
}

function findRegions(pk, a, b, { gap = 0.35, min = 0.12 } = {}) {
  const s = Math.max(0, Math.floor(a * pk.rate)); const e = Math.min(pk.rms.length, Math.ceil(b * pk.rate));
  if (e <= s) return [];
  const vals = pk.rms.subarray(s, e);
  const floor = percentile(vals, 0.1); const loud = percentile(vals, 0.95);
  const thr = Math.max(4, floor + 0.25 * (loud - floor));          // 4/255 = very quiet: never call hiss speech
  if (loud < 6) return [];
  const raw = [];
  let start = -1;
  for (let i = 0; i <= vals.length; i++) {
    const on = i < vals.length && vals[i] >= thr;
    if (on && start < 0) start = i;
    if (!on && start >= 0) { raw.push([(s + start) / pk.rate, (s + i) / pk.rate]); start = -1; }
  }
  const merged = [];
  for (const r of raw) {
    const last = merged[merged.length - 1];
    if (last && r[0] - last[1] <= gap) last[1] = r[1]; else merged.push([...r]);
  }
  return merged.filter((r) => r[1] - r[0] >= min);
}

/** Merge overlapping [start, end] pairs. */
export function mergeRegions(list) {
  const s = [...list].sort((x, y) => x[0] - y[0]);
  const out = [];
  for (const r of s) {
    const last = out[out.length - 1];
    if (last && r[0] <= last[1]) last[1] = Math.max(last[1], r[1]); else out.push([r[0], r[1]]);
  }
  return out;
}

/** Where speech is heard on the timeline: from every audible voice clip whose waveform is known. */
export function speechOnTimeline(p, peaksOf) {
  const all = [];
  for (const c of p.clips) {
    if (!audible(p, c) || soundType(p, c) !== 'voice') continue;
    const pk = peaksOf(c.mediaId);
    for (const [s, e] of activeRegions(pk, c.in, c.out)) { const a = timeOfSource(c, s); const b = timeOfSource(c, e); all.push([Math.min(a, b), Math.max(a, b)]); }
  }
  return mergeRegions(all);
}

// ---- levels over time ----------------------------------------------------------------------------------
export const dbToGain = (db) => 10 ** (db / 20);

/**
 * The dip for a music clip that ducks: gain points [[t, g], ...] in the clip's own time (0 = its start), g = 1
 * normally and dbToGain(-amount) while speech plays, with smooth ramps down before and up after it.
 * Null when the clip doesn't duck or no speech overlaps it.
 */
export function duckPoints(c, speech, opts = {}) {
  if (!c.duck || !c.duck.on) return null;
  const { amount, attack, release } = { ...DUCK_DEFAULT, ...c.duck, ...opts };
  const low = dbToGain(-Math.abs(amount));
  const len = clipLength(c);
  const t0 = c.start; const t1 = clipEnd(c);
  const shapes = speech.filter(([s, e]) => e + release > t0 && s - attack < t1)
    .map(([s, e]) => [s - attack - t0, s - t0, e - t0, e + release - t0]);
  if (!shapes.length) return null;
  const shape = (sh, t) => {
    if (t <= sh[0] || t >= sh[3]) return 1;
    if (t < sh[1]) return 1 - (1 - low) * ((t - sh[0]) / (sh[1] - sh[0]));
    if (t <= sh[2]) return low;
    return low + (1 - low) * ((t - sh[2]) / (sh[3] - sh[2]));
  };
  const gainAt = (t) => shapes.reduce((g, sh) => Math.min(g, shape(sh, t)), 1);
  const ts = new Set([0, len]);
  for (const sh of shapes) for (const x of sh) if (x > 0 && x < len) ts.add(x);
  const pts = [...ts].sort((x, y) => x - y).map((t) => [round(t, 4), round(gainAt(t), 4)]);
  // drop points in the middle of a straight line
  const out = [];
  for (let i = 0; i < pts.length; i++) {
    const a = out[out.length - 1]; const b = pts[i]; const n = pts[i + 1];
    if (a && n && a[1] === b[1] && b[1] === n[1]) continue;
    out.push(b);
  }
  return out;
}

const round = (v, d) => Math.round(v * 10 ** d) / 10 ** d;

/** Value of gain points at local time t (linear between points, held at the ends). */
export function gainAt(points, t) {
  if (!points || !points.length) return 1;
  if (t <= points[0][0]) return points[0][1];
  for (let i = 1; i < points.length; i++) {
    const [ta, ga] = points[i - 1]; const [tb, gb] = points[i];
    if (t <= tb) return tb > ta ? ga + (gb - ga) * ((t - ta) / (tb - ta)) : gb;
  }
  return points[points.length - 1][1];
}

/** Sound fade multiplier at local time t (linear, like ffmpeg's afade). */
export function soundFade(c, t) {
  const len = clipLength(c);
  let g = 1;
  const fi = Math.min(c.audioFadeIn || 0, len); const fo = Math.min(c.audioFadeOut || 0, len);
  if (fi > 0 && t < fi) g *= Math.max(0, t / fi);
  if (fo > 0 && t > len - fo) g *= Math.max(0, (len - t) / fo);
  return g;
}

/** Everything that sets a clip's level at local time t: volume, track volume, fades and the dip. */
export function levelAt(p, c, t, duck = null) {
  return c.volume * trackVolume(findTrack(p, c.trackId)) * soundFade(c, t) * gainAt(duck, t);
}

/** Dips for every ducking clip: Map clipId -> points (only clips that actually dip). */
export function duckMap(p, peaksOf) {
  const speech = speechOnTimeline(p, peaksOf);
  const out = new Map();
  if (!speech.length) return out;
  for (const c of p.clips) {
    if (!audible(p, c) || !c.duck?.on) continue;
    const pts = duckPoints(c, speech);
    if (pts) out.set(c.id, pts);
  }
  return out;
}
