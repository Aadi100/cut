import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fuzzy, search, commands } from '../js/palette.js';

const fakeApp = { showTab() {}, undo() {}, redo() {}, split() {}, remove() {}, duplicate() {} };

test('fuzzy matching likes whole words and letters in order', () => {
  assert.ok(fuzzy('exp', 'Export the video') > fuzzy('exp', 'Keyboard shortcuts and help'));
  assert.equal(fuzzy('zzz', 'Export the video'), 0);
  assert.ok(fuzzy('cptn', 'Captions') > 0, 'letters in order');
  assert.equal(fuzzy('', 'anything'), 1);
});

test('searching finds commands and AI tools, and longer words can go straight to the AI', () => {
  const list = commands(fakeApp);
  assert.ok(list.length > 40);
  assert.equal(search(list, 'export')[0].id, 'export');
  assert.equal(search(list, 'script')[0].id, 'tab-script');
  assert.ok(search(list, 'colour').some((c) => c.id === 'ai:Match colours'));
  const words = search(list, 'make the intro faster');
  assert.equal(words.at(-1).id, 'ask');
  assert.equal(words.at(-1).say, 'make the intro faster');
  assert.equal(search(list, 'qqqq')[0].id, 'ask', 'nothing matches: ask the AI');
  const empty = search(list, '');
  assert.ok(empty.length >= 9 && empty.some((c) => c.group === 'Ask the AI'));
});
