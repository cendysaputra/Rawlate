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
  // A file is junk by its last word, so a title that starts with one stays a page
  for (const page of ['ad-astra-001.jpg', 'avatar-the-last-airbender_03.jpg', 'icon-of-sin-12.webp']) {
    assert.equal(scan.isJunkImage(`https://s.test/uploads/${page}`), false, page);
  }
  for (const junk of ['site-logo.png', 'banner-728x90.jpg', 'logo-dark@2x.png', 'ad_1.gif', 'ko-fi.png', 'top-banner-new.jpg']) {
    assert.equal(scan.isJunkImage(`https://s.test/uploads/${junk}`), true, junk);
  }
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

test('normalize source url: shared fixture', () => {
  const cases = JSON.parse(readFileSync(new URL('../../shared/fixtures/urls/normalize.json', import.meta.url), 'utf8'));
  for (const c of cases) assert.equal(scan.normalizeSourceUrl(c.in), c.out, c.in);
});

test('next chapter prefers chapter links over pagination', () => {
  const page = 'https://s.test/manga/x/ch-5';
  const links = [
    { href: 'https://s.test/manga/x/ch-5?page=2', text: '»', rel: 'next' },
    { href: 'https://s.test/manga/x/ch-6', text: 'Next Chapter' },
  ];
  assert.equal(scan.pickNextChapter(links, page), 'https://s.test/manga/x/ch-6');
  assert.equal(scan.pickNextChapter([links[0]], page), null);
  const q = [{ href: 'https://s.test/read.php?ch=6', text: 'Next' }];
  assert.equal(scan.pickNextChapter(q, 'https://s.test/read.php?ch=5'), 'https://s.test/read.php?ch=6');
});

test('static extraction edge cases', () => {
  assert.equal(scan.bestFromSrcset('a.jpg 400w,b.jpg 1200w'), 'b.jpg');
  assert.equal(scan.bestFromSrcset('data:image/png;base64,AA== 1x, big.jpg 2x'), 'big.jpg');
  const html = '<img data-lazy="true" src="https://c.test/s/01.jpg"><img data-url="https://s.test/ch/2" src="https://c.test/s/02.jpg">';
  assert.deepEqual(scan.extractImageUrlsFromHtml(html, 'https://s.test/'), ['https://c.test/s/01.jpg', 'https://c.test/s/02.jpg']);
  assert.equal(scan.isJunkImage('https://s.test/manga/ad-astra/ch1/01.jpg'), false);
  assert.equal(scan.isJunkImage('https://s.test/ads/123.jpg'), true);
});

test('side-by-side pages keep page order (right-to-left readers)', () => {
  // Page 1 is rightmost: visual left-to-right would reverse the chapter
  const pages = [1, 2, 3, 4].map((n) => ({
    src: `https://s.test/ch/${n}.jpg`,
    w: 800,
    h: 1150,
    width: 400,
    height: 575,
    top: 0,
    left: (4 - n) * 400,
  }));
  const picked = scan.pickChapterImages(pages).map((k) => pages[k].src);
  assert.deepEqual(picked, pages.map((p) => p.src));
});

test('stacked pages still follow the screen', () => {
  // DOM order differs from the layout
  const pages = [3, 1, 2].map((n) => ({ src: `https://s.test/ch/${n}.jpg`, w: 800, h: 1150, width: 400, height: 575, top: n * 600, left: 0 }));
  const picked = scan.pickChapterImages(pages).map((k) => pages[k].src);
  assert.deepEqual(picked, ['https://s.test/ch/1.jpg', 'https://s.test/ch/2.jpg', 'https://s.test/ch/3.jpg']);
});

test('pages on one row follow the page order, ltr or rtl', () => {
  const page = (src, left) => ({ src, w: 800, h: 1200, width: 400, top: 100, left });
  const items = [page('https://c.test/a.jpg', 400), page('https://c.test/b.jpg', 0)];
  assert.deepEqual(scan.pickChapterImages(items).map((k) => items[k].src.slice(-5)), ['a.jpg', 'b.jpg']);
});
