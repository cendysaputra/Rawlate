import assert from 'node:assert/strict';
import test from 'node:test';

import { loadTs } from './load.mjs';

const { sniffImageMime, SNIFF_BYTES } = await loadTs('../src/lib/imageType.ts');

const bytes = (...parts) =>
  Uint8Array.from(parts.flatMap((p) => (typeof p === 'string' ? [...p].map((c) => c.charCodeAt(0)) : p)));

test('image types are told from their first bytes', () => {
  assert.equal(sniffImageMime(bytes([0xff, 0xd8, 0xff, 0xe0], 'JFIF')), 'image/jpeg');
  assert.equal(sniffImageMime(bytes([0x89], 'PNG\r\n\x1a\n', [0, 0, 0, 13])), 'image/png');
  assert.equal(sniffImageMime(bytes('GIF89a', [1, 0])), 'image/gif');
  assert.equal(sniffImageMime(bytes('RIFF', [0, 0, 0, 0], 'WEBPVP8 ')), 'image/webp');
  assert.equal(sniffImageMime(bytes('BM', [0, 0, 0, 0])), 'image/bmp');
  assert.equal(sniffImageMime(bytes([0, 0, 0, 28], 'ftypavif')), 'image/avif');
  assert.ok(SNIFF_BYTES >= 12);
});

test('an HTML page or an empty file is not an image', () => {
  assert.equal(sniffImageMime(bytes('<!DOCTYPE html><html>')), null);
  assert.equal(sniffImageMime(bytes('{"error":"forbidden"}')), null);
  assert.equal(sniffImageMime(new Uint8Array()), null);
  assert.equal(sniffImageMime(bytes([0, 0, 0, 28], 'ftypheic')), null);
});
