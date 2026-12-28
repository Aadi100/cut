// Colour match: make one clip's colour look like another's (brightness, contrast, colour strength and warmth),
// using the same colour settings the editor and the server already apply, so the result is plain slider values
// the user can still change. Works from a few small frames of each clip.
import { colorParams } from './effects.js';
import { isGenerated, setFx } from './model.js';

const KEYS = ['brightness', 'contrast', 'saturation', 'temperature'];
const LIMIT = { brightness: 50, contrast: 50, saturation: 60, temperature: 80 };
const MAX_PIXELS = 1500;

/** A small, even sample of RGB pixels (as a flat Float32Array r,g,b,...) from RGBA frames. */
export function pickPixels(frames, max = MAX_PIXELS) {
  const total = frames.reduce((n, f) => n + f.length / 4, 0);
  const every = Math.max(1, Math.floor(total / max));
  const out = [];
  let k = 0;
  for (const f of frames) {
    for (let p = 0; p < f.length; p += 4, k++) if (k % every === 0) out.push(f[p], f[p + 1], f[p + 2]);
  }
  return Float32Array.from(out);
}

/** What the eye notices: average brightness, contrast (spread), colour strength and warmth. */
export function colorStats(px, fx = null) {
  const n = px.length / 3;
  if (!n) return null;
  let m = null; let k = 1; let i = 0;
  if (fx && KEYS.some((x) => fx[x])) ({ k, i, m } = colorParams(fx));
  let sL = 0; let sL2 = 0; let sS = 0; let sR = 0; let sB = 0;
  for (let p = 0; p < px.length; p += 3) {
    let r = px[p]; let g = px[p + 1]; let b = px[p + 2];
    if (m) {
      r = Math.min(255, Math.max(0, Math.trunc(r * k + i))); g = Math.min(255, Math.max(0, Math.trunc(g * k + i))); b = Math.min(255, Math.max(0, Math.trunc(b * k + i)));
      const r2 = m[0][0] * r + m[0][1] * g + m[0][2] * b; const g2 = m[1][0] * r + m[1][1] * g + m[1][2] * b; const b2 = m[2][0] * r + m[2][1] * g + m[2][2] * b;
      r = Math.min(255, Math.max(0, r2)); g = Math.min(255, Math.max(0, g2)); b = Math.min(255, Math.max(0, b2));
    }
    const L = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    sL += L; sL2 += L * L; sS += Math.max(r, g, b) - Math.min(r, g, b); sR += r; sB += b;
  }
  const L = sL / n;
  return { light: L, spread: Math.sqrt(Math.max(0, sL2 / n - L * L)), colour: sS / n, warmth: (sR - sB) / n };
}

const W = { light: 1, spread: 1.2, colour: 1.4, warmth: 1 };
const distance = (a, b) => Object.keys(W).reduce((s, k) => s + W[k] * (a[k] - b[k]) ** 2, 0);

/** Colour settings that make these pixels look like the target stats. Returns whole numbers, all four keys. */
export function fitColor(px, target) {
  const fx = { brightness: 0, contrast: 0, saturation: 0, temperature: 0 };
  let best = distance(colorStats(px, fx), target);
  for (const step of [16, 8, 4, 2, 1]) {
    for (let moved = true, rounds = 0; moved && rounds < 12; rounds++) {
      moved = false;
      for (const key of KEYS) {
        for (const dir of [1, -1]) {
          const v = fx[key] + dir * step;
          if (Math.abs(v) > LIMIT[key]) continue;
          const tryFx = { ...fx, [key]: v };
          const d = distance(colorStats(px, tryFx), target);
          if (d < best - 1e-6) { best = d; fx[key] = v; moved = true; break; }
        }
      }
    }
  }
  return fx;
}

/** Video and picture clips whose colour can be matched. */
export function matchable(p) {
  return p.clips.filter((c) => !isGenerated(c) && ['video', 'image'].includes(p.media[c.mediaId]?.kind));
}

async function clipPixels(app, c, sample) {
  const m = app.project.media[c.mediaId];
  if (!m) return null;
  const file = await app.getFile(c.mediaId);
  if (!file) return null;
  const len = Math.max(0.1, (c.out ?? m.duration ?? 1) - (c.in ?? 0));
  const times = m.kind === 'image' ? [0] : Array.from({ length: 6 }, (_, k) => +((c.in || 0) + len * ((k + 0.5) / 6)).toFixed(3));
  const frames = await sample(file, times, m);
  const rgba = frames.map((f) => f.rgba).filter(Boolean);
  return rgba.length ? pickPixels(rgba) : null;
}

/**
 * Match clips to a reference clip. Each matched clip gets colour settings (any look on it is replaced);
 * the reference keeps its own. Returns how many clips changed. Doesn't record an undo step.
 */
export async function matchColors(app, refId, ids, { sample } = {}) {
  const p = app.project;
  const ref = p.clips.find((c) => c.id === refId);
  if (!ref) return 0;
  const refPx = await clipPixels(app, ref, sample);
  if (!refPx) return 0;
  const target = colorStats(refPx, ref.fx);
  let n = 0;
  const done = new Map();          // same file and same stretch: same answer
  for (const id of ids) {
    const c = p.clips.find((x) => x.id === id);
    if (!c || c.id === ref.id) continue;
    const key = `${c.mediaId}:${c.in}:${c.out}`;
    let fx = done.get(key);
    if (!fx) {
      const px = await clipPixels(app, c, sample);
      if (!px) continue;
      fx = fitColor(px, target);
      done.set(key, fx);
    }
    setFx(p, c.id, fx);
    delete c.fx.look;
    n += 1;
  }
  return n;
}
