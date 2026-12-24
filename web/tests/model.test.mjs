import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  createProject, addMedia, addClip, splitClip, trimClip, moveClip, rippleDelete, deleteClips, snapTime,
  projectDuration, clipEnd, validate, splitAll, addTrack, removeTrack, setClipProps, formatTime, trimBounds,
  isFree, normalize,
} from '../js/model.js';

function setup() {
  const p = createProject({ width: 1920, height: 1080, fps: 30 });
  const v = addMedia(p, { kind: 'video', name: 'a.mp4', duration: 10, width: 1280, height: 720, hasAudio: true });
  const img = addMedia(p, { kind: 'image', name: 'logo.png', width: 500, height: 500 });
  const mus = addMedia(p, { kind: 'audio', name: 'song.mp3', duration: 60 });
  const V1 = p.tracks.find((t) => t.name === 'Video 1');
  const V2 = p.tracks.find((t) => t.name === 'Video 2');
  return { p, v, img, mus, V1, V2 };
}

test('new project has two video and two audio tracks, video tracks on top', () => {
  const p = createProject();
  assert.deepEqual(p.tracks.map((t) => t.kind), ['video', 'video', 'audio', 'audio']);
  assert.deepEqual(validate(p), []);
});

test('addClip puts video on the bottom video track, music on an audio track, pictures last 5 s', () => {
  const { p, v, img, mus, V1 } = setup();
  const a = addClip(p, { mediaId: v.id });
  assert.equal(a.trackId, V1.id);
  assert.equal(a.out, 10);
  const b = addClip(p, { mediaId: img.id, start: 2 });
  assert.equal(p.tracks.find((t) => t.id === b.trackId).name, 'Video 2');   // V1 is busy at 2 s
  assert.equal(b.out - b.in, 5);
  const c = addClip(p, { mediaId: mus.id });
  assert.equal(p.tracks.find((t) => t.id === c.trackId).kind, 'audio');
  assert.equal(projectDuration(p), 60);
  assert.deepEqual(validate(p), []);
});

test('a clip added onto a busy track moves to the next free spot', () => {
  const { p, v, V1 } = setup();
  addClip(p, { mediaId: v.id, trackId: V1.id });
  const b = addClip(p, { mediaId: v.id, trackId: V1.id, start: 3 });
  assert.equal(b.start, 10);
  assert.equal(b.trackId, V1.id);
});

test('split keeps source times continuous', () => {
  const { p, v } = setup();
  const a = addClip(p, { mediaId: v.id });
  const r = splitClip(p, a.id, 4);
  assert.equal(a.out, 4);
  assert.equal(r.start, 4);
  assert.equal(r.in, 4);
  assert.equal(r.out, 10);
  assert.equal(splitClip(p, a.id, 0.001), null);   // too close to the edge
  assert.deepEqual(validate(p), []);
});

test('splitAll cuts every clip under the playhead except on locked tracks', () => {
  const { p, v, mus } = setup();
  addClip(p, { mediaId: v.id });
  const m = addClip(p, { mediaId: mus.id });
  p.tracks.find((t) => t.id === m.trackId).locked = true;
  assert.equal(splitAll(p, 5).length, 1);
  assert.equal(p.clips.length, 3);
});

test('trim is limited by the source length and by neighbours', () => {
  const { p, v, img, V1 } = setup();
  const a = addClip(p, { mediaId: v.id, trackId: V1.id });
  trimClip(p, a.id, 'out', 20);           // can't run past the 10 s source
  assert.equal(clipEnd(a), 10);
  const pic = addClip(p, { mediaId: img.id, trackId: V1.id, start: 30 });
  trimClip(p, pic.id, 'in', 2);           // a picture has no source start, so only clip a (ends at 10) stops it
  assert.equal(pic.start, 10);
  trimClip(p, a.id, 'out', 6);
  assert.equal(a.out, 6);
  assert.equal(trimBounds(p, a).maxEnd, 10);   // the source still ends at 10 s
});

test('left trim cannot reveal frames before the source start', () => {
  const { p, v } = setup();
  const a = addClip(p, { mediaId: v.id, start: 5 });
  trimClip(p, a.id, 'in', 0);
  assert.equal(a.start, 5);   // in point already 0
  trimClip(p, a.id, 'in', 8);
  assert.equal(a.start, 8);
  assert.equal(a.in, 3);
  trimClip(p, a.id, 'in', 6);
  assert.equal(a.start, 6);
  assert.equal(a.in, 1);
  const b = trimBounds(p, a);
  assert.equal(b.minStart, 5);
});

test('pictures can be stretched to any length', () => {
  const { p, img } = setup();
  const a = addClip(p, { mediaId: img.id });
  trimClip(p, a.id, 'out', 120);
  assert.equal(clipEnd(a), 120);
});

test('move snaps out of overlaps and refuses the wrong track kind', () => {
  const { p, v, mus, V1 } = setup();
  const a = addClip(p, { mediaId: v.id, trackId: V1.id });
  const b = addClip(p, { mediaId: v.id, trackId: V1.id, start: 20 });
  assert.ok(moveClip(p, b.id, 8));        // overlaps a (0..10): goes to the nearest free side
  assert.equal(b.start, 10);
  const audioTrack = p.tracks.find((t) => t.kind === 'audio');
  assert.equal(moveClip(p, a.id, 0, audioTrack.id), false);
  const m = addClip(p, { mediaId: mus.id });
  assert.equal(moveClip(p, m.id, 3, V1.id), false);
  assert.ok(isFree(p, V1.id, 20, 25));
});

test('move before an existing clip when that side is closer', () => {
  const { p, v, V1 } = setup();
  const a = addClip(p, { mediaId: v.id, trackId: V1.id, start: 20 });
  const b = addClip(p, { mediaId: v.id, trackId: V1.id, start: 40 });
  moveClip(p, b.id, 12);    // would overlap a (20..30); the free spot ending at 20 (start 10) is closer than 30
  assert.equal(b.start, 10);
  assert.deepEqual(validate(p), []);
});

test('ripple delete closes the gap on that track only', () => {
  const { p, v, mus, V1 } = setup();
  const a = addClip(p, { mediaId: v.id, trackId: V1.id });
  const b = addClip(p, { mediaId: v.id, trackId: V1.id, start: 10 });
  const m = addClip(p, { mediaId: mus.id, start: 15 });
  rippleDelete(p, [a.id]);
  assert.equal(b.start, 0);
  assert.equal(m.start, 15);
  deleteClips(p, [b.id]);
  assert.equal(p.clips.length, 1);
});

test('snapping finds clip edges and extra points within the threshold', () => {
  const { p, v } = setup();
  addClip(p, { mediaId: v.id });
  assert.equal(snapTime(p, 10.1, 0.2), 10);
  assert.equal(snapTime(p, 10.5, 0.2), 10.5);
  assert.equal(snapTime(p, 3.05, 0.1, { extra: [3] }), 3);
});

test('tracks: new video tracks go on top, the last of a kind is kept', () => {
  const p = createProject();
  const t = addTrack(p, 'video');
  assert.equal(p.tracks[0].id, t.id);
  const audio = p.tracks.filter((x) => x.kind === 'audio');
  assert.ok(removeTrack(p, audio[0].id));
  assert.equal(removeTrack(p, audio[1].id), false);
});

test('clip properties are clamped', () => {
  const { p, v } = setup();
  const a = addClip(p, { mediaId: v.id });
  setClipProps(p, a.id, { opacity: 3, volume: -1, scale: 0, x: 'abc' });
  assert.equal(a.opacity, 1);
  assert.equal(a.volume, 0);
  assert.equal(a.scale, 0.01);
  assert.equal(a.x, 0);
});

test('validate catches overlaps and broken clips', () => {
  const { p, v, V1 } = setup();
  const a = addClip(p, { mediaId: v.id, trackId: V1.id });
  const b = addClip(p, { mediaId: v.id, trackId: V1.id, start: 10 });
  b.start = 5;
  assert.match(validate(p).join(), /overlap/);
  a.out = a.in;
  assert.match(validate(p).join(), /too short/);
});

test('normalize fills defaults for older projects', () => {
  const p = normalize({ clips: [{ id: 'c', start: 0, in: 0, out: 1 }] });
  assert.equal(p.clips[0].scale, 1);
  assert.equal(p.settings.fps, 30);
});

test('time formatting', () => {
  assert.equal(formatTime(0, 30), '00:00:00');
  assert.equal(formatTime(61.5, 30), '01:01:15');
  assert.equal(formatTime(3725, 25, false), '1:02:05');
});
