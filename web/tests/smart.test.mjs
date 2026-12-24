import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createProject, addMedia, addClip, clipEnd, trackClips, validate } from '../js/model.js';
import { findPauses, cutPauses, speechLevel, evenVolumes, findBeats, clipBeats, fitToBeats, columnActivity, busiestCentre, smoothPath, reframeClip } from '../js/smart.js';
import { clipAt } from '../js/keys.js';

function talkPeaks(seconds, talk, level = 90) {
  const rate = 100; const n = seconds * rate;
  const rms = new Uint8Array(n); const peak = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    const t = i / rate;
    const on = talk.some(([a, b]) => t >= a && t < b);
    rms[i] = on ? level + (i % 5) : 2; peak[i] = on ? Math.min(255, level * 2) : 4;
  }
  return { rate, duration: seconds, rms, peak };
}

test('pauses are found between words, with breathing room kept', () => {
  const pk = talkPeaks(20, [[1, 4], [6, 9], [9.2, 12], [16, 19]]);
  const pauses = findPauses(pk, 0, 20, { minPause: 0.6, keep: 0.15 });
  const r = (x) => Math.round(x * 100) / 100;
  assert.deepEqual(pauses.map(([a, b]) => [r(a), r(b)]), [[0, 0.85], [4.15, 5.85], [12.15, 15.85], [19.15, 20]]);   // 9 to 9.2 is too short
});

test('cutting pauses removes them and closes the gaps on that track only', () => {
  const p = createProject();
  const v = addMedia(p, { kind: 'video', name: 'talk', duration: 20, width: 1920, height: 1080, hasAudio: true });
  const c = addClip(p, { mediaId: v.id });
  const after = addClip(p, { mediaId: v.id, trackId: c.trackId, start: 20, length: 2 });
  const music = addMedia(p, { kind: 'audio', name: 'm', duration: 60 });
  const mus = addClip(p, { mediaId: music.id, start: 0, length: 30 });
  const pk = talkPeaks(20, [[1, 4], [6, 9], [16, 19]]);
  const pauses = findPauses(pk, c.in, c.out);
  const cut = cutPauses(p, c.id, pauses);
  assert.ok(Math.abs(cut - (0.85 + 1.7 + 6.7 + 0.85)) < 0.05, `cut ${cut}`);
  const left = trackClips(p, c.trackId);
  assert.equal(left.length, 4);                                // three talking pieces and the clip after
  for (let i = 1; i < left.length; i++) assert.ok(Math.abs(left[i].start - clipEnd(left[i - 1])) < 1e-6, 'no gaps');
  assert.ok(Math.abs(left[0].start) < 1e-9 && Math.abs(left[0].in - 0.85) < 1e-6);
  assert.equal(mus.start, 0);                                  // other tracks don't move
  assert.ok(Math.abs(clipEnd(after) - (22 - cut)) < 1e-6);
  assert.deepEqual(validate(p), []);
});

test('voices are brought to the same loudness', () => {
  const p = createProject();
  const loud = addMedia(p, { kind: 'audio', name: 'loud', duration: 10 });
  const quiet = addMedia(p, { kind: 'audio', name: 'quiet', duration: 10 });
  const a = addClip(p, { mediaId: loud.id });
  const b = addClip(p, { mediaId: quiet.id, start: 10 });
  const pks = { [loud.id]: talkPeaks(10, [[1, 9]], 120), [quiet.id]: talkPeaks(10, [[1, 9]], 30) };
  assert.ok(speechLevel(pks[loud.id], 0, 10) > speechLevel(pks[quiet.id], 0, 10));
  const vols = evenVolumes(p, [a.id, b.id], (id) => pks[id]);
  assert.ok(vols.get(a.id) < vols.get(b.id));
  const after = (id, pk) => speechLevel(pk, 0, 10) + 20 * Math.log10(vols.get(id));
  assert.ok(Math.abs(after(a.id, pks[loud.id]) - after(b.id, pks[quiet.id])) < 1.5);
});

test('the beat of a steady click track is found', () => {
  const rate = 100; const secs = 20; const n = rate * secs;
  const rms = new Uint8Array(n); const peak = new Uint8Array(n);
  const bpm = 120; const offset = 0.13;
  for (let i = 0; i < n; i++) {
    const t = i / rate;
    const since = ((t - offset) % (60 / bpm) + 60 / bpm) % (60 / bpm);
    const v = since < 0.06 ? 200 : 30 + 20 * Math.exp(-since * 8);
    rms[i] = v; peak[i] = Math.min(255, v + 30);
  }
  const res = findBeats({ rate, duration: secs, rms, peak });
  assert.ok(Math.abs(res.bpm - 120) < 3, `bpm ${res.bpm}`);
  const first = res.beats.find((b) => b > 1);
  const nearest = Math.round((first - offset) / 0.5) * 0.5 + offset;
  assert.ok(Math.abs(first - nearest) < 0.03, `beat at ${first}`);
  // on a clip that starts at 3 s on the timeline and uses source from 2 s
  const tb = clipBeats({ start: 3, in: 2, out: 6 }, res);
  assert.ok(tb.every((t) => t >= 3 - 1e-6 && t <= 7 + 1e-6) && tb.length >= 7);
});

test('pictures are re-timed so each cut lands on a beat', () => {
  const p = createProject();
  const pics = [0, 1, 2].map((i) => addMedia(p, { kind: 'image', name: `p${i}`, width: 800, height: 600 }));
  const V = p.tracks.find((t) => t.kind === 'video');
  for (const [i, m] of pics.entries()) addClip(p, { mediaId: m.id, trackId: V.id, start: i * 5, length: 5 });
  const beats = Array.from({ length: 20 }, (_, i) => 0.2 + i * 0.5);
  assert.equal(fitToBeats(p, V.id, beats, 4), 3);
  const list = trackClips(p, V.id);
  assert.deepEqual(list.map((c) => [c.start, c.out - c.in].map((x) => Math.round(x * 100) / 100)), [[0.2, 2], [2.2, 2], [4.2, 2]]);
});

test('auto reframe follows the busy side and never shows the edge', () => {
  const w = 40; const h = 10;
  const gray = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 28; x < 36; x++) gray[y * w + x] = (x + y) % 2 ? 255 : 0;   // busy on the right
  const cols = columnActivity(gray, w, h);
  const c = busiestCentre(cols, 9 / 16 * (9 / 16));
  assert.ok(c > 0.6, `centre ${c}`);
  const path = smoothPath([{ t: 0, c: 0.2 }, { t: 1, c: 0.9 }, { t: 2, c: 0.9 }, { t: 3, c: 0.9 }], { speed: 0.25, span: 0.1 });
  for (let i = 1; i < path.length; i++) {                       // the camera never moves faster than asked
    assert.ok(Math.abs(path[i].c - path[i - 1].c) <= 0.25 * (path[i].t - path[i - 1].t) + 1e-9);
  }
  const p = createProject({ width: 1080, height: 1920 });
  const m = addMedia(p, { kind: 'video', name: 'wide', duration: 5, width: 1920, height: 1080 });
  const clip = addClip(p, { mediaId: m.id });
  const n = reframeClip(p, clip, [{ t: 0, c: 0.05 }, { t: 4, c: 0.95 }]);
  assert.equal(n, 2);
  const spare = (1920 * (1920 / 1080) - 1080) / 2;
  assert.ok(Math.abs(clipAt(clip, 0).x - spare) < 1 && Math.abs(clipAt(clip, 4).x + spare) < 1);
});
