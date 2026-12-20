// WebView injected scripts

import {
  extFromMime,
  looksLikeSlicedWebtoon,
  normalizeSourceUrl,
  type ScannedImage,
} from '../../../shared/scan';
import { groupOverlay, parseOverlay, type OverlayGroup } from '../../../shared/overlay';
import { MAX_PAGE_TEXTS, MAX_TEXT_LENGTH } from './pageTranslate';
import { SCAN_RUNTIME } from './scanRuntime.generated';

export type { ScannedImage };
export { extFromMime, groupOverlay, looksLikeSlicedWebtoon, normalizeSourceUrl, parseOverlay };

export type PageMessage =
  | { type: 'scan'; id: number; images: ScannedImage[]; pageUrl: string; title: string; userAgent: string; nextUrl?: string }
  /** A paged viewer moved on: pages on screen that were not scanned */
  | { type: 'fresh' }
  /** Those pages; `i` is their slot in the page runtime */
  | { type: 'more'; id: number; images: ScannedImage[]; pageUrl: string }
  | { type: 'fetched'; req: number; dataUrl?: string; error?: string }
  | { type: 'replaced'; count: number }
  | { type: 'error'; id: number; message: string }
  | { type: 'meta'; url: string; title: string; image?: string }
  /** A tapped link or sent form (ad blocking) */
  | { type: 'intent'; url: string }
  /** Page text to translate; `sid` names the page runtime, `initial` answers a tap */
  | { type: 'texts'; sid: string; id: number; texts: string[]; initial: boolean; more: boolean };

/** Page helpers, from shared/scan.ts. */
export const BOOTSTRAP = `${SCAN_RUNTIME}\ntrue;`;

/** Page title and cover. */
export const runMeta = () => `(function () {
  try {
    var pick = function (sel, attr) { var el = document.querySelector(sel); return el ? el.getAttribute(attr) : null; };
    var img = pick('meta[property="og:image"]', 'content') || pick('meta[name="og:image"]', 'content') ||
      pick('meta[name="twitter:image"]', 'content') || pick('meta[property="twitter:image"]', 'content') ||
      pick('link[rel="image_src"]', 'href');
    if (!img) {
      var best = null, area = 0;
      Array.prototype.forEach.call(document.images, function (el) {
        var a = el.naturalWidth * el.naturalHeight;
        if (el.naturalWidth >= 300 && a > area) { area = a; best = el.currentSrc || el.src; }
      });
      img = best;
    }
    if (img && img.indexOf('data:') !== 0) img = new URL(img, location.href).href; else img = null;
    var title = pick('meta[property="og:title"]', 'content') || document.title || '';
    window.ReactNativeWebView.postMessage(JSON.stringify({ type: 'meta', url: location.href, title: title, image: img || undefined }));
  } catch (e) {}
})(); true;`;

// Runtime is installed by a scan; later calls only use it
const ifReady = (call: string, otherwise = '') =>
  `if (window.__rawlate) { window.__rawlate.${call}; } ${otherwise ? `else { ${otherwise} }` : ''} true;`;

export const runScan = (id: number) => `${BOOTSTRAP}; window.__rawlate.scan(${id}); true;`;
export const runCancelScan = () => ifReady('scanId = -1');
/** Scan again without scrolling, for pages a paged viewer showed since. */
export const runMore = (id: number) => ifReady(`more(${id})`);
export const runFetch = (i: number, req: number) =>
  ifReady(
    `fetchImage(${i}, ${req})`,
    `window.ReactNativeWebView.postMessage(JSON.stringify({ type: 'fetched', req: ${req}, error: 'halaman berganti' }));`,
  );
export const runRestore = () => ifReady('restore()');
export const runReplace = (mode: 'swap' | 'insert', index: number, dataUrl: string, total: number) =>
  ifReady(`replace(${JSON.stringify(mode)}, ${index}, ${JSON.stringify(dataUrl)}, ${total})`);
/** Draw translated text boxes over the page images. */
export const runOverlay = (groups: OverlayGroup[], key: string) =>
  ifReady(`overlay(${JSON.stringify(groups)}, ${JSON.stringify(key)})`);

const MAX_SCAN_IMAGES = 500;
const isHttpUrl = (v: unknown): v is string => typeof v === 'string' && /^https?:\/\//i.test(v);

/** Validate page message. */
export function parsePageMessage(raw: string): PageMessage | null {
  let m: Record<string, unknown>;
  try {
    m = JSON.parse(raw) as Record<string, unknown>;
  } catch {
    return null;
  }
  if (!m || typeof m !== 'object') return null;
  const str = (v: unknown, max: number) => (typeof v === 'string' ? v.slice(0, max) : '');
  const scanned = (list: unknown[]): ScannedImage[] => {
    const images: ScannedImage[] = [];
    for (const it of list.slice(0, MAX_SCAN_IMAGES) as Record<string, unknown>[]) {
      if (!it || !Number.isInteger(it.i) || (it.i as number) < 0 || typeof it.src !== 'string') continue;
      images.push({ i: it.i as number, src: it.src, w: Number(it.w) || 0, h: Number(it.h) || 0 });
    }
    return images;
  };
  switch (m.type) {
    case 'fresh':
      return { type: 'fresh' };
    case 'more':
      if (!Array.isArray(m.images) || !isHttpUrl(m.pageUrl)) return null;
      return { type: 'more', id: Number(m.id) || 0, images: scanned(m.images), pageUrl: m.pageUrl };
    case 'fetched':
      if (!Number.isInteger(m.req)) return null;
      return {
        type: 'fetched',
        req: m.req as number,
        dataUrl: typeof m.dataUrl === 'string' && m.dataUrl.startsWith('data:') ? m.dataUrl : undefined,
        error: typeof m.error === 'string' ? m.error.slice(0, 200) : undefined,
      };
    case 'replaced':
      return { type: 'replaced', count: Number(m.count) || 0 };
    case 'error':
      return { type: 'error', id: Number(m.id) || 0, message: str(m.message, 300) || 'Kesalahan di halaman' };
    case 'texts': {
      if (typeof m.sid !== 'string' || !m.sid || !Number.isInteger(m.id) || !Array.isArray(m.texts)) return null;
      const texts: string[] = [];
      for (const t of m.texts.slice(0, MAX_PAGE_TEXTS)) {
        if (typeof t === 'string' && t && t.length <= MAX_TEXT_LENGTH) texts.push(t);
      }
      return { type: 'texts', sid: m.sid.slice(0, 40), id: m.id as number, texts, initial: m.initial === true, more: m.more === true };
    }
    case 'intent':
      if (!isHttpUrl(m.url)) return null;
      return { type: 'intent', url: m.url.slice(0, 2000) };
    case 'meta':
      if (!isHttpUrl(m.url)) return null;
      return { type: 'meta', url: m.url, title: str(m.title, 200), image: isHttpUrl(m.image) ? m.image : undefined };
    case 'scan': {
      // Unblock scanning
      if (!Array.isArray(m.images) || !isHttpUrl(m.pageUrl)) {
        return { type: 'error', id: Number(m.id) || 0, message: 'Halaman ini tidak bisa dipindai.' };
      }
      return {
        type: 'scan',
        id: Number(m.id) || 0,
        images: scanned(m.images),
        pageUrl: m.pageUrl,
        title: str(m.title, 300),
        userAgent: str(m.userAgent, 400),
        nextUrl: isHttpUrl(m.nextUrl) ? m.nextUrl.slice(0, 2000) : undefined,
      };
    }
    default:
      return null;
  }
}
