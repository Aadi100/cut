import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createProject, addMedia, addClip, validate } from '../js/model.js';
import { applyColor } from '../js/effects.js';
import { pickPixels, colorStats, fitColor, matchColors, matchable } from '../js/colormatch.js';

// a small "scene": a gradient with some colour in it
function scene(w = 64, h = 36) {
  const d = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const p = (y * w + x) * 4;
    d[p] = 40 + x * 2.5; d[p + 1] = 60 + y * 3; d[p + 2] = 90 + ((x + y) % 40); d[p + 3] = 255;
  }
  return d;
}
const graded = (fx) => applyColor(scene(), fx);

test('stats see brightness, spread, colour strength and warmth', () => {
  const base = colorStats(pickPixels([scene()]));
  const brighter = colorStats(pickPixels([graded({ brightness: 20 })]));
  const warmer = colorStats(pickPixels([graded({ temperature: 50 })]));
  const grey = colorStats(pickPixels([graded({ saturation: -100 })]));
  assert.ok(brighter.light > base.light + 10);
  assert.ok(warmer.warmth > base.warmth + 10);
  assert.ok(grey.colour < 3);
  // stats with settings applied equal stats of the graded pixels
  const s1 = colorStats(pickPixels([scene()]), { brightness: 20 });
  assert.ok(Math.abs(s1.light - brighter.light) < 1.5);
});

test('fitting finds settings that undo a different grade', () => {
  const ref = colorStats(pickPixels([scene()]));
  const off = pickPixels([graded({ brightness: -22, temperature: 45, saturation: -30 })]);
  const fx = fitColor(off, ref);
  assert.ok(fx.brightness > 5, `brighter (${fx.brightness})`);
  assert.ok(fx.temperature < -10, `cooler (${fx.temperature})`);
  assert.ok(fx.saturation > 5, `more colour (${fx.saturation})`);
  const after = colorStats(off, fx);
  const before = colorStats(off);
  const gap = (a) => Math.abs(a.light - ref.light) + Math.abs(a.warmth - ref.warmth) + Math.abs(a.colour - ref.colour);
  assert.ok(gap(after) < gap(before) / 4, `${gap(before).toFixed(1)} -> ${gap(after).toFixed(1)}`);
  for (const v of Object.values(fx)) assert.ok(Number.isInteger(v));
});

test('matching clips sets their colour from frames, keeps the reference, and reuses work for the same stretch', async () => {
  const p = createProject();
  const a = addMedia(p, { kind: 'video', name: 'camA.mp4', duration: 10, width: 1920, height: 1080 });
  const b = addMedia(p, { kind: 'video', name: 'camB.mp4', duration: 10, width: 1920, height: 1080 });
  const ca = addClip(p, { mediaId: a.id });
  const cb = addClip(p, { mediaId: b.id, start: 10 });
  const cb2 = addClip(p, { mediaId: b.id, start: 20 });
  cb.fx = { look: 'warm', temperature: 45 };
  const files = { [a.id]: 'A', [b.id]: 'B' };
  let calls = 0;
  const sample = async (file, times) => { calls += 1; return times.map(() => ({ rgba: file === 'A' ? scene() : graded({ brightness: -25, temperature: -40 }) })); };
  const app = { project: p, getFile: async (id) => files[id] };
  assert.equal(matchable(p).length, 3);
  const n = await matchColors(app, ca.id, matchable(p).map((c) => c.id), { sample });
  assert.equal(n, 2);
  assert.equal(calls, 2, 'the reference once, camera B once');
  assert.equal(ca.fx, undefined, 'reference unchanged');
  assert.ok(cb.fx.brightness > 5 && cb.fx.temperature > 10, JSON.stringify(cb.fx));
  assert.equal(cb.fx.look, undefined, 'the old look name goes');
  assert.deepEqual(cb.fx, cb2.fx);
  assert.deepEqual(validate(p), []);
  assert.equal(await matchColors({ project: p, getFile: async () => null }, ca.id, [cb.id], { sample }), 0, 'no files, nothing changes');
});
