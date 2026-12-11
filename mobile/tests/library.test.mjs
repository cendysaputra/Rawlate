import assert from 'node:assert/strict';
import test from 'node:test';

import { loadTs } from './load.mjs';

const { groupJobs } = await loadTs('../src/lib/library.ts');

const job = (id, title, source_url = null) => ({ id, title, source_url, name: id });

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
