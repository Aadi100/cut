// Smart tools: they listen to the sound and look at the picture, then make ordinary edits (cuts, volumes,
// timings, keyframes) that the user can see and undo. No cloud service and no download: everything here runs
// on the waveform data and a few small frames, so it is free and private.

import { clipEnd, clipLength, findClip, isGenerated, rippleDelete, speedOf, splitClip, timeOfSource, trackClips } from './model.js';
import { activeRegions } from './audio.js';
import { fitRect, fillScale } from './compose.js';
import { setKey } from './keys.js';

// ---- pauses -----------------------------------------------------------------------------------------------
/**
 * Pauses in a talking clip: quiet stretches of at least minPause seconds between a and b (source time), each
 * trimmed by `keep` seconds of breathing room on both sides so the cuts don't clip words.
 */
export function findPauses(pk, a, b, { minPause = 0.6, keep = 0.15 } = {}) {
  if (!pk) return [];
  const talk = activeRegions(pk, a, b, { gap: Math.max(0.2, minPause - 2 * keep), min: 0.08 });
  if (!talk.length) return [];
  const gaps = [];
  let prev = a;
  for (const [s, e] of talk) { gaps.push([prev, s]); prev = e; }
  gaps.push([prev, b]);
  return gaps
    .map(([s, e], i) => [s === a && i === 0 ? s : s + keep, e === b && i === gaps.length - 1 ? e : e - keep])
    .filter(([s, e]) => e - s >= Math.max(0.1, minPause - 2 * keep) && e > s);
}

/** Cut pauses (source times) out of a clip and close the gaps on its track. Returns seconds removed. */
export function cutPauses(p, clipId, pauses) {
  const c = findClip(p, clipId);
  if (!c || !pauses.length) return 0;
  const toTimeline = pauses.map(([s, e]) => {
    const a = timeOfSource(c, Math.max(s, c.in)); const b = timeOfSource(c, Math.min(e, c.out));
    return [Math.min(a, b), Math.max(a, b)];
  }).filter(([s, e]) => e - s > 1e-3);
  // split at every boundary, right to left, then remove the pieces that sit inside a pause
  const cuts = [...new Set(toTimeline.flat())].sort((x, y) => y - x);
  for (const t of cuts) {
    const piece = p.clips.find((x) => x.trackId === c.trackId && x.mediaId === c.mediaId && t > x.start + 1e-6 && t < clipEnd(x) - 1e-6);
    if (piece) splitClip(p, piece.id, t);
  }
  const gone = p.clips.filter((x) => x.trackId === c.trackId && x.mediaId === c.mediaId && toTimeline.some(([s, e]) => x.start >= s - 1e-6 && clipEnd(x) <= e + 1e-6));
  const removed = gone.reduce((sum, x) => sum + clipLength(x), 0);
  rippleDelete(p, gone.map((x) => x.id));
  return removed;
}

// ---- even loudness ----------------------------------------------------------------------------------------
/** How loud the speech in a clip is, in dB below full scale (average of the talking parts only). */
export function speechLevel(pk, a, b) {
  if (!pk) return null;
  const parts = activeRegions(pk, a, b);
  let sq = 0; let n = 0;
  for (const [s, e] of parts) {
    for (let i = Math.floor(s * pk.rate); i < Math.min(pk.rms.length, Math.ceil(e * pk.rate)); i++) { const v = pk.rms[i] / 255; sq += v * v; n += 1; }
  }
  if (!n) return null;
  return 10 * Math.log10(sq / n);
}

export const VOICE_TARGET = -20;          // dB: a comfortable speech level that leaves room for music

/** Volumes that bring every clip's speech to the same level. Map clipId -> volume (0.1 .. 2). */
export function evenVolumes(p, clipIds, peaksOf, target = VOICE_TARGET) {
  const out = new Map();
  for (const id of clipIds) {
    const c = findClip(p, id);
    if (!c || isGenerated(c)) continue;
    const lvl = speechLevel(peaksOf(c.mediaId), c.in, c.out);
    if (lvl === null) continue;
    out.set(id, Math.round(Math.min(2, Math.max(0.1, 10 ** ((target - lvl) / 20))) * 100) / 100);
  }
  return out;
}

// ---- beats ------------------------------------------------------------------------------------------------
/**
 * The beat of a piece of music between a and b (source seconds): { bpm, beats: [source seconds] }, or null.
 * Onsets are rises in loudness; the tempo is the spacing that repeats best (60 to 180 beats a minute).
 */
export function findBeats(pk, a = 0, b = Infinity) {
  if (!pk || !pk.rms.length) return null;
  const r = pk.rate;
  const s0 = Math.max(0, Math.floor(a * r)); const s1 = Math.min(pk.rms.length, Math.ceil(Math.min(b, pk.duration || Infinity) * r));
  const n = s1 - s0;
  if (n < r * 4) return null;                         // need a few seconds
  const on = new Float32Array(n);
  for (let i = 1; i < n; i++) on[i] = Math.max(0, pk.rms[s0 + i] - pk.rms[s0 + i - 1]) + 0.5 * Math.max(0, pk.peak[s0 + i] - pk.peak[s0 + i - 1]);
  // take away the slow average so only sudden rises count
  const out = new Float32Array(n);
  let acc = 0; const win = Math.round(r * 0.5);
  for (let i = 0; i < n; i++) { acc += on[i]; if (i >= win) acc -= on[i - win]; out[i] = Math.max(0, on[i] - acc / Math.min(i + 1, win)); }
  let best = null;
  for (let lag = Math.round((60 / 180) * r); lag <= Math.round((60 / 60) * r); lag++) {
    let sum = 0;
    for (let i = lag; i < n; i++) sum += out[i] * out[i - lag];
    const bpm = (60 * r) / lag;
    const score = (sum / (n - lag)) * (1 + 0.15 * Math.exp(-(((bpm - 120) / 40) ** 2)));   // a gentle lean to common tempos
    if (!best || score > best.score) best = { lag, score };
  }
  if (!best || best.score <= 0) return null;
  const lag = best.lag;
  let phase = 0; let phaseScore = -1;
  for (let o = 0; o < lag; o++) {
    let sum = 0;
    for (let i = o; i < n; i += lag) sum += out[i];
    if (sum > phaseScore) { phaseScore = sum; phase = o; }
  }
  const beats = [];
  for (let i = phase; i < n; i += lag) beats.push(Math.round(((s0 + i) / r) * 1000) / 1000);
  return { bpm: Math.round(((60 * r) / lag) * 10) / 10, beats };
}

/** Beats of a music clip on the timeline (timeline seconds), from its media's beat list. */
export function clipBeats(c, beatInfo) {
  if (!beatInfo) return [];
  return beatInfo.beats.filter((s) => s >= c.in - 1e-6 && s <= c.out + 1e-6).map((s) => timeOfSource(c, s)).sort((a, b) => a - b);
}

/**
 * Re-time the pictures and videos on a track so each cut lands on a beat: every clip from `from` on lasts
 * `per` beats (videos only shrink, never past their own length). Returns how many clips changed.
 */
export function fitToBeats(p, trackId, beats, per = 2, from = 0) {
  const list = trackClips(p, trackId).filter((c) => !isGenerated(c) && clipEnd(c) > from + 1e-6);
  if (!list.length || beats.length < 2) return 0;
  // start from the beat nearest the first clip
  let bi = beats.reduce((best, t, i) => (Math.abs(t - list[0].start) < Math.abs(beats[best] - list[0].start) ? i : best), 0);
  let n = 0;
  let t = beats[bi];
  for (const c of list) {
    const m = p.media[c.mediaId];
    const target = bi + per < beats.length ? beats[bi + per] - beats[bi] : (beats[1] - beats[0]) * per;
    const v = speedOf(c);
    const room = m?.kind === 'video' ? Math.max(0.1, ((m.duration || 0) - c.in) / v) : Infinity;
    const len = Math.min(target, room);
    c.start = t;
    c.out = c.in + len * v;
    t += len;
    bi += per;
    n += 1;
  }
  return n;
}

// ---- auto reframe -----------------------------------------------------------------------------------------
/**
 * How much is going on in each column of a small grey frame: edges, plus change since the previous frame.
 * gray: Uint8Array w*h. Returns Float32Array(w).
 */
export function columnActivity(gray, w, h, prev = null) {
  const col = new Float32Array(w);
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      const gx = gray[i + 1] - gray[i - 1]; const gy = gray[i + w] - gray[i - w];
      let v = Math.abs(gx) + Math.abs(gy);
      if (prev) v += 2 * Math.abs(gray[i] - prev[i]);
      col[x] += v;
    }
  }
  return col;
}

/** Where to centre a window `frac` of the width wide over activity columns (0..1 of the width). */
export function busiestCentre(cols, frac) {
  const w = cols.length;
  const win = Math.max(1, Math.round(w * frac));
  let sum = 0;
  for (let i = 0; i < win; i++) sum += cols[i];
  let best = sum; let at = 0;
  for (let i = win; i < w; i++) { sum += cols[i] - cols[i - win]; if (sum > best) { best = sum; at = i - win + 1; } }
  const total = cols.reduce((x, y) => x + y, 0);
  if (total <= 0) return 0.5;
  return (at + win / 2) / w;
}

/**
 * Smooth a list of { t, c } centres into a calm camera path: a short moving average, then a speed limit
 * (at most `speed` widths a second), then only the points where the direction or speed changes.
 */
export function smoothPath(points, { speed = 0.25, span = 2 } = {}) {
  if (!points.length) return [];
  const avg = points.map((p, i) => {
    const near = points.filter((q) => Math.abs(q.t - p.t) <= span / 2);
    return { t: p.t, c: near.reduce((s, q) => s + q.c, 0) / near.length };
  });
  for (let i = 1; i < avg.length; i++) {
    const dt = avg[i].t - avg[i - 1].t;
    const max = speed * dt;
    avg[i].c = avg[i - 1].c + Math.max(-max, Math.min(max, avg[i].c - avg[i - 1].c));
  }
  const keep = [avg[0]];
  for (let i = 1; i < avg.length - 1; i++) {
    const a = keep[keep.length - 1]; const b = avg[i]; const n = avg[i + 1];
    const s1 = (b.c - a.c) / (b.t - a.t); const s2 = (n.c - b.c) / (n.t - b.t);
    if (Math.abs(s1 - s2) > 0.01) keep.push(b);
  }
  if (avg.length > 1) keep.push(avg[avg.length - 1]);
  return keep;
}

/**
 * Make a clip fill the frame and follow a path of centres (source seconds, 0..1 of the picture's width) with
 * horizontal keyframes. Never pans past the picture's edge. Returns the number of keys.
 */
export function reframeClip(p, c, path) {
  const m = p.media[c.mediaId];
  const { width: W, height: H } = p.settings;
  const scale = fillScale(m.width, m.height, W, H);
  const box = fitRect(m.width, m.height, W, H, { scale, x: 0, y: 0 });
  const spare = Math.max(0, (box.w - W) / 2);
  c.scale = Math.round(scale * 10000) / 10000;
  c.x = 0;
  if (c.keys) delete c.keys.x;
  if (spare < 1) return 0;
  let n = 0;
  for (const pt of path) {
    if (pt.t < c.in - 0.5 || pt.t > c.out + 0.5) continue;
    const x = Math.max(-spare, Math.min(spare, (0.5 - pt.c) * box.w));
    setKey(c, 'x', Math.min(c.out, Math.max(c.in, pt.t)), Math.round(x), 'ease');
    n += 1;
  }
  return n;
}

// ---- shots: where the picture changes, how much it moves, how dark it is --------------------------------
/**
 * Split sampled grey frames ({t, gray, w, h}) into shots. A cut is a frame much more different from the one
 * before than usual. Each shot gets its motion (0-1, average change between frames) and brightness (0-1).
 */
export function findShots(frames, { minCut = 0.3, minShot = 0.4 } = {}) {
  if (!frames.length) return [];
  // a cut changes what is in the picture (its mix of light and dark); movement mostly doesn't, so cuts are found
  // from 16-step brightness histograms and motion from pixel changes
  const hist = (g) => { const h = new Float64Array(16); for (let k = 0; k < g.length; k++) h[g[k] >> 4] += 1; for (let i = 0; i < 16; i++) h[i] /= g.length || 1; return h; };
  const hs = frames.map((f) => hist(f.gray));
  const change = [0]; const motion = [0];
  for (let i = 1; i < frames.length; i++) {
    let h = 0;
    for (let j = 0; j < 16; j++) h += Math.abs(hs[i][j] - hs[i - 1][j]);
    change.push(h / 2);
    const a = frames[i - 1].gray; const b = frames[i].gray;
    let d = 0;
    if (a.length === b.length) for (let k = 0; k < a.length; k++) d += Math.abs(a[k] - b[k]); else d = 255 * b.length;
    motion.push(d / (b.length || 1) / 255);
  }
  const sorted = change.slice(1).sort((x, y) => x - y);
  const median = sorted.length ? sorted[sorted.length >> 1] : 0;
  const cutAt = Math.max(minCut, median * 4);
  const bright = frames.map((f) => { let s = 0; for (let k = 0; k < f.gray.length; k++) s += f.gray[k]; return s / (f.gray.length || 1) / 255; });
  const shots = [];
  let from = 0;
  const close = (to) => {
    const ms = motion.slice(from + 1, to + 1);
    shots.push({ start: frames[from].t, end: to + 1 < frames.length ? frames[to + 1].t : frames[to].t,
      motion: ms.length ? ms.reduce((x, y) => x + y, 0) / ms.length : 0,
      bright: bright.slice(from, to + 1).reduce((x, y) => x + y, 0) / (to - from + 1) });
  };
  for (let i = 1; i < frames.length; i++) {
    if (change[i] >= cutAt && frames[i].t - frames[from].t >= minShot) { close(i - 1); from = i; }
  }
  close(frames.length - 1);
  return shots;
}

/** A word for how much a shot moves, for people and for the AI planner. */
export const motionWord = (m) => (m < 0.012 ? 'still' : m < 0.04 ? 'calm' : m < 0.09 ? 'moving' : 'busy');
