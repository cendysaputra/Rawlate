// Content script
// Never sees the API key: talks to the background only.

import {
  extractImageUrlsFromHtml,
  insertImage,
  normalizeSourceUrl,
  pickStaticImages,
  readImageInPage,
  restoreImages,
  scanDocument,
  swapImage,
  type PageImage,
  type ScannedImage,
} from '../../shared/scan';
import {
  PORT_NAME,
  type BgToPage,
  type PageToBg,
  type TabCommand,
  type TabState,
  base64Bytes,
  looksLikeChapter,
} from './protocol';

declare const __FIREFOX__: boolean;

const AUTO_MIN_IMAGES = 3;
const g = globalThis as unknown as { __rawlateExt?: boolean };

if (!g.__rawlateExt) {
  g.__rawlateExt = true;
  main();
}

function main(): void {
  let imgs: PageImage[] = [];
  const inserted: HTMLImageElement[] = [];
  /** Result blob URLs by slot */
  let results = new Map<number, string>();
  let mode: 'swap' | 'insert' = 'swap';
  let state: TabState = { phase: 'idle' };
  let port: chrome.runtime.Port | null = null;
  let auto = false;
  let prefetchNext = false;
  let prefetchUrls: string[] = [];
  let prefetchedFor: string | null = null;
  let pageUrl = location.href;
  let hidden = false;

  // ---------- floating UI ----------

  const host = document.createElement('div');
  host.style.cssText = 'all:initial;position:fixed;right:16px;bottom:16px;z-index:2147483647;';
  const root = host.attachShadow({ mode: 'closed' });
  root.innerHTML = `<style>
    :host{all:initial}
    .box{display:flex;align-items:center;gap:8px;font:500 13px/1.2 system-ui,-apple-system,Segoe UI,sans-serif;
      background:#fff;color:#0b0b0f;border:1px solid #e8e8eb;border-radius:999px;padding:5px 5px 5px 14px;
      box-shadow:0 4px 16px rgba(0,0,0,.12)}
    .box.error .label{color:#d92d20}
    .label{max-width:260px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
    button{all:unset;cursor:pointer;border-radius:999px;padding:7px 12px;background:#0b0b0f;color:#fff;font-weight:600}
    button:hover{background:#26262c}
    button.ghost{background:transparent;color:#86868f;padding:7px 8px}
    button.ghost:hover{background:#f4f4f5;color:#0b0b0f}
    button:focus-visible{outline:2px solid #0b0b0f;outline-offset:2px}
    .bar{height:3px;background:#f4f4f5;border-radius:999px;overflow:hidden;width:60px}
    .bar i{display:block;height:100%;background:#0b0b0f;transition:width .3s}
    [hidden]{display:none!important}
  </style>
  <div class="box" role="status" aria-live="polite">
    <span class="label"></span><span class="bar" hidden><i></i></span>
    <button class="main" type="button"></button>
    <button class="next" type="button" hidden>Chapter berikutnya →</button>
    <button class="ghost close" type="button" aria-label="Sembunyikan">✕</button>
  </div>`;
  const box = root.querySelector('.box') as HTMLElement;
  const label = root.querySelector('.label') as HTMLElement;
  const bar = root.querySelector('.bar') as HTMLElement;
  const fill = root.querySelector('.bar i') as HTMLElement;
  const mainBtn = root.querySelector('button.main') as HTMLButtonElement;
  const nextBtn = root.querySelector('button.next') as HTMLButtonElement;
  (root.querySelector('button.close') as HTMLButtonElement).onclick = () => {
    hidden = true;
    render();
  };
  mainBtn.onclick = () => onMain();
  nextBtn.onclick = () => {
    if (state.nextUrl) location.href = state.nextUrl;
  };

  function busy(): boolean {
    return ['waking', 'scanning', 'downloading', 'uploading', 'translating'].includes(state.phase);
  }

  function render(): void {
    if (hidden) {
      host.remove();
      return;
    }
    if (!host.isConnected) document.documentElement.appendChild(host);
    const s = state;
    const progress = s.total ? (s.done ?? 0) / s.total : 0;
    let text = 'Rawlate';
    let btn = 'Terjemahkan';
    switch (s.phase) {
      case 'waking':
        text = s.message ?? 'Server sedang bangun…';
        btn = 'Batal';
        break;
      case 'scanning':
        text = 'Mencari gambar chapter…';
        btn = 'Batal';
        break;
      case 'downloading':
        text = `Mengambil gambar ${Math.min((s.done ?? 0) + 1, s.total ?? 0)}/${s.total ?? 0}`;
        btn = 'Batal';
        break;
      case 'uploading':
        text = s.message ?? 'Mengirim ke server…';
        btn = 'Batal';
        break;
      case 'translating':
        text = `Menerjemahkan ${s.done ?? 0}/${s.total ?? 0}${s.message ? ` · ${s.message}` : ''}`;
        btn = results.size ? (s.showing === false ? 'Tampilkan' : 'Lihat asli') : 'Batal';
        break;
      case 'done':
        text = s.message ? `Selesai · ${s.message}` : 'Selesai';
        btn = !results.size ? 'Ambil hasil' : s.showing ? 'Lihat asli' : 'Tampilkan terjemahan';
        break;
      case 'error':
        text = s.message ?? 'Gagal';
        btn = 'Coba lagi';
        break;
      default:
        break;
    }
    label.textContent = text;
    box.classList.toggle('error', s.phase === 'error');
    label.title = text;
    mainBtn.textContent = btn;
    bar.hidden = !(s.phase === 'downloading' || s.phase === 'translating');
    fill.style.width = `${Math.round(progress * 100)}%`;
    nextBtn.hidden = !(s.phase === 'done' && s.nextUrl);
  }

  function setState(next: TabState): void {
    // Local toggle wins
    state = { ...next, showing: results.size ? (state.showing ?? true) : next.showing };
    render();
    if (state.phase === 'done') void maybePrefetch();
  }

  // ---------- results ----------

  function dataUrlToBlobUrl(dataUrl: string): string {
    // Firefox: page can't load content-script blob URLs
    if (__FIREFOX__) return dataUrl;
    const [meta, b64] = dataUrl.split(',', 2);
    const mime = meta.match(/data:([^;]+)/)?.[1] ?? 'image/png';
    return URL.createObjectURL(new Blob([base64Bytes(b64)], { type: mime }));
  }

  function revoke(url: string): void {
    if (url.startsWith('blob:')) URL.revokeObjectURL(url);
  }

  function applyResult(k: number, m: 'swap' | 'insert', url: string): void {
    if (m !== mode) {
      // Mode switch: start over
      restoreImages(imgs, inserted);
      results.forEach(revoke);
      results = new Map();
      mode = m;
    }
    results.set(k, url);
    if (state.showing === false) return;
    if (m === 'swap') {
      const img = imgs[k];
      if (img) swapImage(img, url);
    } else {
      showInserted();
    }
  }

  function showInserted(): void {
    const order = [...results.keys()].sort((a, b) => a - b);
    inserted.splice(0).forEach((el) => el.remove());
    order.forEach((k, n) => insertImage(imgs, inserted, n, results.get(k) as string));
  }

  function show(): void {
    if (mode === 'swap') results.forEach((url, k) => imgs[k] && swapImage(imgs[k], url));
    else showInserted();
    state = { ...state, showing: true };
    render();
  }

  function hideResults(): void {
    restoreImages(imgs, inserted);
    state = { ...state, showing: false };
    render();
  }

  // ---------- run ----------

  function disconnect(): void {
    if (!port) return;
    try {
      port.postMessage({ type: 'cancel' } satisfies PageToBg);
      port.disconnect();
    } catch {
      // already closed
    }
    port = null;
  }

  function connect(): chrome.runtime.Port {
    disconnect();
    const p = chrome.runtime.connect({ name: PORT_NAME });
    p.onMessage.addListener((msg: BgToPage) => void onBg(p, msg));
    p.onDisconnect.addListener(() => {
      if (port === p) port = null;
      if (busy()) setState({ phase: 'error', message: 'Koneksi ke ekstensi terputus. Coba lagi.' });
    });
    port = p;
    return p;
  }

  async function onBg(p: chrome.runtime.Port, msg: BgToPage): Promise<void> {
    if (p !== port || !msg || typeof msg !== 'object') return;
    if (msg.type === 'status') {
      setState(msg.state);
    } else if (msg.type === 'result') {
      applyResult(msg.k, msg.mode, dataUrlToBlobUrl(msg.dataUrl));
      render();
    } else if (msg.type === 'fetch-in-page') {
      const reply: PageToBg = { type: 'page-bytes', i: msg.i, prefetch: msg.prefetch };
      try {
        const blob = msg.prefetch ? await fetchBlob(prefetchUrls[msg.i]) : await readImageInPage(imgs[msg.i]);
        reply.dataUrl = await blobToDataUrl(blob);
      } catch (e) {
        reply.error = String((e as Error)?.message ?? e);
      }
      if (p === port) p.postMessage(reply);
    }
  }

  async function fetchBlob(url: string | undefined): Promise<Blob> {
    if (!url) throw new Error('gambar tidak ditemukan');
    const res = await fetch(url, { credentials: 'include' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res.blob();
  }

  function blobToDataUrl(blob: Blob): Promise<string> {
    return new Promise((resolve, reject) => {
      const fr = new FileReader();
      fr.onload = () => resolve(fr.result as string);
      fr.onerror = () => reject(fr.error);
      fr.readAsDataURL(blob);
    });
  }

  async function start(isAuto: boolean, force = false): Promise<void> {
    if (busy()) return;
    if (isAuto && !looksLikeChapter(location.href, document.title)) {
      // Listing or home page: no sweep, no upload; the button stays for a manual start
      render();
      return;
    }
    hidden = false;
    restoreImages(imgs, inserted);
    results.forEach(revoke);
    results = new Map();
    mode = 'swap';
    setState({ phase: 'scanning' });
    // The scan scrolls the page, and some readers write #p12 into the address meanwhile
    const scannedUrl = normalizeSourceUrl(location.href);
    const left = () => normalizeSourceUrl(location.href) !== scannedUrl;
    try {
      const r = await scanDocument(window, document, { skip: inserted, cancelled: left });
      if (left()) return;
      if (r.images.length < (isAuto ? AUTO_MIN_IMAGES : 1)) {
        if (isAuto) {
          // Not a chapter: stay out of the way
          state = { phase: 'idle' };
          host.remove();
        } else {
          setState({ phase: 'error', message: 'Tidak ada gambar chapter di halaman ini.' });
        }
        return;
      }
      imgs = r.imgs;
      const images: ScannedImage[] = r.images.filter((im) => /^https?:/i.test(im.src));
      connect().postMessage({
        type: 'scanned',
        pageUrl: r.pageUrl,
        title: r.title,
        images,
        nextUrl: r.nextUrl ?? undefined,
        force,
      } satisfies PageToBg);
    } catch (e) {
      setState({ phase: 'error', message: String((e as Error)?.message ?? e) });
    }
  }

  function cancel(): void {
    disconnect();
    setState(results.size ? { phase: 'done', showing: state.showing } : { phase: 'idle' });
  }

  function onMain(): void {
    if (state.phase === 'translating' && results.size) return toggle();
    if (busy()) return cancel();
    // Finished but no result could be fetched: fetch the same job again instead of doing nothing
    if (state.phase === 'done' && results.size) return toggle();
    void start(false);
  }

  function toggle(): void {
    if (!results.size) return;
    if (state.showing === false) show();
    else hideResults();
  }

  // ---------- next chapter ----------

  /** Translate next chapter in background, once. */
  async function maybePrefetch(): Promise<void> {
    const next = state.nextUrl;
    if (!prefetchNext || !next || prefetchedFor === location.href || document.visibilityState !== 'visible') return;
    prefetchedFor = location.href;
    try {
      const res = await fetch(next, { credentials: 'include' });
      if (!res.ok) return;
      const html = await res.text();
      prefetchUrls = pickStaticImages(extractImageUrlsFromHtml(html, res.url || next));
      if (prefetchUrls.length < AUTO_MIN_IMAGES || !port) return;
      const title = html.match(/<title[^>]*>([^<]*)<\/title>/i)?.[1]?.trim() ?? '';
      port.postMessage({
        type: 'scanned',
        prefetch: true,
        pageUrl: res.url || next,
        title,
        images: prefetchUrls.map((src, i) => ({ i, src, w: 0, h: 0 })),
      } satisfies PageToBg);
    } catch {
      // best effort
    }
  }

  // ---------- commands ----------

  chrome.runtime.onMessage.addListener((raw: unknown, sender, sendResponse) => {
    if (sender.id !== chrome.runtime.id || !raw || typeof raw !== 'object') return false;
    const cmd = raw as TabCommand;
    if (cmd.type === 'get-state') {
      sendResponse({ state, canToggle: results.size > 0 });
    } else if (cmd.type === 'start') {
      void start(false, cmd.force === true);
      sendResponse({ ok: true });
    } else if (cmd.type === 'toggle') {
      toggle();
      sendResponse({ ok: true });
    } else if (cmd.type === 'cancel') {
      cancel();
      sendResponse({ ok: true });
    }
    return false;
  });

  // A chapter that finished in a background tab gets its next chapter once the tab is viewed
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && state.phase === 'done') void maybePrefetch();
  });

  // SPA navigation
  setInterval(() => {
    if (location.href === pageUrl) return;
    // Readers that write #p12 into the address while scrolling stay on the same chapter;
    // only a different chapter address (by the same rule as job matching) is a navigation
    const moved = normalizeSourceUrl(location.href) !== normalizeSourceUrl(pageUrl);
    pageUrl = location.href;
    if (!moved) return;
    disconnect();
    // Undo previous chapter
    restoreImages(imgs, inserted, new Set(results.values()));
    imgs = [];
    results.forEach(revoke);
    results = new Map();
    prefetchUrls = [];
    setState({ phase: 'idle' });
    if (auto) setTimeout(() => void start(true), 1500);
  }, 1000);

  void chrome.runtime
    .sendMessage({ type: 'auto-check', url: location.href })
    .then((r: { auto?: boolean; prefetchNext?: boolean } | null) => {
      auto = !!r?.auto;
      prefetchNext = !!r?.prefetchNext;
      if (auto) setTimeout(() => void start(true), 1500);
      else render();
    })
    .catch(() => render());
}
