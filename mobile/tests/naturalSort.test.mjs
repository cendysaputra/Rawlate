import assert from 'node:assert/strict';
import test from 'node:test';

import { loadTs } from './load.mjs';

const { naturalCompare } = await loadTs('../src/lib/naturalSort.ts');

test('natural order matches the server', () => {
  const names = ['10.png', 'page-2.jpg', '2.png', 'b1.png', 'Page-10.jpg', '0003.png', 'a.png', '2a.png'];
  // sorted(names, key=natural_key) in backend/app/services/storage.py
  assert.deepEqual([...names].sort(naturalCompare), [
    '2.png',
    '2a.png',
    '0003.png',
    '10.png',
    'a.png',
    'b1.png',
    'page-2.jpg',
    'Page-10.jpg',
  ]);
});
