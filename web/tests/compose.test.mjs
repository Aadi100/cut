import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createProject, addMedia, addClip } from '../js/model.js';
import { fitRect, fillScale, layersAt, drawFrame, audioPlan, frameSchedule } from '../js/compose.js';

test('fitRect: contain, scale, centre, offset (same numbers as the server test)', () => {
  const r = fitRect(1000, 1000, 1920, 1080, { scale: 0.5, x: 100, y: -50 });
  assert.deepEqual(r, { x: 790, y: 220, w: 540, h: 540 });
  assert.deepEqual(fitRect(1280, 720, 1920, 1080, { scale: 1, x: 0, y: 0 }), { x: 0, y: 0, w: 1920, h: 1080 });
  assert.equal(fillScale(1080, 1920, 1920, 1080), (1920 / 1080) / (1080 / 1920));
});

function scene() {
  const p = createProject({ width: 1920, height: 1080 });
  const v = addMedia(p, { kind: 'video', name: 'v', duration: 10, width: 1280, height: 720, hasAudio: true });
  const s = addMedia(p, { kind: 'video', name: 'silent', duration: 10, width: 640, height: 360, hasAudio: false });
  const img = addMedia(p, { kind: 'image', name: 'i', width: 100, height: 100 });
  const mus = addMedia(p, { kind: 'audio', name: 'm', duration: 30 });
  const V1 = p.tracks.find((t) => t.name === 'Video 1');
  const V2 = p.tracks.find((t) => t.name === 'Video 2');
  const base = addClip(p, { mediaId: v.id, trackId: V1.id });
  const top = addClip(p, { mediaId: img.id, trackId: V2.id, start: 2 });
  const quiet = addClip(p, { mediaId: s.id, trackId: V1.id, start: 10 });
  const music = addClip(p, { mediaId: mus.id, start: 0 });
  return { p, base, top, quiet, music, V1, V2 };
}

test('layersAt orders bottom track first and skips hidden tracks', () => {
  const { p, base, top, V2 } = scene();
  assert.deepEqual(layersAt(p, 3).map((l) => l.clip.id), [base.id, top.id]);
  assert.equal(layersAt(p, 3)[0].srcTime, 3);
  V2.hidden = true;
  assert.deepEqual(layersAt(p, 3).map((l) => l.clip.id), [base.id]);
  assert.deepEqual(layersAt(p, 10).length, 1);        // clip edges: end is exclusive, start inclusive
});

test('drawFrame paints background then layers with opacity', () => {
  const { p, top } = scene();
  top.opacity = 0.25;
  const calls = [];
  const ctx = {
    save() {}, restore() {}, fillRect: (...a) => calls.push(['fill', ...a]),
    set fillStyle(v) { calls.push(['style', v]); }, set globalAlpha(v) { calls.push(['alpha', v]); },
    drawImage: (src, x, y, w, h) => calls.push(['draw', src, x, y, w, h]),
  };
  const res = drawFrame(ctx, p, 3, (layer) => (layer.media.kind === 'image' ? { source: 'IMG', width: 100, height: 100 } : null));
  assert.equal(res.missing, 1);   // the video was not ready
  const draw = calls.find((c) => c[0] === 'draw');
  assert.deepEqual(draw, ['draw', 'IMG', 420, 0, 1080, 1080]);
  assert.ok(calls.some((c) => c[0] === 'alpha' && c[1] === 0.25));
});

test('audioPlan includes sound clips, skips silent videos, pictures and muted tracks', () => {
  const { p, base, music } = scene();
  assert.deepEqual(audioPlan(p).map((a) => a.clipId).sort(), [base.id, music.id].sort());
  p.tracks.find((t) => t.id === music.trackId).muted = true;
  assert.deepEqual(audioPlan(p).map((a) => a.clipId), [base.id]);
});

test('frameSchedule lists each video clip source time per output frame', () => {
  const { p, base, quiet } = scene();
  const s = frameSchedule(p, 10, 12);
  assert.equal(s.frames, 120);
  assert.equal(s.byClip.get(base.id).length, 100);
  assert.equal(s.byClip.get(quiet.id)[0], 0);
  assert.equal(s.byClip.get(base.id)[55], 5.5);
});
