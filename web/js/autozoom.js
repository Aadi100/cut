// Auto zoom for screen recordings: where something small changes on screen (typing, a click, a menu), the
// picture zooms in on it, then eases back out when the whole screen changes or things go quiet. The result is
// ordinary size and position keyframes, so it can be fine-tuned and the server renders it the same way.
import { fitRect } from './compose.js';
import { setKey } from './keys.js';

const LEVEL = 18;          // grey difference that counts as a change
const IDLE = 0.0006;       // share of pixels: less than this changing is "nothing happening"
const BIG = 0.12;          // more than this changing is a page change or a scroll: zoom out
const EASE_IN = 0.45;      // seconds to zoom in or out

/** What changed between two small grey frames: share of pixels and the box around them (0..1). */
export function changeBox(a, b, w, h) {
  let n = 0; let x0 = w; let y0 = h; let x1 = -1; let y1 = -1;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      if (Math.abs(a[i] - b[i]) > LEVEL) { n++; if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
    }
  }
  const share = n / (w * h);
  if (!n) return { share: 0 };
  return { share, cx: (x0 + x1 + 1) / 2 / w, cy: (y0 + y1 + 1) / 2 / h, bw: (x1 - x0 + 1) / w, bh: (y1 - y0 + 1) / h };
}

/**
 * Zoom moments from frames sampled at steady times (source seconds). Returns [{ a, b, cx, cy, zoom }]:
 * zoomed in from a to b around (cx, cy), as shares of the picture.
 */
export function zoomPlan(frames, { maxZoom = 2, minRun = 0.8, gap = 1.6, near = 0.22, endHold = 0.8 } = {}) {
  const steps = [];
  for (let i = 1; i < frames.length; i++) {
    const f0 = frames[i - 1]; const f1 = frames[i];
    if (f0.w !== f1.w || f0.h !== f1.h) continue;
    const c = changeBox(f0.gray, f1.gray, f1.w, f1.h);
    const kind = c.share < IDLE ? 'idle' : c.share > BIG || c.bw * c.bh > 0.3 ? 'big' : 'focus';
    steps.push({ t0: f0.t, t1: f1.t, kind, ...c });
  }
  const runs = [];
  let run = null;
  const close = () => { if (run) runs.push(run); run = null; };
  for (const s of steps) {
    if (s.kind === 'big') { close(); continue; }
    if (s.kind === 'idle') { if (run && s.t1 - run.last > gap) close(); continue; }
    if (run && Math.hypot(s.cx - run.cx, s.cy - run.cy) <= near && s.t0 - run.last <= gap) {
      const k = run.n;
      run.cx = (run.cx * k + s.cx) / (k + 1); run.cy = (run.cy * k + s.cy) / (k + 1);
      run.bw = Math.max(run.bw, s.bw); run.bh = Math.max(run.bh, s.bh);
      run.last = s.t1; run.n += 1;
    } else {
      close();
      run = { a: s.t0, last: s.t1, cx: s.cx, cy: s.cy, bw: s.bw, bh: s.bh, n: 1 };
    }
  }
  close();
  const end = frames.length ? frames[frames.length - 1].t : 0;
  return runs
    .filter((r) => r.last - r.a >= minRun)
    .map((r) => ({
      a: Math.max(frames[0].t, r.a - 0.2), b: Math.min(end, r.last + endHold),
      cx: r.cx, cy: r.cy, zoom: +Math.min(maxZoom, Math.max(1.3, 0.55 / Math.max(r.bw, r.bh, 0.05))).toFixed(2),
    }))
    .filter((z) => z.b - z.a >= 1);
}

/** Position offsets (frame pixels) that put (cx, cy) of the picture in the middle at this size, kept inside. */
export function aim(m, c, W, H, scale, cx, cy) {
  const r = fitRect(m.width, m.height, W, H, { scale, x: 0, y: 0 });
  const room = (size, frame) => Math.max(0, (size - frame) / 2);
  const x = Math.max(-room(r.w, W), Math.min(room(r.w, W), -(cx - 0.5) * r.w));
  const y = Math.max(-room(r.h, H), Math.min(room(r.h, H), -(cy - 0.5) * r.h));
  return { x: Math.round(x) || 0, y: Math.round(y) || 0 };
}

/** Turn a zoom plan into size and position keys on the clip (any old ones are replaced). Returns how many zooms. */
export function applyZoomPlan(p, c, plan) {
  const m = p.media[c.mediaId];
  if (!m || !plan.length) return 0;
  const { width: W, height: H } = p.settings;
  const base = { scale: c.scale ?? 1, x: c.x || 0, y: c.y || 0 };
  c.keys = c.keys || {};
  for (const k of ['scale', 'x', 'y']) delete c.keys[k];
  const lo = c.in; const hi = c.out;
  const key = (s, v) => { const t = Math.min(hi, Math.max(lo, s)); setKey(c, 'scale', t, v.scale); setKey(c, 'x', t, v.x); setKey(c, 'y', t, v.y); };
  plan = plan.map((z) => ({ ...z, a: Math.max(lo, z.a), b: Math.min(hi - EASE_IN, z.b) })).filter((z) => z.b - z.a > EASE_IN * 1.5);
  if (!plan.length) return 0;
  key(lo, base);
  plan.forEach((z, i) => {
    const scale = +(base.scale * z.zoom).toFixed(3);
    const at = { scale, ...aim(m, c, W, H, scale, z.cx, z.cy) };
    const prev = plan[i - 1]; const next = plan[i + 1];
    // close moments pan from one to the next instead of zooming out and in again
    if (!prev || z.a - prev.b > EASE_IN * 2) key(z.a, base);
    key(z.a + EASE_IN, at);
    key(z.b, at);
    if (!next || next.a - z.b > EASE_IN * 2) key(z.b + EASE_IN, base);
  });
  key(hi, base);
  return plan.length;
}
