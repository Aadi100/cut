import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createProject, addMedia, addClip, addTrack, clipEnd, validate } from '../js/model.js';
import { speakerTimeline, clipLevels, cameraGroup, largestCameraGroup, switchToSpeaker } from '../js/multicam.js';

// loudness: 100 values a second; `talk` = [[from, to]] when this person speaks, quieter bleed otherwise
function mic(seconds, talk, loud = 150, bleed = 25) {
  const rate = 100; const n = seconds * rate;
  const rms = new Uint8Array(n);
  for (let i = 0; i < n; i++) { const t = i / rate; rms[i] = (talk.some(([a, b]) => t >= a && t < b) ? loud : bleed) + (i % 3); }
  return { rate, duration: seconds, rms, peak: rms };
}

test('the speaker timeline follows whoever is clearly talking, holding short shots and cross-talk', () => {
  const S = (spans, n = 200) => Array.from({ length: n }, (_, i) => (spans.some(([a, b]) => i / 10 >= a && i / 10 < b) ? 1 : 0.1));
  const a = S([[0, 6], [12, 20]]); const b = S([[6, 12], [12.5, 12.7]]);
  const segs = speakerTimeline([a, b]);
  assert.deepEqual(segs.map((s) => s.cam), [0, 1, 0]);
  assert.ok(Math.abs(segs[1].a - 6) < 0.05 && Math.abs(segs[2].a - 12) < 0.05, JSON.stringify(segs));
  // a short interjection doesn't cut
  const quick = speakerTimeline([S([[0, 20]]), S([[8, 8.3]])].map((x, k) => (k === 0 ? x.map((v, i) => (i >= 80 && i < 83 ? 0.1 : v)) : x)));
  assert.equal(quick.length, 1);
  // a new speaker can't take the screen before the current shot is 1.6 s long
  const fast = speakerTimeline([S([[0, 0.5]]), S([[0.5, 20]])]);
  assert.ok(fast[1].a >= 1.6 - 1e-9, JSON.stringify(fast));
  assert.deepEqual(speakerTimeline([[], []]), []);
});

test('two cameras with their own mics: pictures cut to the speaker, every sound keeps playing', () => {
  const p = createProject();
  const A = addMedia(p, { kind: 'video', name: 'host cam.mp4', duration: 20, width: 1920, height: 1080, hasAudio: true });
  const B = addMedia(p, { kind: 'video', name: 'guest cam.mp4', duration: 20, width: 1920, height: 1080, hasAudio: true });
  const top = p.tracks.find((t) => t.kind === 'video');
  const low = p.tracks.filter((t) => t.kind === 'video')[1];
  const ca = addClip(p, { mediaId: A.id, trackId: low.id });
  const cb = addClip(p, { mediaId: B.id, trackId: top.id });
  const peaks = { [A.id]: mic(20, [[0, 7], [13, 20]]), [B.id]: mic(20, [[7, 13]]) };
  assert.deepEqual(cameraGroup(p, ca).map((c) => c.id), [ca.id, cb.id]);
  assert.equal(largestCameraGroup(p).length, 2);
  const lv = clipLevels(ca, peaks[A.id], 0, 20);
  assert.equal(lv.length, 200);
  assert.ok(lv[10] > 0.9 && lv[100] < 0.3);
  const r = switchToSpeaker(p, [ca, cb], (id) => peaks[id]);
  assert.equal(r.switches, 2);
  const pieces = (m) => p.clips.filter((c) => c.mediaId === m.id).sort((x, y) => x.start - y.start);
  assert.deepEqual(pieces(A).map((c) => c.opacity), [1, 0, 1]);
  assert.deepEqual(pieces(B).map((c) => c.opacity), [0, 1, 0]);
  assert.ok(Math.abs(pieces(B)[1].start - 7) < 0.15);
  for (const m of [A, B]) {
    const ps = pieces(m);
    assert.equal(ps[0].start, 0); assert.equal(clipEnd(ps.at(-1)), 20);
    for (let i = 1; i < ps.length; i++) { assert.ok(Math.abs(ps[i].start - clipEnd(ps[i - 1])) < 1e-9); assert.ok(Math.abs(ps[i].in - ps[i - 1].out) < 1e-9); }
    assert.ok(ps.every((c) => c.volume === 1), 'sound untouched');
  }
  assert.deepEqual(validate(p), []);
  assert.equal(switchToSpeaker(p, [ca], () => null), null);
  assert.equal(switchToSpeaker(p, [pieces(A)[0], pieces(B)[0]], () => null), null, 'sound not read yet');
});
