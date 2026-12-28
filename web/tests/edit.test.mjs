import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  createProject, addMedia, addClip, clipEnd, clipLength, rippleTrim, rollEdit, slipClip, slideClip, setSpeed,
  addMarker, removeMarker, setMarker, markerNear, normalize, sourceTime,
} from '../js/model.js';

function three() {
  const p = createProject();
  const v = addMedia(p, { kind: 'video', name: 'a.mp4', duration: 30, width: 640, height: 360 });
  const a = addClip(p, { mediaId: v.id, start: 0, length: 5 });
  const b = addClip(p, { mediaId: v.id, start: 5, length: 5 });
  const c = addClip(p, { mediaId: v.id, start: 10, length: 5 });
  b.in = 10; b.out = 15;
  return { p, a, b, c };
}

test('ripple trim of the right edge moves what follows', () => {
  const { p, a, b, c } = three();
  rippleTrim(p, a.id, 'out', 3);
  assert.equal(clipEnd(a), 3);
  assert.deepEqual([b.start, c.start], [3, 8]);
  rippleTrim(p, a.id, 'out', 7);            // longer again: the rest moves back out, no overlap
  assert.deepEqual([clipEnd(a), b.start, c.start], [7, 7, 12]);
});

test('ripple trim of the left edge keeps the clip in place and cuts its start', () => {
  const { p, b, c } = three();
  rippleTrim(p, b.id, 'in', 7);             // drag the left edge 2 s in
  assert.deepEqual([b.start, b.in, b.out], [5, 12, 15]);
  assert.equal(c.start, 8);
  rippleTrim(p, b.id, 'in', -100);          // only as far back as the footage goes
  assert.deepEqual([b.start, b.in], [5, 0]);
  assert.equal(c.start, 20);
});

test('roll moves the cut between two clips and nothing else', () => {
  const { p, a, b, c } = three();
  assert.equal(rollEdit(p, a.id, b.id, 6.5), 6.5);
  assert.deepEqual([a.out, b.start, b.in, b.out, c.start], [6.5, 6.5, 11.5, 15, 10]);
  assert.equal(rollEdit(p, a.id, b.id, 1), 1);
  assert.equal(b.in, 6);
  // the second clip can only open up as far back as its footage goes
  b.in = 0.5; b.start = 1; a.out = 1; b.out = 9.5;
  assert.equal(rollEdit(p, a.id, b.id, 0.2), 0.5);
});

test('slip changes the footage shown, not the place or length', () => {
  const { p, b } = three();
  assert.equal(slipClip(p, b.id, 2), 2);
  assert.deepEqual([b.start, b.in, b.out], [5, 12, 17]);
  assert.equal(slipClip(p, b.id, -50), -12);
  assert.deepEqual([b.in, b.out], [0, 5]);
  setSpeed(p, b.id, 2);
  slipClip(p, b.id, 1);                      // 1 s on the timeline is 2 s of footage at double speed
  assert.deepEqual([b.in, b.out], [2, 7]);
});

test('slide moves a clip between its neighbours, which stay touching', () => {
  const { p, a, b, c } = three();
  assert.equal(slideClip(p, b.id, 6), 1);
  assert.deepEqual([clipEnd(a), b.start, clipEnd(b), c.start, c.in], [6, 6, 11, 11, 1]);
  assert.deepEqual([b.in, b.out], [10, 15]);
  assert.equal(sourceTime(c, 11), 1);
  // sliding back stops where the clip after it runs out of footage at its start
  assert.equal(slideClip(p, b.id, -100), -6 + 5);
  assert.deepEqual([c.start, c.in], [10, 0]);
  // with footage to spare, it stops where the clip before it is one frame long
  c.in = 20; c.out = 25;
  slideClip(p, b.id, -100);
  assert.ok(Math.abs(a.out - 1 / 30) < 1e-9, String(a.out));
  assert.equal(c.start, clipEnd(b));
});

test('markers: one per frame, sorted, editable, with next and previous', () => {
  const p = createProject();
  const m1 = addMarker(p, 4, { note: 'Music drop' });
  addMarker(p, 1);
  assert.equal(addMarker(p, 4.01), m1);
  assert.deepEqual(p.markers.map((m) => m.t), [1, 4]);
  setMarker(p, m1.id, { t: 0.5, color: '#4cc38a', note: 'x'.repeat(500) });
  assert.deepEqual(p.markers.map((m) => m.t), [0.5, 1]);
  assert.equal(p.markers[0].note.length, 200);
  assert.equal(markerNear(p, 0.5, 1).t, 1);
  assert.equal(markerNear(p, 1, -1).t, 0.5);
  assert.equal(markerNear(p, 1, 1), null);
  assert.ok(removeMarker(p, m1.id));
  const old = normalize({ settings: {}, tracks: [], clips: [], markers: [{ t: 2, color: 'bad' }, { t: 'x' }] });
  assert.equal(old.markers.length, 1);
  assert.equal(old.markers[0].color, '#ff8a3d');
});

test('YouTube chapters start at 0:00 and say what YouTube would refuse', async () => {
  const { youtubeChapters, chapterTime } = await import('../js/markersui.js');
  assert.equal(chapterTime(65.9), '1:05');
  assert.equal(chapterTime(3725), '1:02:05');
  const p = createProject();
  addMarker(p, 30, { note: 'Setup' });
  addMarker(p, 95, { note: '' });
  const ok = youtubeChapters(p, 200);
  assert.equal(ok.text, '0:00 Intro\n0:30 Setup\n1:35 Chapter 2');
  assert.deepEqual(ok.problems, []);
  addMarker(p, 99);
  assert.match(youtubeChapters(p, 200).problems.join(), /10 seconds/);
  assert.match(youtubeChapters(createProject(), 50).problems.join(), /three/);
});

test('review comments come in as markers once, however often they are pulled', async () => {
  const { commentsToMarkers } = await import('../js/reviewui.js');
  const { createProject } = await import('../js/model.js');
  const p = createProject();
  const reviews = [{ comments: [{ id: 'rc1', t: 4, name: 'Sana', text: 'Too long here' }, { id: 'rc2', t: 1.5, name: 'Ali', text: 'x'.repeat(300) }] }];
  assert.equal(commentsToMarkers(p, reviews), 2);
  assert.deepEqual(p.markers.map((m) => m.t), [1.5, 4]);
  assert.equal(p.markers[1].note, 'Sana: Too long here');
  assert.equal(p.markers[0].note.length, 200);
  assert.equal(commentsToMarkers(p, reviews), 0);
  reviews[0].comments.push({ id: 'rc3', t: 9, name: 'Sana', text: 'Music too loud' });
  assert.equal(commentsToMarkers(p, reviews), 1);
});
