import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createProject, addMedia, addClip, splitClip, trimClip } from '../js/model.js';
import { ease, valueAt, clipAt, setKey, removeKey, toggleKey, keyTimes, setEaseAt, applyMotion, hasKeys, clearKeys } from '../js/keys.js';
import { drawFrame } from '../js/compose.js';

function oneClip() {
  const p = createProject({ width: 1920, height: 1080 });
  const v = addMedia(p, { kind: 'video', name: 'v', duration: 20, width: 1920, height: 1080, hasAudio: false });
  const c = addClip(p, { mediaId: v.id, start: 10, length: 8 });
  c.in = 2; c.out = 10;                    // shows source 2 s .. 10 s at timeline 10 .. 18
  return { p, c };
}

test('easing curves start at 0, end at 1, and differ in the middle', () => {
  for (const k of ['ease', 'linear', 'in', 'out']) { assert.equal(ease(k, 0), 0); assert.equal(ease(k, 1), 1); }
  assert.equal(ease('linear', 0.5), 0.5);
  assert.equal(ease('ease', 0.5), 0.5);
  assert.ok(ease('in', 0.5) < 0.5 && ease('out', 0.5) > 0.5);
  assert.equal(ease('hold', 0.9), 0);
});

test('keys live in source time: values, ends held, plain value when not animated', () => {
  const { c } = oneClip();
  assert.equal(valueAt(c, 'scale', 5), 1);
  setKey(c, 'scale', 2, 1, 'linear');
  setKey(c, 'scale', 6, 2);
  assert.equal(valueAt(c, 'scale', 4), 1.5);
  assert.equal(valueAt(c, 'scale', 0), 1);
  assert.equal(valueAt(c, 'scale', 9), 2);
  assert.equal(clipAt(c, 12).scale, 1.5);                      // timeline 12 is source 4
  // replacing a key at the same moment keeps its curve
  setEaseAt(c, 2, 'out');
  setKey(c, 'scale', 2, 0.5);
  assert.deepEqual(c.keys.scale[0], [2, 0.5, 'out']);
  assert.deepEqual(keyTimes(c), [2, 6]);
  // removing the last key keeps its value as the plain one
  removeKey(c, 'scale', 2);
  removeKey(c, 'scale', 6);
  assert.equal(c.keys, undefined);
  assert.equal(c.scale, 2);
  assert.equal(toggleKey(c, 'x', 3), true);
  assert.equal(toggleKey(c, 'x', 3), false);
});

test('splitting and trimming leave the movement on the footage', () => {
  const { p, c } = oneClip();
  setKey(c, 'x', 2, 0, 'linear'); setKey(c, 'x', 10, 800, 'linear');
  const before = clipAt(c, 16).x;
  const right = splitClip(p, c.id, 14);
  assert.equal(clipAt(right, 16).x, before);
  trimClip(p, c.id, 'in', 11);
  assert.equal(clipAt(c, 12).x, clipAt({ ...c, in: 2, start: 10 }, 12).x);
});

test('one-click motions make keys at the clip ends', () => {
  const { p, c } = oneClip();
  applyMotion(c, 'zoomIn', p.settings.width);
  assert.ok(Math.abs(clipAt(c, 10).scale - 1) < 1e-9);
  assert.ok(Math.abs(clipAt(c, 18).scale - 1.2) < 1e-9);
  applyMotion(c, 'panLeft', p.settings.width);
  assert.ok(clipAt(c, 10).x > 0 && clipAt(c, 18).x < 0);
  assert.equal(c.keys.scale, undefined);
  applyMotion(c, 'popIn', p.settings.width);
  assert.equal(clipAt(c, 10).opacity, 0);
  assert.equal(clipAt(c, 12).opacity, 1);
  clearKeys(c, 'scale', 5); clearKeys(c, 'opacity', 5);
  assert.equal(hasKeys(c), false);
});

test('drawFrame turns and scales an animated clip', () => {
  const { p, c } = oneClip();
  c.rotation = 30;
  setKey(c, 'scale', 2, 0.5, 'linear');
  const calls = [];
  const ctx = new Proxy({}, { get: (t, k) => (k in t ? t[k] : (...a) => calls.push([k, ...a])), set: (t, k, v) => { t[k] = v; return true; } });
  drawFrame(ctx, p, 12, () => ({ source: {}, width: 1920, height: 1080 }));
  const rot = calls.find((x) => x[0] === 'rotate');
  assert.ok(rot && Math.abs(rot[1] - Math.PI / 6) < 1e-9);
  const img = calls.find((x) => x[0] === 'drawImage');
  assert.deepEqual(img.slice(2), [-480, -270, 960, 540]);
});
