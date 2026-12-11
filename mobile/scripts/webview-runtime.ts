// WebView page runtime
// Built into src/lib/scanRuntime.generated.ts by scripts/build-scan.mjs.

import { insertImage, readImageInPage, restoreImages, scanDocument, swapImage } from '../../shared/scan';

interface Runtime {
  imgs: HTMLImageElement[];
  inserted: HTMLImageElement[];
  scan: () => Promise<void>;
  fetchImage: (i: number) => Promise<void>;
  replace: (mode: 'swap' | 'insert', index: number, url: string, total: number) => void;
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
  const P: Runtime = {
    imgs: [],
    inserted: [],
    async scan() {
      try {
        const r = await scanDocument(window, document, {
          skip: P.inserted,
          onProgress: (step) => send({ type: 'scan-progress', step }),
        });
        P.imgs = r.imgs;
        send({
          type: 'scan',
          pageUrl: r.pageUrl,
          title: r.title,
          userAgent: navigator.userAgent,
          nextUrl: r.nextUrl ?? undefined,
          images: r.images,
        });
      } catch (e) {
        send({ type: 'error', message: String((e as Error)?.message ?? e) });
      }
    },
    async fetchImage(i) {
      const img = P.imgs[i];
      if (!img) return send({ type: 'fetched', i, error: 'gambar tidak ditemukan' });
      try {
        send({ type: 'fetched', i, dataUrl: await blobToDataUrl(await readImageInPage(img)) });
      } catch (e) {
        send({ type: 'fetched', i, error: String((e as Error)?.message ?? e) });
      }
    },
    replace(mode, index, url, total) {
      if (mode === 'swap') {
        const img = P.imgs[index];
        if (img) swapImage(img, url);
      } else {
        insertImage(P.imgs, P.inserted, index, url);
      }
      if (index === total - 1) send({ type: 'replaced', count: total });
    },
    restore() {
      restoreImages(P.imgs, P.inserted);
    },
  };
  w.__panelingo = P;
}
