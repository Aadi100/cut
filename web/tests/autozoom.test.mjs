import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createProject, addMedia, addClip, validate } from '../js/model.js';
import { valueAt } from '../js/keys.js';
import { changeBox, zoomPlan, aim, applyZoomPlan } from '../js/autozoom.js';

const w = 96; const h = 54;
// a screen recording: a steady page; something small changes in a spot while typing; a full page change
function recording() {
  const frames = [];
  let page = 40;
  for (let k = 0; k <= 60; k++) {
    const t = k * 0.25;
    const g = new Uint8Array(w * h).fill(page);
    if (t >= 6 && t < 6.25) page = 200;                         // the page changes at 6 s
    g.fill(page);
    const typing = (x0, y0) => { for (let x = x0; x < x0 + 6 + (k % 4); x++) for (let y = y0; y < y0 + 3; y++) g[y * w + x] = (k % 2 ? 255 : 0); };
    if (t >= 2 && t < 5) typing(10, 8);                          // upper left, 2 to 5 s
    if (t >= 9 && t < 13) typing(70, 40);                        // lower right, 9 to 13 s
    frames.push({ t, gray: g, w, h });
  }
  return frames;
}

test('a small change is found with its box; nothing changing gives nothing', () => {
  const a = new Uint8Array(w * h).fill(50); const b = a.slice();
  assert.equal(changeBox(a, b, w, h).share, 0);
  for (let x = 20; x < 30; x++) b[10 * w + x] = 200;
  const c = changeBox(a, b, w, h);
  assert.ok(c.share > 0 && c.share < 0.01);
  assert.ok(Math.abs(c.cx - 25 / w) < 0.01 && Math.abs(c.cy - 10.5 / h) < 0.01);
});

test('zoom moments follow the typing and skip the page change', () => {
  const plan = zoomPlan(recording());
  assert.equal(plan.length, 2, JSON.stringify(plan));
  const [one, two] = plan;
  assert.ok(one.a >= 1.5 && one.a <= 2.2 && one.b >= 5 && one.b <= 6, JSON.stringify(one));
  assert.ok(one.cx < 0.25 && one.cy < 0.3);
  assert.ok(two.cx > 0.7 && two.cy > 0.7);
  assert.ok(one.zoom >= 1.3 && one.zoom <= 2);
  assert.deepEqual(zoomPlan([]), []);
});

test('zooming in aims at the spot but never shows past the picture edge', () => {
  const m = { width: 1920, height: 1080 };
  assert.deepEqual(aim(m, {}, 1920, 1080, 2, 0.5, 0.5), { x: 0, y: 0 });
  assert.deepEqual(aim(m, {}, 1920, 1080, 2, 0.75, 0.5), { x: -960, y: 0 });
  assert.deepEqual(aim(m, {}, 1920, 1080, 2, 0, 0), { x: 960, y: 540 }, 'kept inside');
});

test('the plan becomes ordinary keyframes on the clip', () => {
  const p = createProject();
  const v = addMedia(p, { kind: 'video', name: 'screen.mp4', duration: 15, width: 1920, height: 1080 });
  const c = addClip(p, { mediaId: v.id });
  const n = applyZoomPlan(p, c, zoomPlan(recording()));
  assert.equal(n, 2);
  assert.equal(valueAt(c, 'scale', 0), 1);
  assert.ok(valueAt(c, 'scale', 3.5) > 1.3, 'zoomed while typing');
  assert.ok(valueAt(c, 'x', 3.5) > 0 && valueAt(c, 'y', 3.5) > 0, 'moved toward the upper left');
  assert.equal(valueAt(c, 'scale', 7.5), 1, 'back out after the page change');
  assert.ok(valueAt(c, 'x', 11) < 0, 'then toward the lower right');
  assert.equal(valueAt(c, 'scale', 15), 1);
  assert.deepEqual(validate(p), []);
  assert.equal(applyZoomPlan(p, c, []), 0);
});
