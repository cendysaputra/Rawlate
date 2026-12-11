// WebView injected scripts

export interface ScannedImage {
  i: number;
  src: string;
  w: number;
  h: number;
}

export type PageMessage =
  | { type: 'scan-progress'; step: number }
  | { type: 'scan'; images: ScannedImage[]; pageUrl: string; title: string; userAgent: string }
  | { type: 'fetched'; i: number; dataUrl?: string; error?: string }
  | { type: 'replaced'; count: number }
  | { type: 'error'; message: string }
  | { type: 'meta'; url: string; title: string; image?: string };

/** Page helpers. */
export const BOOTSTRAP = `
(function () {
  if (window.__panelingo) return;
  var P = (window.__panelingo = { imgs: [], inserted: [] });
  function send(msg) { window.ReactNativeWebView.postMessage(JSON.stringify(msg)); }
  function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }

  var LAZY_ATTRS = ['data-src', 'data-lazy-src', 'data-original', 'data-url', 'data-lazy', 'data-echo', 'data-cfsrc'];

  function resolveLazy(img) {
    for (var k = 0; k < LAZY_ATTRS.length; k++) {
      var v = img.getAttribute(LAZY_ATTRS[k]);
      if (v && !/^data:image\\/(gif|svg)/.test(v) && img.src !== v && v.indexOf('{') < 0) {
        try { img.src = new URL(v.trim(), location.href).href; } catch (e) {}
        break;
      }
    }
    var ss = img.getAttribute('data-srcset');
    if (ss && !img.getAttribute('srcset')) img.setAttribute('srcset', ss);
    if (img.loading === 'lazy') img.loading = 'eager';
  }

  function waitLoaded(img, ms) {
    if (img.complete && img.naturalWidth) return Promise.resolve();
    return new Promise(function (r) {
      var done = function () { r(); };
      img.addEventListener('load', done, { once: true });
      img.addEventListener('error', done, { once: true });
      setTimeout(done, ms);
    });
  }

  // Trigger lazy-load
  P.scan = async function () {
    try {
      var observer = new MutationObserver(function (list) {
        list.forEach(function (m) {
          m.addedNodes.forEach(function (n) {
            if (n.tagName === 'IMG') resolveLazy(n);
            else if (n.querySelectorAll) n.querySelectorAll('img').forEach(resolveLazy);
          });
        });
      });
      observer.observe(document.body, { childList: true, subtree: true });
      document.querySelectorAll('img').forEach(resolveLazy);

      var lastHeight = -1, still = 0;
      for (var step = 0; step < 400; step++) {
        window.scrollBy(0, Math.max(400, window.innerHeight * 0.9));
        await sleep(180);
        if (step % 5 === 0) send({ type: 'scan-progress', step: step });
        var atBottom = window.innerHeight + window.scrollY >= document.body.scrollHeight - 4;
        if (atBottom) {
          still = document.body.scrollHeight === lastHeight ? still + 1 : 0;
          lastHeight = document.body.scrollHeight;
          if (still >= 3) break;
          await sleep(400);
        }
      }
      observer.disconnect();
      var all = Array.prototype.slice.call(document.querySelectorAll('img'));
      all.forEach(resolveLazy);
      await Promise.all(all.map(function (img) { return waitLoaded(img, 8000); }));
      window.scrollTo(0, 0);

      var candidates = all.filter(function (img) {
        if (P.inserted.indexOf(img) >= 0) return false;
        var style = getComputedStyle(img);
        if (style.display === 'none' || style.visibility === 'hidden') return false;
        return img.naturalWidth >= 200 && img.naturalHeight >= 150;
      });
      var maxW = candidates.reduce(function (m, img) { return Math.max(m, img.getBoundingClientRect().width); }, 0);
      // Drop small images
      candidates = candidates.filter(function (img) { return img.getBoundingClientRect().width >= maxW * 0.4; });
      candidates.sort(function (a, b) {
        var ra = a.getBoundingClientRect(), rb = b.getBoundingClientRect();
        return ra.top - rb.top || ra.left - rb.left;
      });
      P.imgs = candidates;
      send({
        type: 'scan',
        pageUrl: location.href,
        title: document.title,
        userAgent: navigator.userAgent,
        images: candidates.map(function (img, i) {
          return { i: i, src: img.currentSrc || img.src, w: img.naturalWidth, h: img.naturalHeight };
        }),
      });
    } catch (e) {
      send({ type: 'error', message: String(e && e.message || e) });
    }
  };

  function blobToDataUrl(blob) {
    return new Promise(function (resolve, reject) {
      var fr = new FileReader();
      fr.onload = function () { resolve(fr.result); };
      fr.onerror = function () { reject(fr.error); };
      fr.readAsDataURL(blob);
    });
  }

  // Fetch image bytes
  P.fetchImage = async function (i) {
    var img = P.imgs[i];
    if (!img) return send({ type: 'fetched', i: i, error: 'gambar tidak ditemukan' });
    var src = img.currentSrc || img.src;
    try {
      var res = await fetch(src, { credentials: 'include' });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      send({ type: 'fetched', i: i, dataUrl: await blobToDataUrl(await res.blob()) });
    } catch (e) {
      try {
        var c = document.createElement('canvas');
        c.width = img.naturalWidth; c.height = img.naturalHeight;
        c.getContext('2d').drawImage(img, 0, 0);
        send({ type: 'fetched', i: i, dataUrl: c.toDataURL('image/jpeg', 0.92) });
      } catch (e2) {
        send({ type: 'fetched', i: i, error: String(e && e.message || e) });
      }
    }
  };

  // Replace images
  P.replace = function (mode, index, dataUrl, total) {
    if (mode === 'swap') {
      var img = P.imgs[index];
      if (!img) return;
      img.removeAttribute('srcset');
      img.removeAttribute('loading');
      LAZY_ATTRS.forEach(function (a) { img.removeAttribute(a); });
      if (!img.dataset.panelingoOriginal) img.dataset.panelingoOriginal = img.currentSrc || img.src;
      img.src = dataUrl;
    } else {
      var first = P.imgs[0];
      if (!first) return;
      if (index === 0) {
        P.inserted.forEach(function (el) { el.remove(); });
        P.inserted = [];
        P.imgs.forEach(function (im) { im.dataset.panelingoHidden = '1'; im.style.display = 'none'; });
      }
      var el = document.createElement('img');
      el.src = dataUrl;
      el.style.cssText = 'display:block;width:100%;max-width:' + first.naturalWidth + 'px;height:auto;margin:0 auto;';
      var anchor = P.inserted.length ? P.inserted[P.inserted.length - 1].nextSibling : first;
      first.parentNode.insertBefore(el, anchor);
      P.inserted.push(el);
    }
    if (index === total - 1) send({ type: 'replaced', count: total });
  };

  // Restore page
  P.restore = function () {
    P.inserted.forEach(function (el) { el.remove(); });
    P.inserted = [];
    P.imgs.forEach(function (img) {
      if (img.dataset.panelingoOriginal) { img.src = img.dataset.panelingoOriginal; delete img.dataset.panelingoOriginal; }
      if (img.dataset.panelingoHidden) { img.style.display = ''; delete img.dataset.panelingoHidden; }
    });
  };
})();
true;
`;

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

export const runScan = () => `${BOOTSTRAP}; window.__panelingo.scan(); true;`;
export const runFetch = (i: number) => `${BOOTSTRAP}; window.__panelingo.fetchImage(${i}); true;`;
export const runRestore = () => `${BOOTSTRAP}; window.__panelingo.restore(); true;`;
export const runReplace = (mode: 'swap' | 'insert', index: number, dataUrl: string, total: number) =>
  `${BOOTSTRAP}; window.__panelingo.replace(${JSON.stringify(mode)}, ${index}, ${JSON.stringify(dataUrl)}, ${total}); true;`;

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

export function extFromMime(mime: string | undefined, url: string): string {
  if (mime?.includes('png')) return 'png';
  if (mime?.includes('webp')) return 'webp';
  if (mime?.includes('gif')) return 'gif';
  if (mime?.includes('jpeg') || mime?.includes('jpg')) return 'jpg';
  const m = url.split('?')[0].match(/\.(png|jpe?g|webp|gif)$/i);
  return m ? m[1].toLowerCase().replace('jpeg', 'jpg') : 'jpg';
}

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
  switch (m.type) {
    case 'scan-progress':
      return { type: 'scan-progress', step: Number(m.step) || 0 };
    case 'fetched':
      if (!Number.isInteger(m.i)) return null;
      return {
        type: 'fetched',
        i: m.i as number,
        dataUrl: typeof m.dataUrl === 'string' && m.dataUrl.startsWith('data:') ? m.dataUrl : undefined,
        error: typeof m.error === 'string' ? m.error.slice(0, 200) : undefined,
      };
    case 'replaced':
      return { type: 'replaced', count: Number(m.count) || 0 };
    case 'error':
      return { type: 'error', message: str(m.message, 300) || 'Kesalahan di halaman' };
    case 'meta':
      if (!isHttpUrl(m.url)) return null;
      return { type: 'meta', url: m.url, title: str(m.title, 200), image: isHttpUrl(m.image) ? m.image : undefined };
    case 'scan': {
      // Unblock scanning
      if (!Array.isArray(m.images) || !isHttpUrl(m.pageUrl)) {
        return { type: 'error', message: 'Halaman ini tidak bisa dipindai.' };
      }
      const images: ScannedImage[] = [];
      for (const it of m.images.slice(0, MAX_SCAN_IMAGES) as Record<string, unknown>[]) {
        if (!it || !Number.isInteger(it.i) || typeof it.src !== 'string') continue;
        images.push({ i: it.i as number, src: it.src, w: Number(it.w) || 0, h: Number(it.h) || 0 });
      }
      return { type: 'scan', images, pageUrl: m.pageUrl, title: str(m.title, 300), userAgent: str(m.userAgent, 400) };
    }
    default:
      return null;
  }
}
