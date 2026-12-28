// Switch cameras to whoever is talking: for a podcast or interview filmed with one camera and one mic per person,
// stacked on the timeline at the same time. Each camera's own sound says when that person speaks; the pictures
// cut to them. Every camera's sound keeps playing: the clips are split at the same moments and the pictures of
// the cameras not in use are hidden (opacity 0), so nothing goes out of sync and one undo puts it all back.
import { clipEnd, isGenerated, splitClip } from './model.js';

const STEP = 0.1;

/**
 * Who is on screen over time, from each camera's loudness (one array per camera, one value per STEP, 0..1,
 * already scaled to that person's own talking level). Returns [{ a, b, cam }] in seconds from 0.
 * A new person takes the screen once they have been clearly the loudest for `hold` seconds and the
 * current shot has lasted at least `minShot`; silence and cross-talk keep the current shot.
 */
export function speakerTimeline(levels, { step = STEP, minShot = 1.6, hold = 0.5, floor = 0.3, ratio = 1.5 } = {}) {
  const n = Math.min(...levels.map((x) => x.length));
  if (!(n > 0)) return [];
  const want = [];
  for (let i = 0; i < n; i++) {
    let best = -1; let bv = 0; let second = 0;
    levels.forEach((l, k) => { const v = l[i]; if (v > bv) { second = bv; bv = v; best = k; } else if (v > second) second = v; });
    want.push(bv >= floor && bv >= ratio * Math.max(second, 1e-6) ? best : -1);
  }
  let cur = want.find((x) => x >= 0) ?? 0;
  let since = 0; let cand = -1; let candFrom = 0;
  const segs = [{ a: 0, cam: cur }];
  for (let i = 0; i < n; i++) {
    const w = want[i];
    if (w < 0 || w === cur) { cand = -1; continue; }
    if (w !== cand) { cand = w; candFrom = i; }
    const shot = (i - since) * step;
    if ((i - candFrom + 1) * step >= hold && shot >= minShot) {
      // the cut lands where they started talking (but never inside the minimum shot)
      const at = Math.max(candFrom, since + Math.ceil(minShot / step));
      segs[segs.length - 1].b = at * step;
      segs.push({ a: at * step, cam: w });
      cur = w; since = at; cand = -1;
    }
  }
  segs[segs.length - 1].b = n * step;
  return segs.filter((s) => s.b - s.a > 1e-9);
}

/** Loudness of a clip's sound over [T0, T1) in STEP windows, scaled so its own speech sits near 1. */
export function clipLevels(c, pk, T0, T1, step = STEP) {
  const out = [];
  const sp = c.speed || 1;
  for (let t = T0; t < T1 - 1e-9; t += step) {
    const s = c.in + (t - c.start) * sp;
    const i0 = Math.max(0, Math.floor(s * pk.rate)); const i1 = Math.min(pk.rms.length, Math.ceil((s + step * sp) * pk.rate));
    let sum = 0; for (let i = i0; i < i1; i++) sum += pk.rms[i];
    out.push(i1 > i0 ? sum / (i1 - i0) : 0);
  }
  const sorted = [...out].sort((a, b) => a - b);
  const ref = sorted[Math.floor(sorted.length * 0.9)] || 1;
  return out.map((v) => Math.min(2, v / ref));
}

/** Video clips with their own sound that overlap `clip` in time on other tracks (the camera group), clip first. */
export function cameraGroup(p, clip) {
  const ok = (c) => !isGenerated(c) && p.media[c.mediaId]?.kind === 'video' && p.media[c.mediaId]?.hasAudio && !(c.volume === 0);
  if (!clip || !ok(clip)) return [];
  const others = p.clips.filter((c) => c.id !== clip.id && c.trackId !== clip.trackId && ok(c)
    && Math.min(clipEnd(c), clipEnd(clip)) - Math.max(c.start, clip.start) >= 3);
  const byTrack = new Map();
  for (const c of others) {
    const ov = Math.min(clipEnd(c), clipEnd(clip)) - Math.max(c.start, clip.start);
    const best = byTrack.get(c.trackId);
    if (!best || ov > best.ov) byTrack.set(c.trackId, { c, ov });
  }
  return others.length ? [clip, ...[...byTrack.values()].map((x) => x.c)].slice(0, 4) : [];
}

/** The biggest camera group in the project (for the AI step). */
export function largestCameraGroup(p) {
  let best = [];
  for (const c of p.clips) { const g = cameraGroup(p, c); if (g.length > best.length) best = g; }
  return best;
}

/**
 * Cut the pictures of a camera group to whoever is talking. Returns { switches, seconds } or null when the
 * sound isn't ready. No undo step is recorded here.
 */
export function switchToSpeaker(p, clips, peaksOf, opts = {}) {
  if (clips.length < 2) return null;
  const T0 = Math.max(...clips.map((c) => c.start)); const T1 = Math.min(...clips.map(clipEnd));
  if (!(T1 - T0 >= 3)) return null;
  const pks = clips.map((c) => peaksOf(c.mediaId));
  if (pks.some((x) => !x)) return null;
  const segs = speakerTimeline(clips.map((c, k) => clipLevels(c, pks[k], T0, T1)), opts);
  if (!segs.length) return null;
  const tracks = clips.map((c) => c.trackId);
  // split every camera at every switch, then show only the active camera in each stretch
  const cuts = segs.slice(1).map((s) => T0 + s.a);
  const owned = (trackId, a, b) => p.clips.filter((x) => x.trackId === trackId && x.start < b - 1e-6 && clipEnd(x) > a + 1e-6 && !isGenerated(x));
  for (const [k, c] of clips.entries()) {
    for (const t of [T0, ...cuts, T1]) {
      const piece = owned(tracks[k], t - 1e-4, t + 1e-4).find((x) => x.mediaId === c.mediaId && x.start < t - 1e-4 && clipEnd(x) > t + 1e-4);
      if (piece) splitClip(p, piece.id, t);
    }
  }
  for (const [k] of clips.entries()) {
    for (const x of owned(tracks[k], T0, T1)) {
      if (x.mediaId !== clips[k].mediaId) continue;
      const mid = (x.start + clipEnd(x)) / 2 - T0;
      const seg = segs.find((s) => mid >= s.a && mid < s.b) || segs[segs.length - 1];
      x.opacity = seg.cam === k ? 1 : 0;
    }
  }
  return { switches: cuts.length, seconds: T1 - T0, cameras: clips.length };
}

