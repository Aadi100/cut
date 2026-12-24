import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ago } from '../js/cloud.js';

test('ago says when something was saved in plain words', () => {
  const now = 1_000_000;
  assert.equal(ago(now - 10, now), 'just now');
  assert.equal(ago(now - 60, now), '1 minute ago');
  assert.equal(ago(now - 600, now), '10 minutes ago');
  assert.equal(ago(now - 7200, now), '2 hours ago');
  assert.equal(ago(now - 100000, now), 'yesterday');
  assert.match(ago(now - 864000, now), /\d/);
});
