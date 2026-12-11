import assert from 'node:assert/strict';
import test from 'node:test';

import { loadTs } from './load.mjs';

const { siteKey, isAutoSite, toggleAutoSite } = await loadTs('../src/lib/autoSites.ts');

test('site key', () => {
  assert.equal(siteKey('https://www.Site.test/ch/1'), 'site.test');
  assert.equal(siteKey('javascript:alert(1)'), null);
});

test('toggle and check', () => {
  let sites = toggleAutoSite([], 'https://www.site.test/a');
  assert.deepEqual(sites, ['site.test']);
  assert.equal(isAutoSite(sites, 'https://site.test/b'), true);
  assert.equal(isAutoSite(sites, 'https://other.test/b'), false);
  sites = toggleAutoSite(sites, 'https://site.test/c');
  assert.deepEqual(sites, []);
});
