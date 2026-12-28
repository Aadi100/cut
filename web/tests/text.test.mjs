import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  parseCaptions, toSrt, toVtt, makeCues, estimateWords, segmentsForClip, cueAt, wordAt, stillSpans, animState,
  layoutText, makeStyle, isRtl, drawTextClip, wrapLines, TITLE_PRESETS, CAPTION_PRESETS,
} from '../js/text.js';
import { createProject, addMedia, addClip, addTextClip, addCaptionsClip, splitClip, validate, trimClip, moveClip } from '../js/model.js';
import { cuesFromTranscripts, speechClips } from '../js/captions.js';
import { flattenGenerated, spriteClip, spriteBox } from '../js/export.js';
import { fitRect } from '../js/compose.js';

/** A canvas stand-in: every character is 0.5 em wide. */
function fakeCtx(log = []) {
  let px = 10;
  return new Proxy({ letterSpacing: '0px' }, {
    get(t, k) {
      if (k === 'measureText') return (s) => ({ width: [...String(s)].length * px * 0.5 });
      if (k in t) return t[k];
      return (...a) => log.push([k, ...a]);
    },
    set(t, k, v) {
      if (k === 'font') px = Number(String(v).match(/(\d+(?:\.\d+)?)px/)[1]);
      t[k] = v; log.push(['set', k, v]); return true;
    },
  });
}

const SRT = `1
00:00:01,000 --> 00:00:02,500
Hello <i>there</i>

2
00:00:03,000 --> 00:00:04,000
Second line
two
`;

test('SRT and VTT round trip', () => {
  const cues = parseCaptions(SRT);
  assert.equal(cues.length, 2);
  assert.deepEqual([cues[0].start, cues[0].end, cues[0].text], [1, 2.5, 'Hello there']);
  assert.equal(cues[1].text, 'Second line\ntwo');
  const back = parseCaptions(toSrt(cues));
  assert.deepEqual(back.map((c) => [c.start, c.end, c.text]), cues.map((c) => [c.start, c.end, c.text]));
  const vtt = toVtt(cues);
  assert.ok(vtt.startsWith('WEBVTT') && vtt.includes('00:00:01.000 --> 00:00:02.500'));
  assert.equal(parseCaptions(vtt).length, 2);
  assert.equal(parseCaptions('WEBVTT\n\n00:01.500 --> 00:02.000\nshort stamps')[0].start, 1.5);
  assert.deepEqual(parseCaptions('nonsense'), []);
});

test('cues from words: short mode breaks on length and sentence ends, no overlaps', () => {
  const words = 'This is a fairly long sentence that should break. Next one here'.split(' ')
    .map((w, i) => ({ start: i * 0.4, end: i * 0.4 + 0.35, text: w }));
  const cues = makeCues([{ start: 0, end: 5, text: '', words }], { mode: 'short' });
  assert.ok(cues.length >= 3);
  assert.ok(cues.every((c) => c.text.length <= 24 || !c.text.includes(' ')));
  assert.ok(cues.some((c) => c.text.endsWith('break.')));
  for (let i = 1; i < cues.length; i++) assert.ok(cues[i - 1].end <= cues[i].start);
  assert.equal(cues[0].words[0].text, 'This');
  const long = makeCues([{ start: 0, end: 5, text: '', words }], { mode: 'sentence' });
  assert.ok(long.length < cues.length);
});

test('segments without word timings get evenly spread words', () => {
  const w = estimateWords({ start: 0, end: 3, text: 'aa bb cc' });
  assert.equal(w.length, 3);
  assert.ok(Math.abs(w[2].end - 3) < 1e-9);
  assert.equal(makeCues([{ start: 0, end: 3, text: 'one two three' }])[0].text, 'one two three');
});

test('a transcript follows the clip: only the used part, shifted to the timeline', () => {
  const segs = [
    { start: 0, end: 2, text: 'before', words: [{ start: 0, end: 2, text: 'before' }] },
    { start: 5, end: 7, text: 'kept words', words: [{ start: 5, end: 6, text: 'kept' }, { start: 6, end: 7, text: 'words' }] },
    { start: 9, end: 12, text: 'plain segment' },
  ];
  const out = segmentsForClip(segs, { start: 20, in: 4, out: 10 });
  assert.equal(out.length, 2);
  assert.deepEqual([out[0].start, out[0].end, out[0].text], [21, 23, 'kept words']);
  assert.deepEqual([out[1].start, out[1].end], [25, 26]);   // 9..10 of the source, shifted by 16
});

test('cue and word lookup', () => {
  const cues = [{ start: 0, end: 1, text: 'a' }, { start: 2, end: 3, text: 'b', words: [{ start: 2, end: 2.5, text: 'x' }, { start: 2.5, end: 3, text: 'y' }] }];
  assert.equal(cueAt(cues, 0.5).text, 'a');
  assert.equal(cueAt(cues, 1.5), null);
  assert.equal(cueAt(cues, 2.6).text, 'b');
  assert.equal(wordAt(cues[1], 2.7), 1);
  assert.equal(wordAt(cues[0], 0.5), -1);
});

test('right-to-left detection for Urdu', () => {
  assert.ok(isRtl('خوش آمدید'));
  assert.ok(!isRtl('Hello'));
});

test('text layout wraps to the width and centres the block, scaled to the frame', () => {
  const ctx = fakeCtx();
  const st = makeStyle({ size: 100, maxWidth: 0.5, lineHeight: 1 });
  const L = layoutText(ctx, 'aaaa bbbb cccc dddd', st, 1920, 1080, { y: 100 });
  // 100 px font: 50 px a letter; max width 960 = 19 letters -> "aaaa bbbb cccc dddd" (19) fits on one line
  assert.equal(L.lines.length, 1);
  const L2 = layoutText(ctx, 'aaaa bbbb cccc dddd eeee', st, 1920, 1080);
  assert.equal(L2.lines.length, 2);
  assert.equal(L2.box.h, 200);
  assert.equal(L.box.y, (1080 - 100) / 2 + 100);
  // vertical 1080x1920: same size because sizes follow the short side
  assert.equal(layoutText(ctx, 'x', st, 1080, 1920).px, 100);
  assert.deepEqual(wrapLines(ctx, 'one\n\ntwo', 1e9), ['one', '', 'two']);
});

test('animations: rise starts low and transparent, ends in place', () => {
  const c = { animIn: 'rise', animOut: 'fade', animDur: 0.5 };
  const a0 = animState(c, 0, 4);
  assert.equal(a0.alpha, 0);
  assert.ok(a0.dy > 0.5);
  const mid = animState(c, 2, 4);
  assert.deepEqual(mid, { alpha: 1, dy: 0, scale: 1 });
  assert.ok(Math.abs(animState(c, 3.9, 4).alpha - 0.2) < 1e-9);
  assert.ok(animState({ animIn: 'pop' }, 0.1, 4).scale < 1);
});

test('drawTextClip draws captions only while a cue is on, and the right word', () => {
  const log = [];
  const ctx = fakeCtx(log);
  const clip = { type: 'captions', start: 10, in: 0, out: 5, x: 0, y: 0, scale: 1, opacity: 1, wordHighlight: true,
    style: CAPTION_PRESETS.punch.style,
    cues: [{ start: 1, end: 2, text: 'hi there', words: [{ start: 1, end: 1.5, text: 'hi' }, { start: 1.5, end: 2, text: 'there' }] }] };
  assert.equal(drawTextClip(ctx, clip, 10.5, 1920, 1080), null);
  const box = drawTextClip(ctx, clip, 11.7, 1920, 1080);
  assert.ok(box && box.w > 0);
  const fills = log.filter((l) => l[0] === 'fillText').map((l) => l[1]);
  assert.ok(fills.includes('HI') && fills.includes('THERE'));   // word by word, in capitals
  const highlightSet = log.findIndex((l) => l[0] === 'set' && l[1] === 'fillStyle' && l[2] === '#ffd23f');
  assert.ok(highlightSet > 0);
});

test('still spans: one per title, one per cue, one per word with highlighting', () => {
  const title = { type: 'text', start: 2, in: 0, out: 3 };
  assert.deepEqual(stillSpans(title), [{ t0: 2, t1: 5, at: 3.5 }]);
  const cap = { type: 'captions', start: 10, in: 5, out: 9, wordHighlight: false,
    cues: [{ start: 4, end: 6, text: 'a' }, { start: 7, end: 8, text: 'b', words: [{ start: 7, end: 7.5, text: 'x' }, { start: 7.5, end: 8, text: 'y' }] }, { start: 9, end: 10, text: 'gone' }] };
  assert.deepEqual(stillSpans(cap).map((s) => [s.t0, s.t1]), [[10, 11], [12, 13]]);
  cap.wordHighlight = true;
  assert.deepEqual(stillSpans(cap).map((s) => [s.t0, s.t1]), [[10, 11], [12, 12.5], [12.5, 13]]);
});

test('model: titles go above footage, captions on their own track, and both survive edits', () => {
  const p = createProject();
  const v = addMedia(p, { kind: 'video', name: 'v', duration: 10, width: 1920, height: 1080, hasAudio: true });
  const base = addClip(p, { mediaId: v.id });
  const t = addTextClip(p, { text: 'Hello', style: TITLE_PRESETS.title.style, start: 1 });
  const tTrack = p.tracks.find((x) => x.id === t.trackId);
  assert.notEqual(t.trackId, base.trackId);
  assert.ok(p.tracks.indexOf(tTrack) < p.tracks.indexOf(p.tracks.find((x) => x.id === base.trackId)));
  const cap = addCaptionsClip(p, { cues: [{ start: 2, end: 3, text: 'one' }, { start: 4, end: 5, text: 'two' }] });
  assert.equal(p.tracks.find((x) => x.id === cap.trackId).name, 'Captions');
  assert.equal(cap.start, 2);
  assert.equal(cap.in, 2);
  assert.deepEqual(validate(p), []);
  const right = splitClip(p, cap.id, 3.5);
  assert.equal(right.in, 3.5);
  assert.equal(cueAt(right.cues, right.in + 0.6).text, 'two');   // timeline 4.1 -> cue "two"
  trimClip(p, t.id, 'in', 0);       // titles stretch to the left
  assert.equal(t.start, 0); assert.equal(t.in, 0); assert.equal(t.out, 5);
  assert.equal(moveClip(p, t.id, 3, p.tracks.find((x) => x.kind === 'audio').id), false);
  assert.deepEqual(validate(p), []);
});

test('auto captions: transcripts placed per clip, overlapping speech dropped, muted tracks ignored', () => {
  const p = createProject();
  const v = addMedia(p, { kind: 'video', name: 'talk', duration: 20, width: 1920, height: 1080, hasAudio: true });
  const silent = addMedia(p, { kind: 'video', name: 'broll', duration: 20, width: 1920, height: 1080, hasAudio: false });
  const a = addClip(p, { mediaId: v.id });
  a.in = 5; a.out = 10;                       // shows 5..10 of the talk at 0..5
  const b = addClip(p, { mediaId: v.id, start: 5 });
  b.in = 0; b.out = 3;                        // then 0..3 at 5..8
  addClip(p, { mediaId: silent.id, start: 8 });
  assert.deepEqual(speechClips(p).map((c) => c.id), [a.id, b.id]);
  const segs = [{ start: 1, end: 2, text: 'opening words' }, { start: 6, end: 7, text: 'middle part' }];
  const cues = cuesFromTranscripts(p, new Map([[v.id, segs]]));
  assert.deepEqual(cues.map((c) => [c.text, c.start]), [['middle part', 1], ['opening words', 6]]);
  p.tracks.find((t) => t.id === a.trackId).muted = true;
  assert.equal(speechClips(p).length, 0);
});

test('server pictures: sprite placement uses the same fit rule, animation becomes fades', async () => {
  const W = 1920; const H = 1080;
  const box = { x: 100, y: 800, w: 400, h: 120 };
  const sc = spriteClip(box, W, H);
  assert.deepEqual(fitRect(400, 120, W, H, { ...sc }), box);
  const b = spriteBox({ x: -5, y: 1070, w: 10, h: 5 }, 40, W, H);
  assert.ok(b.x >= 0 && b.y + b.h <= H && b.w >= 32 && b.h >= 10);

  const p = createProject({ width: W, height: H });
  const v = addMedia(p, { kind: 'video', name: 'v', duration: 10, width: 1920, height: 1080 });
  addClip(p, { mediaId: v.id });
  const t = addTextClip(p, { text: 'Hi', start: 1, length: 3, animIn: 'rise', animOut: 'fade' });
  addCaptionsClip(p, { cues: [{ start: 2, end: 3, text: 'a' }, { start: 4, end: 5, text: 'b' }] });
  const calls = [];
  const render = async (proj, clip, at) => { calls.push([clip.type, at]); return { blob: { size: 10 }, box, px: 50 }; };
  const flat = await flattenGenerated(p, render);
  assert.equal(calls.length, 3);
  assert.equal(flat.files.size, 3);
  assert.ok(flat.project.clips.every((c) => !c.type));
  const title = flat.project.clips.find((c) => c.id.startsWith(t.id));
  assert.equal(title.fadeIn, 0.4);
  assert.equal(title.fadeOut, 0.4);
  assert.equal(title.riseIn, 30);
  assert.equal(flat.project.media[title.mediaId].kind, 'image');
  assert.equal(p.clips.length, 3);      // the original project is untouched
});

test('captions can show one word at a time, or colour the words already said', async () => {
  const { drawTextClip, stillSpans, CAPTION_PRESETS } = await import('../js/text.js');
  const { createProject, addCaptionsClip, setClipProps } = await import('../js/model.js');
  const p = createProject();
  const W = (text, start, end) => ({ text, start, end });
  const cap = addCaptionsClip(p, { cues: [{ start: 0, end: 3, text: 'we hit ten thousand', words: [W('we', 0, 0.4), W('hit', 0.5, 0.9), W('ten', 1, 1.4), W('thousand', 1.5, 2.5)] }],
    style: CAPTION_PRESETS.single.style, wordHighlight: true, wordMode: 'single' });
  assert.equal(cap.wordMode, 'single');
  const drawn = [];
  const ctx = new Proxy({}, { get: (t, k) => (k in t ? t[k] : k === 'measureText' ? (s) => ({ width: String(s).length * 10 }) : k === 'fillText' ? (s) => drawn.push(s) : () => {}), set: (t, k, v) => { t[k] = v; return true; } });
  drawTextClip(ctx, cap, 1.2, 1080, 1920);
  assert.ok(drawn.join(' ').includes('TEN') || drawn.join(' ').includes('ten'), drawn.join('|'));
  assert.ok(!drawn.join(' ').toLowerCase().includes('thousand'));
  assert.equal(stillSpans(cap).length, 4, 'one picture per word for the server');
  setClipProps(p, cap.id, { wordMode: 'karaoke' });
  assert.equal(cap.wordMode, 'karaoke');
  setClipProps(p, cap.id, { wordMode: '' });
  assert.equal(cap.wordMode, undefined);
  assert.equal(stillSpans(cap).length, 4, 'word highlight still splits by word');
});

test('the sample narration has word times in order, and its music is quiet at the ends', async () => {
  const { sampleCues, sampleMusic } = await import('../js/sample.js');
  const cues = sampleCues();
  assert.equal(cues.length, 5);
  for (const q of cues) {
    assert.equal(q.words.map((x) => x.text).join(' '), q.text);
    for (let i = 1; i < q.words.length; i++) assert.ok(q.words[i].start >= q.words[i - 1].end);
    assert.ok(q.end > q.words.at(-1).end);
  }
  for (let i = 1; i < cues.length; i++) assert.ok(cues[i].start >= cues[i - 1].end - 0.05, `line ${i} starts after the last`);
  const m = sampleMusic(4);
  assert.equal(m.length, 4 * 22050);
  assert.ok(Math.abs(m[0]) < 0.01 && Math.abs(m[m.length - 1]) < 0.01);
  assert.ok(Math.max(...m.slice(30000, 40000).map(Math.abs)) > 0.1);
});
