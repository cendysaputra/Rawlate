// WebView page runtime
// Built into src/lib/scanRuntime.generated.ts by scripts/build-scan.mjs.

import { createOverlayHost, type OverlayGroup } from '../../shared/overlay';
import { insertImage, readImageInPage, restoreImages, scanDocument, swapImage, type PageImage } from '../../shared/scan';

interface Runtime {
  imgs: PageImage[];
  inserted: HTMLImageElement[];
  /** Current scan; others stop */
  scanId: number;
  scan: (id: number) => Promise<void>;
  fetchImage: (i: number, req: number) => Promise<void>;
  replace: (mode: 'swap' | 'insert', index: number, url: string, total: number) => void;
  /** Text boxes until the rendered page arrives */
  overlay: (groups: OverlayGroup[], key: string) => void;
  restore: () => void;
}

const w = window as unknown as {
  __panelingo?: Runtime;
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

if (!w.__panelingo) {
  const boxes = createOverlayHost(window, document);
  // Translated images: no long-press save, drag, or selection
  const guard = document.createElement('style');
  guard.textContent =
    '[data-panelingo-original],[data-panelingo-index]{-webkit-touch-callout:none!important;' +
    '-webkit-user-drag:none!important;-webkit-user-select:none!important;user-select:none!important;}';
  document.documentElement.appendChild(guard);
  const P: Runtime = {
    imgs: [],
    inserted: [],
    scanId: 0,
    async scan(id) {
      P.scanId = id;
      const cancelled = () => P.scanId !== id;
      try {
        const r = await scanDocument(window, document, { skip: P.inserted, cancelled });
        if (cancelled()) return;
        P.imgs = r.imgs;
        send({
          type: 'scan',
          id,
          pageUrl: r.pageUrl,
          title: r.title,
          userAgent: navigator.userAgent,
          nextUrl: r.nextUrl ?? undefined,
          images: r.images,
        });
      } catch (e) {
        if (!cancelled()) send({ type: 'error', id, message: String((e as Error)?.message ?? e) });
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
      if (mode === 'swap') {
        const img = P.imgs[index];
        if (img) {
          boxes.remove(img);
          swapImage(img, url);
        }
      } else {
        boxes.clear();
        insertImage(P.imgs, P.inserted, index, url);
      }
      if (index === total - 1) send({ type: 'replaced', count: total });
    },
    overlay(groups, key) {
      groups.forEach((group) => {
        const img = P.imgs[group.image];
        if (img) boxes.add(img, group, key);
      });
    },
    restore() {
      boxes.clear();
      restoreImages(P.imgs, P.inserted);
    },
  };
  w.__panelingo = P;
}
