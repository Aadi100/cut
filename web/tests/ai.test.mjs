import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createProject, addMedia, addClip, addTrack, addCaptionsClip, addMarker, clipEnd, projectDuration, trackClips, validate } from '../js/model.js';
import { timelineSummary, describeOp, applyPlan, removeRanges, keepRanges } from '../js/aiedit.js';

const near = (a, b, e = 1e-6) => Math.abs(a - b) < e;

function talkPeaks(seconds, talk, level = 90) {
  const rate = 100; const n = seconds * rate;
  const rms = new Uint8Array(n); const peak = new Uint8Array(n);
  for (let i = 0; i < n; i++) { const t = i / rate; const on = talk.some(([a, b]) => t >= a && t < b); rms[i] = on ? level + (i % 5) : 2; peak[i] = on ? Math.min(255, level * 2) : 4; }
  return { rate, duration: seconds, rms, peak };
}

function setup() {
  const p = createProject();
  const v = addMedia(p, { kind: 'video', name: 'talk.mp4', duration: 30, width: 1920, height: 1080, hasAudio: true });
  const c = addClip(p, { mediaId: v.id });
  const music = addMedia(p, { kind: 'audio', name: 'Upbeat song.mp3', duration: 60 });
  const broll = addMedia(p, { kind: 'video', name: 'city drone.mp4', duration: 12, width: 1920, height: 1080 });
  const peaks = new Map([[v.id, talkPeaks(30, [[1, 6], [8, 14], [18, 29]])]]);
  const app = { project: p, state: { time: 0, selection: new Set() }, peaksOf: (id) => peaks.get(id) || null, player: {}, serverInfo: null };
  return { p, v, c, music, broll, app };
}

test('the summary gives clips, the library and the words in timeline time', () => {
  const { p, c, app } = setup();
  c.start = 2;
  const cap = addCaptionsClip(p, { cues: [{ start: 1, end: 3, text: 'hello there', words: [{ start: 1, end: 1.5, text: 'hello' }, { start: 1.6, end: 3, text: 'there' }] }], style: {} });
  cap.start = 2; cap.in = 0; cap.out = 30;
  addMarker(p, 5, { note: 'good bit' });
  const s = timelineSummary(app);
  assert.equal(s.frame, '1920x1080');
  assert.ok(s.clips.some((x) => x.file === 'talk.mp4' && x.start === 2));
  assert.deepEqual(s.library.map((m) => m.name).sort(), ['Upbeat song.mp3', 'city drone.mp4', 'talk.mp4']);
  assert.equal(s.transcript[0].t, 3);                    // cue at 1 s in a clip that starts at 2 s
  assert.deepEqual(s.transcript[0].words[1], [3.6, 'there']);
  assert.equal(s.markers[0].note, 'good bit');
  assert.ok(JSON.stringify(s).length < 5000);
});

test('removing parts closes the gaps on every track and moves markers', () => {
  const { p, c, music } = setup();
  const m = addClip(p, { mediaId: music.id, start: 0, length: 30 });
  addMarker(p, 20, { note: 'x' });
  const cut = removeRanges(p, [[10, 12], [2, 4], [3, 5]]);           // overlapping parts merge: 2 to 5 and 10 to 12
  assert.ok(near(cut, 5));
  assert.ok(near(projectDuration(p), 25));
  const vids = trackClips(p, c.trackId);
  assert.equal(vids.length, 3);
  for (let i = 1; i < vids.length; i++) assert.ok(near(vids[i].start, clipEnd(vids[i - 1])));
  assert.ok(near(vids[1].in, 5) && near(vids[2].in, 12));
  assert.ok(near(trackClips(p, m.trackId).reduce((a, x) => a + (clipEnd(x) - x.start), 0), 25));
  assert.ok(near(p.markers[0].t, 15));
  assert.deepEqual(validate(p), []);
});

test('keeping parts removes everything else', () => {
  const { p, c } = setup();
  keepRanges(p, [[20, 25], [3, 6]]);
  assert.ok(near(projectDuration(p), 8));
  const vids = trackClips(p, c.trackId);
  assert.ok(near(vids[0].in, 3) && near(vids[1].in, 20) && near(vids[1].start, 3));
});

test('locked tracks are left alone', () => {
  const { p, c, music } = setup();
  const m = addClip(p, { mediaId: music.id, start: 0, length: 30 });
  p.tracks.find((t) => t.id === m.trackId).locked = true;
  removeRanges(p, [[0, 10]]);
  assert.ok(near(m.start, 0) && near(clipEnd(m), 30));
  assert.ok(near(trackClips(p, c.trackId)[0].in, 10));
});

test('a plan runs as steps with a note for each', async () => {
  const { p, c, app } = setup();
  const res = await applyPlan(app, [
    { op: 'cut_pauses', min_pause: 0.6 },
    { op: 'add_title', text: 'Day one', at: 0, duration: 3, kind: 'title' },
    { op: 'look', name: 'warm' },
    { op: 'transitions', type: 'dissolve', duration: 0.5 },
    { op: 'music', media: 'upbeat', volume: 0.3 },
    { op: 'broll', media: 'drone', at: 4, duration: 3 },
    { op: 'zoom_punch', at: 2, duration: 1.5, amount: 1.2 },
    { op: 'fade', seconds: 1 },
    { op: 'loudness', target: 'web' },
    { op: 'marker', at: 1, note: 'start' },
    { op: 'add_captions', language: 'auto', style: 'clean' },
  ]);
  assert.equal(res.length, 11);
  const by = Object.fromEntries(res.map((r) => [r.op.op, r]));
  assert.ok(by.cut_pauses.done && /pauses cut/.test(by.cut_pauses.note));
  assert.ok(p.clips.some((x) => x.type === 'text' && x.text === 'Day one'));
  assert.ok(p.clips.filter((x) => p.media[x.mediaId]?.name === 'talk.mp4').every((x) => x.fx?.look === 'warm'));   // b-roll came after the look
  assert.ok(by.transitions.done);
  const mus = p.clips.find((x) => p.media[x.mediaId]?.name === 'Upbeat song.mp3');
  assert.ok(mus && near(mus.volume, 0.3) && mus.duck?.on);
  assert.ok(near(clipEnd(mus), projectDuration(p)) || clipEnd(mus) <= projectDuration(p));
  const b = p.clips.find((x) => p.media[x.mediaId]?.name === 'city drone.mp4');
  assert.ok(b && near(b.start, 4) && b.trackId !== c.trackId);
  assert.equal(p.settings.loudness, 'web');
  assert.ok(!by.add_captions.done && /server/.test(by.add_captions.note));   // no server in this test
  assert.deepEqual(validate(p), []);
});

test('missing media and empty spots are reported, not guessed', async () => {
  const { app } = setup();
  const res = await applyPlan(app, [{ op: 'broll', media: 'beach sunset', at: 2, duration: 2 }, { op: 'speed', at: 500, value: 2 }, { op: 'cut_to_beat', per: 2 }]);
  assert.ok(res.every((r) => !r.done));
  assert.match(res[0].note, /isn't in the library/);
});

test('vertical shape changes the frame size', async () => {
  const { p, app } = setup();
  await applyPlan(app, [{ op: 'frame', shape: 'vertical' }]);
  assert.equal(p.settings.width, 1080);
  assert.equal(p.settings.height, 1920);
});

test('every step reads as a plain sentence', () => {
  const ops = [
    { op: 'cut_pauses', min_pause: 0.6 }, { op: 'remove_ranges', ranges: [[1, 2], [5, 9]] }, { op: 'keep_ranges', ranges: [[0, 30]] },
    { op: 'add_captions', language: 'ur', style: 'urdu' }, { op: 'add_title', text: 'Hi', at: 0, duration: 2 }, { op: 'look', name: 'mono' },
    { op: 'transitions', type: 'fade' }, { op: 'speed', at: 3, value: 2 }, { op: 'motion', all: true, name: 'zoomIn' }, { op: 'fix_voice' },
    { op: 'eq', preset: 'warm' }, { op: 'duck_music' }, { op: 'even_volumes' }, { op: 'loudness', target: 'podcast' }, { op: 'cut_to_beat', per: 1 },
    { op: 'frame', shape: 'square' }, { op: 'fade', seconds: 1 }, { op: 'marker', at: 3, note: 'n' }, { op: 'zoom_punch', at: 1, duration: 1, amount: 1.3 },
    { op: 'music', media: 'x', volume: 0.3 }, { op: 'broll', media: 'y', at: 1, duration: 2 },
    { op: 'sfx', name: 'riser', at: 4, volume: 0.6 }, { op: 'sfx_on_cuts', name: 'click', volume: 0.4 }, { op: 'thumbnail', at: 3, text: 'Wow', shape: 'vertical' },
  ];
  for (const op of ops) { const s = describeOp(op); assert.ok(s && s !== op.op && !/undefined|NaN/.test(s), `${op.op}: ${s}`); }
  assert.match(describeOp(ops[1]), /2 parts \(5 s in all\)/);
});

test('sound effects are made from scratch as WAV files', async () => {
  const { SFX, synth, wavBytes } = await import('../js/sfx.js');
  for (const k of Object.keys(SFX)) {
    const s = synth(k);
    assert.equal(s.length, Math.round(SFX[k].seconds * 48000));
    const peak = s.reduce((a, x) => Math.max(a, Math.abs(x)), 0);
    assert.ok(peak > 0.85 && peak <= 0.9, `${k} peak ${peak}`);
    assert.ok(Math.abs(s[s.length - 1]) < 1e-3, `${k} ends quietly`);
  }
  const w = wavBytes(synth('pop'));
  assert.equal(String.fromCharCode(...w.slice(0, 4)), 'RIFF');
  assert.equal(new DataView(w.buffer).getUint32(24, true), 48000);
  assert.deepEqual([...synth('ding').slice(0, 50)], [...synth('ding').slice(0, 50)], 'same every time');
});

test('effects land on their moment, on their own track, and are imported once', async () => {
  const { p, c, app } = setup();
  let imports = 0;
  app.importFiles = async (files) => { imports += 1; return files.map((f) => addMedia(p, { kind: 'audio', name: f.name, duration: 0.7 }).id); };
  c.out = 10;
  addClip(p, { mediaId: c.mediaId, trackId: c.trackId, start: 10, length: 5 });
  addClip(p, { mediaId: c.mediaId, trackId: c.trackId, start: 15, length: 5 });
  const res = await applyPlan(app, [{ op: 'sfx_on_cuts', name: 'whoosh', volume: 0.4 }, { op: 'sfx', name: 'whoosh', at: 2, volume: 0.6 }]);
  assert.ok(res.every((r) => r.done), JSON.stringify(res));
  assert.equal(imports, 1);
  const fx = p.clips.filter((x) => p.media[x.mediaId].name === 'SFX Whoosh.wav').sort((a, b) => a.start - b.start);
  assert.equal(fx.length, 3);
  assert.ok(near(fx[1].start, 10 - 0.35) && near(fx[2].start, 15 - 0.35), 'the whoosh peaks on the cut');
  assert.ok(fx.every((x) => x.trackId !== c.trackId && x.soundType === 'effects'));
  assert.equal(p.tracks.find((t) => t.id === fx[0].trackId).name, 'Sound effects');
  assert.deepEqual(validate(p), []);
});

test('the thumbnail is a dressed-up copy: punchier frame, big words, the project untouched', async () => {
  const { thumbnailProject } = await import('../js/aiedit.js');
  const { p, c } = setup();
  const before = JSON.stringify(p);
  const t = thumbnailProject(p, { at: 3, text: 'I tried it for 30 days', shape: 'landscape' });
  assert.equal(JSON.stringify(p), before);
  const tc = t.clips.find((x) => x.type === 'text');
  assert.equal(tc.text, 'I tried it for 30 days');
  assert.ok(tc.start <= 3 && tc.start + tc.out - tc.in > 3 || clipEnd(tc) > 3);
  assert.ok(tc.style.size >= 120 && tc.style.strokeWidth > 0 && tc.style.caps);
  assert.ok(t.clips.find((x) => x.id === c.id).fx.contrast >= 18);
  const ur = thumbnailProject(p, { at: 3, text: 'تیس دن', shape: 'vertical' }).clips.find((x) => x.type === 'text');
  assert.equal(ur.style.font, 'Noto Nastaliq Urdu');
  assert.equal(ur.style.caps, false);
});

test('the editor looks at the pictures: shots, motion and dark parts reach the summary', async () => {
  const { lookAtPictures, clipShots } = await import('../js/aiedit.js');
  const { findShots, motionWord } = await import('../js/smart.js');
  const { p, c, v, app } = setup();
  // fake frames: a still shot 0-10 s, a black shot 10-14 s, then a busy shot to 30 s
  const frame = (t) => {
    const g = new Uint8Array(96 * 54);
    for (let k = 0; k < g.length; k++) g[k] = t < 10 ? 120 + (k % 7) : t < 14 ? 3 : (k * 31 + Math.round(t * 2) * 97) % 255;
    return { t, gray: g, w: 96, h: 54 };
  };
  let asked = 0;
  app.getFile = async () => ({ name: 'talk.mp4' });
  const sample = async (file, times) => { asked += 1; return times.map(frame); };
  assert.equal(await lookAtPictures(app, { sample }), 1);
  assert.equal(await lookAtPictures(app, { sample }), 0, 'only once per file');
  assert.equal(asked, 1);
  const shots = v.shots;
  assert.equal(shots.length, 3, JSON.stringify(shots));
  assert.ok(near(shots[1].start, 10, 0.6) && near(shots[2].start, 14, 0.6));
  assert.equal(motionWord(shots[0].motion), 'still');
  assert.equal(motionWord(shots[2].motion), 'busy');
  c.start = 5;                                           // shots move with the clip
  const seen = clipShots(p, c);
  assert.ok(near(seen[1].t, 15, 0.6) && seen[1].dark === true);
  assert.ok(timelineSummary(app).clips[0].shots.length === 3);
  assert.deepEqual(findShots([]), []);
});

test('key words in captions are marked, ignoring case and punctuation, and drawn in their colour', async () => {
  const { markKeyWords, drawTextClip } = await import('../js/text.js');
  const { p, app } = setup();
  const cap = addCaptionsClip(p, { cues: [
    { start: 0, end: 2, text: 'I lost 20 kilos in Lahore!' },
    { start: 2, end: 4, text: 'It took thirty days, honestly.' },
    { start: 4, end: 6, text: 'nothing here' },
  ], style: {} });
  const res = await applyPlan(app, [{ op: 'emphasize', words: ['lahore', '20 kilos', 'Thirty Days'], color: 'green' }]);
  assert.ok(res[0].done, res[0].note);
  assert.deepEqual(cap.cues[0].keys, [2, 3, 5]);
  assert.deepEqual(cap.cues[1].keys, [2, 3]);
  assert.equal(cap.cues[2].keys, undefined);
  assert.equal(cap.style.keyColor, '#3ddc84');
  // drawing: the key words are filled in the key colour, the rest in the text colour
  const fills = [];
  const ctx = new Proxy({ measureText: (s) => ({ width: String(s).length * 10 }) }, {
    get: (t, k) => (k in t ? t[k] : k === 'fillText' ? (txt) => fills.push([txt, t.fillStyle]) : () => {}),
    set: (t, k, v) => { t[k] = v; return true; } });
  drawTextClip(ctx, cap, cap.start + 0.5, 1920, 1080);
  const coloured = fills.filter(([, c]) => c === '#3ddc84').map(([w]) => w);
  assert.deepEqual(coloured, ['20', 'kilos', 'Lahore!']);
  const plain = await applyPlan(setup().app, [{ op: 'emphasize', words: ['x'], color: 'yellow' }]);
  assert.match(plain[0].note, /Needs captions/);
});

test('a call to action pops in low on the screen with a pop sound, and its text stays the AI’s words', async () => {
  const { p, app } = setup();
  app.importFiles = async (files) => files.map((f) => addMedia(p, { kind: 'audio', name: f.name, duration: 0.18 }).id);
  const res = await applyPlan(app, [{ op: 'call_to_action', text: 'Subscribe for part 2', at: 24, duration: 4, color: 'red' }]);
  assert.ok(res[0].done, res[0].note);
  const t = p.clips.find((c) => c.type === 'text');
  assert.equal(t.text, 'Subscribe for part 2');
  assert.ok(near(t.start, 24) && t.animIn === 'pop' && t.y > 0 && t.style.boxOpacity === 1);
  const pop = p.clips.find((c) => p.media[c.mediaId]?.name === 'SFX Pop.wav');
  assert.ok(pop && near(pop.start, 24));
  assert.match(describeOp(res[0].op), /Subscribe for part 2/);
});

test('key words typed by hand are remembered on the clip and follow edits to the lines', async () => {
  const { markKeyWords } = await import('../js/text.js');
  const { p } = setup();
  const cap = addCaptionsClip(p, { cues: [{ start: 0, end: 2, text: 'Free shipping today' }], style: {} });
  markKeyWords(cap, ['free', 'today']);
  assert.deepEqual(cap.keyWords, ['free', 'today']);
  assert.deepEqual(cap.cues[0].keys, [0, 2]);
  cap.cues[0].text = 'Shipping is free today only';
  markKeyWords(cap, cap.keyWords);
  assert.deepEqual(cap.cues[0].keys, [2, 3]);
  markKeyWords(cap, []);
  assert.equal(cap.keyWords, undefined);
  assert.equal(cap.cues[0].keys, undefined);
});

test('each step knows the moment it is about', async () => {
  const { stepTime } = await import('../js/aiedit.js');
  assert.equal(stepTime({ op: 'zoom_punch', at: 12.5 }), 12.5);
  assert.equal(stepTime({ op: 'remove_ranges', ranges: [[3, 4], [9, 10]] }), 3);
  assert.equal(stepTime({ op: 'look', name: 'warm' }), null);
});

test('the progress bar slides in from the left to fill the width by the end, over a faint track', async () => {
  const { valueAt } = await import('../js/keys.js');
  const { barHeight } = await import('../js/progress.js');
  const { p, app } = setup();
  let imported = 0;
  app.importFiles = async (files) => files.map((f) => { imported += 1; return addMedia(p, { kind: 'image', name: f.name, width: 1920, height: barHeight(1080) }).id; });
  const res = await applyPlan(app, [{ op: 'progress_bar', color: 'orange', position: 'bottom' }]);
  assert.ok(res[0].done, res[0].note);
  const bars = p.clips.filter((c) => /^Progress bar /.test(p.media[c.mediaId].name));
  assert.equal(bars.length, 2);
  const [trackClip, fill] = bars.sort((a, b) => (a.keys ? 1 : 0) - (b.keys ? 1 : 0));
  assert.ok(!trackClip.keys && fill.keys);
  assert.ok(near(fill.y, 540 - barHeight(1080) / 2));
  assert.ok(near(valueAt(fill, 'x', 0), -1920) && near(valueAt(fill, 'x', 15), -960) && near(valueAt(fill, 'x', 30), 0));
  // the fill sits above the track
  const order = p.tracks.map((t) => t.id);
  assert.ok(order.indexOf(fill.trackId) < order.indexOf(trackClip.trackId));
  // asking again replaces the bar and reuses the pictures
  await applyPlan(app, [{ op: 'progress_bar', color: 'orange', position: 'top' }]);
  assert.equal(p.clips.filter((c) => /^Progress bar /.test(p.media[c.mediaId].name)).length, 2);
  assert.equal(imported, 2);
  assert.ok(p.clips.find((c) => c.keys && /^Progress bar /.test(p.media[c.mediaId].name)).y < 0);
  assert.deepEqual(validate(p), []);
});

test('a hook copies a strong moment to the start on every track and pushes the rest later', async () => {
  const { insertCopy } = await import('../js/aiedit.js');
  const { p, c, music } = setup();
  const m = addClip(p, { mediaId: music.id, start: 0, length: 30 });
  addMarker(p, 10, { note: 'x' });
  const d = insertCopy(p, 12, 16, 0);
  assert.ok(near(d, 4));
  assert.ok(near(projectDuration(p), 34));
  const vids = trackClips(p, c.trackId).sort((a, b) => a.start - b.start);
  assert.ok(near(vids[0].start, 0) && near(vids[0].in, 12) && near(vids[0].out, 16));
  assert.ok(near(vids[1].start, 4) && near(vids[1].in, 0));
  assert.ok(trackClips(p, m.trackId).some((x) => near(x.start, 0) && near(x.in, 12)));
  assert.ok(near(p.markers[0].t, 14));
  assert.deepEqual(validate(p), []);
});

test('jump zoom alternates a slight zoom across jump cuts of the same take', async () => {
  const { jumpZoom } = await import('../js/aiedit.js');
  const { p, c } = setup();
  removeRanges(p, [[5, 6], [12, 13], [20, 21]]);
  const n = jumpZoom(p, 1.12);
  const vids = trackClips(p, c.trackId).sort((a, b) => a.start - b.start);
  assert.equal(vids.length, 4);
  assert.deepEqual(vids.map((x) => x.scale), [1, 1.12, 1, 1.12]);
  assert.equal(n, 2);
  jumpZoom(p, 1.12);                                            // running it again doesn't stack
  assert.deepEqual(trackClips(p, c.trackId).sort((a, b) => a.start - b.start).map((x) => x.scale), [1, 1.12, 1, 1.12]);
});

test('captions translate in place or as a second line above, with the right script font', async () => {
  const { translateCaptions } = await import('../js/aiedit.js');
  const { p, app } = setup();
  const cap = addCaptionsClip(p, { cues: [{ start: 1, end: 2, text: 'Hello friends', words: [{ start: 1, end: 1.4, text: 'Hello' }] }, { start: 2, end: 3, text: 'Let us start' }], style: { font: 'Inter', size: 50 } });
  const asked = [];
  app.api = { aiTranslate: async (lines, lang) => { asked.push([lines, lang]); return { lines: lines.map((x) => `ur:${x}`) }; } };
  app.serverInfo = { open: true, ai: true };
  const res = await applyPlan(app, [{ op: 'translate_captions', language: 'ur', mode: 'second' }]);
  assert.ok(res[0].done, res[0].note);
  assert.deepEqual(asked[0], [['Hello friends', 'Let us start'], 'ur']);
  const second = p.clips.find((c) => c.translationOf === cap.id);
  assert.equal(second.cues[0].text, 'ur:Hello friends');
  assert.ok(second.y < cap.y && second.style.font === 'Noto Nastaliq Urdu' && near(second.start, cap.start) && near(second.in, cap.in));
  assert.ok(!timelineSummary(app).transcript.some((l) => l.text.startsWith('ur:')), 'the AI reads the original words only');
  await translateCaptions(app, 'ur', 'second');                        // again: replaces, doesn't stack
  assert.equal(p.clips.filter((c) => c.translationOf === cap.id).length, 1);
  await translateCaptions(app, 'en', 'replace');
  assert.equal(cap.cues[0].text, 'ur:Hello friends'.replace('ur:', 'ur:'));
  assert.equal(cap.cues[0].words, undefined);
  assert.deepEqual(validate(p), []);
  const none = await applyPlan(setup().app, [{ op: 'translate_captions', language: 'en', mode: 'replace' }]);
  assert.match(none[0].note, /server/);
});

test('filler words are cut by their word times, from the video and the caption lines', async () => {
  const { fillerRanges } = await import('../js/aiedit.js');
  const { p, c, app } = setup();
  const w = (start, end, text) => ({ start, end, text });
  const cap = addCaptionsClip(p, { cues: [
    { start: 1, end: 4, text: 'So um I think, you know, it works', words: [w(1, 1.2, 'So'), w(1.3, 1.6, 'um'), w(1.7, 1.9, 'I'), w(2, 2.3, 'think,'), w(2.4, 2.6, 'you'), w(2.6, 2.9, 'know,'), w(3, 3.2, 'it'), w(3.3, 3.7, 'works')] },
    { start: 5, end: 6, text: 'Uh matlab yes', words: [w(5, 5.3, 'Uh'), w(5.4, 5.8, 'matlab'), w(5.85, 6, 'yes')] },
  ], style: {} });
  cap.start = 0; cap.in = 0; cap.out = 30;
  const found = fillerRanges(p);
  assert.equal(found.length, 4);
  const res = await applyPlan(app, [{ op: 'cut_fillers' }]);
  assert.ok(res[0].done, res[0].note);
  const cut = 0.36 + 0.56 + 0.36 + 0.46;     // um, you know, uh, matlab, each with a little room
  assert.ok(near(projectDuration(p), 30 - cut, 0.02), `${projectDuration(p)}`);
  const lines = p.clips.filter((x) => x.type === 'captions').flatMap((x) => x.cues.map((q) => q.text));
  assert.ok(lines.includes('So I think, it works') && lines.includes('yes'), JSON.stringify(lines));
  assert.ok(trackClips(p, c.trackId).length >= 4);
  assert.deepEqual(validate(p), []);
  const none = await applyPlan(setup().app, [{ op: 'cut_fillers' }]);
  assert.match(none[0].note, /word times/);
});

test('an outro puts a closing line on the last seconds and fades the picture and sound out', async () => {
  const { p, c, app } = setup();
  const res = await applyPlan(app, [{ op: 'outro', text: 'Thanks for watching', seconds: 4 }]);
  assert.ok(res[0].done, res[0].note);
  const t = p.clips.find((x) => x.type === 'text');
  assert.ok(near(t.start, 26) && near(clipEnd(t), 30) && t.text === 'Thanks for watching');
  assert.ok(near(c.fadeOut, 4) && near(c.audioFadeOut, 4));
});

test('several shorts become vertical copies of the project, each cut to its parts, and the open one is unchanged', async () => {
  const { makeShortCopies } = await import('../js/aiedit.js');
  const { p, c, app } = setup();
  const before = JSON.stringify(p);
  const copies = makeShortCopies(p, [{ title: 'The trick', ranges: [[2, 8], [12, 16]] }, { title: '', ranges: [[20, 30]] }]);
  assert.equal(JSON.stringify(p), before);
  assert.equal(copies.length, 2);
  assert.notEqual(copies[0].id, p.id);
  assert.ok(near(projectDuration(copies[0]), 10) && near(projectDuration(copies[1]), 10));
  assert.deepEqual([copies[0].settings.width, copies[0].settings.height], [1080, 1920]);
  const v = copies[0].clips.find((x) => x.mediaId === c.mediaId);
  assert.ok(v.scale > 3, `fills the tall frame (${v.scale})`);
  assert.ok(copies[0].clips.some((x) => x.type === 'text' && x.text === 'The trick'));
  assert.ok(!copies[1].clips.some((x) => x.type === 'text'));
  for (const cp of copies) assert.deepEqual(validate(cp), []);
  const saved = [];
  app.api = { saveProject: async (proj, o) => { saved.push([proj.name, o.rev]); return { rev: 1 }; } };
  app.cloud = { on: true };
  const res = await applyPlan(app, [{ op: 'make_shorts', shorts: [{ title: 'A', ranges: [[0, 5]] }] }]);
  assert.ok(res[0].done, res[0].note);
  assert.deepEqual(saved, [[`${p.name} · A`, null]]);
  const off = await applyPlan(setup().app, [{ op: 'make_shorts', shorts: [{ title: 'A', ranges: [[0, 5]] }] }]);
  assert.match(off[0].note, /server/);
});

test('the AI can match every clip to the colour of the shot at a time', async () => {
  const { p, c, broll, app } = setup();
  const b = addClip(p, { mediaId: broll.id, start: 30, length: 5 });
  app.getFile = async (id) => id;
  app.sampleColor = async (file, times) => times.map(() => {
    const d = new Uint8ClampedArray(400 * 4);
    for (let i = 0; i < d.length; i += 4) { const v = file === c.mediaId ? 150 : 70; d[i] = v + (i % 37); d[i + 1] = v; d[i + 2] = v - 20; d[i + 3] = 255; }
    return { rgba: d };
  });
  assert.match(describeOp({ op: 'match_color', at: 2 }), /shot at 2 s/);
  const res = await applyPlan(app, [{ op: 'match_color', at: 2 }]);
  assert.ok(res[0].done, res[0].note);
  assert.equal(c.fx, undefined, 'the shot at 0:02 is the reference');
  assert.ok(b.fx.brightness > 10, JSON.stringify(b.fx));
});

test('the AI can find a stock video and lay it over the talking video', async () => {
  const { p, app } = setup();
  const off = await applyPlan(app, [{ op: 'stock_broll', query: 'city night', at: 4, duration: 3 }]);
  assert.equal(off[0].done, false);
  assert.match(off[0].note, /Pexels key/);
  const asked = [];
  app.serverInfo = { stock: true };
  app.api = {
    stockSearch: async (q, o) => { asked.push([q, o]); return { videos: [{ id: 1, duration: 2, by: 'A' }, { id: 2, duration: 9, by: 'Sana K', page: 'https://www.pexels.com/video/2/' }] }; },
    stockFile: async (id, name) => ({ id, name }),
  };
  app.importFiles = async ([f]) => {
    const { addMedia } = await import('../js/model.js');
    const m = addMedia(p, { kind: 'video', name: f.name, duration: 9, width: 1280, height: 720 });
    return [m.id];
  };
  assert.equal(timelineSummary(app).stock_footage, true);
  const res = await applyPlan(app, [{ op: 'stock_broll', query: 'city night', at: 4, duration: 3 }]);
  assert.ok(res[0].done, res[0].note);
  assert.match(res[0].note, /Sana K/);
  assert.deepEqual(asked, [['city night', 'landscape']]);
  const m = Object.values(p.media).find((x) => x.credit);
  assert.deepEqual(m.credit, { source: 'Pexels', by: 'Sana K', page: 'https://www.pexels.com/video/2/' });
  const c = p.clips.find((x) => x.mediaId === m.id);
  assert.equal(c.start, 4); assert.equal(c.volume, 0);
  assert.ok(near(clipEnd(c) - c.start, 3));
  assert.equal(c.scale, 1, 'same shape as the frame: fits exactly');
  assert.deepEqual(validate(p), []);
});

test('the AI can cut a two-camera podcast to whoever is talking', async () => {
  const p = createProject();
  const A = addMedia(p, { kind: 'video', name: 'host.mp4', duration: 20, width: 1920, height: 1080, hasAudio: true });
  const B = addMedia(p, { kind: 'video', name: 'guest.mp4', duration: 20, width: 1920, height: 1080, hasAudio: true });
  const [top, low] = p.tracks.filter((t) => t.kind === 'video');
  addClip(p, { mediaId: A.id, trackId: low.id });
  addClip(p, { mediaId: B.id, trackId: top.id });
  const peaks = new Map([[A.id, talkPeaks(20, [[0, 8], [14, 20]])], [B.id, talkPeaks(20, [[8, 14]])]]);
  const app = { project: p, state: { time: 0, selection: new Set() }, peaksOf: (id) => peaks.get(id) || null, player: {} };
  assert.equal(describeOp({ op: 'switch_speakers' }), 'Switch the cameras to whoever is talking');
  const res = await applyPlan(app, [{ op: 'switch_speakers' }]);
  assert.ok(res[0].done, res[0].note);
  assert.match(res[0].note, /2 cameras, 2 switches/);
  const one = setup();
  const none = await applyPlan(one.app, [{ op: 'switch_speakers' }]);
  assert.equal(none[0].done, false);
});

test('the AI can zoom a screen recording in where things happen', async () => {
  const { p, c, app } = setup();
  app.getFile = async () => 'file';
  app.sampleFrames = async (file, times) => times.map((t) => {
    const g = new Uint8Array(96 * 54).fill(40);
    if (t >= 5 && t < 12) for (let x = 10; x < 18; x++) for (let y = 8; y < 11; y++) g[y * 96 + x] = Math.round(t * 4) % 2 ? 255 : 0;
    return { t, gray: g, w: 96, h: 54 };
  });
  const res = await applyPlan(app, [{ op: 'auto_zoom', at: 3 }]);
  assert.ok(res[0].done, res[0].note);
  assert.ok(c.keys.scale.some((k) => k[1] > 1.3));
  assert.deepEqual(validate(p), []);
});
