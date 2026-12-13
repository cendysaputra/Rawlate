import assert from 'node:assert/strict';
import test from 'node:test';

import { loadTs } from './load.mjs';

const { nearbyPages } = await loadTs('../src/lib/prefetch.ts');

test('nearby pages: current, then ahead before behind', () => {
  assert.deepEqual(nearbyPages([1, 2, 3, 4, 5, 6], 3), [3, 4, 2, 5, 6]);
  assert.deepEqual(nearbyPages([1, 2, 3], 3), [3, 2]);
  assert.deepEqual(nearbyPages([1, 2, 4, 5], 9), [1, 2, 4, 5]);
  assert.deepEqual(nearbyPages([], 1), []);
});
