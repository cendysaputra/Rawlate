// WebView page runtime
// Built into src/lib/scanRuntime.generated.ts by scripts/build-scan.mjs.

import { createOverlayHost, type OverlayGroup } from '../../shared/overlay';
import {
  currentPage,
  forgetSwap,
  insertImage,
  isImg,
  pageCounter,
  pageSource,
  readImageInPage,
  restoreImages,
  scanDocument,
  signature,
  swapImage,
  visiblePages,
  type PageCounter,
  type PageImage,
  type ScannedImage,
} from '../../shared/scan';

interface Runtime {
  /** Page elements by slot; a viewer that reuses an element gives it a new slot per page */
  imgs: PageImage[];
  inserted: HTMLImageElement[];
  /** Current scan; others stop */
  scanId: number;
  scan: (id: number) => Promise<void>;
  /** Pages that appeared since the scan (paged viewers) */
  more: (id: number) => Promise<void>;
  fetchImage: (i: number, req: number) => Promise<void>;
  replace: (mode: 'swap' | 'insert', index: number, url: string, total: number) => void;
  /** Text boxes until the rendered page arrives */
  overlay: (groups: OverlayGroup[], key: string) => void;
  restore: () => void;
}

const w = window as unknown as {
  __rawlate?: Runtime;
  ReactNativeWebView: { postMessage: (data: string) => void };
};

function send(msg: unknown): void {
  w.ReactNativeWebView.postMessage(JSON.stringify(msg));
}

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const fr = new FileReader();
    fr.onload = () => resolve(fr.result as string);
    fr.onerror = () => reject(fr.error);
    fr.readAsDataURL(blob);
  });
}

const WATCH_MS = 900;
/** Page-by-page viewers: how often we look at the page on screen */
const PAGED_MS = 300;

if (!w.__rawlate) {
  const boxes = createOverlayHost(window, document);
  // Translated images: no long-press save, drag, or selection
  const guard = document.createElement('style');
  guard.textContent =
    '[data-rawlate-original],[data-rawlate-index]{-webkit-touch-callout:none!important;' +
    '-webkit-user-drag:none!important;-webkit-user-select:none!important;user-select:none!important;}';
  document.documentElement.appendChild(guard);

  /** Source of each slot when it was scanned */
  let keys: string[] = [];
  /** Latest slot of an element */
  let slotOf = new Map<Element, number>();
  /** Translation we put into an image */
  let ours = new WeakMap<Element, string>();
  /** Looked at and not a chapter page */
  let ignored = new WeakMap<Element, string>();
  let watching = 0;
  let scanning = false;
  let lastSeen = '';
  let announced = '';

  /** What an element shows now; null while it shows our translation. */
  const current = (el: PageImage): string | null => {
    if (!isImg(el)) return slotOf.has(el) ? null : '';
    const put = ours.get(el);
    if (put !== undefined && el.getAttribute('src') === put) return null;
    return el.currentSrc || el.src;
  };

  // Page-by-page viewer whose pages we turned through at scan time: the job has
  // a copy of every page; each translation goes onto the screen when its page shows.
  let paged = false;
  let pagedShowing = true;
  let pagedUrls: (string | undefined)[] = [];
  let pagedTimer = 0;
  let counter: PageCounter | null = null;
  /** What we drew into an element: the translation and how it looked after */
  let drawn = new WeakMap<Element, { url: string; at: number; sig?: string }>();
  /** Last look at each element, to wait for the viewer to finish drawing */
  let steady = new WeakMap<Element, string>();

  const showPaged = (): void => {
    counter = pageCounter(document, counter);
    if (!counter) return;
    const el = currentPage(window, document);
    if (!el) return;
    const sig = signature(el, document);
    const mark = drawn.get(el);
    if (mark) {
      // Our drawing still on screen
      if (mark.sig === undefined) {
        if (Date.now() - mark.at > 250) mark.sig = sig;
        return;
      }
      if (sig === mark.sig) {
        if (pagedShowing && mark.url === pagedUrls[counter.k - 1]) return;
        // Translations off, or another page's translation: put the original back
        restoreImages([el], []);
        drawn.delete(el);
        steady.set(el, '');
        return;
      }
      // The viewer drew another page into it
      forgetSwap(el);
      drawn.delete(el);
    }
    const url = pagedShowing ? pagedUrls[counter.k - 1] : undefined;
    // Wait until the viewer has finished drawing this page
    const before = steady.get(el);
    steady.set(el, sig);
    if (!url || sig !== before) return;
    swapImage(el, url);
    drawn.set(el, { url, at: Date.now() });
  };

  const startPaged = (on: boolean): void => {
    paged = on;
    pagedShowing = true;
    pagedUrls = [];
    counter = null;
    drawn = new WeakMap();
    steady = new WeakMap();
    window.clearInterval(pagedTimer);
    pagedTimer = on ? window.setInterval(showPaged, PAGED_MS) : 0;
  };

  /** Not scanned yet, or the viewer loaded another page into it. */
  const isFresh = (el: PageImage): boolean => {
    const slot = slotOf.get(el);
    if (slot === undefined) return true;
    const now = current(el);
    return now !== null && now !== keys[slot];
  };

  const remember = (el: PageImage): ScannedImage => {
    if (slotOf.has(el)) {
      boxes.remove(el);
      forgetSwap(el);
      ours.delete(el);
    }
    const slot = P.imgs.length;
    const source = pageSource(el, slot);
    P.imgs.push(el);
    keys.push(isImg(el) ? source.src : `el:${slot}`);
    slotOf.set(el, slot);
    return { i: slot, ...source };
  };

  // A paged viewer shows the next page after a swipe or tap: tell the app
  const watch = (): void => {
    if (scanning || paged) return;
    const fresh = visiblePages(window, document).filter(
      (el) => P.inserted.indexOf(el as HTMLImageElement) < 0 && isFresh(el) && ignored.get(el) !== (current(el) ?? ''),
    );
    const seen = fresh.map((el) => current(el) ?? 'el').join('\n');
    // Same on two looks: the page change has settled
    if (seen && seen === lastSeen && seen !== announced) {
      announced = seen;
      send({ type: 'fresh' });
    }
    lastSeen = seen;
  };

  const P: Runtime = {
    imgs: [],
    inserted: [],
    scanId: 0,
    async scan(id) {
      P.scanId = id;
      const cancelled = () => P.scanId !== id;
      scanning = true;
      try {
        startPaged(false);
        const r = await scanDocument(window, document, { skip: P.inserted, cancelled, flipPages: true });
        if (cancelled()) return;
        startPaged(r.paged);
        P.imgs = [];
        keys = [];
        slotOf = new Map();
        ours = new WeakMap();
        ignored = new WeakMap();
        lastSeen = announced = '';
        const images = r.imgs.map(remember);
        if (!watching) watching = window.setInterval(watch, WATCH_MS);
        send({
          type: 'scan',
          id,
          pageUrl: r.pageUrl,
          title: r.title,
          userAgent: navigator.userAgent,
          nextUrl: r.nextUrl ?? undefined,
          images,
        });
      } catch (e) {
        if (!cancelled()) send({ type: 'error', id, message: String((e as Error)?.message ?? e) });
      } finally {
        scanning = false;
      }
    },
    async more(id) {
      // Every page is already in the job
      if (paged) return send({ type: 'more', id, pageUrl: location.href, images: [] });
      P.scanId = id;
      const cancelled = () => P.scanId !== id;
      scanning = true;
      try {
        const r = await scanDocument(window, document, { skip: P.inserted, cancelled, noScroll: true });
        if (cancelled()) return;
        const images = r.imgs.filter(isFresh).map(remember);
        // Whatever else is on screen was looked at: do not ask again
        visiblePages(window, document).forEach((el) => {
          if (isFresh(el)) ignored.set(el, current(el) ?? '');
        });
        send({ type: 'more', id, pageUrl: r.pageUrl, images });
      } catch {
        // next look tries again
      } finally {
        scanning = false;
        announced = '';
      }
    },
    async fetchImage(i, req) {
      const img = P.imgs[i];
      if (!img) return send({ type: 'fetched', req, error: 'gambar tidak ditemukan' });
      try {
        send({ type: 'fetched', req, dataUrl: await blobToDataUrl(await readImageInPage(img)) });
      } catch (e) {
        send({ type: 'fetched', req, error: String((e as Error)?.message ?? e) });
      }
    },
    replace(mode, index, url, total) {
      if (paged && mode === 'swap') {
        pagedUrls[index] = url;
        pagedShowing = true;
        showPaged();
      } else if (mode === 'swap') {
        const img = P.imgs[index];
        // Skip a slot whose element moved on to another page
        if (img && slotOf.get(img) === index && !isFresh(img)) {
          boxes.remove(img);
          swapImage(img, url);
          if (isImg(img)) ours.set(img, img.getAttribute('src') ?? url);
        }
      } else {
        boxes.clear();
        insertImage(P.imgs, P.inserted, index, url);
      }
      if (index === total - 1) send({ type: 'replaced', count: total });
    },
    overlay(groups, key) {
      // Copies are not on screen; their translations arrive as images
      if (paged) return;
      groups.forEach((group) => {
        const img = P.imgs[group.image];
        if (img && slotOf.get(img) === group.image && !isFresh(img)) boxes.add(img, group, key);
      });
    },
    restore() {
      if (paged) {
        pagedShowing = false;
        showPaged();
        return;
      }
      boxes.clear();
      restoreImages(P.imgs, P.inserted);
      ours = new WeakMap();
    },
  };
  w.__rawlate = P;
}
