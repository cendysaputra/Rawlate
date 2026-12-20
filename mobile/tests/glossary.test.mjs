import assert from 'node:assert/strict';
import test from 'node:test';

import { loadTs } from './load.mjs';

const { sortEntries, filterEntries, learnedCount } = await loadTs('../src/lib/glossary.ts');

const entries = [
  { id: 1, source: '유진호', target: 'Yoo Jin-ho', note: null, auto: true, hits: 1 },
  { id: 2, source: '헌터', target: 'Hunter', note: 'job', auto: true, hits: 5 },
  { id: 3, source: '성진우', target: 'Sung Jin-woo', note: 'MC', auto: false, hits: 0 },
];

test('user terms first, then learned ones by hits', () => {
  assert.deepEqual(
    sortEntries(entries).map((e) => e.id),
    [3, 2, 1],
  );
  assert.deepEqual(entries.map((e) => e.id), [1, 2, 3]); // input untouched
});

test('search looks at source, translation and note', () => {
  assert.deepEqual(filterEntries(entries, 'jin').map((e) => e.id), [1, 3]);
  assert.deepEqual(filterEntries(entries, 'JOB').map((e) => e.id), [2]);
  assert.deepEqual(filterEntries(entries, '성진').map((e) => e.id), [3]);
  assert.equal(filterEntries(entries, '  ').length, 3);
});

test('learned terms are counted', () => {
  assert.equal(learnedCount(entries), 2);
  assert.equal(learnedCount([]), 0);
});
