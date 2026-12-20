import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import { loadTs } from './load.mjs';

const { groupJobs, seriesFromTitle, seriesForChapter, planSeriesSync, folderNames, moveJob, mergeGroup, EMPTY_FOLDERS } =
  await loadTs(
  '../src/lib/library.ts',
);

const job = (id, title, source_url = null, name = id) => ({ id, title, source_url, name });

test('groups by title, then site, ungrouped last', () => {
  const groups = groupJobs([
    job('a', null, null),
    job('b', 'Solo', 'https://www.site.test/x/1'),
    job('c', null, 'https://www.site.test/y/2'),
    job('d', 'solo', null),
    job('e', null, 'https://other.test/1'),
  ]);
  assert.deepEqual(
    groups.map((g) => [g.title, g.kind, g.data.map((j) => j.id)]),
    [
      ['Solo', 'title', ['b', 'd']],
      ['site.test', 'site', ['c']],
      ['other.test', 'site', ['e']],
      ['Tanpa judul', 'none', ['a']],
    ],
  );
});

test('series names match the shared fixture', () => {
  const cases = JSON.parse(readFileSync(new URL('../../shared/fixtures/series/titles.json', import.meta.url), 'utf8'));
  assert.ok(cases.length > 10);
  for (const { in: raw, out } of cases) assert.equal(seriesFromTitle(raw), out, raw);
});

test('chapters of one series share a group', () => {
  const groups = groupJobs([
    job('1', null, 'https://a.test/solo-12', 'Solo Leveling Chapter 12 - A'),
    job('2', null, 'https://b.test/solo-13', 'Read Solo Leveling Chapter 13 | B'),
    job('3', null, 'https://a.test/home', 'A Scans'),
  ]);
  assert.deepEqual(
    groups.map((g) => [g.title, g.kind, g.data.map((j) => j.id)]),
    [
      ['Solo Leveling', 'title', ['1', '2']],
      ['a.test', 'site', ['3']],
    ],
  );
});

test('manual folder wins over auto, merge keeps new chapters together', () => {
  const jobs = [
    job('1', null, null, 'Solo Leveling Chapter 1'),
    job('2', null, null, 'Ore dake Level Up Chapter 2'),
    job('3', null, 'https://x.test/a', 'Random'),
  ];
  let state = EMPTY_FOLDERS;
  const auto = groupJobs(jobs, state);
  state = mergeGroup(state, auto.find((g) => g.title === 'Ore dake Level Up'), 'Solo Leveling');
  state = moveJob(state, '3', 'Solo Leveling');
  let groups = groupJobs(jobs, state);
  // Merged auto group and moved job join the folder, and so does the series of the same name
  assert.deepEqual(
    groups.map((g) => [g.title, g.kind, g.data.map((j) => j.id)]),
    [['Solo Leveling', 'folder', ['1', '2', '3']]],
  );
  // New chapter of the merged series
  groups = groupJobs([...jobs, job('4', null, null, 'Ore dake Level Up Chapter 3')], state);
  assert.deepEqual(groups.find((g) => g.kind === 'folder').data.map((j) => j.id), ['1', '2', '3', '4']);
  // Folder names offered once
  assert.deepEqual(folderNames(groups, state), ['Solo Leveling']);
  // Rename, then empty
  const folder = groups.find((g) => g.kind === 'folder');
  state = mergeGroup(state, folder, 'Solo');
  assert.deepEqual(state, { assign: { 3: 'Solo' }, merge: { 't:ore dake level up': 'Solo' } });
  state = mergeGroup(state, groupJobs(jobs, state).find((g) => g.kind === 'folder'), null);
  assert.deepEqual(state, { assign: {}, merge: {} });
  // Back to auto
  assert.deepEqual(moveJob(moveJob(EMPTY_FOLDERS, '1', 'X'), '1', null), { assign: {}, merge: {} });
});

test('new chapters take the folder their series was moved into', () => {
  const folders = { assign: { x: 'Elsewhere' }, merge: { 't:ore dake level up': 'Solo Leveling' } };
  assert.equal(seriesForChapter('Ore dake Level Up Chapter 4 | Site', folders), 'Solo Leveling');
  assert.equal(seriesForChapter('Tower of God Ep. 5', folders), 'Tower of God');
  assert.equal(seriesForChapter('Asura Scans', folders), null);
  assert.equal(seriesForChapter(null), null);
});

test('folder changes follow on the server: whole series merge, single chapters move', () => {
  const jobs = [
    job('1', 'Ore dake Level Up', null, 'Ore dake Level Up Chapter 1'),
    job('2', 'Ore dake Level Up', null, 'Ore dake Level Up Chapter 2'),
    job('3', 'Tower of God', null, 'Tower of God Ep. 5'),
    job('4', 'Tower of God', null, 'Tower of God Ep. 6'),
  ];
  let before = EMPTY_FOLDERS;
  let after = mergeGroup(before, groupJobs(jobs).find((g) => g.title === 'Ore dake Level Up'), 'Solo Leveling');
  after = moveJob(after, '3', 'Favorit');
  assert.deepEqual(planSeriesSync(jobs, before, after), {
    merges: [{ from: 'Ore dake Level Up', to: 'Solo Leveling' }],
    moves: [{ jobId: '3', to: 'Favorit' }],
  });
  // Server already moved chapter 3: nothing to send again
  const synced = jobs.map((j) => (j.id === '3' ? { ...j, title: 'Favorit' } : j));
  assert.deepEqual(planSeriesSync(synced, before, after).moves, []);
  // Out of the folder again: back to the series in its name
  before = after;
  after = moveJob(after, '3', null);
  assert.deepEqual(planSeriesSync(synced, before, after), { merges: [], moves: [{ jobId: '3', to: 'Tower of God' }] });
  // No change, no calls
  assert.deepEqual(planSeriesSync(jobs, after, after), { merges: [], moves: [] });
});
