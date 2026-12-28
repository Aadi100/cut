import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createProject, addMedia, addClip, addCaptionsClip } from '../js/model.js';
import { suggestFor } from '../js/suggest.js';

function talkPeaks(seconds, talk) {
  const rate = 100; const n = seconds * rate;
  const rms = new Uint8Array(n);
  for (let i = 0; i < n; i++) rms[i] = talk.some(([a, b]) => i / rate >= a && i / rate < b) ? 90 + (i % 5) : 2;
  return { rate, duration: seconds, rms, peak: rms };
}

test('a long talking video with pauses and no captions gets the fitting suggestions, with reasons', () => {
  const p = createProject();
  const v = addMedia(p, { kind: 'video', name: 'talk.mp4', duration: 90, width: 1920, height: 1080, hasAudio: true });
  addClip(p, { mediaId: v.id });
  addMedia(p, { kind: 'audio', name: 'chill beat.mp3', duration: 120 });
  const peaks = talkPeaks(90, [[1, 10], [12, 30], [33, 60], [62, 89]]);
  const s = suggestFor(p, { peaksOf: () => peaks, info: { captions: true }, max: 10 });
  const asks = s.map((x) => x.ask);
  assert.ok(asks.includes('Cut the pauses and the filler words'));
  assert.match(s.find((x) => x.ask.startsWith('Cut the pauses')).why, /\d+ pauses found/);
  assert.ok(asks.includes('Add captions'));
  assert.ok(asks.includes('Put music under everything and lower it when I speak'));
  assert.ok(asks.includes('Make 3 vertical shorts from the best moments'));
  assert.equal(suggestFor(p, { peaksOf: () => peaks, info: { captions: true } }).length, 4, 'four at most by default');
});

test('captions, cameras and screen recordings change what is suggested; an empty project gets nothing', () => {
  assert.deepEqual(suggestFor(createProject()), []);
  const p = createProject();
  const a = addMedia(p, { kind: 'video', name: 'host.mp4', duration: 30, width: 1920, height: 1080, hasAudio: true });
  const b = addMedia(p, { kind: 'video', name: 'guest.mp4', duration: 30, width: 1920, height: 1080, hasAudio: true });
  const [top, low] = p.tracks.filter((t) => t.kind === 'video');
  addClip(p, { mediaId: a.id, trackId: low.id }); addClip(p, { mediaId: b.id, trackId: top.id });
  addCaptionsClip(p, { cues: [{ start: 0, end: 2, text: 'hi there' }], style: {} });
  const asks = suggestFor(p, { max: 10 }).map((x) => x.ask);
  assert.equal(asks[0], 'Switch the cameras to whoever is talking');
  assert.ok(asks.includes('Colour the key words in the captions'));
  assert.ok(asks.includes('Match the colour of every clip to the first shot'));
  const s = createProject();
  addClip(s, { mediaId: addMedia(s, { kind: 'video', name: 'screen.mp4', duration: 40, width: 1920, height: 1080, hasAudio: false }).id });
  assert.equal(suggestFor(s)[0].ask, 'Zoom in where things happen on my screen recording');
});
