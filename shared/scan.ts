// Shared page scanner
// Used by the app WebView script and the browser extension.
// No imports: bundled into injected scripts.

export interface ScannedImage {
  i: number;
  src: string;
  w: number;
  h: number;
}

/** Image facts for picking. */
export interface Candidate {
  src: string;
  /** Natural size */
  w: number;
  h: number;
  /** Rendered box */
  width: number;
  height?: number;
  top: number;
  left: number;
  hidden?: boolean;
  /** id/class */
  hint?: string;
}

export const LAZY_ATTRS = [
  'data-src',
  'data-lazy-src',
  'data-original',
  'data-url',
  'data-lazy',
  'data-echo',
  'data-cfsrc',
  'data-pagespeed-lazy-src',
  'data-wpfc-original-src',
];

const MIN_W = 200;
const MIN_H = 150;
/** Width vs chapter column. */
const MIN_WIDTH_SHARE = 0.4;
/** On-screen page vs viewport, either side. */
const VISIBLE_SHARE = 0.4;

// Ads, logos, icons
const JUNK_RE =
  /(^|[\W_])(logo|icon|favicon|avatar|banner|ads?|advert\w*|sponsor\w*|promo|thumb(nail)?s?|emoji|badge|button|gravatar|discord|patreon|ko-?fi|paypal|facebook|twitter|social)([\W_]|$)/i;
const JUNK_HOST_RE = /(doubleclick|googlesyndication|adservice|adnxs|exoclick|juicyads|popads|propellerads|mgid)\./i;
// Folder named like junk (a series slug like "ad-astra" is not)
const JUNK_DIR_RE =
  /^(ads?|adverts?|advertising|banners?|icons?|logos?|avatars?|emojis?|badges?|buttons?|sponsors?|promos?|thumbs?|thumbnails?|social)$/i;

// One junk word, and words that only describe it ("banner-top", "logo-dark")
const JUNK_WORD_RE =
  /^(logo|icon|favicon|avatar|banner|ads?|advert\w*|sponsor\w*|promo|thumb(nail)?s?|emoji|badge|button|gravatar|discord|patreon|kofi|paypal|facebook|twitter|social)$/i;
const JUNK_QUALIFIER_RE = /^(top|bottom|left|right|side|header|footer|small|large|big|mobile|desktop|dark|light|new|img|image)$/i;

/**
 * File named like junk: its last word is a junk word ("site-logo.png"). A title that
 * only starts with one ("ad-astra-001.jpg", "avatar-the-last-airbender_03.jpg") is a page.
 */
function isJunkFile(file: string): boolean {
  const words = file
    .replace(/\.[a-z0-9]+$/i, '')
    .replace(/ko-fi/gi, 'kofi')
    .split(/[^a-z]+/i)
    .filter((w) => w.length > 1 && !JUNK_QUALIFIER_RE.test(w));
  return words.length > 0 && JUNK_WORD_RE.test(words[words.length - 1]);
}

/** Ad, logo or icon. `hint` is the element's id and class, never its alt text. */
export function isJunkImage(src: string, hint = ''): boolean {
  let path = src;
  try {
    const u = new URL(src);
    if (JUNK_HOST_RE.test(u.host)) return true;
    path = u.pathname;
  } catch {
    // relative or data URL
  }
  const segments = path.split('/');
  const file = segments.pop() ?? '';
  return isJunkFile(file) || segments.some((s) => JUNK_DIR_RE.test(s)) || JUNK_RE.test(hint);
}

/** Chapter images, in reading order. */
export function pickChapterImages(items: Candidate[]): number[] {
  const ok = items
    .map((c, idx) => ({ c, idx }))
    .filter(({ c }) => !c.hidden && c.w >= MIN_W && c.h >= MIN_H && !isJunkImage(c.src, c.hint));
  if (!ok.length) return [];
  // Dominant column width
  const buckets = new Map<number, number>();
  for (const { c } of ok) {
    const key = Math.round(c.width / 20);
    buckets.set(key, (buckets.get(key) ?? 0) + 1);
  }
  let bestKey = 0;
  let bestCount = 0;
  for (const [key, count] of buckets) {
    if (count > bestCount || (count === bestCount && key > bestKey)) {
      bestKey = key;
      bestCount = count;
    }
  }
  const column = bestCount > 1 ? bestKey * 20 : Math.max(...ok.map(({ c }) => c.width));
  const kept = ok.filter(({ c }) => c.width >= column * MIN_WIDTH_SHARE);
  const byTop = [...kept].sort((a, b) => a.c.top - b.c.top || a.c.left - b.c.left);
  // Pages side by side (page-flip readers, often right to left): the page's own order wins
  if (isRow(byTop.map(({ c }) => c))) return kept.map(({ idx }) => idx);
  return byTop.map(({ idx }) => idx);
}

/** Most neighbours share a row. */
function isRow(sorted: Candidate[]): boolean {
  if (sorted.length < 2) return false;
  let same = 0;
  for (let k = 1; k < sorted.length; k++) {
    const a = sorted[k - 1];
    const h = a.height ?? a.width * 1.4;
    if (sorted[k].top < a.top + h * 0.5) same++;
  }
  return same * 2 >= sorted.length - 1;
}

/** Detect webtoon slices. */
export function looksLikeSlicedWebtoon(images: Pick<ScannedImage, 'w' | 'h'>[]): boolean {
  if (images.length < 3) return false;
  const widths = new Map<number, number>();
  for (const img of images) widths.set(img.w, (widths.get(img.w) ?? 0) + 1);
  const commonWidthShare = Math.max(...widths.values()) / images.length;
  const ratios = images.map((i) => i.h / i.w).sort((a, b) => a - b);
  const median = ratios[Math.floor(ratios.length / 2)];
  return commonWidthShare >= 0.8 && (median < 1.1 || median > 2.2);
}

const TRACKING_PARAMS = /^(utm_\w+|fbclid|gclid|dclid|msclkid|yclid|igshid|mc_cid|mc_eid|_ga|ref_src)$/i;

/** Same chapter, same key. */
export function normalizeSourceUrl(raw: string): string {
  let u: URL;
  try {
    u = new URL(raw.trim());
  } catch {
    return raw.trim();
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return raw.trim();
  // Hash routers (#/ch/5, #!/ch/5) keep the hash
  if (!/^#!?\//.test(u.hash)) u.hash = '';
  u.hostname = u.hostname.toLowerCase();
  if ((u.protocol === 'https:' && u.port === '443') || (u.protocol === 'http:' && u.port === '80')) u.port = '';
  const kept = [...u.searchParams.entries()].filter(([k]) => !TRACKING_PARAMS.test(k));
  kept.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  u.search = kept.length ? '?' + new URLSearchParams(kept).toString() : '';
  if (u.pathname.length > 1) u.pathname = u.pathname.replace(/\/+$/, '') || '/';
  // Older URL parsers (Node 22, some WebViews) leave ^ in the path; the
  // current URL standard and the backend escape it, so do it here too.
  if (u.pathname.includes('^')) u.pathname = u.pathname.replace(/\^/g, '%5E');
  return u.toString();
}

export function extFromMime(mime: string | undefined, url: string): string {
  if (mime?.includes('png')) return 'png';
  if (mime?.includes('webp')) return 'webp';
  if (mime?.includes('gif')) return 'gif';
  if (mime?.includes('avif')) return 'avif';
  if (mime?.includes('jpeg') || mime?.includes('jpg')) return 'jpg';
  const m = url.split('?')[0].match(/\.(png|jpe?g|webp|gif|avif)$/i);
  return m ? m[1].toLowerCase().replace('jpeg', 'jpg') : 'jpg';
}

// ---------- static HTML ----------
// Mirrored in backend/app/services/fetcher/extract.py

const IMG_TAG_RE = /<img\b[^>]*>/gi;
const ATTR_RE = /([^\s=/>]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/g;
const SCRIPT_OPEN_RE = /<script\b[^>]*>/gi;
const SCRIPT_IMG_RE = /https?:\\?\/\\?\/(?:[^"'\s<>\\]|\\\/)+?\.(?:jpe?g|png|webp|avif)(?:\?[^"'\s<>\\]*)?/gi;
const PLACEHOLDER_RE = /(^data:|\.svg(\?|$)|\.gif(\?|$)|(^|\/)(blank|loading|lazy|placeholder|spacer|pixel)[\w-]*\.\w+(\?|$))/i;

function decodeEntities(v: string): string {
  return v
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#0*39;|&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>');
}

function tagAttrs(tag: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const m of tag.slice(4).matchAll(ATTR_RE)) {
    const key = m[1].toLowerCase();
    if (!(key in out)) out[key] = decodeEntities(m[2] ?? m[3] ?? m[4] ?? '').trim();
  }
  return out;
}

/** URL and descriptor pairs; commas inside URLs (data:) kept. */
function srcsetEntries(srcset: string): [string, string][] {
  const out: [string, string][] = [];
  let pos = 0;
  const s = srcset;
  while (pos < s.length) {
    while (pos < s.length && /[\s,]/.test(s[pos])) pos++;
    if (pos >= s.length) break;
    let end = pos;
    while (end < s.length && !/\s/.test(s[end])) end++;
    let url = s.slice(pos, end);
    pos = end;
    let desc = '';
    if (url.endsWith(',')) {
      url = url.replace(/,+$/, '');
    } else {
      const comma = s.indexOf(',', pos);
      const stop = comma < 0 ? s.length : comma;
      desc = s.slice(pos, stop).trim();
      pos = stop + 1;
    }
    if (url) out.push([url, desc.split(/\s+/)[0] || '1x']);
  }
  return out;
}

/** Lazy attribute value is an image address. */
export function lazyValueOk(attr: string, v: string): boolean {
  if (!v || /\s/.test(v.trim()) || v.indexOf('{') >= 0) return false;
  // Generic names: need an image extension
  if (attr === 'data-url' || attr === 'data-lazy') return /\.(jpe?g|png|webp|avif|gif)(\?|#|$)/i.test(v);
  return /[/.]/.test(v);
}

/** Largest srcset entry. */
export function bestFromSrcset(srcset: string): string | null {
  let best: string | null = null;
  let size = -1;
  for (const [url, desc] of srcsetEntries(srcset)) {
    const n = parseFloat(desc) * (desc.endsWith('w') ? 1 : 1000);
    if (n > size) {
      size = n;
      best = url;
    }
  }
  return best;
}

function absolute(url: string, base: string): string | null {
  try {
    const u = new URL(url, base);
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.href : null;
  } catch {
    return null;
  }
}

/** Inline script texts; linear time. */
function scriptBodies(html: string): string[] {
  const lower = html.toLowerCase();
  const out: string[] = [];
  const open = new RegExp(SCRIPT_OPEN_RE.source, 'gi');
  for (;;) {
    const m = open.exec(html);
    if (!m) break;
    const start = m.index + m[0].length;
    const end = lower.indexOf('</script', start);
    if (end < 0) break; // unclosed: stop
    out.push(html.slice(start, end));
    open.lastIndex = end + 8;
  }
  return out;
}

/** Image URLs in raw HTML, in order. */
export function extractImageUrlsFromHtml(html: string, baseUrl: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  const add = (raw: string | null | undefined) => {
    if (!raw || PLACEHOLDER_RE.test(raw)) return false;
    const abs = absolute(raw, baseUrl);
    if (!abs || PLACEHOLDER_RE.test(abs)) return false;
    if (!seen.has(abs)) {
      seen.add(abs);
      out.push(abs);
    }
    return true;
  };
  for (const tag of html.match(IMG_TAG_RE) ?? []) {
    const a = tagAttrs(tag);
    const options = [
      ...LAZY_ATTRS.map((k) => (a[k] && lazyValueOk(k, a[k]) ? a[k] : null)),
      a['data-srcset'] ? bestFromSrcset(a['data-srcset']) : null,
      a.srcset ? bestFromSrcset(a.srcset) : null,
      a.src,
    ];
    for (const o of options) if (add(o)) break;
  }
  for (const body of scriptBodies(html)) {
    for (const m of body.matchAll(SCRIPT_IMG_RE)) add(m[0].replace(/\\\//g, '/'));
  }
  return out;
}

/** Chapter images without layout. */
export function pickStaticImages(urls: string[]): string[] {
  const groups = new Map<string, string[]>();
  for (const u of urls) {
    if (isJunkImage(u)) continue;
    const path = u.split(/[?#]/)[0];
    const dir = path.slice(0, path.lastIndexOf('/') + 1);
    const list = groups.get(dir);
    if (list) list.push(u);
    else groups.set(dir, [u]);
  }
  let best: string[] = [];
  for (const list of groups.values()) if (list.length > best.length) best = list;
  return best.length >= 2 ? best : [];
}

// ---------- next chapter ----------

const NEXT_TEXT_RE =
  /^\s*(next(\s+(chapter|ch\.?|episode|ep\.?))?|chapter\s+berikut(nya)?|berikut(nya)?|selanjutnya|lanjut|siguiente|suivant|次(の話|話|へ)?|다음(\s*화)?|下一(话|章|話)|›|»|>>|→)\s*[›»>→]*\s*$/i;
const PAGE_PARAM_RE = /^(page|p|pg|paged|cpage|offset|start)$/i;
const CHAPTER_WORD_RE = /chapter|\bch\.?\b|episode|\bep\.?\b|berikut|話|화|话|章/i;
const NEXT_CLASS_RE = /(^|[\s_-])(next|nextchap|next-chap|next_chap|btn-next|nav-next)([\s_-]|$)/i;

export interface LinkInfo {
  href: string;
  text: string;
  rel?: string;
  className?: string;
  ariaLabel?: string;
}

/** Next chapter URL. */
export function pickNextChapter(links: LinkInfo[], pageUrl: string): string | null {
  let page: URL;
  try {
    page = new URL(pageUrl);
  } catch {
    return null;
  }
  const valid = (href: string): string | null => {
    try {
      const u = new URL(href, page);
      if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
      if (u.host !== page.host) return null;
      if (normalizeSourceUrl(u.href) === normalizeSourceUrl(page.href)) return null;
      return u.href;
    } catch {
      return null;
    }
  };
  const label = (l: LinkInfo) => (l.text || l.ariaLabel || '').trim();
  const isText = (l: LinkInfo) => label(l).length <= 40 && NEXT_TEXT_RE.test(label(l));
  // Pagination (?page=2) is not a chapter
  const isPagination = (href: string) => {
    const u = new URL(href);
    if (u.pathname.replace(/\/+$/, '') !== page.pathname.replace(/\/+$/, '') || u.hash !== page.hash) return false;
    const keys = new Set([...u.searchParams.keys(), ...page.searchParams.keys()]);
    const changed = [...keys].filter((k) => u.searchParams.get(k) !== page.searchParams.get(k));
    return changed.length > 0 && changed.every((k) => PAGE_PARAM_RE.test(k));
  };
  const rules: ((l: LinkInfo) => boolean)[] = [
    (l) => isText(l) && CHAPTER_WORD_RE.test(label(l)),
    (l) => NEXT_CLASS_RE.test(l.className ?? ''),
    (l) => /(^|\s)next(\s|$)/i.test(l.rel ?? ''),
    isText,
  ];
  for (const rule of rules) {
    for (const l of links) {
      if (!rule(l)) continue;
      const v = valid(l.href);
      if (v && !isPagination(v)) return v;
    }
  }
  return null;
}

// ---------- DOM helpers ----------

/** Resolve lazy src. */
export function resolveLazy(img: HTMLImageElement, baseUrl: string): void {
  for (const attr of LAZY_ATTRS) {
    const v = img.getAttribute(attr);
    if (v && lazyValueOk(attr, v) && !/^data:image\/(gif|svg)/.test(v) && img.src !== v) {
      try {
        img.src = new URL(v.trim(), baseUrl).href;
      } catch {
        // bad URL
      }
      break;
    }
  }
  const ss = img.getAttribute('data-srcset');
  if (ss && !img.getAttribute('srcset')) img.setAttribute('srcset', ss);
  if (img.loading === 'lazy') img.loading = 'eager';
}

function waitLoaded(img: HTMLImageElement, ms: number): Promise<void> {
  if (img.complete && img.naturalWidth) return Promise.resolve();
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      img.removeEventListener('load', done);
      img.removeEventListener('error', done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    img.addEventListener('load', done);
    img.addEventListener('error', done);
  });
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export interface ScanOptions {
  onProgress?: (step: number) => void;
  /** Images we inserted. */
  skip?: HTMLImageElement[];
  /** Stop early. */
  cancelled?: () => boolean;
  /** Skip auto scroll. */
  noScroll?: boolean;
  /** Page-by-page viewer ("3/50"): turn every page and keep a copy of each. */
  flipPages?: boolean;
}

/** A chapter page on screen: an image, or a canvas the site's viewer draws into. */
export type PageImage = HTMLImageElement | HTMLCanvasElement | HTMLElement;

export const isCanvas = (el: Element): el is HTMLCanvasElement => el.tagName === 'CANVAS';
export const isImg = (el: Element): el is HTMLImageElement => el.tagName === 'IMG';

const BG_SRC = 'rawlateBg';
const BG_W = 'rawlateBgW';
const BG_H = 'rawlateBgH';

/** First url() of an element's background image. */
export function backgroundUrl(el: Element, win: Window): string | null {
  const bg = win.getComputedStyle(el).backgroundImage;
  if (!bg || bg === 'none') return null;
  const m = bg.match(/url\(\s*(['"]?)(.*?)\1\s*\)/);
  if (!m || !m[2] || /^data:image\/(svg|gif)/i.test(m[2])) return null;
  return m[2];
}

function naturalSize(url: string, ms: number): Promise<[number, number]> {
  return new Promise((resolve) => {
    const im = new Image();
    const timer = setTimeout(() => resolve([0, 0]), ms);
    im.onload = () => {
      clearTimeout(timer);
      resolve([im.naturalWidth, im.naturalHeight]);
    };
    im.onerror = () => {
      clearTimeout(timer);
      resolve([0, 0]);
    };
    im.src = url;
  });
}

/** What the app sees for a page element. */
export function pageSource(el: PageImage, i: number): { src: string; w: number; h: number } {
  if (isCanvas(el)) return { src: `canvas:${i}`, w: el.width, h: el.height };
  if (isImg(el)) return { src: el.currentSrc || el.src, w: el.naturalWidth, h: el.naturalHeight };
  return { src: el.dataset[BG_SRC] ?? '', w: Number(el.dataset[BG_W]) || 0, h: Number(el.dataset[BG_H]) || 0 };
}

export interface ScanResult {
  imgs: PageImage[];
  images: ScannedImage[];
  pageUrl: string;
  title: string;
  nextUrl: string | null;
  /** Pages are copies taken while turning a page-by-page viewer (see flipThrough). */
  paged: boolean;
}

/** Something that scrolls the chapter: the window or a box inside the page. */
interface Scroller {
  el: HTMLElement | null;
  axis: 'x' | 'y';
}

/** Big boxes that scroll, plus the window. */
export function findScrollers(win: Window, doc: Document): Scroller[] {
  const out: Scroller[] = [{ el: null, axis: 'y' }];
  const minArea = win.innerWidth * win.innerHeight * 0.3;
  const best: Record<'x' | 'y', [HTMLElement, number] | null> = { x: null, y: null };
  for (const el of Array.from(doc.body.querySelectorAll<HTMLElement>('*'))) {
    const dy = el.scrollHeight - el.clientHeight;
    const dx = el.scrollWidth - el.clientWidth;
    if (dy < 50 && dx < 50) continue;
    const area = el.clientWidth * el.clientHeight;
    if (area < minArea) continue;
    const style = win.getComputedStyle(el);
    const scrolls = (v: string) => v === 'auto' || v === 'scroll' || v === 'overlay';
    if (dy >= 50 && scrolls(style.overflowY) && (!best.y || area > best.y[1])) best.y = [el, area];
    if (dx >= 50 && scrolls(style.overflowX) && (!best.x || area > best.x[1])) best.x = [el, area];
  }
  if (best.y) out.push({ el: best.y[0], axis: 'y' });
  if (best.x) out.push({ el: best.x[0], axis: 'x' });
  const root = doc.scrollingElement ?? doc.documentElement;
  if (root.scrollWidth - win.innerWidth >= 50) out.push({ el: null, axis: 'x' });
  return out;
}

function scrollPos(win: Window, sc: Scroller): number {
  if (sc.el) return sc.axis === 'y' ? sc.el.scrollTop : sc.el.scrollLeft;
  return sc.axis === 'y' ? win.scrollY : win.scrollX;
}

function setScroll(win: Window, sc: Scroller, v: number): void {
  if (sc.el) {
    if (sc.axis === 'y') sc.el.scrollTop = v;
    else sc.el.scrollLeft = v;
  } else if (sc.axis === 'y') win.scrollTo(win.scrollX, v);
  else win.scrollTo(v, win.scrollY);
}

/** No snapping or smooth scrolling while we scan; returns the undo. */
function freeze(win: Window, doc: Document, sc: Scroller): () => void {
  const el = sc.el ?? (doc.scrollingElement as HTMLElement | null) ?? doc.documentElement;
  const start = scrollPos(win, sc);
  const snap = el.style.getPropertyValue('scroll-snap-type');
  const behavior = el.style.getPropertyValue('scroll-behavior');
  el.style.setProperty('scroll-snap-type', 'none', 'important');
  el.style.setProperty('scroll-behavior', 'auto', 'important');
  return () => {
    setScroll(win, sc, start);
    if (snap) el.style.setProperty('scroll-snap-type', snap);
    else el.style.removeProperty('scroll-snap-type');
    if (behavior) el.style.setProperty('scroll-behavior', behavior);
    else el.style.removeProperty('scroll-behavior');
  };
}

/** A big image still showing a spinner or nothing. */
function stillLoading(img: HTMLImageElement, win: Window, onScreen: boolean): boolean {
  const r = img.getBoundingClientRect();
  if (r.width < 100 || r.height < 100) return false;
  if (onScreen && (r.bottom <= 0 || r.top >= win.innerHeight || r.right <= 0 || r.left >= win.innerWidth)) return false;
  if (!img.complete || !img.naturalWidth) return true;
  // A small picture stretched over a page-sized box is a spinner; a small one at its own size is a thumbnail
  return (img.naturalWidth < MIN_W || img.naturalHeight < MIN_H) && r.width > img.naturalWidth * 1.5;
}

/** Wait for these images to finish (each one only once). */
async function waitImages(imgs: HTMLImageElement[], win: Window, waited: Set<HTMLImageElement>, ms: number): Promise<void> {
  const todo = imgs.filter((i) => !waited.has(i));
  if (!todo.length) return;
  const end = Date.now() + ms;
  while (Date.now() < end && todo.some((i) => stillLoading(i, win, false))) await sleep(150);
  todo.forEach((i) => waited.add(i));
}

/** Scroll one scroller to its end, letting the pages on screen load. */
async function sweep(
  win: Window,
  doc: Document,
  sc: Scroller,
  opts: ScanOptions,
  waited: Set<HTMLImageElement>,
  tick: () => void,
): Promise<void> {
  const page = () =>
    sc.el ? (sc.axis === 'y' ? sc.el.clientHeight : sc.el.clientWidth) : sc.axis === 'y' ? win.innerHeight : win.innerWidth;
  // Inner boxes and side scrolling start from the first page
  if (sc.el || sc.axis === 'x') setScroll(win, sc, 0);
  let dir = 1;
  let still = 0;
  for (let step = 0; step < 400; step++) {
    if (opts.cancelled?.()) return;
    const onScreen = Array.from(doc.querySelectorAll('img')).filter((i) => stillLoading(i, win, true));
    await waitImages(onScreen, win, waited, 3000);
    const before = scrollPos(win, sc);
    setScroll(win, sc, before + dir * Math.max(300, page() * 0.9));
    await sleep(180);
    if (step % 5 === 0) tick();
    if (scrollPos(win, sc) !== before) {
      still = 0;
      continue;
    }
    // Right-to-left boxes scroll toward negative positions
    if (step === 0 && dir === 1 && sc.axis === 'x') {
      dir = -1;
      continue;
    }
    // At the end; more may still load
    if (++still >= 3) return;
    await sleep(400);
  }
}

/** Pages that never got a turn on screen: show each one and wait. */
async function loadLeftovers(win: Window, doc: Document, opts: ScanOptions, waited: Set<HTMLImageElement>): Promise<void> {
  const left = Array.from(doc.querySelectorAll('img'))
    .filter((i) => !waited.has(i) && stillLoading(i, win, false))
    .slice(0, 40);
  for (const img of left) {
    if (opts.cancelled?.()) return;
    img.scrollIntoView({ block: 'center', inline: 'center' });
    await waitImages([img], win, waited, 3000);
  }
}

// ---------- Page-by-page viewers ----------

/** A "3 / 50" page counter. */
export interface PageCounter {
  el: Element;
  k: number;
  n: number;
}

const COUNTER_RE = /^\s*(\d+)\s*\/\s*(\d+)\s*$/;
/** Copy marker on a page we turned to */
export const SNAPSHOT = 'rawlateSnapshot';

function parseCounter(el: Element): PageCounter | null {
  if (el.children.length) return null;
  const m = (el.textContent ?? '').match(COUNTER_RE);
  if (!m) return null;
  const k = Number(m[1]);
  const n = Number(m[2]);
  return n >= 2 && n <= 2000 && k >= 1 && k <= n ? { el, k, n } : null;
}

/** The viewer's page counter, re-read from the same element when it is still there. */
export function pageCounter(doc: Document, known?: PageCounter | null): PageCounter | null {
  if (known?.el.isConnected) {
    const again = parseCounter(known.el);
    if (again) return again;
  }
  for (const el of Array.from(doc.body.querySelectorAll('*'))) {
    if ((el as HTMLElement).dataset?.rawlateOverlay !== undefined) continue;
    const c = parseCounter(el);
    if (c) return c;
  }
  return null;
}

/** The page on screen: the biggest visible page-sized image or canvas. */
export function currentPage(win: Window, doc: Document): PageImage | null {
  let best: PageImage | null = null;
  let bestArea = 0;
  for (const el of visiblePages(win, doc)) {
    const r = el.getBoundingClientRect();
    if (r.width * r.height > bestArea) {
      best = el;
      bestArea = r.width * r.height;
    }
  }
  return best;
}

/** Tiny thumbnail of what an element shows, to notice it change. */
export function signature(el: PageImage, doc: Document): string {
  const c = doc.createElement('canvas');
  c.width = 12;
  c.height = 12;
  const ctx = c.getContext('2d');
  try {
    if (!ctx || (!isCanvas(el) && !isImg(el))) throw new Error('no pixels');
    ctx.drawImage(el, 0, 0, 12, 12);
    return Array.from(ctx.getImageData(0, 0, 12, 12).data).join(',');
  } catch {
    const src = pageSource(el, 0);
    return `${src.src} ${src.w}x${src.h}`;
  }
}

function pressKey(doc: Document, key: 'ArrowLeft' | 'ArrowRight'): void {
  // Viewers listen on their focused element
  const active = doc.activeElement;
  const target = active && active !== doc.documentElement ? active : doc.body;
  const keyCode = key === 'ArrowLeft' ? 37 : 39;
  for (const type of ['keydown', 'keyup']) {
    target.dispatchEvent(new KeyboardEvent(type, { key, code: key, keyCode, bubbles: true, cancelable: true }));
  }
}

/** Press and wait for the counter to move; the new counter, or null when it stayed. */
async function turn(doc: Document, key: 'ArrowLeft' | 'ArrowRight', from: PageCounter, ms = 2000): Promise<PageCounter | null> {
  pressKey(doc, key);
  const end = Date.now() + ms;
  while (Date.now() < end) {
    await sleep(80);
    const now = pageCounter(doc, from);
    if (now && now.k !== from.k) return now;
  }
  return null;
}

/** Wait until the page on screen is drawn: different from the last page and steady. */
async function settledPage(win: Window, doc: Document, previous: string, ms: number): Promise<PageImage | null> {
  const end = Date.now() + ms;
  let last = '';
  let el: PageImage | null = null;
  while (Date.now() < end) {
    el = currentPage(win, doc);
    const sig = el ? signature(el, doc) : '';
    if (el && sig === last && sig !== previous) return el;
    last = sig;
    await sleep(150);
  }
  return el;
}

/**
 * Turn a page-by-page viewer through every page with its arrow keys and keep
 * a copy of each one (it reuses a few canvases, so only copies survive).
 * Ends back on the page the reader was on. Null when the viewer does not turn.
 */
export async function flipThrough(
  win: Window,
  doc: Document,
  counter: PageCounter,
  opts: ScanOptions = {},
): Promise<HTMLImageElement[] | null> {
  const start = counter.k;
  let at: PageCounter = counter;
  // Which arrow goes forward (right-to-left manga often uses the left one)
  let forward: 'ArrowLeft' | 'ArrowRight' = 'ArrowLeft';
  let moved = await turn(doc, 'ArrowLeft', at);
  if (!moved) {
    forward = 'ArrowRight';
    moved = await turn(doc, 'ArrowRight', at);
  }
  if (!moved) return null;
  if (moved.k < at.k) forward = forward === 'ArrowLeft' ? 'ArrowRight' : 'ArrowLeft';
  at = moved;
  const back = forward === 'ArrowLeft' ? 'ArrowRight' : 'ArrowLeft';
  const goTo = async (k: number): Promise<void> => {
    for (let guard = 0; at.k !== k && guard < at.n + 5; guard++) {
      if (opts.cancelled?.()) return;
      const next = await turn(doc, at.k > k ? back : forward, at);
      if (!next) return;
      at = next;
    }
  };
  const copies: HTMLImageElement[] = [];
  try {
    await goTo(1);
    if (at.k !== 1) return null;
    let previous = '';
    for (;;) {
      if (opts.cancelled?.()) return null;
      const el = await settledPage(win, doc, previous, 4000);
      if (!el) break;
      previous = signature(el, doc);
      const blob = isCanvas(el) ? await encode(el) : await readImageInPage(el);
      if (!blob) break;
      const copy = doc.createElement('img');
      copy.dataset[SNAPSHOT] = String(at.k);
      copy.src = URL.createObjectURL(blob);
      await copy.decode().catch(() => undefined);
      copies.push(copy);
      opts.onProgress?.(at.k);
      if (at.k >= at.n) break;
      const next = await turn(doc, forward, at);
      if (!next || next.k !== at.k + 1) break;
      at = next;
    }
  } finally {
    await goTo(start);
  }
  return copies.length >= 2 ? copies : null;
}

/** Scroll, load, pick. */
export async function scanDocument(win: Window, doc: Document, opts: ScanOptions = {}): Promise<ScanResult> {
  const base = win.location.href;
  const observer = new MutationObserver((list) => {
    list.forEach((m) =>
      m.addedNodes.forEach((n) => {
        if ((n as Element).tagName === 'IMG') resolveLazy(n as HTMLImageElement, base);
        else if ((n as Element).querySelectorAll) (n as Element).querySelectorAll('img').forEach((i) => resolveLazy(i, base));
      }),
    );
  });
  observer.observe(doc.body, { childList: true, subtree: true });
  doc.querySelectorAll('img').forEach((i) => resolveLazy(i, base));
  const scrollers = opts.noScroll ? [] : findScrollers(win, doc);
  const restore = scrollers.map((sc) => freeze(win, doc, sc));
  const waited = new Set<HTMLImageElement>();
  // Real page sources as they load; some readers swap pages back to a spinner off screen
  const seen = new Map<HTMLImageElement, string>();
  const onLoad = (e: Event): void => {
    const t = e.target as HTMLImageElement | null;
    if (t?.tagName === 'IMG' && t.naturalWidth >= MIN_W && t.naturalHeight >= MIN_H) seen.set(t, t.currentSrc || t.src);
  };
  doc.addEventListener('load', onLoad, true);
  doc.querySelectorAll('img').forEach((i) => {
    if (i.complete && i.naturalWidth >= MIN_W && i.naturalHeight >= MIN_H) seen.set(i, i.currentSrc || i.src);
  });
  let progress = 0;
  try {
    if (!opts.noScroll) {
      for (const sc of scrollers) {
        await sweep(win, doc, sc, opts, waited, () => opts.onProgress?.(progress++));
      }
      await loadLeftovers(win, doc, opts, waited);
    }
  } finally {
    observer.disconnect();
    doc.removeEventListener('load', onLoad, true);
    restore.forEach((undo) => undo());
  }
  // The site may unload pages a moment after the scroll back: keep putting them back for a bit
  const putBack = (): void =>
    seen.forEach((src, img) => {
      if (!img.isConnected || !stillLoading(img, win, false) || (img.currentSrc || img.src) === src) return;
      img.removeAttribute('srcset');
      img.src = src;
    });
  if (seen.size && !opts.noScroll) {
    for (let k = 0; k < 7; k++) {
      await sleep(150);
      putBack();
    }
  }
  await waitImages(
    Array.from(seen.keys()).filter((i) => i.isConnected),
    win,
    new Set(),
    3000,
  );
  const skip = opts.skip ?? [];
  const all = Array.from(doc.querySelectorAll('img')).filter((i) => skip.indexOf(i) < 0);
  all.forEach((i) => resolveLazy(i, base));
  await Promise.all(all.map((i) => waitLoaded(i, 8000)));
  const candidates: Candidate[] = all.map((img) => {
    const style = win.getComputedStyle(img);
    const rect = img.getBoundingClientRect();
    return {
      src: img.currentSrc || img.src,
      w: img.naturalWidth,
      h: img.naturalHeight,
      width: rect.width,
      height: rect.height,
      top: rect.top + win.scrollY,
      left: rect.left,
      hidden: style.display === 'none' || style.visibility === 'hidden' || rect.width === 0,
      // No alt text: it holds the series title ("Avatar ch. 5 page 3")
      hint: `${img.id} ${typeof img.className === 'string' ? img.className : ''}`.slice(0, 200),
    };
  });
  const groups: PageImage[][] = [pickChapterImages(candidates).map((k) => all[k])];
  const box = (el: Element, src: string, w: number, h: number, hint: string): Candidate => {
    const style = win.getComputedStyle(el);
    const rect = el.getBoundingClientRect();
    return {
      src,
      w,
      h,
      width: rect.width,
      height: rect.height,
      top: rect.top + win.scrollY,
      left: rect.left,
      hidden: style.display === 'none' || style.visibility === 'hidden' || rect.width === 0,
      hint: `${el.id} ${typeof el.className === 'string' ? el.className : ''} ${hint}`.slice(0, 200),
    };
  };
  // Viewers that draw pages into canvases
  const canvases = Array.from(doc.querySelectorAll('canvas'));
  if (canvases.length) {
    const picked = pickChapterImages(canvases.map((c, k) => box(c, `canvas:${k}`, c.width, c.height, '')));
    groups.push(picked.map((k) => canvases[k]));
  }
  // Viewers that show pages as CSS backgrounds (e.g. descrambled blob: images)
  const backed = Array.from(doc.body.querySelectorAll<HTMLElement>('*')).filter((el) => {
    if (el.tagName === 'IMG' || el.tagName === 'CANVAS' || el.dataset.rawlateOverlay !== undefined) return false;
    const r = el.getBoundingClientRect();
    return r.width >= MIN_W / 2 && r.height >= MIN_H / 2 && backgroundUrl(el, win) !== null;
  });
  if (backed.length) {
    const sizes = await Promise.all(backed.map((el) => naturalSize(backgroundUrl(el, win) as string, 8000)));
    const picked = pickChapterImages(
      backed.map((el, k) => box(el, backgroundUrl(el, win) as string, sizes[k][0], sizes[k][1], '')),
    );
    groups.push(
      picked.map((k) => {
        const el = backed[k];
        el.dataset[BG_SRC] = backgroundUrl(el, win) as string;
        el.dataset[BG_W] = String(sizes[k][0]);
        el.dataset[BG_H] = String(sizes[k][1]);
        return el;
      }),
    );
  }
  // The kind that covers the most screen
  const area = (els: Element[]): number =>
    els.reduce((sum, el) => {
      const r = el.getBoundingClientRect();
      return sum + r.width * r.height;
    }, 0);
  let imgs = groups.reduce((best, g) => (area(g) > area(best) ? g : best));
  let paged = false;
  if (opts.flipPages && !opts.noScroll && imgs.length <= 3) {
    const counter = pageCounter(doc);
    if (counter && counter.n > imgs.length) {
      const copies = await flipThrough(win, doc, counter, opts);
      if (copies && copies.length > imgs.length) {
        imgs = copies;
        paged = true;
      }
    }
  }
  return {
    imgs,
    images: imgs.map((el, i) => ({ i, ...pageSource(el, i) })),
    pageUrl: win.location.href,
    title: doc.title,
    nextUrl: findNextChapter(doc, win.location.href),
    paged,
  };
}

/** Link text as the site wrote it, even when the app translated the page text. */
function originalLinkText(doc: Document, el: Element): string {
  const hook = (doc.defaultView as unknown as { __rawlateText?: { originalText?: (el: Element) => string } } | null)
    ?.__rawlateText;
  if (hook && typeof hook.originalText === 'function') {
    try {
      const text = hook.originalText(el);
      if (typeof text === 'string') return text;
    } catch {
      // the page's own text below
    }
  }
  return el.textContent ?? '';
}

/** Next chapter link in page. */
export function findNextChapter(doc: Document, pageUrl: string): string | null {
  const head = Array.from(doc.querySelectorAll('link[rel~="next"]')).map((l) => ({
    href: l.getAttribute('href') ?? '',
    text: '',
    rel: 'next',
  }));
  const anchors = Array.from(doc.querySelectorAll('a[href]')).map((a) => ({
    href: a.getAttribute('href') ?? '',
    text: originalLinkText(doc, a).trim().slice(0, 60),
    rel: a.getAttribute('rel') ?? '',
    className: `${a.id} ${a.getAttribute('class') ?? ''}`,
    ariaLabel: a.getAttribute('aria-label') ?? a.getAttribute('title') ?? '',
  }));
  return pickNextChapter([...head, ...anchors], pageUrl);
}

const ORIGINAL = 'rawlateOriginal';
const HIDDEN = 'rawlateHidden';

// Canvas pixels before we drew the translation
const canvasOriginals = new WeakMap<HTMLCanvasElement, HTMLCanvasElement>();

function drawUrl(canvas: HTMLCanvasElement, url: string): void {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const im = new Image();
  im.onload = () => {
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(im, 0, 0, canvas.width, canvas.height);
  };
  im.src = url;
}

/** Swap one image (a canvas gets the translation drawn over it). */
export function swapImage(img: PageImage, url: string): void {
  if (isCanvas(img)) {
    if (!canvasOriginals.has(img)) {
      const copy = img.ownerDocument.createElement('canvas');
      copy.width = img.width;
      copy.height = img.height;
      copy.getContext('2d')?.drawImage(img, 0, 0);
      canvasOriginals.set(img, copy);
    }
    drawUrl(img, url);
    return;
  }
  if (!isImg(img)) {
    if (img.dataset[ORIGINAL] === undefined) img.dataset[ORIGINAL] = img.style.backgroundImage || '-';
    img.style.backgroundImage = `url("${url}")`;
    return;
  }
  if (!img.dataset[ORIGINAL]) img.dataset[ORIGINAL] = img.currentSrc || img.src;
  img.removeAttribute('srcset');
  img.removeAttribute('loading');
  LAZY_ATTRS.forEach((a) => img.removeAttribute(a));
  // Picture sources win
  const pic = img.parentElement;
  if (pic && pic.tagName === 'PICTURE') {
    pic.querySelectorAll('source').forEach((s) => {
      if (!s.dataset[ORIGINAL]) s.dataset[ORIGINAL] = s.getAttribute('srcset') ?? '';
      s.removeAttribute('srcset');
    });
  }
  img.src = url;
}

/** A viewer put another page into a swapped image: drop our marks, keep what it shows. */
export function forgetSwap(img: PageImage): void {
  if (isCanvas(img)) {
    canvasOriginals.delete(img);
    return;
  }
  delete img.dataset[ORIGINAL];
  const pic = img.parentElement;
  if (isImg(img) && pic && pic.tagName === 'PICTURE') {
    pic.querySelectorAll('source').forEach((s) => delete s.dataset[ORIGINAL]);
  }
}

/**
 * Page-sized images and canvases on screen right now. Cheap (no scrolling,
 * no waiting): used to notice a paged viewer moving to another page.
 */
export function visiblePages(win: Window, doc: Document): PageImage[] {
  const vw = win.innerWidth;
  const vh = win.innerHeight;
  const els: PageImage[] = [...Array.from(doc.images), ...Array.from(doc.querySelectorAll('canvas'))];
  return els.filter((el) => {
    const r = el.getBoundingClientRect();
    if (r.width < vw * VISIBLE_SHARE && r.height < vh * VISIBLE_SHARE) return false;
    if (r.bottom <= 0 || r.top >= vh) return false;
    // A neighbouring slide peeking in is not the current page
    const cx = (r.left + r.right) / 2;
    if (cx < 0 || cx > vw) return false;
    const style = win.getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0) return false;
    const s = pageSource(el, 0);
    if (s.w < MIN_W || s.h < MIN_H) return false;
    if (!isImg(el)) return true;
    return el.complete && !isJunkImage(s.src, `${el.id} ${typeof el.className === 'string' ? el.className : ''} ${el.alt}`);
  });
}

/** Insert stitched result. */
export function insertImage(imgs: PageImage[], inserted: HTMLImageElement[], index: number, url: string): void {
  const first = imgs[0];
  if (!first || !first.parentNode) return;
  const last = inserted[inserted.length - 1];
  // New pass: first strip, or index went back
  const newPass = !last || index <= Number(last.dataset.rawlateIndex ?? -1);
  if (newPass) {
    inserted.splice(0).forEach((el) => el.remove());
    imgs.forEach((im) => {
      im.dataset[HIDDEN] = '1';
      im.style.display = 'none';
    });
  }
  const doc = first.ownerDocument;
  const el = doc.createElement('img');
  el.dataset.rawlateIndex = String(index);
  el.src = url;
  el.style.cssText = `display:block;width:100%;max-width:${pageSource(first, 0).w || 900}px;height:auto;margin:0 auto;`;
  const anchor = inserted.length ? inserted[inserted.length - 1].nextSibling : first;
  first.parentNode.insertBefore(el, anchor);
  inserted.push(el);
}

/** Back to original. */
/**
 * Undo swaps and inserts. With `ours`, only images still showing one of
 * those URLs get their source back (an SPA may have reused the element).
 */
export function restoreImages(imgs: PageImage[], inserted: HTMLImageElement[], ours?: Set<string>): void {
  inserted.splice(0).forEach((el) => el.remove());
  imgs.forEach((img) => {
    if (isCanvas(img)) {
      const copy = canvasOriginals.get(img);
      if (copy) {
        const ctx = img.getContext('2d');
        ctx?.clearRect(0, 0, img.width, img.height);
        ctx?.drawImage(copy, 0, 0);
        canvasOriginals.delete(img);
      }
      if (img.dataset[HIDDEN]) {
        img.style.display = '';
        delete img.dataset[HIDDEN];
      }
      return;
    }
    if (!isImg(img)) {
      const orig = img.dataset[ORIGINAL];
      if (orig !== undefined) {
        img.style.backgroundImage = orig === '-' ? '' : orig;
        delete img.dataset[ORIGINAL];
      }
      if (img.dataset[HIDDEN]) {
        img.style.display = '';
        delete img.dataset[HIDDEN];
      }
      return;
    }
    const putBack = !ours || ours.has(img.getAttribute('src') ?? '');
    const orig = img.dataset[ORIGINAL];
    if (orig) {
      if (putBack) img.src = orig;
      delete img.dataset[ORIGINAL];
    }
    const pic = img.parentElement;
    if (pic && pic.tagName === 'PICTURE') {
      pic.querySelectorAll('source').forEach((s) => {
        const ss = s.dataset[ORIGINAL];
        if (ss !== undefined) {
          if (ss && putBack) s.setAttribute('srcset', ss);
          delete s.dataset[ORIGINAL];
        }
      });
    }
    if (img.dataset[HIDDEN]) {
      img.style.display = '';
      delete img.dataset[HIDDEN];
    }
  });
}

/** Pixels already drawn by the site's viewer (like a screenshot of that page). */
export async function readCanvas(canvas: HTMLCanvasElement): Promise<Blob> {
  if (!canvas.width || !canvas.height) throw new Error('halaman kosong');
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('canvas tidak bisa dibaca');
  const blank = (): boolean => {
    let data: Uint8ClampedArray;
    try {
      data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
    } catch {
      throw new Error('situs mengunci gambar ini; screenshot lalu unggah');
    }
    const step = Math.max(4, Math.floor(data.length / 4 / 4000) * 4);
    for (let k = 3; k < data.length; k += step) if (data[k] !== 0) return false;
    return true;
  };
  if (blank()) {
    // Viewers often draw only pages on screen
    canvas.scrollIntoView({ block: 'center' });
    for (let t = 0; t < 20 && blank(); t++) await sleep(250);
    if (blank()) throw new Error('halaman belum tampil');
  }
  const out = await encode(canvas);
  if (!out) throw new Error('canvas tidak bisa dibaca');
  return out;
}

// Uploads go over mobile data: re-encode big lossless pages
const SHRINK_OVER = 500 * 1024;
const WEBP_MAX_SIDE = 16383;

function encode(canvas: HTMLCanvasElement): Promise<Blob | null> {
  const webp = canvas.width <= WEBP_MAX_SIDE && canvas.height <= WEBP_MAX_SIDE;
  return new Promise((resolve) =>
    canvas.toBlob((b) => resolve(b), webp ? 'image/webp' : 'image/jpeg', webp ? 0.9 : 0.92),
  );
}

/** Smaller copy of a big PNG/BMP page (WebP 90, same pixels size); the original when it can't. */
export async function shrinkImage(blob: Blob, doc: Document): Promise<Blob> {
  if (blob.size <= SHRINK_OVER || /jpe?g|webp|gif|avif/i.test(blob.type)) return blob;
  try {
    const bitmap = await createImageBitmap(blob);
    const canvas = doc.createElement('canvas');
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    canvas.getContext('2d')?.drawImage(bitmap, 0, 0);
    bitmap.close();
    const out = await encode(canvas);
    return out && out.size < blob.size && /webp|jpeg/.test(out.type) ? out : blob;
  } catch {
    return blob;
  }
}

/** Read bytes from page. */
export async function readImageInPage(img: PageImage): Promise<Blob> {
  if (isCanvas(img)) return readCanvas(img);
  if (!isImg(img)) {
    const res = await fetch(img.dataset[BG_SRC] ?? '', { credentials: 'include' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await shrinkImage(await res.blob(), img.ownerDocument);
  }
  const src = img.dataset[ORIGINAL] || img.currentSrc || img.src;
  try {
    const res = await fetch(src, { credentials: 'include' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await shrinkImage(await res.blob(), img.ownerDocument);
  } catch (e) {
    // Canvas fallback
    const c = img.ownerDocument.createElement('canvas');
    c.width = img.naturalWidth;
    c.height = img.naturalHeight;
    const ctx = c.getContext('2d');
    if (!ctx || !c.width) throw e;
    ctx.drawImage(img, 0, 0);
    return await new Promise<Blob>((resolve, reject) =>
      c.toBlob((b) => (b ? resolve(b) : reject(e)), 'image/jpeg', 0.92),
    );
  }
}
