import assert from 'node:assert/strict';
import test from 'node:test';
import vm from 'node:vm';

import { loadTs } from './load.mjs';

const pt = await loadTs('../src/lib/pageTranslate.ts');
const { parsePageMessage } = await loadTs('../src/lib/browserScript.ts');
const scan = await loadTs('../../shared/scan.ts');

/** Fake Google: answers [translation, lang] per q, or a fixed status. */
function fakeGoogle({ status = 200, fail = false, translate = (t) => `ID:${t}` } = {}) {
  const calls = [];
  const fetch = async (url, init) => {
    const texts = new URLSearchParams(init.body).getAll('q');
    calls.push({ url, texts, init });
    if (fail) throw new Error('offline');
    return {
      ok: status >= 200 && status < 300,
      status,
      json: async () => texts.map((t) => [translate(t), 'ja']),
    };
  };
  return { fetch, calls };
}

test('chunks keep order and respect both limits', () => {
  assert.deepEqual(pt.chunkTexts(['a', 'b', 'c'], 2, 100), [['a', 'b'], ['c']]);
  assert.deepEqual(pt.chunkTexts(['aaaa', 'bbbb', 'c'], 10, 6), [['aaaa'], ['bbbb', 'c']]);
  // A text longer than the limit still goes, alone
  assert.deepEqual(pt.chunkTexts(['x'.repeat(20), 'y'], 10, 6), [['x'.repeat(20)], ['y']]);
  assert.deepEqual(pt.chunkTexts([]), []);
});

test('google answers are read in every shape it uses', () => {
  assert.deepEqual(pt.parseGoogleBatch([['Rumah', 'ja'], ['Masuk', 'ja']], 2), ['Rumah', 'Masuk']);
  assert.deepEqual(pt.parseGoogleBatch(['Rumah', 'Masuk'], 2), ['Rumah', 'Masuk']);
  assert.deepEqual(pt.parseGoogleBatch([['Rumah', 'ja']], 1), ['Rumah']);
  assert.deepEqual(pt.parseGoogleBatch(['Rumah', 'ja'], 1), ['Rumah']);
  assert.equal(pt.parseGoogleBatch([['Rumah', 'ja']], 2), null);
  assert.equal(pt.parseGoogleBatch({ error: 1 }, 1), null);
  assert.equal(pt.parseGoogleBatch([[1, 'ja']], 1), null);
});

test('request body sends one q per text, encoded', () => {
  const body = pt.requestBody(['次の話', 'a&b=c']);
  assert.deepEqual(new URLSearchParams(body).getAll('q'), ['次の話', 'a&b=c']);
});

test('cache forgets the least recently used text', () => {
  const cache = new pt.TextCache(2);
  cache.set('a', '1');
  cache.set('b', '2');
  assert.equal(cache.get('a'), '1'); // a is fresh again
  cache.set('c', '3');
  assert.equal(cache.get('b'), undefined);
  assert.equal(cache.get('a'), '1');
  assert.equal(cache.size, 2);
});

test('texts are translated in batches, deduped and cached', async () => {
  const g = fakeGoogle();
  const state = pt.createTranslatorState();
  const got = [];
  const texts = Array.from({ length: 250 }, (_, i) => `第${i}話`);
  const res = await pt.translateTexts([...texts, '第0話'], { fetch: g.fetch, state, onPairs: (p) => got.push(...p) });
  assert.equal(res.translated, 250);
  assert.equal(res.failure, undefined);
  assert.equal(g.calls.length, 3); // 100 + 100 + 50
  assert.equal(g.calls[0].url, pt.GOOGLE_TRANSLATE_URL);
  assert.equal(g.calls[0].init.method, 'POST');
  assert.equal(new Map(got).get('第7話'), 'ID:第7話');

  // Second time: from the cache, no request
  const again = [];
  const res2 = await pt.translateTexts(['第7話'], { fetch: g.fetch, state, onPairs: (p) => again.push(...p) });
  assert.equal(res2.translated, 1);
  assert.equal(g.calls.length, 3);
  assert.deepEqual(again, [['第7話', 'ID:第7話']]);
});

test('a rate limit keeps what was done, stops, and waits before asking again', async () => {
  let now = 1000;
  const state = pt.createTranslatorState();
  state.cache.set('ホーム', 'Beranda');
  const g = fakeGoogle({ status: 429 });
  const got = [];
  const res = await pt.translateTexts(['ホーム', 'ランキング'], {
    fetch: g.fetch,
    state,
    now: () => now,
    onPairs: (p) => got.push(...p),
  });
  assert.equal(res.failure, 'limited');
  assert.equal(res.translated, 1);
  assert.deepEqual(got, [['ホーム', 'Beranda']]);
  assert.equal(state.blockedUntil, 1000 + pt.COOLDOWN_MS);

  // During the cooldown Google is not asked at all
  const ok = fakeGoogle();
  const res2 = await pt.translateTexts(['ランキング'], { fetch: ok.fetch, state, now: () => now, onPairs: () => {} });
  assert.equal(res2.failure, 'limited');
  assert.equal(ok.calls.length, 0);

  now += pt.COOLDOWN_MS + 1;
  const res3 = await pt.translateTexts(['ランキング'], { fetch: ok.fetch, state, now: () => now, onPairs: () => {} });
  assert.equal(res3.failure, undefined);
  assert.equal(ok.calls.length, 1);
});

test('network errors and odd answers are reported, not thrown', async () => {
  const offline = fakeGoogle({ fail: true });
  const res = await pt.translateTexts(['ログイン'], { fetch: offline.fetch, state: pt.createTranslatorState(), onPairs: () => {} });
  assert.equal(res.failure, 'network');

  const odd = async () => ({ ok: true, status: 200, json: async () => ({ nope: true }) });
  const res2 = await pt.translateTexts(['ログイン'], { fetch: odd, state: pt.createTranslatorState(), onPairs: () => {} });
  assert.equal(res2.failure, 'invalid');

  const server = fakeGoogle({ status: 500 });
  const res3 = await pt.translateTexts(['ログイン'], { fetch: server.fetch, state: pt.createTranslatorState(), onPairs: () => {} });
  assert.equal(res3.failure, 'network');
});

test('turning translation off stops further requests', async () => {
  const g = fakeGoogle();
  let current = true;
  const texts = Array.from({ length: 500 }, (_, i) => `t${i}`);
  const got = [];
  await pt.translateTexts(texts, {
    fetch: g.fetch,
    state: pt.createTranslatorState(),
    concurrency: 1,
    isCurrent: () => current,
    onPairs: (p) => {
      got.push(...p);
      current = false;
    },
  });
  assert.equal(g.calls.length, 1);
  assert.equal(got.length, 100);
});

test('page text messages are validated', () => {
  const parse = (v) => parsePageMessage(JSON.stringify(v));
  const ok = parse({ type: 'texts', sid: 'abc', id: 3, texts: ['ホーム', 5, '', 'x'.repeat(5000), 'メニュー'], initial: true });
  assert.deepEqual(ok, { type: 'texts', sid: 'abc', id: 3, texts: ['ホーム', 'メニュー'], initial: true, more: false });
  assert.equal(parse({ type: 'texts', sid: '', id: 1, texts: [] }), null);
  assert.equal(parse({ type: 'texts', sid: 'a', id: 'x', texts: [] }), null);
  assert.equal(parse({ type: 'texts', sid: 'a', id: 1, texts: 'nope' }), null);
  const many = parse({ type: 'texts', sid: 'a', id: 1, texts: Array.from({ length: 5000 }, (_, i) => `t${i}`) });
  assert.equal(many.texts.length, pt.MAX_PAGE_TEXTS);
});

test('page runtime and commands are valid JavaScript', () => {
  new vm.Script(pt.PAGE_TEXT_SCRIPT);
  new vm.Script(pt.runTextStart());
  new vm.Script(pt.runTextApply('s1', 2, [['次の話', 'Bab berikutnya\u2028'], ['"q"', "'x'"]]));
  new vm.Script(pt.runTextFinish('s1', 2));
  new vm.Script(pt.runTextRestore());
  // Without the runtime the commands do nothing
  assert.equal(vm.runInNewContext(`var window = {}; ${pt.runTextRestore()}`), true);
});

test('site of a page', () => {
  assert.equal(pt.textHost('https://Manga.Example.jp/ch/1'), 'manga.example.jp');
  assert.equal(pt.textHost('not a url'), null);
  assert.equal(pt.textHost(null), null);
});

test('next chapter is found from the original link text of a translated page', () => {
  const link = (href, text, orig) => ({
    textContent: text,
    orig,
    id: '',
    getAttribute: (name) => (name === 'href' ? href : null),
  });
  const anchors = [link('/ch/1', 'Episode sebelumnya', '前の話'), link('/ch/3', 'Cerita selanjutnya', '次の話')];
  const doc = (hook) => ({
    defaultView: hook ? { __rawlateText: hook } : {},
    querySelectorAll: (sel) => (sel.startsWith('link') ? [] : anchors),
  });
  const page = 'https://manga.test/ch/2';
  assert.equal(scan.findNextChapter(doc(null), page), null);
  assert.equal(scan.findNextChapter(doc({ originalText: (el) => el.orig }), page), 'https://manga.test/ch/3');
  // A broken hook falls back to the page's text
  const broken = { originalText: () => { throw new Error('x'); } };
  assert.equal(scan.findNextChapter(doc(broken), page), null);
});
