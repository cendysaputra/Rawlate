import assert from 'node:assert/strict';
import test from 'node:test';

import { loadTs } from './load.mjs';

const u = await loadTs('../src/lib/updates.ts');
const base = 'https://github.com/cendysaputra/Rawlate/releases/download';
const release = (tag, names, extra = {}) => ({
  tag_name: tag,
  assets: names.map((name) => ({ name, browser_download_url: `${base}/${tag}/${name}` })),
  ...extra,
});

test('versions compare by number', () => {
  assert.ok(u.compareVersions('1.10.0', '1.9.9') > 0);
  assert.ok(u.compareVersions('1.2', '1.2.1') < 0);
  assert.equal(u.compareVersions('1.2', '1.2.0'), 0);
});

test('the newest APK wins, by its file name', () => {
  const list = [
    release('v1.2.1', ['rawlate-1.2.2.apk', 'rawlate-extension-1_2_1-chrome.zip']),
    release('v1.0.0', ['rawlate.apk']),
  ];
  assert.deepEqual(u.newestApk(list), { version: '1.2.2', url: `${base}/v1.2.1/rawlate-1.2.2.apk` });
  // A later release with only the extension does not hide the app
  assert.equal(u.newestApk([release('v1.9.0', ['rawlate-extension-chrome-1.9.0.zip']), ...list]).version, '1.2.2');
  assert.equal(u.newestApk([release('v1.0.0', ['rawlate.apk'])]).version, '1.0.0');
});

test('drafts, prereleases, other hosts and bad answers are ignored', () => {
  assert.equal(u.newestApk([release('v2.0.0', ['rawlate-2.0.0.apk'], { draft: true })]), null);
  assert.equal(u.newestApk([release('v2.0.0', ['rawlate-2.0.0.apk'], { prerelease: true })]), null);
  const other = { tag_name: 'v2', assets: [{ name: 'rawlate-2.0.0.apk', browser_download_url: 'https://evil.test/a.apk' }] };
  assert.equal(u.newestApk([other]), null);
  assert.equal(u.newestApk({ message: 'rate limited' }), null);
  assert.equal(u.newestApk([null, {}]), null);
});

test('only a newer version is offered', () => {
  const r = { version: '1.3.0', url: 'x' };
  assert.equal(u.updateFor(r, '1.2.2'), r);
  assert.equal(u.updateFor(r, '1.3.0'), null);
  assert.equal(u.updateFor(r, '1.4.0'), null);
  assert.equal(u.updateFor(null, '1.0.0'), null);
});
