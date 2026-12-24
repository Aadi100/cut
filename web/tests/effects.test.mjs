import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createProject, addMedia, addClip, setTransition, transitionOf, cuts, setFx, splitClip, moveClip } from '../js/model.js';
import { layersAt, mediaLayers } from '../js/compose.js';
import { colorParams, applyColor, chromaKey, dipWeights, circleA, hasFx, LOOKS, TRANSITIONS } from '../js/effects.js';
import { targetCut, cutMarks } from '../js/fxui.js';

function twoClips() {
  const p = createProject({ width: 640, height: 360 });
  const a = addMedia(p, { kind: 'video', name: 'a', duration: 10, width: 640, height: 360, hasAudio: false });
  const b = addMedia(p, { kind: 'image', name: 'b', width: 100, height: 100 });
  const V1 = p.tracks.find((t) => t.name === 'Video 1');
  const c1 = addClip(p, { mediaId: a.id, trackId: V1.id, start: 0, length: 4 });
  const c2 = addClip(p, { mediaId: b.id, trackId: V1.id, start: 4, length: 3 });
  return { p, c1, c2, V1 };
}

test('the transition list and looks match what the server accepts', () => {
  assert.deepEqual(Object.keys(TRANSITIONS), ['fade', 'fadeblack', 'fadewhite', 'wipeleft', 'wiperight', 'slideleft', 'slideright', 'circleopen']);
  for (const l of Object.values(LOOKS)) for (const v of Object.values(l.fx)) assert.ok(v >= -100 && v <= 100);
});

test('a transition sits on a cut, is centred on it, and is limited by the clip lengths', () => {
  const { p, c1, c2 } = twoClips();
  assert.equal(setTransition(p, c1.id, 'fade'), false);          // nothing ends where the first clip starts
  assert.equal(setTransition(p, c2.id, 'wipeleft', 1), true);
  const tr = transitionOf(p, c2);
  assert.deepEqual([tr.type, tr.dur, tr.t0, tr.t1], ['wipeleft', 1, 3.5, 4.5]);
  c2.transition.dur = 9;
  assert.equal(transitionOf(p, c2).dur, 4);                       // never more than 4 s
  assert.equal(cuts(p).length, 1);
  moveClip(p, c2.id, 5);                                          // a gap: the transition stops playing
  assert.equal(transitionOf(p, c2), null);
  assert.equal(cuts(p).length, 0);
});

test('layersAt gives one transition layer inside the window and plain clips outside it', () => {
  const { p, c1, c2 } = twoClips();
  setTransition(p, c2.id, 'fade', 1);
  assert.deepEqual(layersAt(p, 3).map((l) => l.clip.id), [c1.id]);
  const mid = layersAt(p, 4);
  assert.equal(mid.length, 1);
  assert.equal(mid[0].transition, 'fade');
  assert.ok(Math.abs(mid[0].progress - 0.5) < 1e-9);
  assert.deepEqual(mediaLayers(mid).map((l) => l.clip.id), [c1.id, c2.id]);
  assert.deepEqual(layersAt(p, 4.6).map((l) => l.clip.id), [c2.id]);
});

test('splitting a clip keeps the transition on the left part only', () => {
  const { p, c2 } = twoClips();
  setTransition(p, c2.id, 'fade', 1);
  const right = splitClip(p, c2.id, 5.5);
  assert.ok(c2.transition);
  assert.equal(right && right.transition, undefined);
});

test('colour maths: neutral does nothing, brightness lifts, mono removes colour', () => {
  const px = () => new Uint8ClampedArray([200, 100, 50, 255, 128, 128, 128, 255]);
  assert.deepEqual([...applyColor(px(), {})], [...px()]);
  const { k, i } = colorParams({ brightness: 25 });
  assert.equal(k, 1.25); assert.equal(i, -0);
  const lit = applyColor(px(), { brightness: 25 });
  assert.deepEqual([...lit.slice(4, 7)], [160, 160, 160]);
  const mono = applyColor(px(), { saturation: -100 });
  assert.ok(Math.abs(mono[0] - mono[1]) <= 1 && Math.abs(mono[1] - mono[2]) <= 1);
  const warm = applyColor(px(), { temperature: 50 });
  assert.ok(warm[4] > 128 && warm[6] < 128);                     // grey turns warmer: more red, less blue
});

test('green screen clears the key colour and keeps others', () => {
  const w = 4; const h = 4;
  const d = new Uint8ClampedArray(w * h * 4);
  for (let p = 0; p < w * h; p++) d.set(p % w < 2 ? [0, 177, 64, 255] : [220, 40, 40, 255], p * 4);
  chromaKey(d, w, h, { color: '#00b140', similarity: 0.1, blend: 0.05 });
  assert.equal(d[3], 0);                                          // far left column: keyed out
  assert.equal(d[(3) * 4 + 3], 255);                              // far right column: kept
});

test('setFx keeps values in range and hasFx notices them', () => {
  const { p, c1 } = twoClips();
  assert.equal(hasFx(c1), false);
  setFx(p, c1.id, { brightness: 300, blur: -5 });
  assert.equal(c1.fx.brightness, 100);
  assert.equal(c1.fx.blur, 0);
  assert.equal(hasFx(c1), true);
  setFx(p, c1.id, { key: {} });
  assert.deepEqual(c1.fx.key, { on: true, color: '#00b140', similarity: 0.12, blend: 0.08 });
  setFx(p, c1.id, { key: null });
  assert.equal(c1.fx.key, null);
});

test('dip and circle weights follow ffmpeg (all A at the start, all B at the end)', () => {
  assert.deepEqual(dipWeights(0), { a: 1, b: 0, dip: 0 });
  const end = dipWeights(1);
  assert.equal(end.a, 0); assert.equal(end.b, 1);
  assert.ok(dipWeights(0.5).dip > 0.6 && dipWeights(0.5).a === 0);
  assert.equal(circleA(0, 0), 1);
  assert.equal(circleA(1, 1), 0);
});

test('targetCut picks the selected clip, the clip after it, or the cut nearest the playhead', () => {
  const { p, c1, c2 } = twoClips();
  assert.equal(targetCut(p, c2, 0).id, c2.id);
  assert.equal(targetCut(p, c1, 0).id, c2.id);
  assert.equal(targetCut(p, null, 10).id, c2.id);
  moveClip(p, c2.id, 6);
  assert.equal(targetCut(p, null, 0), null);
});

test('cutMarks shows an add button on a bare cut and a band for a transition', () => {
  const { p, c2, V1 } = twoClips();
  assert.deepEqual(cutMarks(p, V1.id, 10).map((m) => [m.kind, m.left]), [['cut', 40]]);
  setTransition(p, c2.id, 'fade', 1);
  const [m] = cutMarks(p, V1.id, 10);
  assert.deepEqual([m.kind, m.left, m.width, m.label], ['transition', 35, 14, 'Cross dissolve']);
});
