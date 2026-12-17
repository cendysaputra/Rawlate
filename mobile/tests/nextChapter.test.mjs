import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import test from 'node:test';

import { loadTs } from './load.mjs';

const next = await loadTs('../src/lib/nextChapter.ts');

const htmlDir = new URL('../../shared/fixtures/html/', import.meta.url);
for (const f of readdirSync(htmlDir).filter((n) => n.endsWith('.html'))) {
  test(`static chapter images: ${f}`, () => {
    const html = readFileSync(new URL(f, htmlDir), 'utf8');
    const spec = JSON.parse(readFileSync(new URL(f.replace(/\.html$/, '.json'), htmlDir), 'utf8'));
    assert.deepEqual(next.staticChapterImages(html, spec.pageUrl), spec.expect);
  });
}

test('a page built by scripts has no static images', () => {
  assert.deepEqual(next.staticChapterImages('<div id="app"></div><script src="/app.js"></script>', 'https://s.test/c/1'), []);
});

test('next chapter link from HTML', () => {
  const page = 'https://s.test/manga/x/chapter-12/';
  const html = `
    <a href="/manga/x/chapter-11/">&laquo; Prev</a>
    <a class="btn next_page" href="/manga/x/chapter-13/"><span>Next</span> <i>&raquo;</i></a>
    <a href="https://other.test/ad">Next chapter</a>`;
  assert.equal(next.nextChapterFromHtml(html, page), 'https://s.test/manga/x/chapter-13/');
  assert.equal(
    next.nextChapterFromHtml('<link rel="next" href="https://s.test/manga/x/chapter-13">', page),
    'https://s.test/manga/x/chapter-13',
  );
  // Pagination and other sites are not chapters
  assert.equal(next.nextChapterFromHtml('<a href="?page=2">Next</a>', page), null);
  assert.equal(next.nextChapterFromHtml('<a href="https://other.test/x">Next chapter</a>', page), null);
  assert.equal(next.nextChapterFromHtml('', page), null);
});

test('page title from HTML', () => {
  assert.equal(next.pageTitleFromHtml('<head><title>\n Solo Leveling Chapter 13 &amp; more | Site </title></head>'), 'Solo Leveling Chapter 13 & more | Site');
  assert.equal(next.pageTitleFromHtml('<p>no title</p>'), '');
});
