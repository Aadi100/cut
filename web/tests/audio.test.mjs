import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createProject, addMedia, addClip, setClipProps, setTrackVolume, splitClip } from '../js/model.js';
import { audioPlan } from '../js/compose.js';
import { gainSchedule } from '../js/export.js';
import {
  peakBuilder, packPeaks, unpackPeaks, waveBars, activeRegions, mergeRegions, speechOnTimeline, duckPoints, duckMap,
  gainAt, soundFade, levelAt, soundType, dbToGain,
} from '../js/audio.js';
import { voiceTrack, pickMime } from '../js/audioui.js';

/** Waveform data for a made-up sound: loud between the given second ranges, quiet hiss elsewhere. */
function fakePeaks(seconds, loud) {
  const rate = 100; const n = seconds * rate;
  const peak = new Uint8Array(n); const rms = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    const t = i / rate;
    const on = loud.some(([a, b]) => t >= a && t < b);
    rms[i] = on ? 90 + (i % 7) : 2; peak[i] = on ? 200 : 5;
  }
  return { rate, duration: seconds, peak, rms };
}

function scene() {
  const p = createProject();
  const v = addMedia(p, { kind: 'video', name: 'talk.mp4', duration: 20, width: 1920, height: 1080, hasAudio: true });
  const m = addMedia(p, { kind: 'audio', name: 'song.mp3', duration: 60 });
  const talk = addClip(p, { mediaId: v.id, start: 0 });
  const song = addClip(p, { mediaId: m.id, start: 0, length: 20 });
  const peaks = new Map([[v.id, fakePeaks(20, [[2, 5], [5.2, 7], [12, 14]])], [m.id, fakePeaks(60, [[0, 60]])]]);
  return { p, v, m, talk, song, peaksOf: (id) => peaks.get(id) || null };
}

test('peakBuilder summarises samples into 10 ms bars and packs to bytes and back', () => {
  const b = peakBuilder(1000);
  const ch = new Float32Array(1000);
  for (let i = 0; i < 1000; i++) ch[i] = i < 500 ? 0.5 : 0;
  b.add([ch]);
  const pk = b.finish();
  assert.equal(pk.peak.length, 100);
  assert.equal(pk.duration, 1);
  assert.equal(pk.peak[10], 128);
  assert.equal(pk.peak[80], 0);
  const back = unpackPeaks(packPeaks(pk));
  assert.deepEqual([...back.peak], [...pk.peak]);
  assert.deepEqual([...back.rms], [...pk.rms]);
  const bars = waveBars(pk, 0, 1, 4);
  assert.ok(bars[0] > 0.4 && bars[3] === 0);
});

test('speech is found in voice clips, small pauses are bridged', () => {
  const { p, talk, peaksOf } = scene();
  const r = activeRegions(peaksOf(talk.mediaId), 0, 20);
  assert.equal(r.length, 2);                                   // 2-5 and 5.2-7 join across the 0.2 s pause
  assert.ok(Math.abs(r[0][0] - 2) < 0.02 && Math.abs(r[0][1] - 7) < 0.02);
  assert.deepEqual(mergeRegions([[3, 4], [1, 2], [1.5, 3.5]]), [[1, 4]]);
  // on the timeline, shifted by where the clip sits and what part of the file it uses
  talk.start = 10; talk.in = 1;
  const s = speechOnTimeline(p, peaksOf);
  assert.ok(Math.abs(s[0][0] - 11) < 0.02);
});

test('sound types: videos are voice, sound files music, unless set', () => {
  const { p, talk, song } = scene();
  assert.equal(soundType(p, talk), 'voice');
  assert.equal(soundType(p, song), 'music');
  setClipProps(p, song.id, { soundType: 'effects' });
  assert.equal(soundType(p, song), 'effects');
  setClipProps(p, song.id, { soundType: 'nonsense' });
  assert.equal(soundType(p, song), 'music');
});

test('music that ducks dips smoothly while someone speaks', () => {
  const { p, song, peaksOf } = scene();
  assert.equal(duckMap(p, peaksOf).size, 0);                   // ducking is off until asked for
  setClipProps(p, song.id, { duck: { amount: 12 } });
  const pts = duckMap(p, peaksOf).get(song.id);
  const low = dbToGain(-12);
  assert.ok(Math.abs(gainAt(pts, 1) - 1) < 1e-3);
  assert.ok(Math.abs(gainAt(pts, 4) - low) < 1e-3);
  assert.ok(gainAt(pts, 1.9) < 1 && gainAt(pts, 1.9) > low);   // ramping down just before speech
  assert.ok(Math.abs(gainAt(pts, 10) - 1) < 1e-3);             // back up between the two stretches
  assert.ok(Math.abs(gainAt(pts, 13) - low) < 1e-3);
  assert.equal(pts[0][0], 0);
  assert.equal(pts[pts.length - 1][0], 20);
  // muting the voice track removes the dip
  p.tracks.find((t) => t.id === p.clips[0].trackId).muted = true;
  assert.equal(duckMap(p, peaksOf).size, 0);
  // a clip with no overlap gets no points
  assert.equal(duckPoints({ ...song, start: 100 }, [[2, 7]]), null);
});

test('fades, track volume and levels', () => {
  const { p, song } = scene();
  setClipProps(p, song.id, { audioFadeIn: 2, audioFadeOut: 4 });
  assert.equal(soundFade(song, 1), 0.5);
  assert.equal(soundFade(song, 18), 0.5);
  setTrackVolume(p, song.trackId, 0.5);
  assert.equal(levelAt(p, song, 10), 0.5);
  const item = audioPlan(p).find((a) => a.clipId === song.id);
  assert.equal(item.volume, 0.5);
  assert.deepEqual([item.fadeIn, item.fadeOut], [2, 4]);
  const sch = gainSchedule(item, null);
  assert.deepEqual(sch.fade, [[0, 0], [2, 1], [16, 1], [20, 0]]);
  setTrackVolume(p, song.trackId, 1);
  assert.equal(p.tracks.find((t) => t.id === song.trackId).volume, undefined);
  // splitting keeps the fade in on the left part and the fade out on the right part
  const right = splitClip(p, song.id, 10);
  assert.deepEqual([song.audioFadeIn, song.audioFadeOut, right.audioFadeIn, right.audioFadeOut], [2, 0, 0, 4]);
});

test('a recording goes on a Voiceover track, made when needed', () => {
  const p = createProject();
  const t1 = voiceTrack(p, 0, 5);
  assert.equal(t1.kind, 'audio');                              // the empty audio track is used first
  const m = addMedia(p, { kind: 'audio', name: 'x', duration: 5 });
  addClip(p, { mediaId: m.id, trackId: t1.id, start: 0 });
  for (const t of p.tracks.filter((x) => x.kind === 'audio' && x.id !== t1.id)) addClip(p, { mediaId: m.id, trackId: t.id, start: 0 });
  const t2 = voiceTrack(p, 2, 5);
  assert.equal(t2.name, 'Voiceover');
  assert.equal(voiceTrack(p, 20, 5).id, t2.id);               // the next take reuses it where it is free
  assert.equal(pickMime(), null);                              // no MediaRecorder in node
});
