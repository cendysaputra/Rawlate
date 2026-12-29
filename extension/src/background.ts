// Background service worker
// Only place that holds the server URL and API key.

import { extFromMime, looksLikeSlicedWebtoon, normalizeSourceUrl, type ScannedImage } from '../../shared/scan';
import type { Job } from '../../mobile/src/lib/types';
import { api, ApiError, wakeServer } from './api';
import {
  base64Bytes,
  isHttpUrl,
  originPattern,
  parsePageMessage,
  PORT_NAME,
  type BgToPage,
  type PageToBg,
  type RuntimeRequest,
  type TabState,
} from './protocol';
import { isConfigured, loadSettings, saveSettings, type ExtSettings } from './settings';

const ACTIVE = new Set(['queued', 'processing']);
const POLL_MS = 2500;
const QUOTA_POLL_MS = 20000;
const DOWNLOAD_CONCURRENCY = 4;
const MAX_IMAGE_BYTES = 30 * 1024 * 1024;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Local HH:MM. */
const clock = (iso: string): string => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
};

interface Run {
  token: number;
  port: chrome.runtime.Port;
  tabId: number;
  /** Pending in-page fetches */
  waiting: Map<number, (r: { dataUrl?: string; error?: string }) => void>;
  cancelled: boolean;
  /** Aborts this run's fetches */
  abort: AbortController;
}

/** Stop a run and release what it waits on. */
function stopRun(run: Run, reason: string): void {
  run.cancelled = true;
  run.abort.abort();
  run.waiting.forEach((resolve) => resolve({ error: reason }));
  run.waiting.clear();
}

const runs = new Map<number, Run>();
let tokens = 0;
/** Prefetched chapters (normalized URL). */
const prefetched = new Set<string>();
/** Uploads in flight (normalized URL). */
const uploading = new Map<string, Promise<Job | null>>();

/**
 * Chrome ends an idle worker after 30 s; extension API calls count as
 * activity. Used around long awaits (wake-up, upload).
 */
async function keepAlive<T>(work: Promise<T>): Promise<T> {
  const timer = setInterval(() => void chrome.runtime.getPlatformInfo().catch(() => undefined), 20000);
  try {
    return await work;
  } finally {
    clearInterval(timer);
  }
}

// ---------- image download ----------

// DNR ids must fit int32
let ruleSeq = 0;
const nextRuleId = (): number => (ruleSeq = (ruleSeq % 1_000_000) + 1);

/** Referer for extension requests. */
async function withReferer<T>(ruleId: number, hosts: string[], referer: string, fn: () => Promise<T>): Promise<T> {
  const dnr = chrome.declarativeNetRequest;
  try {
    await dnr.updateSessionRules({
      removeRuleIds: [ruleId],
      addRules: [
        {
          id: ruleId,
          priority: 1,
          action: {
            type: 'modifyHeaders' as chrome.declarativeNetRequest.RuleActionType,
            requestHeaders: [
              { header: 'referer', operation: 'set' as chrome.declarativeNetRequest.HeaderOperation, value: referer },
            ],
          },
          condition: {
            requestDomains: hosts,
            tabIds: [chrome.tabs.TAB_ID_NONE],
            resourceTypes: ['xmlhttprequest' as chrome.declarativeNetRequest.ResourceType],
          },
        },
      ],
    });
  } catch (e) {
    console.warn('Referer rule failed, plain fetch', e);
  }
  try {
    return await fn();
  } finally {
    await dnr.updateSessionRules({ removeRuleIds: [ruleId] }).catch(() => undefined);
  }
}

const IMAGE_MAGIC: [number[], string][] = [
  [[0xff, 0xd8, 0xff], 'image/jpeg'],
  [[0x89, 0x50, 0x4e, 0x47], 'image/png'],
  [[0x47, 0x49, 0x46, 0x38], 'image/gif'],
  [[0x42, 0x4d], 'image/bmp'],
];

/** Sniff image type. */
async function sniffImage(blob: Blob): Promise<string | null> {
  const head = new Uint8Array(await blob.slice(0, 16).arrayBuffer());
  for (const [sig, mime] of IMAGE_MAGIC) if (sig.every((b, k) => head[k] === b)) return mime;
  const ascii = String.fromCharCode(...head);
  if (ascii.startsWith('RIFF') && ascii.slice(8, 12) === 'WEBP') return 'image/webp';
  if (ascii.slice(4, 8) === 'ftyp' && /avif|avis/.test(ascii.slice(8, 12))) return 'image/avif';
  return null;
}

async function fetchDirect(src: string, signal: AbortSignal): Promise<Blob> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 45000);
  try {
    const res = await fetch(src, {
      // No cookies: a page chooses these URLs, and the result goes back to that page.
      // Cookie-gated images still load through the in-page fallback, under the page's own CORS.
      credentials: 'omit',
      signal: AbortSignal.any([controller.signal, signal]),
      headers: { Accept: 'image/avif,image/webp,image/*,*/*;q=0.8' },
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    // Size before reading
    if (Number(res.headers.get('content-length') ?? 0) > MAX_IMAGE_BYTES) {
      void res.body?.cancel();
      throw new Error('terlalu besar');
    }
    return await res.blob();
  } finally {
    clearTimeout(timer);
  }
}

function dataUrlToBlob(dataUrl: string): Blob {
  const [meta, b64] = dataUrl.split(',', 2);
  const mime = meta.match(/data:([^;]+)/)?.[1] ?? 'application/octet-stream';
  return new Blob([base64Bytes(b64)], { type: mime });
}

async function blobToDataUrl(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  const native = (bytes as unknown as { toBase64?: () => string }).toBase64;
  if (native) return `data:${blob.type || 'image/png'};base64,${native.call(bytes)}`;
  let bin = '';
  for (let k = 0; k < bytes.length; k += 0x8000) bin += String.fromCharCode(...bytes.subarray(k, k + 0x8000));
  return `data:${blob.type || 'image/png'};base64,${btoa(bin)}`;
}

/** Waiting key: prefetch apart. */
const waitKey = (i: number, prefetch: boolean): number => (prefetch ? -(i + 1) : i);

function fetchInPage(run: Run, i: number, prefetch: boolean): Promise<{ dataUrl?: string; error?: string }> {
  if (run.cancelled) return Promise.resolve({ error: 'dibatalkan' });
  const key = waitKey(i, prefetch);
  return new Promise((resolve) => {
    run.waiting.set(key, resolve);
    post(run, { type: 'fetch-in-page', i, prefetch });
    setTimeout(() => {
      if (run.waiting.delete(key)) resolve({ error: 'timeout' });
    }, 45000);
  });
}

interface Downloaded {
  /** Scanned index */
  i: number;
  blob: Blob;
  mime: string;
}

/** Backend decodes these. */
const SERVER_TYPES = new Set(['image/jpeg', 'image/png', 'image/gif', 'image/bmp', 'image/webp']);

/** AVIF etc. to JPEG. */
async function toServerType(i: number, blob: Blob, mime: string): Promise<Downloaded> {
  if (SERVER_TYPES.has(mime)) return { i, blob, mime };
  const bitmap = await createImageBitmap(blob);
  try {
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('canvas tidak tersedia');
    ctx.drawImage(bitmap, 0, 0);
    return { i, blob: await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.92 }), mime: 'image/jpeg' };
  } finally {
    bitmap.close();
  }
}

/** Get one image. */
async function downloadImage(run: Run, img: ScannedImage, prefetch: boolean): Promise<Downloaded> {
  let lastError = 'tidak diketahui';
  try {
    const blob = await fetchDirect(img.src, run.abort.signal);
    const mime = blob.size <= MAX_IMAGE_BYTES ? await sniffImage(blob) : null;
    if (mime) return await toServerType(img.i, blob, mime);
    lastError = blob.size > MAX_IMAGE_BYTES ? 'terlalu besar' : 'bukan gambar';
  } catch (e) {
    lastError = (e as Error).message;
  }
  // From inside the page
  const res = await fetchInPage(run, img.i, prefetch);
  if (res.dataUrl) {
    const blob = dataUrlToBlob(res.dataUrl);
    const mime = await sniffImage(blob);
    if (mime && blob.size <= MAX_IMAGE_BYTES) return await toServerType(img.i, blob, mime);
    lastError = 'bukan gambar';
  } else if (res.error) {
    lastError = res.error;
  }
  throw new Error(lastError);
}

async function downloadAll(
  run: Run,
  images: ScannedImage[],
  pageUrl: string,
  prefetch: boolean,
): Promise<{ files: Downloaded[]; failedHosts: string[] }> {
  const hosts = [...new Set(images.map((im) => new URL(im.src).hostname))];
  const files: (Downloaded | null)[] = new Array(images.length).fill(null);
  const failed = new Set<string>();
  let done = 0;
  const referer = pageUrl.split('#')[0];
  await withReferer(nextRuleId(), hosts, referer, async () => {
    let next = 0;
    const worker = async () => {
      while (next < images.length && !run.cancelled) {
        const k = next++;
        try {
          files[k] = await downloadImage(run, images[k], prefetch);
        } catch {
          failed.add(new URL(images[k].src).hostname);
        }
        done++;
        if (!prefetch) setState(run, { phase: 'downloading', done, total: images.length });
      }
    };
    await Promise.all(Array.from({ length: DOWNLOAD_CONCURRENCY }, worker));
  });
  return { files: files.filter((f): f is Downloaded => f !== null), failedHosts: [...failed] };
}

// ---------- port helpers ----------

function post(run: Run, msg: BgToPage): void {
  if (run.cancelled) return;
  try {
    run.port.postMessage(msg);
  } catch {
    run.cancelled = true;
  }
}

function setState(run: Run, state: TabState): void {
  post(run, { type: 'status', state });
}

// ---------- translate ----------

/** Width and height of downloaded images (0 for one that cannot be decoded). */
async function imageSizes(files: Downloaded[]): Promise<{ w: number; h: number }[]> {
  // One at a time: a long webtoon decoded at once would hold every page in memory
  const sizes: { w: number; h: number }[] = [];
  for (const f of files) {
    try {
      const bitmap = await createImageBitmap(f.blob);
      sizes.push({ w: bitmap.width, h: bitmap.height });
      bitmap.close();
    } catch {
      sizes.push({ w: 0, h: 0 });
    }
  }
  return sizes;
}

/** Longest link the server accepts (MAX_URL_LEN in backend/app/routes/jobs.py). */
const MAX_URL_LEN = 2000;

function jobForm(
  s: ExtSettings,
  files: Downloaded[],
  meta: { title: string; sourceUrl: string; stitch: boolean; host: string; prefetch: boolean; nextUrl?: string },
): FormData {
  const form = new FormData();
  files.forEach((f, k) => {
    const name = `${String(k + 1).padStart(4, '0')}.${extFromMime(f.mime, '')}`;
    form.append('files', new Blob([f.blob], { type: f.mime }), name);
  });
  const series = s.titles[meta.host]?.trim();
  const fields: Record<string, string | undefined> = {
    source_lang: s.sourceLang,
    honorifics: s.honorifics,
    translate_sfx: s.translateSfx ? 'true' : 'false',
    font: s.font || undefined,
    model: s.model || undefined,
    title: series || undefined,
    name: meta.title.slice(0, 120) || undefined,
    source: 'browser',
    // The server keeps 2000 characters and refuses a longer source_url, so a longer
    // link is left out rather than failing every upload from that reader
    source_url: meta.sourceUrl.length <= MAX_URL_LEN ? meta.sourceUrl : undefined,
    next_url: meta.nextUrl && meta.nextUrl.length <= MAX_URL_LEN ? meta.nextUrl : undefined,
    stitch: meta.stitch ? 'true' : undefined,
    // The next chapter made ahead waits behind chapters being read (older servers ignore it)
    prefetch: meta.prefetch ? 'true' : undefined,
  };
  for (const [k, v] of Object.entries(fields)) if (v) form.append(k, v);
  return form;
}

/** Show finished pages in the tab. */
async function monitor(
  run: Run,
  s: ExtSettings,
  initial: Job,
  slots: number[],
  nextUrl?: string,
  skipped?: { count: number; hosts: string[] },
): Promise<Job> {
  let job = initial;
  // Images left out of the upload stay on every status, so the popup can offer "Izinkan gambar"
  const blockedHosts = skipped?.count ? skipped.hosts : undefined;
  const skippedNote = skipped?.count ? `${skipped.count} gambar dilewati` : '';
  // Page and version shown
  const shown = new Set<string>();
  const key = (p: { index: number; version: string | null }) => `${p.index}:${p.version ?? ''}`;
  // Extra rounds to fetch results that failed to load once the job is over
  let lateTries = 0;
  for (;;) {
    if (run.cancelled) return job;
    const pages = job.pages ?? [];
    const stitched = pages.some((p) => p.name.startsWith('strip-'));
    const mode: 'swap' | 'insert' = !stitched && pages.length === slots.length ? 'swap' : 'insert';
    const finished = !ACTIVE.has(job.status) && !pages.some((p) => p.rerender_pending);
    // Done pages whose result could not be fetched this round
    let missing = 0;
    let fetchError = '';
    if (mode === 'swap' || finished) {
      for (let k = 0; k < pages.length; k++) {
        const p = pages[k];
        if (p.status !== 'done' || shown.has(key(p))) continue;
        try {
          // One page failing must not drop the pages after it
          const blob = await api.pageResult(s, job.id, p.index, p.version);
          if (run.cancelled) return job;
          post(run, {
            type: 'result',
            k: mode === 'swap' ? slots[k] : k,
            mode,
            total: pages.length,
            dataUrl: await blobToDataUrl(blob),
          });
          shown.add(key(p));
        } catch (e) {
          if (run.cancelled) return job;
          missing++;
          fetchError = (e as Error).message;
        }
      }
    }
    if (finished && missing && lateTries < 3) {
      lateTries++;
      setState(run, {
        phase: 'translating',
        done: job.done_pages + job.failed_pages,
        total: job.total_pages,
        jobId: job.id,
        message: `mengambil ulang ${missing} hasil…`,
        blockedHosts,
      });
      await sleep(3000);
      continue;
    }
    if (finished) {
      if (job.status === 'failed' && shown.size === 0) {
        setState(run, { phase: 'error', jobId: job.id, message: job.error || 'Terjemahan gagal di server.' });
        return job;
      }
      const notes = [
        skippedNote,
        job.failed_pages ? `${job.failed_pages} halaman gagal` : '',
        missing ? `${missing} hasil tidak bisa diambil (${fetchError})` : '',
      ].filter(Boolean);
      setState(run, {
        phase: 'done',
        jobId: job.id,
        showing: shown.size > 0,
        done: job.done_pages,
        total: job.total_pages,
        nextUrl,
        message: notes.join(', ') || undefined,
        blockedHosts,
      });
      return job;
    }
    setState(run, {
      phase: 'translating',
      done: job.done_pages + job.failed_pages,
      total: job.total_pages,
      jobId: job.id,
      message: job.quota_wait_until
        ? `kuota LLM habis, lanjut ${clock(job.quota_wait_until)}`
        : [skippedNote, shown.size ? `${shown.size} sudah tampil` : ''].filter(Boolean).join(', ') || undefined,
      blockedHosts,
    });
    // Quota wait: poll slowly
    await sleep(job.quota_wait_until ? QUOTA_POLL_MS : POLL_MS);
    if (run.cancelled) return job;
    try {
      job = await api.job(s, job.id);
    } catch (e) {
      setState(run, { phase: 'translating', done: job.done_pages, total: job.total_pages, message: (e as Error).message });
      await sleep(4000);
    }
  }
}

type Scanned = Extract<PageToBg, { type: 'scanned' }>;

async function translate(run: Run, scan: Scanned): Promise<void> {
  const s = await loadSettings();
  if (!isConfigured(s)) {
    setState(run, { phase: 'error', message: 'Isi alamat server dan API key di Pengaturan ekstensi.' });
    return;
  }
  const prefetch = !!scan.prefetch;
  const sourceUrl = normalizeSourceUrl(scan.pageUrl);
  const host = new URL(scan.pageUrl).hostname;
  if (prefetch && (prefetched.has(sourceUrl) || uploading.has(sourceUrl))) return;
  if (prefetch) prefetched.add(sourceUrl);
  let created = false;
  try {
    await keepAlive(
      wakeServer(s, () => !prefetch && setState(run, { phase: 'waking', message: 'Server sedang bangun…' })),
    );
    if (run.cancelled) return;
    // Same chapter already uploading (e.g. prefetch)
    const pending = uploading.get(sourceUrl);
    const pendingJob = pending ? await keepAlive(pending) : null;
    // "Terjemahkan ulang" asks for a new job; the library lists the newest first, so later visits get it
    const existing = scan.force
      ? null
      : (pendingJob ?? (await api.jobsBySourceUrl(s, sourceUrl)).find((j) => j.status !== 'failed'));
    if (existing) {
      created = true;
      if (prefetch) return;
      // A chapter made ahead (by the app or this extension) would otherwise wait behind
      // every other chapter and pause at the daily reserve while it is being read
      const job = await api.openJob(s, existing.id, scan.nextUrl).catch(() => api.job(s, existing.id));
      const slots = job.total_pages === scan.images.length ? scan.images.map((im) => im.i) : [];
      await monitor(run, s, job, slots, scan.nextUrl);
      return;
    }
    if (scan.images.length === 0) {
      if (!prefetch) setState(run, { phase: 'error', message: 'Tidak ada gambar chapter di halaman ini.' });
      return;
    }
    if (!prefetch) setState(run, { phase: 'downloading', done: 0, total: scan.images.length });
    // A next chapter download posts nothing to the page, so Chrome could stop the idle worker mid-way
    const { files, failedHosts } = await keepAlive(downloadAll(run, scan.images, scan.pageUrl, prefetch));
    if (run.cancelled) return;
    if (!files.length) {
      if (!prefetch) {
        setState(run, {
          phase: 'error',
          message: failedHosts.length
            ? `Gambar dari ${failedHosts.slice(0, 2).join(', ')} tidak bisa diambil. Klik ikon Rawlate di toolbar, pilih Izinkan gambar, lalu Coba lagi.`
            : 'Gambar tidak bisa diambil. Klik ikon Rawlate di toolbar, pilih Izinkan gambar, lalu Coba lagi.',
          blockedHosts: failedHosts,
        });
      }
      return;
    }
    if (!prefetch) setState(run, { phase: 'uploading', message: `Mengirim ${files.length} gambar…` });
    // A next chapter is read from its HTML, so its scan has no sizes: take them from the images
    const sized = prefetch
      ? await imageSizes(files)
      : scan.images.filter((im) => files.some((f) => f.i === im.i));
    const stitch = s.autoStitch && looksLikeSlicedWebtoon(sized);
    const form = jobForm(s, files, { title: scan.title, sourceUrl, stitch, host, prefetch, nextUrl: scan.nextUrl });
    // Prefetch upload outlives the page
    const upload = api.createJob(s, form, prefetch ? undefined : run.abort.signal);
    uploading.set(
      sourceUrl,
      upload.catch(() => null),
    );
    let job: Job;
    try {
      job = await keepAlive(upload);
    } finally {
      uploading.delete(sourceUrl);
    }
    created = true;
    if (prefetch || run.cancelled) return;
    await monitor(
      run,
      s,
      job,
      files.map((f) => f.i),
      scan.nextUrl,
      { count: scan.images.length - files.length, hosts: failedHosts },
    );
  } catch (e) {
    if (prefetch || run.cancelled) return;
    const msg = e instanceof ApiError && e.status === 401 ? 'API key ditolak server. Cek Pengaturan.' : (e as Error).message;
    setState(run, { phase: 'error', message: msg });
  } finally {
    // Allow another try
    if (prefetch && !created) prefetched.delete(sourceUrl);
  }
}

// ---------- wiring ----------

chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== PORT_NAME) return;
  const tabId = port.sender?.tab?.id;
  if (port.sender?.id !== chrome.runtime.id || tabId === undefined) {
    port.disconnect();
    return;
  }
  const run: Run = { token: ++tokens, port, tabId, waiting: new Map(), cancelled: false, abort: new AbortController() };
  const old = runs.get(tabId);
  if (old) stopRun(old, 'diganti');
  runs.set(tabId, run);
  port.onDisconnect.addListener(() => {
    stopRun(run, 'tab ditutup');
    if (runs.get(tabId) === run) runs.delete(tabId);
  });
  port.onMessage.addListener((raw: unknown) => {
    // Untrusted message
    const msg = parsePageMessage(raw);
    if (!msg) return;
    if (msg.type === 'cancel') {
      stopRun(run, 'dibatalkan');
      return;
    }
    if (msg.type === 'page-bytes') {
      const key = waitKey(msg.i, !!msg.prefetch);
      const resolve = run.waiting.get(key);
      run.waiting.delete(key);
      resolve?.(msg);
      return;
    }
    if (msg.type === 'scanned') {
      // Page URL must match the tab
      const tabUrl = port.sender?.tab?.url;
      if (!msg.prefetch && tabUrl && originPattern(tabUrl) !== originPattern(msg.pageUrl)) return;
      void translate(run, msg);
    }
  });
});

// One registration at a time
let registering: Promise<void> = Promise.resolve();

function registerAuto(origins: string[]): Promise<void> {
  const next = registering.then(() => doRegisterAuto(origins));
  registering = next.catch(() => undefined);
  return next;
}

async function doRegisterAuto(origins: string[]): Promise<void> {
  const existing = await chrome.scripting.getRegisteredContentScripts();
  const ids = existing.filter((c) => c.id.startsWith('auto:')).map((c) => c.id);
  if (ids.length) await chrome.scripting.unregisterContentScripts({ ids });
  const granted: string[] = [];
  for (const o of origins) {
    if (await chrome.permissions.contains({ origins: [o] })) granted.push(o);
  }
  if (granted.length) {
    await chrome.scripting.registerContentScripts(
      granted.map((o) => ({
        id: `auto:${o}`,
        matches: [o],
        js: ['content.js'],
        runAt: 'document_idle' as chrome.extensionTypes.RunAt,
        persistAcrossSessions: true,
      })),
    );
  }
}

/** Sender is one of our own pages (popup, options), even when the options page is open in a tab. */
function fromExtensionPage(sender: chrome.runtime.MessageSender): boolean {
  const base = chrome.runtime.getURL('');
  return typeof sender.url === 'string' && sender.url.startsWith(base);
}

async function handleRequest(req: RuntimeRequest, sender: chrome.runtime.MessageSender): Promise<unknown> {
  const s = await loadSettings();
  switch (req.type) {
    case 'auto-check': {
      const origin = isHttpUrl(req.url) ? originPattern(req.url) : null;
      const tabUrl = sender.tab?.url;
      if (!origin || !tabUrl || originPattern(tabUrl) !== origin) return { auto: false, prefetchNext: false };
      return { auto: isConfigured(s) && s.autoOrigins.includes(origin), prefetchNext: s.prefetchNext && isConfigured(s) };
    }
    case 'set-auto': {
      // Popup/options only
      if (!fromExtensionPage(sender)) return { ok: false };
      const origin = originPattern(req.origin.replace(/\/\*$/, '/'));
      if (!origin) return { ok: false };
      const set = new Set(s.autoOrigins);
      if (req.on) set.add(origin);
      else set.delete(origin);
      const next = await saveSettings({ autoOrigins: [...set] });
      await registerAuto(next.autoOrigins);
      return { ok: true };
    }
    case 'test-server': {
      if (!fromExtensionPage(sender)) return { ok: false, message: 'Uji server hanya bisa dari halaman pengaturan ekstensi.' };
      try {
        const health = await wakeServer(s, () => undefined, 60000);
        if (!health.auth_configured) return { ok: false, message: 'API_KEY di server belum diatur.' };
        if (!health.llm) return { ok: false, message: 'API key ditolak server.' };
        const notes = [`Terhubung · ${health.llm.provider} ${health.llm.model}`];
        if (health.quota?.daily_limit) notes.push(`kuota hari ini ${health.quota.used_today}/${health.quota.daily_limit}`);
        if (health.storage?.low) notes.push(`ruang server hampir penuh (sisa ${health.storage.free_mb} MB)`);
        return { ok: true, message: notes.join(' · ') };
      } catch (e) {
        return { ok: false, message: (e as Error).message };
      }
    }
    default:
      return null;
  }
}

chrome.runtime.onMessage.addListener((raw: unknown, sender, sendResponse) => {
  if (sender.id !== chrome.runtime.id || !raw || typeof raw !== 'object') return false;
  const req = raw as RuntimeRequest;
  if (!['auto-check', 'set-auto', 'test-server'].includes(req.type)) return false;
  handleRequest(req, sender).then(sendResponse, (e: unknown) =>
    sendResponse({ ok: false, message: `Galat di background: ${e instanceof Error ? e.message : String(e)}` }),
  );
  return true;
});

// No run survives a worker restart
void chrome.declarativeNetRequest
  .getSessionRules()
  .then(async (rules) => {
    if (rules.length) await chrome.declarativeNetRequest.updateSessionRules({ removeRuleIds: rules.map((r) => r.id) });
  })
  .catch(() => undefined);

chrome.runtime.onInstalled.addListener(() => {
  void loadSettings().then((s) => registerAuto(s.autoOrigins));
  if (!chrome.runtime.getManifest().options_ui) return;
  void loadSettings().then((s) => {
    if (!isConfigured(s)) void chrome.runtime.openOptionsPage();
  });
});

// Drop auto sites whose permission was revoked
chrome.permissions.onRemoved.addListener(() => {
  void loadSettings().then((s) => registerAuto(s.autoOrigins));
});
