import assert from 'node:assert/strict';
import test from 'node:test';

import { loadTs } from './load.mjs';

const w = await loadTs('../src/lib/watchedJobs.ts');
const job = (status, failed_pages = 0) => ({ name: 'Solo Leveling 3', status, failed_pages, total_pages: 20 });

test('only an ended chapter has a message', () => {
  assert.equal(w.jobMessage(job('queued')), null);
  assert.equal(w.jobMessage(job('processing')), null);
  assert.deepEqual(w.jobMessage(job('done')), { title: 'Terjemahan selesai', body: 'Solo Leveling 3' });
  assert.equal(w.jobMessage(job('done', 2)).body, 'Solo Leveling 3 · 2 dari 20 halaman gagal');
  assert.equal(w.jobMessage(job('failed', 20)).title, 'Terjemahan gagal');
});

test('a chapter is watched once, and only the latest are kept', () => {
  let list = [];
  for (let k = 0; k < 12; k++) list = w.addWatched(list, { id: `j${k}`, server: 's', at: k });
  assert.equal(list.length, 10);
  list = w.addWatched(list, { id: 'j5', server: 's', at: 99 });
  assert.equal(list.filter((x) => x.id === 'j5').length, 1);
  assert.equal(list.at(-1).at, 99);
});

test('old chapters and other servers are not asked about', () => {
  const day = 86400_000;
  const list = [
    { id: 'old', server: 'a', at: 0 },
    { id: 'new', server: 'a', at: 2 * day },
    { id: 'other', server: 'b', at: 2 * day },
  ];
  assert.deepEqual(w.currentWatched(list, 'a', 3 * day).map((x) => x.id), ['new']);
});

test('a notification only opens a chapter', () => {
  const id = 'a'.repeat(32);
  assert.equal(w.jobRoute({ jobId: id }), `/job/${id}`);
  for (const bad of [null, undefined, {}, { jobId: '../settings' }, { jobId: 3 }, { url: '/x' }]) {
    assert.equal(w.jobRoute(bad), null);
  }
});
