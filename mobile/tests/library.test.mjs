import assert from 'node:assert/strict';
import test from 'node:test';

import { loadTs } from './load.mjs';

const { groupJobs, seriesFromTitle, folderNames, moveJob, mergeGroup, EMPTY_FOLDERS } = await loadTs(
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

test('series name drops chapter, site and filler words', () => {
  const cases = [
    ['Solo Leveling Chapter 12 - Asura Scans', 'Solo Leveling'],
    ['Read Solo Leveling Chapter 12.5 | MangaSite', 'Solo Leveling'],
    ['Chapter 12 - Solo Leveling', 'Solo Leveling'],
    ['Komik Solo Leveling Chapter 12 Bahasa Indonesia - Kiryuu', 'Solo Leveling'],
    ['Omniscient Reader Ch. 101 - Reaper Scans', 'Omniscient Reader'],
    ['Tower of God Ep. 5', 'Tower of God'],
    ['Tower of God - Episode 6', 'Tower of God'],
    ['One Piece Vol. 3 Ch. 20', 'One Piece'],
    ['Kagurabachi Bab 45 | Komiku', 'Kagurabachi'],
    ['나 혼자만 레벨업 12화', '나 혼자만 레벨업'],
    ['ワンピース 第1050話', 'ワンピース'],
    ['Re:Zero Chapter 3', 'Re:Zero'],
  ];
  for (const [raw, want] of cases) assert.equal(seriesFromTitle(raw), want, raw);
});

test('titles without a chapter keep no series', () => {
  assert.equal(seriesFromTitle('Asura Scans'), null);
  assert.equal(seriesFromTitle('Upload 5 halaman'), null);
  assert.equal(seriesFromTitle('Step 3 of the guide'), null);
  assert.equal(seriesFromTitle(''), null);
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
  // Merged auto group and moved job join the folder; the auto series stays apart
  assert.deepEqual(
    groups.map((g) => [g.title, g.kind, g.data.map((j) => j.id)]),
    [
      ['Solo Leveling', 'title', ['1']],
      ['Solo Leveling', 'folder', ['2', '3']],
    ],
  );
  // New chapter of the merged series
  groups = groupJobs([...jobs, job('4', null, null, 'Ore dake Level Up Chapter 3')], state);
  assert.deepEqual(groups.find((g) => g.kind === 'folder').data.map((j) => j.id), ['2', '3', '4']);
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
