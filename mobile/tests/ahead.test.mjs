import assert from 'node:assert/strict';
import test from 'node:test';

import { loadTs } from './load.mjs';

const a = await loadTs('../src/lib/ahead.ts');

const job = (pages, status = 'processing', extra = {}) => ({ status, total_pages: pages.length, pages, ...extra });
const page = (status, overlay = false) => ({ status, overlay });

test('a chapter is readable once every page has its text', () => {
  assert.equal(a.textReady(job([page('queued', true), page('done')])), true);
  assert.equal(a.textReady(job([page('queued', true), page('processing')])), false);
  assert.equal(a.textReady(job([], 'done')), true);
  assert.equal(a.textReady({ status: 'processing', total_pages: 3, pages: [page('done')] }), false);
  assert.equal(a.aheadStatus(job([page('done')], 'done')), 'ready');
  assert.equal(a.aheadStatus(job([page('queued')], 'queued')), 'waiting');
  assert.equal(a.aheadStatus(job([page('failed')], 'failed')), 'failed');
});

test('the next chapter waits for the current one and the quota', () => {
  const ready = job([page('queued', true)]);
  const base = { enabled: true, serverAllows: true, nextUrl: 'https://s.test/2', current: ready, entry: null, now: 1000 };
  assert.equal(a.shouldSendAhead(base), true);
  assert.equal(a.shouldSendAhead({ ...base, enabled: false }), false);
  assert.equal(a.shouldSendAhead({ ...base, serverAllows: false }), false);
  assert.equal(a.shouldSendAhead({ ...base, nextUrl: null }), false);
  assert.equal(a.shouldSendAhead({ ...base, current: job([page('processing')]) }), false);
  assert.equal(a.shouldSendAhead({ ...base, current: { ...ready, quota_wait_until: '2026-12-18T08:00:00Z' } }), false);
});

test('a failed send is retried once after a minute', () => {
  const current = job([page('done')], 'done');
  const entry = { url: 'u', status: 'failed', at: 0, attempts: 1 };
  const base = { enabled: true, serverAllows: true, nextUrl: 'u', current, now: 1000 };
  assert.equal(a.shouldSendAhead({ ...base, entry }), false);
  assert.equal(a.shouldSendAhead({ ...base, entry, now: a.RETRY_MS }), true);
  assert.equal(a.shouldSendAhead({ ...base, entry: { ...entry, attempts: 2 }, now: a.RETRY_MS * 5 }), false);
  for (const status of ['sending', 'waiting', 'ready', 'skipped']) {
    assert.equal(a.shouldSendAhead({ ...base, entry: { ...entry, status }, now: a.RETRY_MS * 5 }), false, status);
  }
});

test('entries are kept per link, newest first', () => {
  let list = [];
  for (let i = 0; i < 25; i++) list = a.putEntry(list, { url: `u${i}`, status: 'waiting', at: i, attempts: 1 });
  assert.equal(list.length, 20);
  list = a.putEntry(list, { url: 'u10', status: 'ready', at: 99, attempts: 1 });
  assert.equal(list[0].url, 'u10');
  assert.equal(list.filter((e) => e.url === 'u10').length, 1);
  assert.equal(a.findEntry(list, 'u10').status, 'ready');
  assert.equal(a.findEntry(list, null), null);
});

test('failed sends are explained, and 403 stops further tries', () => {
  assert.equal(a.describeAheadFailure(403, 'x').off, true);
  assert.equal(a.describeAheadFailure(429, 'x').off, false);
  assert.match(a.describeAheadFailure(422, 'x').reason, /menolak server/);
  assert.equal(a.describeAheadFailure(0, 'Tidak bisa terhubung').reason, 'Tidak bisa terhubung');
  assert.match(a.describeAheadFailure(500, '').reason, /Gagal/);
});

test('the next button shows how far the next chapter got', () => {
  assert.deepEqual(a.nextButton('ready'), {
    icon: 'play-skip-forward',
    primary: true,
    label: 'Chapter berikutnya, terjemahannya siap',
  });
  assert.equal(a.nextButton('sending').icon, 'hourglass-outline');
  assert.equal(a.nextButton('waiting').primary, false);
  for (const status of [null, 'failed', 'skipped']) assert.equal(a.nextButton(status).label, 'Chapter berikutnya', String(status));
});

test('the next button says why the next chapter was not prepared', () => {
  assert.match(a.nextButton('failed', 'Situs menolak server').label, /belum disiapkan: Situs menolak server/);
  assert.equal(a.nextButton('failed').label, 'Chapter berikutnya');
});
