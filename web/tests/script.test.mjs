import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createProject, addMedia, addClip, addCaptionsClip, validate, clipEnd } from '../js/model.js';
import { scriptTokens, scriptState, selectionRanges, cutTokens, findInScript, tokenAt } from '../js/script.js';

const near = (a, b, e = 0.011) => Math.abs(a - b) <= e;
const W = (text, start, end) => ({ text, start, end });

function talk() {
  const p = createProject();
  const v = addMedia(p, { kind: 'video', name: 'talk', duration: 20, width: 1920, height: 1080, hasAudio: true });
  const clip = addClip(p, { mediaId: v.id });
  const cap = addCaptionsClip(p, { cues: [
    { start: 0.5, end: 3, text: 'So basically today we', words: [W('So', 0.5, 0.8), W('basically', 0.9, 1.5), W('today', 1.6, 2.0), W('we', 2.1, 2.3)] },
    { start: 3.5, end: 6, text: 'test the new camera', words: [W('test', 3.5, 3.9), W('the', 4.0, 4.1), W('new', 4.2, 4.5), W('camera', 4.6, 5.2)] },
    { start: 8, end: 10, text: 'it is basically great', words: [W('it', 8.0, 8.2), W('is', 8.3, 8.5), W('basically', 8.6, 9.2), W('great', 9.3, 9.8)] },
  ], style: {} });
  return { p, clip, cap };
}

test('the script lists words in order, with pauses and paragraphs from the gaps', () => {
  const { p } = talk();
  const t = scriptTokens(p);
  assert.deepEqual(t.filter((x) => x.kind === 'word').map((x) => x.text).join(' '), 'So basically today we test the new camera it is basically great');
  const pauses = t.filter((x) => x.kind === 'pause');
  assert.equal(pauses.length, 2);                       // 2.3 -> 3.5 and 5.2 -> 8.0
  assert.ok(near(pauses[0].a, 2.3) && near(pauses[0].b, 3.5));
  assert.equal(t.find((x) => x.text === 'it').para, 1, 'a long gap starts a new paragraph');
  assert.equal(t.find((x) => x.text === 'camera').para, 0);
  assert.deepEqual(scriptState(p), { captions: true, words: true });
  assert.deepEqual(scriptState(createProject()), { captions: false, words: false });
});

test('deleting words cuts them from the picture, the sound and the captions', () => {
  const { p, cap } = talk();
  const t = scriptTokens(p);
  const i = t.findIndex((x) => x.text === 'basically');
  const r = selectionRanges(t, [i]);
  assert.ok(near(r[0][0], 0.86) && near(r[0][1], 1.54), JSON.stringify(r));
  const res = cutTokens(p, t, [i]);
  assert.equal(res.words, 1);
  assert.ok(near(res.seconds, 0.68));
  assert.equal(cap.cues[0].text, 'So today we');
  const after = scriptTokens(p).filter((x) => x.kind === 'word');
  assert.equal(after.map((x) => x.text).join(' '), 'So today we test the new camera it is basically great');
  assert.ok(near(after[1].a, 1.6 - 0.68), 'later words move up');
  assert.deepEqual(validate(p), []);
});

test('a run of words is one cut, and a selected pause keeps a breath each side', () => {
  const { p } = talk();
  const t = scriptTokens(p);
  const a = t.findIndex((x) => x.text === 'test'); const b = t.findIndex((x) => x.text === 'camera');
  const run = selectionRanges(t, [a, a + 1, a + 2, b]);
  assert.equal(run.length, 1);
  const pi = t.findIndex((x) => x.kind === 'pause');
  const [[pa, pb]] = selectionRanges(t, [pi]);
  assert.ok(near(pa, 2.42) && near(pb, 3.38));
  const before = clipEnd(p.clips[0]);
  const res = cutTokens(p, t, [pi]);
  assert.equal(res.words, 0);
  assert.ok(near(clipEnd(p.clips.filter((c) => c.type !== 'captions').at(-1)), before - 0.96));
});

test('find a word everywhere it is said, then cut all of them', () => {
  const { p, cap } = talk();
  const t = scriptTokens(p);
  const hits = findInScript(t, 'Basically');
  assert.equal(hits.length, 2);
  assert.deepEqual(findInScript(t, 'the new').map((i) => t[i].text), ['the', 'new']);
  assert.deepEqual(findInScript(t, 'zebra'), []);
  cutTokens(p, t, hits);
  assert.equal(cap.cues.map((q) => q.text).join(' | ').includes('basically'), false);
  assert.ok(!scriptTokens(p).some((x) => x.text === 'basically'));
  assert.equal(tokenAt(scriptTokens(p), 0.6), 0);
  assert.equal(tokenAt(scriptTokens(p), 50), -1);
});
