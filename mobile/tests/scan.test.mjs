import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import test from 'node:test';

import { loadTs } from './load.mjs';

const scan = await loadTs('../../shared/scan.ts');
const dir = new URL('../../shared/fixtures/', import.meta.url);
const fixtures = readdirSync(dir)
  .filter((f) => f.endsWith('.json'))
  .map((f) => JSON.parse(readFileSync(new URL(f, dir), 'utf8')));

for (const fx of fixtures) {
  test(`fixture ${fx.name}: chapter images`, () => {
    const picked = scan.pickChapterImages(fx.candidates).map((k) => fx.candidates[k].src);
    assert.deepEqual(picked, fx.expect);
  });
  test(`fixture ${fx.name}: next chapter`, () => {
    assert.equal(scan.pickNextChapter(fx.links, fx.pageUrl), fx.expectNext);
  });
}

test('junk images', () => {
  assert.equal(scan.isJunkImage('https://s.test/img/logo.png'), true);
  assert.equal(scan.isJunkImage('https://s.test/uploads/ch1/01.jpg'), false);
  assert.equal(scan.isJunkImage('https://pagead2.googlesyndication.com/x.jpg'), true);
  assert.equal(scan.isJunkImage('https://s.test/a.jpg', 'wp-post-image avatar'), true);
});

test('normalize source url', () => {
  const n = scan.normalizeSourceUrl;
  assert.equal(n('https://Site.test/ch/1/#top'), 'https://site.test/ch/1');
  assert.equal(n('https://site.test/ch/1?utm_source=x&b=2&a=1&fbclid=z'), 'https://site.test/ch/1?a=1&b=2');
  assert.equal(n('https://site.test:443/'), 'https://site.test/');
  assert.equal(n('https://site.test/a//'), 'https://site.test/a');
  assert.equal(n('not a url'), 'not a url');
});

test('next chapter ignores other hosts and self', () => {
  const links = [
    { href: 'https://evil.test/ch/2', text: 'Next' },
    { href: '#', text: 'Next' },
    { href: 'javascript:void(0)', text: 'Next' },
  ];
  assert.equal(scan.pickNextChapter(links, 'https://s.test/ch/1'), null);
});

const htmlDir = new URL('../../shared/fixtures/html/', import.meta.url);
for (const f of readdirSync(htmlDir).filter((n) => n.endsWith('.html'))) {
  test(`html fixture ${f}`, () => {
    const html = readFileSync(new URL(f, htmlDir), 'utf8');
    const spec = JSON.parse(readFileSync(new URL(f.replace(/\.html$/, '.json'), htmlDir), 'utf8'));
    const urls = scan.extractImageUrlsFromHtml(html, spec.pageUrl);
    assert.deepEqual(scan.pickStaticImages(urls), spec.expect);
  });
}

test('srcset picks largest', () => {
  assert.equal(scan.bestFromSrcset('a.jpg 480w, b.jpg 1080w, c.jpg 720w'), 'b.jpg');
  assert.equal(scan.bestFromSrcset('a.jpg, b.jpg 2x'), 'b.jpg');
});
