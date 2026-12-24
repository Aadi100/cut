import { test } from 'node:test';
import assert from 'node:assert/strict';
import { frameLayout, shapeDiffers, even, gifSize, EXPORT_PRESETS } from '../js/export.js';
import { GifWriter, medianCut, lzw } from '../js/gif.js';

test('frame layout matches the server (same numbers as tests/test_outputs_real.py)', () => {
  const s = { width: 1920, height: 1080 };
  assert.deepEqual(frameLayout(s, { width: 1080, height: 1920 }, 'fit'),
    { renderW: 1080, renderH: 608, width: 1080, height: 1920, dx: 0, dy: 656, same: false });
  const fill = frameLayout(s, { width: 1080, height: 1920 }, 'fill');
  assert.deepEqual([fill.renderW, fill.renderH, fill.dx, fill.dy], [3414, 1920, -1167, 0]);
  assert.ok(frameLayout(s, { width: 3840, height: 2160 }).same);
  assert.deepEqual([even(5), even(7), even(1)], [6, 8, 2]);
  assert.deepEqual(gifSize(s, 480), { width: 480, height: 270 });
  assert.equal(shapeDiffers(s, EXPORT_PRESETS.youtube), false);
  assert.equal(shapeDiffers(s, EXPORT_PRESETS.square), true);
});

test('median cut finds the colours of a simple picture', () => {
  const px = new Uint8ClampedArray(64 * 4);
  for (let i = 0; i < 64; i++) { const red = i < 32; px.set(red ? [250, 10, 10, 255] : [10, 10, 250, 255], i * 4); }
  const { palette, count } = medianCut(px, 4);
  const cols = [];
  for (let i = 0; i < count; i++) cols.push([...palette.slice(i * 3, i * 3 + 3)]);
  assert.ok(cols.some(([r, , b]) => r > 240 && b < 20));
  assert.ok(cols.some(([r, , b]) => b > 240 && r < 20));
});

test('LZW of a flat picture is small and ends properly', () => {
  const out = lzw(new Uint8Array(10000));
  assert.ok(out.length < 400, String(out.length));
  assert.equal(out[out.length - 1], 0);
});

test('a GIF has the right header, loop block and trailer', () => {
  const g = new GifWriter(4, 2);
  g.addFrame(new Uint8ClampedArray(32).fill(200), 0, 10);
  const b = g.finish();
  assert.equal(String.fromCharCode(...b.slice(0, 6)), 'GIF89a');
  assert.deepEqual([b[6], b[7], b[8], b[9]], [4, 0, 2, 0]);
  assert.ok(String.fromCharCode(...b.slice(0, 40)).includes('NETSCAPE2.0'));
  assert.equal(b[b.length - 1], 0x3b);
});
