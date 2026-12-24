import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createProject, addMedia, addClip, setTransition } from '../js/model.js';
import { cleanCrop, cleanMask, maskAlpha, applyMask, blendOf, inTransition, soft } from '../js/shape.js';
import { drawFrame } from '../js/compose.js';

test('crop is kept sensible', () => {
  assert.equal(cleanCrop({ l: 0, t: 0, r: 0, b: 0 }), null);
  assert.deepEqual(cleanCrop({ l: 0.6, r: 0.45, t: -1, b: 0.1 }), { l: 0.45, t: 0, r: 0.45, b: 0.1 });
  assert.equal(cleanCrop(null), null);
});

test('mask values are kept in range', () => {
  assert.equal(cleanMask({ shape: 'star' }), null);
  const m = cleanMask({ shape: 'rect', x: 9, w: 0, feather: 2, invert: 1 });
  assert.deepEqual(m, { shape: 'rect', x: 1.5, y: 0.5, w: 0.02, h: 0.6, feather: 0.5, invert: true });
});

test('a hard rectangle shows exactly its pixels, inverted it hides them', () => {
  const a = maskAlpha({ shape: 'rect', x: 0.5, y: 0.5, w: 0.5, h: 0.5, feather: 0 }, 8, 8);
  const inside = [...a].filter((v) => v === 255).length;
  assert.equal(inside, 16);
  assert.equal(a[0], 0);
  assert.equal(a[3 * 8 + 3], 255);
  const inv = maskAlpha({ shape: 'rect', x: 0.5, y: 0.5, w: 0.5, h: 0.5, feather: 0, invert: true }, 8, 8);
  assert.equal(inv[0], 255);
  assert.equal(inv[3 * 8 + 3], 0);
});

test('a soft ellipse is solid in the middle and fades at its edge', () => {
  const w = 100; const h = 60;
  const a = maskAlpha({ shape: 'ellipse', x: 0.5, y: 0.5, w: 0.8, h: 0.8, feather: 0.1 }, w, h);
  assert.ok(a[30 * w + 50] > 250);
  assert.ok(a[0] < 5);
  const edge = a[30 * w + 10];            // on the ellipse's left edge (x = 10)
  assert.ok(edge > 100 && edge < 160, String(edge));
  assert.ok(Math.abs(soft(0) - 0.5) < 1e-9);
});

test('applying a mask multiplies alpha', () => {
  const data = new Uint8ClampedArray([10, 20, 30, 200, 10, 20, 30, 255]);
  applyMask(data, new Uint8ClampedArray([128, 0]));
  assert.equal(data[3], 100);
  assert.equal(data[7], 0);
});

test('blend modes are off for clips joined by a transition', () => {
  const p = createProject();
  const v = addMedia(p, { kind: 'video', name: 'a.mp4', duration: 20, width: 640, height: 360 });
  const a = addClip(p, { mediaId: v.id, start: 0, length: 4 });
  const b = addClip(p, { mediaId: v.id, start: 4, length: 4 });
  a.blend = 'screen'; b.blend = 'multiply';
  assert.equal(blendOf(p, a), 'screen');
  setTransition(p, b.id, 'dissolve', 1);
  assert.ok(inTransition(p, a) && inTransition(p, b));
  assert.equal(blendOf(p, a), 'normal');
  assert.equal(blendOf(p, b), 'normal');
  a.blend = 'nonsense';
  assert.equal(blendOf(p, a), 'normal');
});

function recorder() {
  const calls = [];
  const ctx = new Proxy({ calls }, {
    get(t, k) {
      if (k in t) return t[k];
      if (k === 'getImageData') return (x, y, w, h) => ({ data: new Uint8ClampedArray(w * h * 4).fill(255) });
      return (...args) => calls.push([k, ...args.map((a) => (a && a.tag) || a)]);
    },
    set(t, k, v) { calls.push(['set', k, v]); t[k] = v; return true; },
  });
  return ctx;
}

test('the painter crops with a source rectangle and blends with the compositing mode', () => {
  const p = createProject();
  p.settings.width = 100; p.settings.height = 50;
  const img = addMedia(p, { kind: 'image', name: 'x.png', width: 100, height: 50 });
  const c = addClip(p, { mediaId: img.id, start: 0 });
  c.crop = { l: 0.1, t: 0.2, r: 0, b: 0 };
  c.blend = 'multiply';
  const ctx = recorder();
  drawFrame(ctx, p, 0.5, () => ({ source: { tag: 'IMG' }, width: 100, height: 50 }));
  const draw = ctx.calls.find((x) => x[0] === 'drawImage' && x[1] === 'IMG');
  assert.deepEqual(draw.slice(2).map((v) => Math.round(v * 100) / 100), [10, 10, 90, 40, 10, 10, 90, 40]);
  assert.ok(ctx.calls.some((x) => x[0] === 'set' && x[1] === 'globalCompositeOperation' && x[2] === 'multiply'));
});

test('a masked clip is drawn from a scratch picture with the mask in its alpha', () => {
  const p = createProject();
  p.settings.width = 40; p.settings.height = 20;
  const img = addMedia(p, { kind: 'image', name: 'x.png', width: 40, height: 20 });
  const c = addClip(p, { mediaId: img.id, start: 0 });
  c.mask = { shape: 'rect', x: 0.5, y: 0.5, w: 0.5, h: 1, feather: 0 };
  let put = null;
  const scratch = (w, h) => ({ width: w, height: h, tag: 'SCRATCH', getContext: () => ({
    drawImage() {}, getImageData: () => ({ data: new Uint8ClampedArray(w * h * 4).fill(255) }), putImageData: (d) => { put = d; } }) });
  const ctx = recorder();
  drawFrame(ctx, p, 0.5, () => ({ source: { tag: 'IMG' }, width: 40, height: 20 }), { makeCanvas: scratch });
  assert.equal(put.data[3], 0);                       // left edge hidden
  assert.equal(put.data[(10 * 40 + 20) * 4 + 3], 255); // middle shows
  assert.ok(ctx.calls.some((x) => x[0] === 'drawImage' && x[1] === 'SCRATCH'));
});
