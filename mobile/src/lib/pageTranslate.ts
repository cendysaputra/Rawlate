// Page text translation for the in-app browser (titles, menus, buttons).
//
// Uses Google Translate's free web endpoint straight from the phone. It is
// separate from the Rawlate server and its LLM, so it never takes a request
// from the comic translation quota.

/** Free Google Translate endpoint: many `q` fields in, one result per field out. */
export const GOOGLE_TRANSLATE_URL = 'https://translate.googleapis.com/translate_a/t?client=gtx&sl=auto&tl=id';

/** Texts per request and characters per request. */
export const CHUNK_ITEMS = 100;
export const CHUNK_CHARS = 5000;
/** Requests running at once. */
export const CONCURRENCY = 2;
/** One request may take this long. */
export const REQUEST_TIMEOUT_MS = 15000;
/** After Google says "too many requests", wait this long before asking again. */
export const COOLDOWN_MS = 60000;
/** Translations kept in memory for this app run. */
export const CACHE_MAX = 4000;

/** Limits of one batch sent by the page. */
export const MAX_PAGE_TEXTS = 1500;
export const MAX_TEXT_LENGTH = 2000;

export type TranslateFailure = 'limited' | 'network' | 'invalid';

/** Small least-recently-used cache: source text -> Indonesian text. */
export class TextCache {
  private map = new Map<string, string>();

  constructor(private readonly max: number = CACHE_MAX) {}

  get(text: string): string | undefined {
    const v = this.map.get(text);
    if (v === undefined) return undefined;
    this.map.delete(text);
    this.map.set(text, v);
    return v;
  }

  set(text: string, translated: string): void {
    this.map.delete(text);
    this.map.set(text, translated);
    while (this.map.size > this.max) {
      const oldest = this.map.keys().next().value as string;
      this.map.delete(oldest);
    }
  }

  get size(): number {
    return this.map.size;
  }

  clear(): void {
    this.map.clear();
  }
}

/** Shared state of the translator for this app run. */
export interface TranslatorState {
  cache: TextCache;
  /** No requests to Google before this time (ms) */
  blockedUntil: number;
}

export function createTranslatorState(): TranslatorState {
  return { cache: new TextCache(), blockedUntil: 0 };
}

/** Split texts into request-sized groups, keeping their order. */
export function chunkTexts(texts: string[], maxItems: number = CHUNK_ITEMS, maxChars: number = CHUNK_CHARS): string[][] {
  const out: string[][] = [];
  let cur: string[] = [];
  let chars = 0;
  for (const t of texts) {
    if (cur.length && (cur.length >= maxItems || chars + t.length > maxChars)) {
      out.push(cur);
      cur = [];
      chars = 0;
    }
    cur.push(t);
    chars += t.length;
  }
  if (cur.length) out.push(cur);
  return out;
}

/** Results of one request, or null when the answer has an unexpected shape. */
export function parseGoogleBatch(json: unknown, count: number): string[] | null {
  if (!Array.isArray(json)) return null;
  // One text with a fixed source language comes back flat
  if (count === 1 && typeof json[0] === 'string' && json.length <= 2 && !Array.isArray(json[1])) return [json[0]];
  if (json.length !== count) return null;
  const out: string[] = [];
  for (const item of json) {
    if (typeof item === 'string') out.push(item);
    else if (Array.isArray(item) && typeof item[0] === 'string') out.push(item[0]);
    else return null;
  }
  return out;
}

/** Form body with one `q` per text. */
export function requestBody(texts: string[]): string {
  return texts.map((t) => `q=${encodeURIComponent(t)}`).join('&');
}

type FetchLike = (
  url: string,
  init: { method: string; headers: Record<string, string>; body: string; signal?: AbortSignal },
) => Promise<{ ok: boolean; status: number; json: () => Promise<unknown> }>;

class BatchError extends Error {
  constructor(readonly failure: TranslateFailure) {
    super(failure);
  }
}

async function requestBatch(fetchFn: FetchLike, texts: string[], timeoutMs: number): Promise<string[]> {
  const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = ctrl ? setTimeout(() => ctrl.abort(), timeoutMs) : null;
  try {
    let res: Awaited<ReturnType<FetchLike>>;
    try {
      res = await fetchFn(GOOGLE_TRANSLATE_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8' },
        body: requestBody(texts),
        signal: ctrl?.signal,
      });
    } catch {
      throw new BatchError('network');
    }
    if (res.status === 429 || res.status === 503 || res.status === 403) throw new BatchError('limited');
    if (!res.ok) throw new BatchError('network');
    let json: unknown;
    try {
      json = await res.json();
    } catch {
      throw new BatchError('invalid');
    }
    const parsed = parseGoogleBatch(json, texts.length);
    if (!parsed) throw new BatchError('invalid');
    return parsed;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export interface TranslateOptions {
  fetch: FetchLike;
  state: TranslatorState;
  /** Gets each group of [source, translation] as soon as it is ready */
  onPairs: (pairs: [string, string][]) => void;
  /** False once the page moved on or translation was turned off: stop asking Google */
  isCurrent?: () => boolean;
  now?: () => number;
  concurrency?: number;
  timeoutMs?: number;
}

export interface TranslateResult {
  /** Texts that got a translation (cache included) */
  translated: number;
  /** Why some texts got none */
  failure?: TranslateFailure;
}

/** Translate page texts to Indonesian, cached ones first, the rest in small requests. */
export async function translateTexts(texts: string[], opts: TranslateOptions): Promise<TranslateResult> {
  const now = opts.now ?? Date.now;
  const isCurrent = opts.isCurrent ?? (() => true);
  const unique: string[] = [];
  const seen = new Set<string>();
  for (const t of texts) {
    if (typeof t !== 'string' || !t || seen.has(t)) continue;
    seen.add(t);
    unique.push(t);
  }
  const cached: [string, string][] = [];
  const missing: string[] = [];
  for (const t of unique) {
    const hit = opts.state.cache.get(t);
    if (hit !== undefined) cached.push([t, hit]);
    else missing.push(t);
  }
  let translated = cached.length;
  if (cached.length) opts.onPairs(cached);
  if (!missing.length) return { translated };
  if (now() < opts.state.blockedUntil) return { translated, failure: 'limited' };

  const queue = chunkTexts(missing);
  let failure: TranslateFailure | undefined;
  const worker = async () => {
    for (;;) {
      if (failure || !isCurrent()) return;
      const group = queue.shift();
      if (!group) return;
      try {
        const out = await requestBatch(opts.fetch, group, opts.timeoutMs ?? REQUEST_TIMEOUT_MS);
        const pairs: [string, string][] = [];
        group.forEach((src, k) => {
          const tr = out[k];
          if (!tr) return;
          opts.state.cache.set(src, tr);
          pairs.push([src, tr]);
        });
        translated += pairs.length;
        if (pairs.length && isCurrent()) opts.onPairs(pairs);
      } catch (e) {
        const kind = e instanceof BatchError ? e.failure : 'network';
        if (kind === 'limited') opts.state.blockedUntil = now() + COOLDOWN_MS;
        // Keep the first reason; a limit is the one worth telling
        if (!failure || kind === 'limited') failure = kind;
      }
    }
  };
  const n = Math.max(1, Math.min(opts.concurrency ?? CONCURRENCY, queue.length));
  await Promise.all(Array.from({ length: n }, worker));
  return failure ? { translated, failure } : { translated };
}

/** What to tell the reader when some text stayed untranslated. */
export function failureMessage(failure: TranslateFailure): string {
  switch (failure) {
    case 'limited':
      return 'Google Translate lagi membatasi permintaan. Sebagian teks belum diterjemahkan, coba lagi sebentar lagi.';
    case 'network':
      return 'Google Translate tidak bisa dihubungi. Cek koneksi, lalu coba lagi.';
    case 'invalid':
      return 'Jawaban Google Translate tidak bisa dibaca. Coba lagi nanti.';
  }
}

// ---------- page runtime ----------

/** JSON that is also safe inside injected JavaScript. */
const js = (v: unknown) => JSON.stringify(v).replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');

/**
 * Page runtime: finds text nodes (and a few attributes), sends their text,
 * puts translations in place, remembers the originals for "Asli", and watches
 * the page for new text while it is on. Images and Rawlate's own text boxes
 * are left alone.
 */
export function buildPageTextScript(): string {
  return `(function () {
  if (window.__rawlateText) return;
  var post = function (m) { try { window.ReactNativeWebView.postMessage(JSON.stringify(m)); } catch (e) {} };
  var LETTER;
  try { LETTER = new RegExp('\\\\p{L}', 'u'); } catch (e) { LETTER = /[A-Za-z\\u00C0-\\u024F\\u0370-\\u1FFF\\u3040-\\u30FF\\u3400-\\u9FFF\\uAC00-\\uD7AF\\uF900-\\uFAFF]/; }
  var SKIP_TAGS = { SCRIPT: 1, STYLE: 1, NOSCRIPT: 1, TEXTAREA: 1, CODE: 1, PRE: 1, KBD: 1, SAMP: 1, TEMPLATE: 1, SVG: 1, MATH: 1, IFRAME: 1, CANVAS: 1, VIDEO: 1, AUDIO: 1, OBJECT: 1 };
  var SKIP_SEL = '[translate="no"],.notranslate,[data-rawlate-overlay]';
  var MAX_TEXTS = ${MAX_PAGE_TEXTS}, MAX_LEN = ${MAX_TEXT_LENGTH}, MAX_CHARS = 60000;
  var sid = Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
  var on = false, seq = 0, timer = 0, firstAt = 0, observer = null;
  var done = new WeakMap(), busy = new WeakSet(), attrDone = new WeakMap(), attrBusy = new WeakMap();
  var applied = [], pending = {};

  function split(v) { var m = /^(\\s*)([\\s\\S]*?)(\\s*)$/.exec(v); return [m[1], m[2], m[3]]; }
  function key(core) { return core.replace(/\\s+/g, ' '); }
  function wanted(k) { return k.length > 0 && k.length <= MAX_LEN && LETTER.test(k); }
  function accept(n) {
    if (n.nodeType === 3) return 1;
    var tag = String(n.tagName || '').toUpperCase();
    if (SKIP_TAGS[tag] || n.isContentEditable) return 2;
    try { if (n.matches(SKIP_SEL)) return 2; } catch (e) {}
    return 1;
  }
  function inView(el, view, rects) {
    if (!el) return false;
    var hit = rects.get(el);
    if (hit !== undefined) return hit;
    var r = el.getBoundingClientRect();
    hit = r.width > 0 && r.height > 0 && r.bottom > 0 && r.top < view;
    rects.set(el, hit);
    return hit;
  }

  function collect(initial) {
    if (!on) return;
    if (!document.body) {
      if (initial) post({ type: 'texts', sid: sid, id: ++seq, texts: [], initial: true, more: false });
      return;
    }
    var id = ++seq, byText = Object.create(null), list = [], chars = 0, more = false;
    var view = window.innerHeight || 800, rects = new Map();
    function add(k, target, el) {
      if (byText[k]) { byText[k].push(target); return true; }
      if (list.length >= MAX_TEXTS || chars + k.length > MAX_CHARS) { more = true; return false; }
      byText[k] = [target];
      chars += k.length;
      list.push({ t: k, v: inView(el, view, rects) });
      return true;
    }
    function attr(el, name, value) {
      if (!value) return;
      var d = attrDone.get(el);
      if (d && d[name] === value) return;
      var b = attrBusy.get(el);
      if (b && b[name]) return;
      var p = split(value), k = key(p[1]);
      if (!wanted(k)) return;
      if (add(k, { el: el, attr: name, orig: value, lead: p[0], trail: p[2] }, el)) {
        if (!b) { b = {}; attrBusy.set(el, b); }
        b[name] = true;
      }
    }
    var walker = document.createTreeWalker(document.body, 5, { acceptNode: accept });
    var n;
    while ((n = walker.nextNode())) {
      if (n.nodeType === 3) {
        if (busy.has(n)) continue;
        var v = n.nodeValue || '', d = done.get(n);
        if (d && d.tr === v) continue;
        var p = split(v), k = key(p[1]);
        if (!wanted(k)) continue;
        if (add(k, { n: n, orig: v, lead: p[0], trail: p[2] }, n.parentElement)) busy.add(n);
      } else {
        var tag = String(n.tagName || '').toUpperCase();
        if (tag === 'INPUT' || tag === 'TEXTAREA') attr(n, 'placeholder', n.getAttribute('placeholder'));
        if (tag === 'INPUT' && /^(submit|button|reset)$/i.test(n.type || '')) attr(n, 'value', n.getAttribute('value'));
      }
    }
    if (!list.length) {
      if (initial) post({ type: 'texts', sid: sid, id: id, texts: [], initial: true, more: false });
      return;
    }
    // What is on screen goes first
    var texts = list.filter(function (x) { return x.v; }).concat(list.filter(function (x) { return !x.v; }))
      .map(function (x) { return x.t; });
    pending[id] = { byText: byText, more: more, applied: 0 };
    post({ type: 'texts', sid: sid, id: id, texts: texts, initial: !!initial, more: more });
  }

  function release(t) {
    if (t.n) busy.delete(t.n);
    else { var b = attrBusy.get(t.el); if (b) delete b[t.attr]; }
  }

  function apply(s, id, pairs) {
    if (s !== sid || !on) return;
    var p = pending[id];
    if (!p) return;
    for (var i = 0; i < pairs.length; i++) {
      var k = pairs[i][0], tr = pairs[i][1], targets = p.byText[k];
      if (!targets || typeof tr !== 'string') continue;
      for (var j = 0; j < targets.length; j++) {
        var t = targets[j], full = t.lead + tr + t.trail;
        // Same text back (already Indonesian): noted, so it is not sent again
        if (t.n) {
          if (t.n.nodeValue === t.orig) {
            if (full !== t.orig) {
              t.n.nodeValue = full;
              applied.push({ n: t.n, orig: t.orig, tr: full });
            }
            done.set(t.n, { orig: t.orig, tr: full });
          }
        } else if (t.el.getAttribute(t.attr) === t.orig) {
          if (full !== t.orig) {
            t.el.setAttribute(t.attr, full);
            applied.push({ el: t.el, attr: t.attr, orig: t.orig, tr: full });
          }
          var d = attrDone.get(t.el);
          if (!d) { d = {}; attrDone.set(t.el, d); }
          d[t.attr] = full;
        }
        release(t);
      }
      p.applied += 1;
      delete p.byText[k];
    }
  }

  function finish(s, id) {
    if (s !== sid) return;
    var p = pending[id];
    if (!p) return;
    delete pending[id];
    for (var k in p.byText) { var list = p.byText[k]; for (var j = 0; j < list.length; j++) release(list[j]); }
    // More text waits only when this batch got somewhere; otherwise the next page change asks again
    if (p.more && p.applied && on) schedule(300);
  }

  function schedule(ms) {
    var now = Date.now();
    if (!timer) firstAt = now;
    clearTimeout(timer);
    // A page that never stops changing still gets looked at
    timer = setTimeout(function () { timer = 0; collect(false); }, now - firstAt > 2000 ? 0 : ms);
  }

  function watch() {
    if (observer || typeof MutationObserver === 'undefined' || !document.body) return;
    observer = new MutationObserver(function (recs) {
      if (!on) return;
      for (var i = 0; i < recs.length; i++) {
        var r = recs[i];
        if (r.type === 'characterData') { var d = done.get(r.target); if (d && d.tr === r.target.nodeValue) continue; }
        schedule(700);
        return;
      }
    });
    observer.observe(document.body, { childList: true, subtree: true, characterData: true });
  }

  function start() {
    on = true;
    watch();
    collect(true);
  }

  function restore() {
    on = false;
    if (observer) { observer.disconnect(); observer = null; }
    clearTimeout(timer);
    timer = 0;
    for (var i = applied.length - 1; i >= 0; i--) {
      var a = applied[i];
      if (a.n) { if (a.n.nodeValue === a.tr) a.n.nodeValue = a.orig; }
      else if (a.el.getAttribute(a.attr) === a.tr) a.el.setAttribute(a.attr, a.orig);
    }
    applied = [];
    pending = {};
    done = new WeakMap();
    busy = new WeakSet();
    attrDone = new WeakMap();
    attrBusy = new WeakMap();
  }

  /** Text of an element as the site wrote it (finding the next chapter). */
  function originalText(el) {
    var out = '';
    try {
      var w = document.createTreeWalker(el, 4), n;
      while ((n = w.nextNode())) { var d = done.get(n); out += d && d.tr === n.nodeValue ? d.orig : (n.nodeValue || ''); }
    } catch (e) { return el.textContent || ''; }
    return out;
  }

  window.__rawlateText = {
    start: start,
    apply: apply,
    finish: finish,
    restore: restore,
    originalText: originalText,
    isOn: function () { return on; },
  };
})();`;
}

/** Built once per app run. */
export const PAGE_TEXT_SCRIPT = buildPageTextScript();

const ifTextReady = (call: string) => `if (window.__rawlateText) { window.__rawlateText.${call}; } true;`;

/** Install the runtime if needed and translate the page text. */
export const runTextStart = () => `${PAGE_TEXT_SCRIPT}\nwindow.__rawlateText.start(); true;`;
export const runTextApply = (sid: string, id: number, pairs: [string, string][]) =>
  ifTextReady(`apply(${js(sid)}, ${id}, ${js(pairs)})`);
export const runTextFinish = (sid: string, id: number) => ifTextReady(`finish(${js(sid)}, ${id})`);
/** Put the site's own text back and stop watching. */
export const runTextRestore = () => ifTextReady('restore()');

/** Host of a page, for "keep translating on this site". */
export function textHost(url: string | null | undefined): string | null {
  if (!url) return null;
  try {
    return new URL(url).host.toLowerCase() || null;
  } catch {
    return null;
  }
}
