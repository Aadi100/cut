// Cutting stretches out of the whole timeline (every unlocked track), closing the gaps.
import { clipEnd, splitAll } from './model.js';

const EPS = 1e-6;

/** Remove [a, b) from every unlocked track and close the gap (markers after it move up too). */
export function removeRange(p, a, b) {
  if (!(b - a > EPS)) return 0;
  splitAll(p, b);
  splitAll(p, a);
  const locked = new Set(p.tracks.filter((t) => t.locked).map((t) => t.id));
  p.clips = p.clips.filter((c) => locked.has(c.trackId) || !(c.start >= a - 1e-4 && clipEnd(c) <= b + 1e-4));
  for (const c of p.clips) if (!locked.has(c.trackId) && c.start >= b - 1e-4) c.start = Math.max(0, c.start - (b - a));
  p.markers = (p.markers || []).filter((m) => m.t < a || m.t >= b).map((m) => (m.t >= b ? { ...m, t: m.t - (b - a) } : m));
  return b - a;
}

export function removeRanges(p, ranges) {
  const merged = [];
  for (const [a, b] of [...ranges].sort((x, y) => x[0] - y[0])) {
    const last = merged[merged.length - 1];
    if (last && a <= last[1] + 0.02) last[1] = Math.max(last[1], b); else merged.push([a, b]);
  }
  let total = 0;
  for (const [a, b] of merged.reverse()) total += removeRange(p, a, b);   // from the end, so earlier times stay valid
  return total;
}

