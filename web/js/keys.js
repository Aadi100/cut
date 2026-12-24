// Keyframes: size, position, opacity and rotation that change over a clip's length.
//
// clip.keys = { [prop]: [[t, value, ease], ...] } with t in the clip's SOURCE time (like caption cues), so
// trimming and splitting leave every movement where it was on the footage. `ease` shapes the stretch that
// starts at that key. A property with keys ignores its plain value. The server (app/render.py) turns the same
// keys into ffmpeg expressions with the same easing curves.

import { sourceTime } from './model.js';

export const ANIM_PROPS = ['scale', 'x', 'y', 'opacity', 'rotation'];
export const EASES = { ease: 'Smooth', linear: 'Steady', in: 'Speed up', out: 'Slow down', hold: 'Jump' };
const SAME = 1 / 240;            // keys closer than this are the same key

export const PROP_DEFAULT = { scale: 1, x: 0, y: 0, opacity: 1, rotation: 0 };

/** Easing curve for u in 0..1. Kept to plain polynomials so ffmpeg can compute the same numbers. */
export function ease(kind, u) {
  u = Math.min(1, Math.max(0, u));
  if (kind === 'linear') return u;
  if (kind === 'in') return u * u;
  if (kind === 'out') return 1 - (1 - u) * (1 - u);
  if (kind === 'hold') return 0;
  return u * u * (3 - 2 * u);                    // 'ease' (default): slow at both ends
}

export const keysOf = (c, prop) => (c.keys && Array.isArray(c.keys[prop]) && c.keys[prop].length ? c.keys[prop] : null);
export const isAnimated = (c, prop) => Boolean(keysOf(c, prop));
export const hasKeys = (c) => Boolean(c.keys && ANIM_PROPS.some((k) => isAnimated(c, k)));

/** Value of a property at source time s. */
export function valueAt(c, prop, s) {
  const keys = keysOf(c, prop);
  if (!keys) return c[prop] ?? PROP_DEFAULT[prop];
  if (s <= keys[0][0]) return keys[0][1];
  for (let i = 1; i < keys.length; i++) {
    const [ta, va, e] = keys[i - 1]; const [tb, vb] = keys[i];
    if (s < tb) return va + (vb - va) * ease(e || 'ease', (s - ta) / (tb - ta));
  }
  return keys[keys.length - 1][1];
}

/** Every animatable property at timeline time t (for drawing). Clips without keys come back unchanged. */
export function clipAt(c, t) {
  if (!hasKeys(c) && !c.rotation) return c;
  const s = sourceTime(c, t);
  const out = { ...c };
  for (const k of ANIM_PROPS) out[k] = valueAt(c, k, s);
  return out;
}

/** Add or replace the key at source time s. */
export function setKey(c, prop, s, value, easeKind = null) {
  if (!ANIM_PROPS.includes(prop)) return null;
  c.keys = c.keys || {};
  const list = c.keys[prop] || [];
  const i = list.findIndex((k) => Math.abs(k[0] - s) < SAME);
  const e = easeKind || (i >= 0 ? list[i][2] : null) || 'ease';
  if (i >= 0) list[i] = [list[i][0], value, e];
  else list.push([round(s), value, e]);
  list.sort((a, b) => a[0] - b[0]);
  c.keys[prop] = list;
  return c;
}

export function removeKey(c, prop, s) {
  const list = keysOf(c, prop);
  if (!list) return false;
  const i = list.findIndex((k) => Math.abs(k[0] - s) < SAME);
  if (i < 0) return false;
  const [, v] = list[i];
  list.splice(i, 1);
  if (!list.length) { delete c.keys[prop]; c[prop] = v; }      // last key gone: keep its value as the plain one
  if (c.keys && !Object.keys(c.keys).length) delete c.keys;
  return true;
}

/** Stop animating a property: it keeps the value it has at source time s. */
export function clearKeys(c, prop, s) {
  if (!isAnimated(c, prop)) return;
  c[prop] = valueAt(c, prop, s);
  delete c.keys[prop];
  if (!Object.keys(c.keys).length) delete c.keys;
}

export function keyAt(c, prop, s) {
  const list = keysOf(c, prop);
  return list ? list.find((k) => Math.abs(k[0] - s) < SAME) || null : null;
}

/** Turn animation on for a property: one key at s with its current value (plus the plain value is kept). */
export function toggleKey(c, prop, s) {
  if (keyAt(c, prop, s)) { removeKey(c, prop, s); return false; }
  setKey(c, prop, s, valueAt(c, prop, s));
  return true;
}

/** Sorted source times that have a key on any property, inside the part of the source the clip uses. */
export function keyTimes(c) {
  const set = [];
  for (const k of ANIM_PROPS) for (const [t] of keysOf(c, k) || []) if (t >= c.in - SAME && t <= c.out + SAME && !set.some((x) => Math.abs(x - t) < SAME)) set.push(t);
  return set.sort((a, b) => a - b);
}

/** Set the easing of every key at source time s. */
export function setEaseAt(c, s, kind) {
  for (const k of ANIM_PROPS) { const key = keyAt(c, k, s); if (key) key[2] = kind; }
}

/** Drop keys far outside the clip's part of the source, after a trim (keeps one on each side for the curve). */
export function tidyKeys(c) {
  if (!c.keys) return;
  for (const k of Object.keys(c.keys)) {
    const list = c.keys[k];
    const before = list.filter((x) => x[0] < c.in); const after = list.filter((x) => x[0] > c.out);
    c.keys[k] = [...before.slice(-1), ...list.filter((x) => x[0] >= c.in && x[0] <= c.out), ...after.slice(0, 1)];
  }
}

const round = (v) => Math.round(v * 10000) / 10000;

// ---- one-click motions ---------------------------------------------------------------------------------
export const MOTIONS = {
  zoomIn: { label: 'Zoom in', hint: 'Slowly moves closer' },
  zoomOut: { label: 'Zoom out', hint: 'Slowly pulls back' },
  panLeft: { label: 'Pan left', hint: 'Glides to the left' },
  panRight: { label: 'Pan right', hint: 'Glides to the right' },
  popIn: { label: 'Pop in', hint: 'Grows in at the start' },
  drift: { label: 'Drift', hint: 'A gentle zoom with a little turn' },
};

/** Put a ready-made movement on a clip (replacing its keys). W, H: frame size in pixels. */
export function applyMotion(c, kind, W) {
  const a = c.in; const b = c.out; const len = b - a;
  const s0 = c.scale || 1;
  delete c.keys;
  c.rotation = c.rotation || 0;
  if (kind === 'zoomIn') { setKey(c, 'scale', a, s0, 'linear'); setKey(c, 'scale', b, round(s0 * 1.2), 'linear'); }
  else if (kind === 'zoomOut') { setKey(c, 'scale', a, round(s0 * 1.2), 'linear'); setKey(c, 'scale', b, s0, 'linear'); }
  else if (kind === 'panLeft' || kind === 'panRight') {
    c.scale = Math.max(s0, 1.15);
    const dx = Math.round(W * 0.06);
    const [x0, x1] = kind === 'panLeft' ? [dx, -dx] : [-dx, dx];
    setKey(c, 'x', a, x0, 'linear'); setKey(c, 'x', b, x1, 'linear');
  } else if (kind === 'popIn') {
    const d = Math.min(0.45, len / 2);
    setKey(c, 'scale', a, round(s0 * 0.6), 'out'); setKey(c, 'scale', a + d, s0, 'ease');
    setKey(c, 'opacity', a, 0, 'out'); setKey(c, 'opacity', a + d * 0.7, c.opacity ?? 1, 'ease');
  } else if (kind === 'drift') {
    // a little bigger than the frame from the start, so the turned corners never show the background
    setKey(c, 'scale', a, round(s0 * 1.06), 'linear'); setKey(c, 'scale', b, round(s0 * 1.16), 'linear');
    setKey(c, 'rotation', a, -1.5, 'linear'); setKey(c, 'rotation', b, 1.5, 'linear');
  }
  return c;
}
