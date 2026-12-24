// Crop, masks and blend modes. Pure functions shared by the preview, the browser export and (as formulas) the
// server's ffmpeg filters in app/render.py, so all three agree.
//
//  crop  { l, t, r, b }  fractions of the picture hidden at each edge. The picture stays where it is, like
//                        cropping in Premiere: only its edges disappear.
//  mask  { shape: 'rect' | 'ellipse', x, y, w, h, feather, invert }  x, y = centre and w, h = size, all as
//                        fractions of the picture, so the mask moves and grows with it. feather = soft edge as a
//                        fraction of the picture's shorter side. Inside the shape shows; invert hides it instead.
//  blend 'normal' | 'multiply' | …  how the picture mixes with what is under it (canvas compositing names,
//                        same maths as ffmpeg's blend filter with the lower layers as the first input).

import { clipEnd, transitionOf } from './model.js';

export const BLENDS = {
  normal: 'Normal', multiply: 'Multiply', screen: 'Screen', overlay: 'Overlay',
  darken: 'Darken', lighten: 'Lighten', difference: 'Difference',
};
export const BLEND_HINTS = {
  multiply: 'Darkens: white disappears. Good for paper textures and shadows.',
  screen: 'Lightens: black disappears. Good for light leaks, flares and smoke.',
  overlay: 'Adds contrast and colour from this picture to the one below.',
  darken: 'Keeps whichever is darker, pixel by pixel.',
  lighten: 'Keeps whichever is lighter, pixel by pixel.',
  difference: 'Shows how the two pictures differ. A stylish, odd look.',
};
export const MASK_SHAPES = { rect: 'Rectangle', ellipse: 'Ellipse' };

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const num = (v, d = 0) => (Number.isFinite(Number(v)) ? Number(v) : d);

/** A crop with every edge 0 to 0.45 and at least a tenth of the picture left. Null when nothing is cropped. */
export function cleanCrop(cr) {
  if (!cr) return null;
  const out = {};
  for (const k of ['l', 't', 'r', 'b']) out[k] = clamp(num(cr[k]), 0, 0.45);
  if (out.l + out.r > 0.9) out.r = 0.9 - out.l;
  if (out.t + out.b > 0.9) out.b = 0.9 - out.t;
  for (const k of ['l', 't', 'r', 'b']) out[k] = Math.round(out[k] * 10000) / 10000;
  return out.l || out.t || out.r || out.b ? out : null;
}
export const cropOf = (c) => cleanCrop(c.crop);

export const MASK_DEFAULT = { shape: 'ellipse', x: 0.5, y: 0.5, w: 0.6, h: 0.7, feather: 0.06, invert: false };

export function cleanMask(m) {
  if (!m || !MASK_SHAPES[m.shape]) return null;
  return {
    shape: m.shape,
    x: clamp(num(m.x, 0.5), -0.5, 1.5), y: clamp(num(m.y, 0.5), -0.5, 1.5),
    w: clamp(num(m.w, 0.6), 0.02, 2), h: clamp(num(m.h, 0.6), 0.02, 2),
    feather: clamp(num(m.feather), 0, 0.5),
    invert: Boolean(m.invert),
  };
}
export const maskOf = (c) => cleanMask(c.mask);

/** Smooth step from 0 to 1 around z = 0 (close to the normal curve; the server uses the same formula). */
export const soft = (z) => 1 / (1 + Math.exp(-1.702 * z));

/**
 * How visible each pixel of a w x h picture is under the mask, 0 to 255, row by row. A pixel is judged at its
 * centre. Hard edges when feather is 0.
 */
export function maskAlpha(mask, w, h) {
  const m = cleanMask(mask);
  const out = new Uint8ClampedArray(w * h);
  if (!m) return out.fill(255);
  const sig = m.feather * Math.min(w, h);
  const step = (z) => (sig > 0 ? soft(z / sig) : z >= 0 ? 1 : 0);
  const cx = m.x * w; const cy = m.y * h; const rx = (m.w * w) / 2; const ry = (m.h * h) / 2;
  for (let j = 0; j < h; j++) {
    const py = j + 0.5;
    for (let i = 0; i < w; i++) {
      const px = i + 0.5;
      let a;
      if (m.shape === 'rect') a = step(px - (cx - rx)) * step(cx + rx - px) * step(py - (cy - ry)) * step(cy + ry - py);
      else {
        const dn = Math.hypot((px - cx) / rx, (py - cy) / ry);
        a = step((1 - dn) * Math.min(rx, ry));
      }
      if (m.invert) a = 1 - a;
      out[j * w + i] = Math.round(a * 255);
    }
  }
  return out;
}

const maskCache = new Map();
/** maskAlpha, remembered for the last few sizes and shapes (the preview asks for the same one every frame). */
export function cachedMask(mask, w, h) {
  const key = `${w}x${h}:${JSON.stringify(cleanMask(mask))}`;
  let a = maskCache.get(key);
  if (!a) {
    a = maskAlpha(mask, w, h);
    maskCache.set(key, a);
    if (maskCache.size > 12) maskCache.delete(maskCache.keys().next().value);
  }
  return a;
}

/** Multiply the alpha of RGBA pixels by a mask (as ffmpeg's blend=multiply on the alpha plane does). */
export function applyMask(data, alpha) {
  for (let i = 0, j = 3; i < alpha.length; i++, j += 4) data[j] = Math.floor((data[j] * alpha[i] + 127) / 255);
}

/** A clip's blend mode. Clips joined by a transition always mix normally (on the server they become one picture). */
export function blendOf(p, c) {
  const b = c.blend;
  if (!b || b === 'normal' || !BLENDS[b]) return 'normal';
  if (inTransition(p, c)) return 'normal';
  return b;
}

export function inTransition(p, c) {
  if (c.transition && transitionOf(p, c)) return true;
  const next = p.clips.find((x) => x.trackId === c.trackId && x.id !== c.id && x.transition && Math.abs(x.start - clipEnd(c)) < 1e-3);
  return Boolean(next && transitionOf(p, next));
}

/** True when a clip has any crop, mask or blend mode. */
export const hasShape = (c) => Boolean(cropOf(c) || maskOf(c) || (c.blend && c.blend !== 'normal'));
