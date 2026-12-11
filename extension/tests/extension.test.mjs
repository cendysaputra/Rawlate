import assert from 'node:assert/strict';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

import { manifest } from '../build.mjs';

async function loadTs(rel) {
  const out = await build({
    entryPoints: [fileURLToPath(new URL(rel, import.meta.url))],
    bundle: true,
    write: false,
    format: 'esm',
    platform: 'neutral',
  });
  return import(`data:text/javascript;base64,${Buffer.from(out.outputFiles[0].text).toString('base64')}`);
}

const { parsePageMessage, originPattern, hostPermissionOrigins } = await loadTs('../src/protocol.ts');

test('rejects junk messages', () => {
  assert.equal(parsePageMessage(null), null);
  assert.equal(parsePageMessage('scanned'), null);
  assert.equal(parsePageMessage({ type: 'x' }), null);
  assert.equal(parsePageMessage({ type: 'scanned', pageUrl: 'javascript:alert(1)', images: [] }), null);
  assert.equal(parsePageMessage({ type: 'page-bytes', i: 'a' }), null);
});

test('scanned keeps http images only', () => {
  const m = parsePageMessage({
    type: 'scanned',
    pageUrl: 'https://s.test/ch/1',
    title: 'x'.repeat(999),
    images: [
      { i: 0, src: 'https://s.test/1.jpg', w: 800, h: 1200 },
      { i: 1, src: 'file:///etc/passwd' },
      { i: 2, src: 'data:image/png;base64,AA' },
      null,
    ],
    nextUrl: 'chrome://settings',
  });
  assert.deepEqual(m.images, [{ i: 0, src: 'https://s.test/1.jpg', w: 800, h: 1200 }]);
  assert.equal(m.title.length, 300);
  assert.equal(m.nextUrl, undefined);
  assert.equal(m.prefetch, false);
});

test('page bytes accept data urls only', () => {
  assert.equal(parsePageMessage({ type: 'page-bytes', i: 1, dataUrl: 'https://x.test/a' }).dataUrl, undefined);
  const ok = 'data:image/png;base64,AA';
  assert.equal(parsePageMessage({ type: 'page-bytes', i: 1, dataUrl: ok }).dataUrl, ok);
});

test('origin pattern', () => {
  assert.equal(originPattern('https://a.test:8443/x?y'), 'https://a.test:8443/*');
  assert.equal(originPattern('chrome://extensions'), null);
});

test('image host permissions fit the optional host patterns', () => {
  assert.deepEqual(hostPermissionOrigins(['page-edge.kakao.com', 'page-edge.kakao.com', 'bad host/x']), [
    'https://page-edge.kakao.com/*',
    'http://page-edge.kakao.com/*',
  ]);
  const optional = manifest('chrome').optional_host_permissions;
  for (const o of hostPermissionOrigins(['a.test', 'b.test:8080'])) {
    assert.ok(optional.some((p) => p.split('://')[0] === o.split('://')[0]), o);
  }
});

test('manifest asks for minimal permissions', () => {
  for (const target of ['chrome', 'firefox']) {
    const m = manifest(target);
    assert.equal(m.manifest_version, 3);
    assert.equal(m.host_permissions, undefined);
    assert.ok(!m.permissions.includes('<all_urls>'));
    assert.ok(!m.content_scripts, 'content script is injected on demand');
  }
  assert.equal(manifest('chrome').background.service_worker, 'background.js');
  assert.deepEqual(manifest('firefox').background.scripts, ['background.js']);
});
