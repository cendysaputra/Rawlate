import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import ts from 'typescript';

// Load TS module
const source = readFileSync(new URL('../src/lib/browserScript.ts', import.meta.url), 'utf8');
const js = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.ES2020, target: ts.ScriptTarget.ES2020 },
}).outputText;
const { parsePageMessage, looksLikeSlicedWebtoon, extFromMime } = await import(
  `data:text/javascript;base64,${Buffer.from(js).toString('base64')}`
);

const parse = (value) => parsePageMessage(JSON.stringify(value));

test('rejects malformed messages', () => {
  assert.equal(parsePageMessage('not json'), null);
  assert.equal(parsePageMessage('null'), null);
  assert.equal(parsePageMessage('"text"'), null);
  assert.equal(parse({ type: 'unknown' }), null);
  assert.equal(parse({ type: 'fetched', i: 'x' }), null);
});

test('scan keeps valid images only', () => {
  const msg = parse({
    type: 'scan',
    pageUrl: 'https://site.test/ch/1',
    title: 't'.repeat(1000),
    userAgent: 'UA',
    images: [{ i: 0, src: 'https://site.test/1.jpg', w: 800, h: 1200 }, { i: 'x', src: 1 }, null],
  });
  assert.equal(msg.type, 'scan');
  assert.deepEqual(msg.images, [{ i: 0, src: 'https://site.test/1.jpg', w: 800, h: 1200 }]);
  assert.equal(msg.title.length, 300);
});

test('scan caps the image count', () => {
  const images = Array.from({ length: 900 }, (_, i) => ({ i, src: `https://s.test/${i}.jpg`, w: 1, h: 1 }));
  assert.equal(parse({ type: 'scan', pageUrl: 'https://s.test', images }).images.length, 500);
});

test('invalid scan becomes an error', () => {
  assert.equal(parse({ type: 'scan', pageUrl: 'https://s.test', images: 'nope' }).type, 'error');
  assert.equal(parse({ type: 'scan', pageUrl: 'javascript:alert(1)', images: [] }).type, 'error');
});

test('meta needs http urls', () => {
  assert.equal(parse({ type: 'meta', url: 'javascript:alert(1)', title: 'x' }), null);
  const msg = parse({ type: 'meta', url: 'https://s.test/a', title: 'A', image: 'data:image/png;base64,AA' });
  assert.deepEqual(msg, { type: 'meta', url: 'https://s.test/a', title: 'A', image: undefined });
});

test('fetched accepts any data url', () => {
  const generic = 'data:application/octet-stream;base64,AAAA';
  assert.equal(parse({ type: 'fetched', i: 2, dataUrl: generic }).dataUrl, generic);
  assert.equal(parse({ type: 'fetched', i: 2, dataUrl: 'https://evil.test/x' }).dataUrl, undefined);
  assert.equal(parse({ type: 'fetched', i: 2, error: 'HTTP 403' }).error, 'HTTP 403');
});

test('webtoon slice detection', () => {
  const slices = Array.from({ length: 6 }, () => ({ w: 800, h: 600 }));
  const pages = Array.from({ length: 6 }, () => ({ w: 800, h: 1200 }));
  assert.equal(looksLikeSlicedWebtoon(slices), true);
  assert.equal(looksLikeSlicedWebtoon(pages), false);
  assert.equal(looksLikeSlicedWebtoon(slices.slice(0, 2)), false);
});

test('extension from mime or url', () => {
  assert.equal(extFromMime('image/png', ''), 'png');
  assert.equal(extFromMime(undefined, 'https://s.test/a.JPEG?x=1'), 'jpg');
  assert.equal(extFromMime('application/octet-stream', ''), 'jpg');
});
