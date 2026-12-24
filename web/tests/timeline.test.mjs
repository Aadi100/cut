import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rulerStep } from '../js/timeline.js';

test('ruler labels stay about 90 px apart at any zoom', () => {
  for (const pps of [2, 10, 60, 200, 600]) {
    const s = rulerStep(pps);
    assert.ok(s * pps >= 90, `${pps}: ${s}`);
  }
  assert.equal(rulerStep(60), 2);
});
