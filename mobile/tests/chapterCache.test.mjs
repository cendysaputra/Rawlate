import assert from 'node:assert/strict';
import test from 'node:test';

import { loadTs } from './load.mjs';

const ix = await loadTs('../src/lib/chapterCacheIndex.ts');

const info = (jobId, sourceUrl = `https://s.test/${jobId}`, totalPages = 2) => ({
  jobId,
  sourceUrl,
  name: `Chapter ${jobId}`,
  totalPages,
  stitched: false,
});
const page = (index, version = `000${index}.webp`, bytes = 100) => ({ index, version, file: `${index}-${version}`, bytes });

test('chapters are found by link and by job, pages by version', () => {
  let index = ix.upsertChapter(ix.EMPTY_INDEX, info('a'), 1);
  ({ index } = ix.putPage(index, 'a', page(1), 2));
  assert.equal(ix.findByUrl(index, 'https://s.test/a').jobId, 'a');
  assert.equal(ix.findByUrl(index, ''), null);
  assert.equal(ix.cachedPage(index, 'a', 1, '0001.webp').file, '1-0001.webp');
  assert.equal(ix.cachedPage(index, 'a', 1, '0001-e1.webp'), null); // re-rendered on the server
  assert.equal(ix.cachedPage(index, 'a', 2, '0002.webp'), null);
  assert.equal(ix.isComplete(ix.findByJob(index, 'a')), false);
  ({ index } = ix.putPage(index, 'a', page(2), 3));
  assert.equal(ix.isComplete(ix.findByJob(index, 'a')), true);
});

test('a new version replaces the old file and keeps the pages in order', () => {
  let index = ix.upsertChapter(ix.EMPTY_INDEX, info('a'), 1);
  ({ index } = ix.putPage(index, 'a', page(2), 1));
  ({ index } = ix.putPage(index, 'a', page(1), 1));
  const res = ix.putPage(index, 'a', page(1, '0001-e1.webp', 300), 5);
  assert.equal(res.replaced, '1-0001.webp');
  assert.deepEqual(ix.findByJob(res.index, 'a').pages.map((p) => [p.index, p.version]), [
    [1, '0001-e1.webp'],
    [2, '0002.webp'],
  ]);
  assert.equal(ix.indexBytes(res.index), 400);
  assert.equal(ix.putPage(index, 'missing', page(1), 1).index, index);
});

test('updating a chapter keeps its pages and moves it to the front', () => {
  let index = ix.upsertChapter(ix.EMPTY_INDEX, info('a'), 1);
  index = ix.upsertChapter(index, info('b'), 2);
  ({ index } = ix.putPage(index, 'a', page(1), 3));
  index = ix.upsertChapter(index, { ...info('a'), totalPages: 5 }, 4);
  assert.deepEqual(index.chapters.map((c) => c.jobId), ['a', 'b']);
  assert.equal(ix.findByJob(index, 'a').pages.length, 1);
  assert.equal(ix.findByJob(index, 'a').totalPages, 5);
  assert.deepEqual(ix.removeChapter(index, 'a').chapters.map((c) => c.jobId), ['b']);
});

test('eviction drops the chapters used longest ago, never the one being read', () => {
  let index = ix.EMPTY_INDEX;
  for (const [id, at] of [
    ['old', 1],
    ['mid', 2],
    ['new', 3],
  ]) {
    index = ix.upsertChapter(index, info(id), at);
    ({ index } = ix.putPage(index, id, page(1, 'v', 100), at));
  }
  assert.deepEqual(ix.evict(index, 1000).dropped, []);
  const res = ix.evict(index, 150);
  assert.deepEqual(res.dropped, ['old', 'mid']);
  assert.deepEqual(res.index.chapters.map((c) => c.jobId), ['new']);
  // The chapter on screen stays even when it is the oldest
  assert.deepEqual(ix.evict(index, 150, 'old').dropped, ['mid', 'new']);
  // Using a chapter makes it recent
  assert.deepEqual(ix.evict(ix.touch(index, 'old', 9), 250).dropped, ['mid']);
});

test('the index read from disk is checked', () => {
  assert.deepEqual(ix.parseIndex(null), ix.EMPTY_INDEX);
  assert.deepEqual(ix.parseIndex({ chapters: 'x' }), ix.EMPTY_INDEX);
  const parsed = ix.parseIndex({
    chapters: [
      { jobId: '../etc', pages: [] },
      { jobId: 'ok', pages: [page(1), { index: 2, version: 'v', file: '../../x', bytes: 1 }, null] },
    ],
  });
  assert.equal(parsed.chapters.length, 1);
  assert.deepEqual(parsed.chapters[0].pages.map((p) => p.index), [1]);
  assert.equal(parsed.chapters[0].totalPages, 1);
});
