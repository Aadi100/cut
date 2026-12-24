import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  createProject, addMedia, addClip, clipLength, clipEnd, sourceTime, timeOfSource, setSpeed, setReverse, splitClip,
  trimClip, insertFreeze, setTransition, transitionOf, setClipProps,
} from '../js/model.js';
import { audioPlan, srcTimeAt } from '../js/compose.js';
import { timeStretch, atempoSteps } from '../js/stretch.js';
import { speedToSlider, sliderToSpeed } from '../js/speedui.js';

function scene() {
  const p = createProject();
  const v = addMedia(p, { kind: 'video', name: 'a.mp4', duration: 20, width: 1280, height: 720, hasAudio: true });
  const a = addClip(p, { mediaId: v.id, start: 0, length: 8 });
  const b = addClip(p, { mediaId: v.id, start: 8, length: 4 });
  return { p, v, a, b };
}

test('speed changes the length and pushes later clips along', () => {
  const { p, a, b } = scene();
  setSpeed(p, a.id, 2);
  assert.equal(clipLength(a), 4);
  assert.equal(b.start, 4);
  setSpeed(p, a.id, 0.5);
  assert.equal(clipLength(a), 16);
  assert.equal(b.start, 16);
  setSpeed(p, a.id, 1);
  assert.equal(a.speed, undefined);
  assert.equal(b.start, 8);
  assert.equal(setSpeed(p, a.id, 999).speed, 16);
});

test('source time follows speed and direction, and maps back', () => {
  const { p, a } = scene();
  a.in = 2; a.out = 10;
  setSpeed(p, a.id, 2);
  assert.equal(sourceTime(a, 1), 4);
  assert.equal(timeOfSource(a, 4), 1);
  setReverse(p, a.id, true);
  assert.equal(sourceTime(a, 0), 10);
  assert.equal(sourceTime(a, 1), 8);
  assert.equal(timeOfSource(a, 8), 1);
  assert.equal(srcTimeAt(p, a, 1), 8);
});

test('split and trim of a fast, backwards clip keep the footage in place', () => {
  const { p, a } = scene();
  setSpeed(p, a.id, 2);                 // 0..8 source over 4 s
  setReverse(p, a.id, true);
  const r = splitClip(p, a.id, 1);      // at 1 s the clip shows source 6
  assert.ok(r);
  assert.deepEqual([a.in, a.out, a.start], [6, 8, 0]);
  assert.deepEqual([r.in, r.out, r.start], [0, 6, 1]);
  assert.equal(sourceTime(r, 1), 6);
  assert.equal(clipEnd(r), 4);
});

test('trimming a sped-up clip moves the edge in timeline seconds', () => {
  const { p, a } = scene();
  a.in = 2; setSpeed(p, a.id, 2);       // source 2..8 → 3 s
  trimClip(p, a.id, 'right', 2);        // end at 2 s
  assert.equal(a.out, 6);
  assert.equal(clipLength(a), 2);
});

test('backwards clips drop their transitions', () => {
  const { p, a, b } = scene();
  setTransition(p, b.id, 'dissolve', 0.5);
  assert.ok(transitionOf(p, b));
  setReverse(p, a.id, true);
  assert.equal(b.transition, undefined);
});

test('pictures and titles have no speed', () => {
  const p = createProject();
  const img = addMedia(p, { kind: 'image', name: 'x.png', width: 10, height: 10 });
  const c = addClip(p, { mediaId: img.id, start: 0 });
  assert.equal(setSpeed(p, c.id, 2), null);
  assert.equal(setReverse(p, c.id, true), null);
});

test('the sound plan carries speed, direction and pitch', () => {
  const { p, a } = scene();
  setSpeed(p, a.id, 2); setReverse(p, a.id, true); setClipProps(p, a.id, { keepPitch: false });
  const item = audioPlan(p).find((x) => x.clipId === a.id || x.id === a.id) || audioPlan(p)[0];
  assert.equal(item.len, 4);
  assert.equal(item.speed, 2);
  assert.equal(item.reverse, true);
  assert.equal(item.keepPitch, false);
});

test('freeze frame splits, makes room and holds the still', () => {
  const { p, a, b } = scene();
  const still = addMedia(p, { kind: 'image', name: 'still.png', width: 1280, height: 720 });
  a.x = 40; a.scale = 0.5;
  const s = insertFreeze(p, a.id, 3, still.id, 2, { x: 40, scale: 0.5 });
  assert.equal(s.start, 3);
  assert.equal(clipLength(s), 2);
  assert.equal(s.x, 40);
  assert.equal(s.scale, 0.5);
  assert.equal(clipEnd(a), 3);
  const right = p.clips.find((c) => c.mediaId === a.mediaId && c.id !== a.id && c.id !== b.id);
  assert.equal(right.start, 5);
  assert.equal(right.in, 3);
  assert.equal(b.start, 10);
  // at the very start of a clip it holds the first frame instead of splitting off a sliver
  const s2 = insertFreeze(p, a.id, 0.01, still.id, 1);
  assert.equal(s2.start, 0);
  assert.equal(a.start, 1);
});

test('atempo steps stay between half and double speed', () => {
  assert.deepEqual(atempoSteps(8), [2, 2, 2]);
  assert.deepEqual(atempoSteps(0.25), [0.5, 0.5]);
  assert.deepEqual(atempoSteps(3), [2, 1.5]);
});

test('time stretch changes length but keeps the pitch', () => {
  const sr = 48000; const n = sr;   // 1 s of 440 Hz
  const ch = new Float32Array(n);
  for (let i = 0; i < n; i++) ch[i] = Math.sin((2 * Math.PI * 440 * i) / sr) * 0.5;
  const hz = (x) => {
    const mid = x.subarray(Math.floor(x.length * 0.2), Math.floor(x.length * 0.8));
    let z = 0;
    for (let i = 1; i < mid.length; i++) if ((mid[i - 1] < 0) !== (mid[i] < 0)) z++;
    return z / 2 / (mid.length / sr);
  };
  for (const speed of [2, 0.5]) {
    const [out] = timeStretch([ch], speed, sr);
    assert.ok(Math.abs(out.length - n / speed) < sr * 0.02, `${speed}: ${out.length}`);
    assert.ok(Math.abs(hz(out) - 440) < 12, `${speed}: ${hz(out)} Hz`);
  }
});

test('the speed slider snaps to round speeds', () => {
  assert.equal(sliderToSpeed(speedToSlider(2)), 2);
  assert.equal(sliderToSpeed(speedToSlider(0.25)), 0.25);
  assert.equal(sliderToSpeed(0), 1);
  assert.equal(sliderToSpeed(0.5), 1.41);
});
