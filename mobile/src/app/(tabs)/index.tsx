import { useCallback, useEffect, useRef, useState, type ComponentProps, type ReactNode } from 'react';
import { ActivityIndicator, Animated, BackHandler, KeyboardAvoidingView, Platform, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { Directory, File, FileMode, Paths } from 'expo-file-system';
import { router, useFocusEffect, useLocalSearchParams, useNavigation } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Ionicons from '@expo/vector-icons/Ionicons';

import { BrowserHome } from '@/components/BrowserHome';
import { UpdateNotice } from '@/components/UpdateNotice';
import { notifyWhenDone, seenInApp } from '@/lib/notify';
import { tabBarStyle } from '@/components/tabBar';
import { Body, Button, ErrorText, Toggle, useColors } from '@/components/ui';
import {
  WebViewCompat,
  type ShouldStartLoadRequest,
  type WebView,
  type WebViewMessageEvent,
  type WebViewNavigation,
  type WebViewOpenWindowEvent,
  type WebViewScrollEvent,
} from '@/components/WebViewCompat';
import { buildAdblockScript, decideNavigation, decidePopup, GRACE_MS, isWebNavigation, type NavIntent } from '@/lib/adblock';
import { addPages, api, ApiError, authHeaders, createJob, pageImageUrl, resultType, wakeServer } from '@/lib/api';
import { sniffImageMime, SNIFF_BYTES } from '@/lib/imageType';
import {
  cachedChapterByJob,
  cachedChapterByUrl,
  cachedPageUri,
  forgetChapter,
  jobFromCache,
  keepPage,
  loadChapterCache,
  markChapterUsed,
  rememberChapter,
  trimChapterCache,
} from '@/lib/chapterCache';
import { nextButton, shouldSendAhead, type AheadStatus } from '@/lib/ahead';
import { isComplete } from '@/lib/chapterCacheIndex';
import { aheadServerOff, startAhead, useAhead } from '@/lib/useAhead';
import { clockTime } from '@/lib/format';
import { useFolders } from '@/lib/folders';
import { seriesForChapter } from '@/lib/library';
import { hostOf, useBrowserData } from '@/lib/browserData';
import {
  extFromMime,
  groupOverlay,
  looksLikeSlicedWebtoon,
  normalizeSourceUrl,
  parseOverlay,
  parsePageMessage,
  runCancelScan,
  runFetch,
  runMeta,
  runMore,
  runOverlay,
  runReplace,
  runRestore,
  runScan,
  type ScannedImage,
} from '@/lib/browserScript';
import { isConfigured, useSettings } from '@/lib/settings';
import { usePageTranslate, type PageTextStatus } from '@/lib/usePageTranslate';
import type { Job, UploadFile } from '@/lib/types';

type Scan = { images: ScannedImage[]; pageUrl: string; title: string; userAgent: string; nextUrl?: string };

type Phase =
  | { kind: 'idle' }
  | { kind: 'scanning' }
  | { kind: 'waking' }
  | { kind: 'found'; scan: Scan }
  | { kind: 'downloading'; done: number; total: number }
  | { kind: 'fetching' }
  | { kind: 'uploading'; progress: number }
  | { kind: 'translating'; job: Job; replaced: number; overlaid: number }
  | { kind: 'done'; job: Job; showing: boolean; scanned: number; local?: boolean };

const ACTIVE = new Set(['queued', 'processing']);
/** A job reopened in a paged viewer: ask the server which pages these few images are */
const ATTACH_MAX = 8;

const isStitched = (job: Job) => !!job.pages?.some((p) => p.name.startsWith('strip-'));

/** Same page of the site, whatever the query or hash says. */
function samePath(a: string, b: string): boolean {
  try {
    const x = new URL(a);
    const y = new URL(b);
    return x.origin === y.origin && x.pathname === y.pathname;
  } catch {
    return false;
  }
}

/** Same site (host), whatever the page. */
function sameHost(a: string, b: string): boolean {
  try {
    return new URL(a).host === new URL(b).host;
  } catch {
    return false;
  }
}

const SEARCH_URL = 'https://www.google.com/search?q=';

function normalizeUrl(input: string): string {
  const t = input.trim();
  if (/^https?:\/\//i.test(t)) return t;
  if (/^[\w-]+(\.[\w-]+)+(:\d+)?(\/|$)/.test(t)) return `https://${t}`;
  return `${SEARCH_URL}${encodeURIComponent(t)}`;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Built once per app run. */
const ADBLOCK_SCRIPT = buildAdblockScript();

/** A tap in the page brings the bars back (only shows them, never acts). */
const TAP_MESSAGE = '{"type":"tap"}';
const TAP_SCRIPT = `(function(){if(window.__rawlateTap)return;window.__rawlateTap=1;var t=0;document.addEventListener('click',function(){var n=Date.now();if(n-t<400)return;t=n;if(window.ReactNativeWebView)window.ReactNativeWebView.postMessage('${TAP_MESSAGE}');},true);})();true;`;
/** Scroll this far one way before the bar hides or comes back. */
const BAR_TRAVEL = 60;
/** Scroll events right after the bar moved are not counted, so it cannot flicker. */
const BAR_SETTLE_MS = 350;
/** Near the top of the page the bars always show. */
const BAR_TOP = 48;

/** Image type from the downloaded file's first bytes, or null when it is no image. */
function readImageMime(file: File): string | null {
  try {
    const handle = file.open(FileMode.ReadOnly);
    try {
      return sniffImageMime(handle.readBytesSync(SNIFF_BYTES));
    } finally {
      handle.close();
    }
  } catch {
    // Cannot read it here: keep the earlier behaviour
    return file.type || 'image/jpeg';
  }
}

export default function BrowserScreen() {
  return <NativeBrowser />;
}

function NativeBrowser() {
  const c = useColors();
  const insets = useSafeAreaInsets();
  const params = useLocalSearchParams<{ url?: string; t?: string }>();
  const { settings } = useSettings();
  const data = useBrowserData();
  const [folders] = useFolders();
  const ahead = useAhead();
  /** User-Agent of the WebView, from the last scan */
  const userAgent = useRef<string | undefined>(undefined);
  const webRef = useRef<WebView>(null);
  const [url, setUrl] = useState<string | null>(params.url ? normalizeUrl(params.url) : null);
  const [address, setAddress] = useState(url ?? '');
  const [editing, setEditing] = useState(false);
  const [nav, setNav] = useState<WebViewNavigation | null>(null);
  const [phase, setPhase] = useState<Phase>({ kind: 'idle' });
  const [stitch, setStitch] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [nextUrl, setNextUrl] = useState<string | null>(null);
  const pendingFetch = useRef(new Map<number, (r: { dataUrl?: string; error?: string }) => void>());
  /** Run token. */
  const run = useRef(0);
  const fetchSeq = useRef(0);
  const scanSeq = useRef(0);
  const phaseRef = useRef(phase);
  phaseRef.current = phase;
  const navRef = useRef(nav);
  navRef.current = nav;
  /** Slot in the page -> job page number (unstitched jobs) */
  const slots = useRef(new Map<number, number>());
  /** Image source -> job page number: a page shown again needs no upload */
  const pageOfSrc = useRef(new Map<string, number>());
  /** Slots showing the translation / its text boxes */
  const shownSlots = useRef(new Set<number>());
  const boxedSlots = useRef(new Set<number>());
  /** Job that takes the pages a paged viewer shows next */
  const follow = useRef<{ jobId: string; pageUrl: string; userAgent: string; run: number } | null>(null);
  const monitoring = useRef(false);
  const moreQueue = useRef<Promise<void>>(Promise.resolve());
  const configured = isConfigured(settings);
  const adBlock = settings.adBlock;
  /** Recent taps and typed addresses */
  const intents = useRef<NavIntent[]>([]);
  /** Redirects allowed until */
  const graceUntil = useRef(0);
  const graceSetAt = useRef(0);
  const [blocked, setBlocked] = useState<{ url: string; host: string } | null>(null);
  const blockedTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const navigation = useNavigation();
  /** Address bar and bottom bar shown (they hide while scrolling down) */
  const [chrome, setChrome] = useState(true);
  const chromeRef = useRef(true);
  const scrollY = useRef(0);
  const travel = useRef(0);
  /** 0: bottom bar shown, 1: slid away. It moves over the page and never resizes it. */
  const dockAnim = useRef(new Animated.Value(0)).current;
  const lastToggle = useRef(0);
  const [dockH, setDockH] = useState(56);

  const inject = (js: string) => webRef.current?.injectJavaScript(js);
  /** Page text (titles, menus, buttons) in Indonesian, through Google Translate */
  const pageText = usePageTranslate(inject);

  /** The user asked for this page. */
  const allowNext = (target?: string) => {
    const now = Date.now();
    if (target) intents.current = [...intents.current.filter((i) => now - i.at < 10000), { url: target, at: now }];
    graceUntil.current = now + GRACE_MS;
    graceSetAt.current = now;
  };

  const showBlocked = (target: string) => {
    let host = target;
    try {
      host = new URL(target).host;
    } catch {
      // keep raw
    }
    setBlocked({ url: target, host });
    if (blockedTimer.current) clearTimeout(blockedTimer.current);
    blockedTimer.current = setTimeout(() => setBlocked(null), 4000);
  };

  useEffect(
    () => () => {
      if (blockedTimer.current) clearTimeout(blockedTimer.current);
    },
    [],
  );

  const onShouldStart = (req: ShouldStartLoadRequest): boolean => {
    // Only web pages load here. A page must not hand the reader to another app
    // (rawlate://, tel:, market://) on its own: the WebView would open those itself.
    if (!isWebNavigation(req.url)) return false;
    if (!adBlock) return true;
    // iOS sends the swipe-back gesture and reloads through here too (Android reports
    // "other"); they go to pages the user already opened, so the ad blocker lets them pass.
    if (req.navigationType === 'backforward' || req.navigationType === 'reload') return true;
    const now = Date.now();
    const decision = decideNavigation({
      url: req.url,
      currentUrl: navRef.current?.url ?? null,
      isTopFrame: req.isTopFrame,
      intents: intents.current,
      graceUntil: graceUntil.current,
      now,
    });
    if (decision.allow) {
      if (decision.trusted) allowNext();
      return true;
    }
    // Only real page moves get a notice
    if (decision.reason === 'redirect' && req.isTopFrame !== false) showBlocked(req.url);
    return false;
  };

  const onOpenWindow = (event: WebViewOpenWindowEvent) => {
    const target = event.nativeEvent.targetUrl;
    if (!decidePopup(target, navRef.current?.url ?? null, intents.current, Date.now())) return;
    allowNext(target);
    inject(`window.location.href = ${JSON.stringify(target)}; true;`);
  };

  /** Stop the current run and its page work. */
  const stopRun = () => {
    run.current += 1;
    inject(runCancelScan());
    // Release waiting fetches
    pendingFetch.current.forEach((resolve) => resolve({ error: 'dibatalkan' }));
    pendingFetch.current.clear();
  };

  const cancel = () => {
    stopRun();
    setPhase({ kind: 'idle' });
    setError(null);
  };

  const open = (input: string) => {
    const u = normalizeUrl(input);
    allowNext(u);
    cancel();
    // Same address as the last one opened: the source does not change, so move the page itself
    if (u === url && navRef.current && navRef.current.url !== u) {
      inject(`window.location.href = ${JSON.stringify(u)}; true;`);
    }
    setUrl(u);
    setAddress(u);
  };

  // `t` changes on every request, so the same link opens again after the user moved away from it
  useEffect(() => {
    if (params.url) open(params.url);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [params.url, params.t]);

  const goHome = () => {
    cancel();
    pageText.reset();
    setUrl(null);
    setAddress('');
    setNav(null);
  };

  // Android back button: the previous page first, then the start screen, then the system
  const onBack = useRef<() => boolean>(() => false);
  onBack.current = () => {
    if (navRef.current?.canGoBack) {
      allowNext();
      webRef.current?.goBack();
      return true;
    }
    if (url !== null) {
      goHome();
      return true;
    }
    return false;
  };
  useFocusEffect(
    useCallback(() => {
      if (Platform.OS !== 'android') return;
      const sub = BackHandler.addEventListener('hardwareBackPress', () => onBack.current());
      return () => sub.remove();
    }, []),
  );

  // ---------- fetch images ----------

  const fetchInPage = (i: number) =>
    new Promise<{ dataUrl?: string; error?: string }>((resolve) => {
      // Own id per request
      const req = ++fetchSeq.current;
      pendingFetch.current.set(req, resolve);
      inject(runFetch(i, req));
      setTimeout(() => {
        if (pendingFetch.current.delete(req)) resolve({ error: 'timeout' });
      }, 30000);
    });

  /** Download page image. */
  const saveImage = async (
    img: ScannedImage,
    dir: Directory,
    scan: Pick<Scan, 'pageUrl' | 'userAgent'>,
  ): Promise<UploadFile> => {
    const base = String(img.i + 1).padStart(4, '0');
    if (/^https?:/i.test(img.src)) {
      try {
        const target = new File(dir, `${base}.${extFromMime(undefined, img.src)}`);
        const file = await File.downloadFileAsync(img.src, target, {
          headers: { Referer: scan.pageUrl, 'User-Agent': scan.userAgent, Accept: 'image/avif,image/webp,image/*,*/*;q=0.8' },
          idempotent: true,
        });
        // The name was picked before the download, so the guessed type is always an image:
        // check the bytes, or an HTML page answered with 200 would be sent as a page.
        const type = readImageMime(file);
        if (type) return { uri: file.uri, name: target.name, type };
        file.delete();
      } catch {
        // try page fetch
      }
    }
    const res = await fetchInPage(img.i);
    if (!res.dataUrl) throw new Error(`Gambar ${img.i + 1} gagal diambil (${res.error ?? 'tidak diketahui'})`);
    const [meta, b64] = res.dataUrl.split(',', 2);
    const mime = meta.match(/data:([^;]+)/)?.[1] ?? 'image/png';
    const target = new File(dir, `${base}.${extFromMime(mime, '')}`);
    target.write(b64, { encoding: 'base64' });
    return { uri: target.uri, name: target.name, type: mime };
  };

  // ---------- replace images ----------

  const injectResult = async (
    job: Job,
    pageIndex: number,
    version: string | null,
    mode: 'swap' | 'insert',
    k: number,
    total: number,
    token: number,
  ) => {
    const { ext, mime } = resultType(version);
    // Already on the phone: no download
    const local = settings.cacheTranslations ? cachedPageUri(job.id, pageIndex, version) : null;
    let b64: string;
    if (local) {
      b64 = await new File(local).base64();
    } else {
      const dir = new Directory(Paths.cache, 'browser-result');
      if (!dir.exists) dir.create({ intermediates: true, idempotent: true });
      const file = await File.downloadFileAsync(
        pageImageUrl(settings, job.id, pageIndex, version),
        new File(dir, `${job.id}-${pageIndex}.${ext}`),
        { headers: authHeaders(settings), idempotent: true },
      );
      b64 = await file.base64();
      // Keep it for next time; without a chapter entry or a version it is just deleted
      const kept =
        settings.cacheTranslations && version && cachedChapterByJob(job.id)
          ? await keepPage(job.id, pageIndex, version, file).catch(() => null)
          : null;
      if (!kept && file.exists) file.delete();
    }
    if (token !== run.current) return; // page changed
    inject(runReplace(mode, k, `data:${mime};base64,${b64}`, total));
  };

  const notePage = (img: ScannedImage, page: number) => {
    slots.current.set(img.i, page);
    if (img.src && !img.src.startsWith('canvas:')) pageOfSrc.current.set(img.src, page);
  };

  /** Send pages to the followed job and learn their page numbers. */
  const addMore = async (images: ScannedImage[], token: number): Promise<Job | null> => {
    const f = follow.current;
    if (!f) return null;
    const need: ScannedImage[] = [];
    for (const img of images) {
      const page = pageOfSrc.current.get(img.src);
      if (page !== undefined) slots.current.set(img.i, page);
      else need.push(img);
    }
    if (!need.length) return null;
    let res: (Job & { added: number[] }) | null = null;
    if (need.every((img) => /^https?:\/\//i.test(img.src))) {
      try {
        res = await api.moreImages(settings, f.jobId, { page_url: f.pageUrl, image_urls: need.map((img) => img.src) });
      } catch (e) {
        // Site refused the server: upload instead
        if (e instanceof ApiError && [401, 404, 409].includes(e.status)) throw e;
      }
      if (token !== run.current) return null;
    }
    if (!res) {
      const dir = new Directory(Paths.cache, 'browser', String(Date.now()));
      dir.create({ intermediates: true });
      try {
        const files: UploadFile[] = [];
        for (const img of need) {
          files.push(await saveImage(img, dir, f));
          if (token !== run.current) return null;
        }
        res = await addPages(settings, f.jobId, files);
      } finally {
        if (dir.exists) dir.delete();
      }
      if (token !== run.current) return null;
    }
    const added = res.added;
    need.forEach((img, k) => {
      if (added[k]) notePage(img, added[k]);
    });
    return res;
  };

  /** Note the chapter in the phone cache, so its pages can be kept. */
  const remember = (job: Job, pageUrl: string) => {
    if (!settings.cacheTranslations) return;
    rememberChapter({
      jobId: job.id,
      sourceUrl: normalizeSourceUrl(pageUrl),
      name: job.name,
      totalPages: job.total_pages,
      stitched: isStitched(job),
    });
  };

  /** Map the scanned images to the job's pages, then watch it. */
  const begin = async (job: Job, scan: Scan, token: number) => {
    remember(job, scan.pageUrl);
    const pages = job.pages ?? [];
    slots.current.clear();
    pageOfSrc.current.clear();
    shownSlots.current.clear();
    boxedSlots.current.clear();
    const stitched = isStitched(job);
    follow.current = stitched ? null : { jobId: job.id, pageUrl: scan.pageUrl, userAgent: scan.userAgent, run: token };
    if (!stitched && pages.length === scan.images.length) {
      scan.images.forEach((img, k) => notePage(img, pages[k].index));
    } else if (!stitched && scan.images.length < pages.length && scan.images.length <= ATTACH_MAX) {
      // A chapter read page by page before: the server knows these images
      try {
        job = (await addMore(scan.images, token)) ?? job;
      } catch {
        // shown the old way below
      }
      if (token !== run.current) return;
    }
    void notifyWhenDone(job, settings.serverUrl);
    if (!slots.current.size) follow.current = null; // results replace the chapter: nothing to follow
    await monitor(job, scan.images.length, token);
  };

  const monitor = async (initial: Job, scannedCount: number, token: number) => {
    monitoring.current = true;
    try {
      await watchJob(initial, scannedCount, token);
    } finally {
      if (token === run.current) monitoring.current = false;
    }
  };

  /** Watch job, swap images. */
  const watchJob = async (initial: Job, scannedCount: number, token: number) => {
    let job = initial;
    const shown = shownSlots.current;
    const boxed = boxedSlots.current;
    for (;;) {
      if (token !== run.current) return;
      const pages = job.pages ?? [];
      const byIndex = new Map(pages.map((p) => [p.index, p]));
      // Each slot has its page: swap in place. Otherwise the results replace the chapter.
      const paged = slots.current.size > 0;
      const placed = [...slots.current];
      // Pages sent after this job state was read
      const waiting = placed.some(([slot, index]) => {
        const p = byIndex.get(index);
        return !shown.has(slot) && (!p || ACTIVE.has(p.status));
      });
      const finished = !ACTIVE.has(job.status) && !pages.some((p) => p.rerender_pending) && !waiting;
      // Text boxes first, while pages render
      if (paged) {
        for (const [slot, index] of placed) {
          const p = byIndex.get(index);
          if (finished || !p || !p.overlay || p.status === 'done' || boxed.has(slot) || shown.has(slot)) continue;
          try {
            const boxes = parseOverlay(await api.pageOverlay(settings, job.id, p.index));
            if (token !== run.current) return;
            if (boxes && !boxes.spans) inject(runOverlay(groupOverlay(boxes, slot), String(p.index)));
            boxed.add(slot);
          } catch {
            if (token !== run.current) return; // retried on the next poll
          }
        }
      } else {
        for (let k = 0; k < pages.length && !finished; k++) {
          const p = pages[k];
          if (!p.overlay || p.status === 'done' || boxed.has(k)) continue;
          try {
            const boxes = parseOverlay(await api.pageOverlay(settings, job.id, p.index));
            if (token !== run.current) return;
            // Strips carry their source images
            if (boxes && boxes.spans) inject(runOverlay(groupOverlay(boxes, k), String(p.index)));
            boxed.add(k);
          } catch {
            if (token !== run.current) return; // retried on the next poll
          }
        }
      }
      try {
        if (paged) {
          for (const [slot, index] of placed) {
            const p = byIndex.get(index);
            if (!p || p.status !== 'done' || shown.has(slot)) continue;
            await injectResult(job, p.index, p.version, 'swap', slot, 0, token);
            if (token !== run.current) return;
            shown.add(slot);
          }
        } else if (finished) {
          for (let k = 0; k < pages.length; k++) {
            if (pages[k].status !== 'done') continue;
            await injectResult(job, pages[k].index, pages[k].version, 'insert', k, pages.length, token);
            if (token !== run.current) return;
            shown.add(k);
          }
        }
      } catch (e) {
        if (token !== run.current) return;
        setError(`Gagal menampilkan hasil: ${(e as Error).message}`);
      }
      if (token !== run.current) return;
      if (finished) {
        seenInApp([job]);
        // Final page count, for chapters that grew while being read
        remember(job, job.source_url ?? follow.current?.pageUrl ?? '');
        if (settings.cacheTranslations) trimChapterCache(settings.cacheLimitMb, job.id);
        setPhase({ kind: 'done', job, showing: shown.size > 0, scanned: scannedCount });
        return;
      }
      setPhase({ kind: 'translating', job, replaced: shown.size, overlaid: boxed.size });
      // Poll faster until every page has its text
      await sleep(pages.some((p) => !p.overlay && p.status !== 'done') ? 1500 : 2500);
      if (token !== run.current) return;
      try {
        job = await api.job(settings, job.id);
      } catch (e) {
        if (token !== run.current) return;
        setError((e as Error).message);
        // Job deleted or key refused: asking again changes nothing
        if (e instanceof ApiError && (e.status === 401 || e.status === 404)) {
          stopRun();
          setPhase({ kind: 'idle' });
          return;
        }
        await sleep(4000);
      }
    }
  };

  /** A paged viewer showed pages that were not scanned: add them to the job. */
  const onMorePages = (images: ScannedImage[], pageUrl: string) => {
    const f = follow.current;
    const token = run.current;
    if (!f || f.run !== token || !samePath(pageUrl, f.pageUrl) || !images.length) return;
    moreQueue.current = moreQueue.current.then(async () => {
      if (token !== run.current) return;
      try {
        const job = await addMore(images, token);
        if (token !== run.current || monitoring.current) return;
        void monitor(job ?? (await api.job(settings, f.jobId)), slots.current.size, token);
      } catch (e) {
        if (token === run.current) setError(`Halaman baru gagal dikirim: ${(e as Error).message}`);
      }
    });
  };

  /** A chapter read before: show the copy on the phone at once, without waking the server. */
  const showFromPhone = async (scan: Scan, token: number): Promise<boolean> => {
    if (!settings.cacheTranslations) return false;
    await loadChapterCache();
    const cached = cachedChapterByUrl(normalizeSourceUrl(scan.pageUrl));
    // Each image needs its page, unless the results replace the whole chapter
    if (!cached || !isComplete(cached) || (!cached.stitched && cached.pages.length !== scan.images.length)) return false;
    const job = jobFromCache(cached);
    slots.current.clear();
    pageOfSrc.current.clear();
    shownSlots.current.clear();
    boxedSlots.current.clear();
    follow.current = null;
    try {
      for (const [k, page] of cached.pages.entries()) {
        if (cached.stitched) await injectResult(job, page.index, page.version, 'insert', k, cached.pages.length, token);
        else await injectResult(job, page.index, page.version, 'swap', scan.images[k].i, 0, token);
        if (token !== run.current) return true;
        shownSlots.current.add(cached.stitched ? k : scan.images[k].i);
      }
    } catch {
      inject(runRestore()); // a file went missing: start over with the server
      shownSlots.current.clear();
      return false;
    }
    markChapterUsed(job.id);
    setPhase({ kind: 'done', job, showing: true, scanned: scan.images.length, local: true });
    void checkWithServer(job, scan, token);
    return true;
  };

  /** After showing the phone copy: redraw pages the server rendered again since. */
  const checkWithServer = async (local: Job, scan: Scan, token: number) => {
    try {
      const fresh = await api.job(settings, local.id);
      if (token !== run.current) return;
      const saved = new Map((local.pages ?? []).map((p) => [p.index, p.version]));
      const changed =
        fresh.total_pages !== local.total_pages ||
        (fresh.pages ?? []).some((p) => p.status === 'done' && p.version !== saved.get(p.index));
      if (changed) await begin(fresh, scan, token);
    } catch (e) {
      // Deleted on the server: what is on screen stays, the copy goes
      if (e instanceof ApiError && e.status === 404) forgetChapter(local.id);
    }
  };

  /** Reuse or upload. */
  const translate = async (scan: Scan, useStitch: boolean) => {
    // New run: a second tap replaces the first
    const token = ++run.current;
    setError(null);
    if (await showFromPhone(scan, token).catch(() => false)) return;
    if (token !== run.current) return;
    setPhase({ kind: 'downloading', done: 0, total: scan.images.length });
    try {
      await wakeServer(settings, () => {
        if (token === run.current) setPhase({ kind: 'waking' });
      });
      if (token !== run.current) return;
      const sourceUrl = normalizeSourceUrl(scan.pageUrl);
      const existing = (await api.jobsBySourceUrl(settings, sourceUrl)).find((j) => j.status !== 'failed');
      if (existing) {
        // Opened now: a chapter made ahead gets normal priority; an older server lacks the call
        const job = await api.openJob(settings, existing.id, scan.nextUrl).catch(() => api.job(settings, existing.id));
        await begin(job, scan, token);
        return;
      }
      const options = {
        source_lang: settings.sourceLang,
        honorifics: settings.honorifics,
        translate_sfx: settings.translateSfx,
        font: settings.font || undefined,
        model: settings.model || undefined,
        name: scan.title.slice(0, 120) || undefined,
        // Series for the glossary: its Pustaka folder, or the one in the page title
        title: seriesForChapter(scan.title, folders)?.slice(0, 120) || undefined,
        stitch: useStitch,
        // Lets the reader and the app find the next chapter later
        next_url: scan.nextUrl,
      };
      // Server downloads first: no upload on slow data
      if (scan.images.every((img) => /^https?:\/\//i.test(img.src))) {
        setPhase({ kind: 'fetching' });
        try {
          const job = await api.fromImages(settings, {
            page_url: scan.pageUrl,
            image_urls: scan.images.map((img) => img.src),
            ...options,
          });
          if (token !== run.current) return;
          await begin(job, scan, token);
          return;
        } catch (e) {
          if (token !== run.current) return;
          // Site refused the server: upload instead
          if (e instanceof ApiError && e.status === 401) throw e;
        }
      }
      const dir = new Directory(Paths.cache, 'browser', String(Date.now()));
      dir.create({ intermediates: true });
      try {
        const files: UploadFile[] = [];
        for (const img of scan.images) {
          if (token !== run.current) return;
          setPhase({ kind: 'downloading', done: files.length, total: scan.images.length });
          files.push(await saveImage(img, dir, scan));
        }
        if (token !== run.current) return;
        setPhase({ kind: 'uploading', progress: 0 });
        const job = await createJob(
          settings,
          { files, ...options, source: 'browser', source_url: sourceUrl },
          (p) => {
            if (token === run.current) setPhase({ kind: 'uploading', progress: p });
          },
        );
        await begin(job, scan, token);
      } finally {
        if (dir.exists) dir.delete();
      }
    } catch (e) {
      if (token !== run.current) return;
      setError((e as Error).message);
      setPhase({ kind: 'idle' });
    }
  };

  const startScan = () => {
    setError(null);
    setPhase({ kind: 'scanning' });
    inject(runScan(++scanSeq.current));
  };

  const onMessage = (event: WebViewMessageEvent) => {
    if (event.nativeEvent.data === TAP_MESSAGE) {
      showChrome(true);
      return;
    }
    // Untrusted message
    const msg = parsePageMessage(event.nativeEvent.data);
    if (!msg) return;
    if (msg.type === 'fetched') {
      const resolve = pendingFetch.current.get(msg.req);
      pendingFetch.current.delete(msg.req);
      resolve?.(msg);
      return;
    }
    if (msg.type === 'fresh') {
      const f = follow.current;
      const p = phaseRef.current;
      // Only while translations are on screen
      if (f && f.run === run.current && (p.kind === 'translating' || (p.kind === 'done' && p.showing))) {
        inject(runMore(++scanSeq.current));
      }
      return;
    }
    if (msg.type === 'more') {
      if (msg.id === scanSeq.current) onMorePages(msg.images, msg.pageUrl);
      return;
    }
    if (msg.type === 'texts') {
      void pageText.onTexts(msg);
      return;
    }
    if (msg.type === 'intent') {
      const now = Date.now();
      intents.current = [...intents.current.filter((i) => now - i.at < 10000), { url: msg.url, at: now }];
      return;
    }
    if (msg.type === 'meta') {
      // Current page only
      if (msg.url === navRef.current?.url) data.setMeta(msg.url, msg.title, msg.image);
      return;
    }
    if (msg.type === 'error') {
      if (msg.id !== scanSeq.current || phaseRef.current.kind !== 'scanning') return; // stale
      setError(msg.message);
      setPhase({ kind: 'idle' });
      return;
    }
    if (msg.type !== 'scan') return;
    const current = phaseRef.current;
    if (current.kind !== 'scanning' || msg.id !== scanSeq.current) return; // stale scan
    // The chapter URL is the key of the saved translations: a page may not name another site's chapter
    const here = navRef.current?.url;
    if (!here || !sameHost(msg.pageUrl, here)) {
      setError('Halaman ini tidak bisa dipindai.');
      setPhase({ kind: 'idle' });
      return;
    }
    // Next chapter on the same site only (the scanner's own rule)
    const next = msg.nextUrl && sameHost(msg.nextUrl, msg.pageUrl) ? msg.nextUrl : undefined;
    const scan: Scan = {
      images: msg.images,
      pageUrl: msg.pageUrl,
      title: msg.title,
      userAgent: msg.userAgent,
      nextUrl: next,
    };
    setNextUrl(next ?? null);
    userAgent.current = msg.userAgent;
    if (msg.images.length < 1) {
      setError('Gambar chapter tidak ditemukan.');
      setPhase({ kind: 'idle' });
      return;
    }
    const webtoon = looksLikeSlicedWebtoon(msg.images);
    setStitch(webtoon);
    setPhase({ kind: 'found', scan });
  };

  const onNavigation = (n: WebViewNavigation) => {
    const prev = navRef.current;
    // A new page, or the same one loading again (reload): its translations are gone
    if (n.loading && prev && (n.url !== prev.url || !prev.loading)) {
      stopRun(); // cancel old run
      setPhase({ kind: 'idle' });
      setNextUrl(null);
    }
    setNav(n);
    // Load done: redirect window over
    if (!n.loading && Date.now() - graceSetAt.current > 1500) graceUntil.current = 0;
    if (!n.loading) {
      setAddress(n.url);
      data.addHistory(n.url, n.title);
      inject(runMeta());
      pageText.onPageLoaded(n.url);
    }
  };

  const bookmarked = !!nav && data.isBookmarked(nav.url);
  // Current URL
  const secure = (nav?.url ?? url ?? '').startsWith('https://');
  const reading = url !== null;
  /** Something on screen needs an answer: keep the bars up */
  const pinned = editing || !!error || !!blocked || !!pageText.note || phase.kind === 'found';
  const pinnedRef = useRef(pinned);
  pinnedRef.current = pinned;

  const showChrome = (show: boolean) => {
    if (chromeRef.current === show) return;
    chromeRef.current = show;
    lastToggle.current = Date.now();
    travel.current = 0;
    Animated.timing(dockAnim, { toValue: show ? 0 : 1, duration: 180, useNativeDriver: true }).start();
    setChrome(show);
  };

  const onScroll = (event: WebViewScrollEvent) => {
    const y = event.nativeEvent.contentOffset.y;
    const dy = y - scrollY.current;
    scrollY.current = y;
    if (y < BAR_TOP) {
      travel.current = 0;
      showChrome(true);
      return;
    }
    if (dy === 0) return;
    if (Date.now() - lastToggle.current < BAR_SETTLE_MS) return;
    // Direction changed: count again
    if (dy > 0 !== travel.current > 0) travel.current = 0;
    travel.current += dy;
    if (travel.current > BAR_TRAVEL && !pinnedRef.current) showChrome(false);
    else if (travel.current < -BAR_TRAVEL) showChrome(true);
  };

  // Next chapter ahead: once this one has all its text, so it never waits behind it
  const aheadUrl = nextUrl ? normalizeSourceUrl(nextUrl) : null;
  const aheadEntry = ahead.entry(aheadUrl);
  /** This page is a chapter made ahead */
  const hereEntry = ahead.entry(nav?.url ? normalizeSourceUrl(nav.url) : null);
  useEffect(() => {
    const job = phase.kind === 'translating' || phase.kind === 'done' ? phase.job : null;
    const send = shouldSendAhead({
      enabled: settings.prefetchNext && configured,
      serverAllows: !aheadServerOff(settings.serverUrl),
      nextUrl: aheadUrl,
      current: job,
      entry: aheadEntry,
      now: Date.now(),
    });
    if (!send || !job || !aheadUrl) return;
    void startAhead(settings, {
      url: aheadUrl,
      title: job.title ?? seriesForChapter(navRef.current?.title, folders) ?? undefined,
      userAgent: userAgent.current,
      referer: navRef.current?.url,
    });
  }, [phase, aheadUrl, aheadEntry, settings, configured, folders]);

  // Bars come back for anything that needs the reader
  useEffect(() => {
    if (pinned) showChrome(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pinned]);
  useEffect(() => {
    if (phase.kind === 'done') showChrome(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phase.kind]);
  // New page: start with the bars up
  useEffect(() => {
    scrollY.current = 0;
    travel.current = 0;
    showChrome(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [url]);

  // The app's tabs make way while a page is open; Beranda brings them back
  useEffect(() => {
    (navigation as unknown as { setOptions: (options: object) => void }).setOptions({
      tabBarStyle: reading ? { display: 'none' } : tabBarStyle(c, insets.bottom),
    });
  }, [navigation, reading, c, insets.bottom]);

  const progress = barProgress(phase);

  return (
    // Only for the app's own fields: a search box inside the web page gets room from WKWebView
    // itself, and padding as well would shrink the page twice and make it jump.
    <KeyboardAvoidingView
      style={{ flex: 1, backgroundColor: c.bg }}
      behavior={Platform.OS === 'ios' && (editing || !url) ? 'padding' : undefined}
    >
      {url === null ? (
        <BrowserHome
          history={data.history}
          bookmarks={data.bookmarks}
          onOpen={open}
          onClearHistory={data.clearHistory}
          topInset={insets.top}
          notice={<UpdateNotice />}
        />
      ) : (
        <>
          {/* The address bar stays put: hiding it would resize the page while it scrolls */}
          <View style={[styles.bar, { paddingTop: insets.top + 6, backgroundColor: c.bg }]}>
            <View style={[styles.address, { backgroundColor: c.card, borderColor: editing ? c.text : c.card }]}>
              <Ionicons
                name={editing ? 'search' : secure ? 'lock-closed' : 'globe-outline'}
                size={13}
                color={c.muted}
              />
              <TextInput
                value={editing ? address : nav?.title && !nav.loading ? hostOf(nav.url) : hostOf(address)}
                onChangeText={setAddress}
                onFocus={() => {
                  setEditing(true);
                  setAddress(nav?.url ?? address);
                }}
                onBlur={() => setEditing(false)}
                onSubmitEditing={() => (address.trim() ? open(address) : setAddress(nav?.url ?? url ?? ''))}
                selectTextOnFocus
                autoCapitalize="none"
                autoCorrect={false}
                keyboardType="url"
                returnKeyType="go"
                placeholder="Cari atau masukkan URL"
                placeholderTextColor={c.muted}
                style={[styles.addressInput, { color: c.text, textAlign: editing ? 'left' : 'center' }]}
              />
              {nav && !editing ? (
                <PageTextButton status={pageText.status} onPress={() => pageText.toggle(navRef.current?.url ?? nav.url)} />
              ) : null}
              <Pressable
                onPress={() => {
                  if (nav?.loading) {
                    webRef.current?.stopLoading();
                    return;
                  }
                  allowNext();
                  webRef.current?.reload();
                }}
                hitSlop={8}
                accessibilityLabel={nav?.loading ? 'Berhenti' : 'Muat ulang'}
              >
                <Ionicons name={nav?.loading ? 'close' : 'refresh'} size={16} color={c.text} />
              </Pressable>
            </View>
          </View>
          <View style={{ flex: 1 }}>
            <WebViewCompat
              ref={webRef}
              source={{ uri: url }}
              style={{ flex: 1 }}
              onMessage={onMessage}
              onNavigationStateChange={onNavigation}
              onScroll={onScroll}
              setSupportMultipleWindows={adBlock}
              injectedJavaScriptBeforeContentLoaded={adBlock ? ADBLOCK_SCRIPT : undefined}
              injectedJavaScript={TAP_SCRIPT}
              // Every scheme reaches onShouldStart; outside the list the WebView opens the URL in another app
              originWhitelist={['*']}
              onShouldStartLoadWithRequest={onShouldStart}
              onOpenWindow={adBlock ? onOpenWindow : undefined}
              allowsBackForwardNavigationGestures
              sharedCookiesEnabled
              thirdPartyCookiesEnabled
              javaScriptEnabled
              domStorageEnabled
              mediaPlaybackRequiresUserAction
              pullToRefreshEnabled
            />
            <Animated.View
              style={[
                styles.overlays,
                {
                  bottom: dockH + 8,
                  transform: [
                    {
                      translateY: dockAnim.interpolate({
                        inputRange: [0, 1],
                        outputRange: [0, Math.max(0, dockH - insets.bottom)],
                      }),
                    },
                  ],
                },
              ]}
              pointerEvents="box-none"
            >
              {blocked ? (
                <View style={[styles.sheet, styles.sheetRow, { backgroundColor: c.card, borderColor: c.border }]}>
                  <Ionicons name="shield-checkmark-outline" size={16} color={c.muted} />
                  <Body muted style={{ flex: 1, fontSize: 13 }}>
                    Pindah ke {blocked.host} diblokir
                  </Body>
                  <Pressable
                    onPress={() => {
                      const target = blocked.url;
                      setBlocked(null);
                      allowNext(target);
                      inject(`window.location.href = ${JSON.stringify(target)}; true;`);
                    }}
                    hitSlop={8}
                    accessibilityLabel={`Buka ${blocked.host}`}
                  >
                    <Body style={{ fontSize: 13, fontWeight: '600' }}>Buka</Body>
                  </Pressable>
                </View>
              ) : null}
              {pageText.note ? (
                <View style={[styles.sheet, styles.sheetRow, { backgroundColor: c.card, borderColor: c.border }]}>
                  <Text allowFontScaling={false} style={[styles.textGlyph, { color: c.muted }]}>
                    文A
                  </Text>
                  {pageText.note.error ? (
                    <View style={{ flex: 1 }}>
                      <ErrorText>{pageText.note.text}</ErrorText>
                    </View>
                  ) : (
                    <Body muted style={{ flex: 1, fontSize: 13 }}>
                      {pageText.note.text}
                    </Body>
                  )}
                  <Pressable onPress={pageText.dismissNote} hitSlop={8} accessibilityLabel="Tutup">
                    <Ionicons name="close" size={18} color={c.muted} />
                  </Pressable>
                </View>
              ) : null}
              <StatusSheet
                phase={phase}
                error={error}
                stitch={stitch}
                setStitch={setStitch}
                onTranslate={(scan) => void translate(scan, stitch)}
                onCancel={cancel}
                onDismissError={() => setError(null)}
              />
            </Animated.View>
            <Animated.View
              onLayout={(e) => setDockH(e.nativeEvent.layout.height)}
              pointerEvents={chrome ? 'auto' : 'none'}
              style={[
                styles.dock,
                {
                  paddingBottom: insets.bottom + 6,
                  backgroundColor: c.bg,
                  borderColor: c.border,
                  transform: [{ translateY: dockAnim.interpolate({ inputRange: [0, 1], outputRange: [0, dockH] }) }],
                },
              ]}
            >
              {progress !== null ? (
                <View style={[styles.progressTrack, { backgroundColor: c.border }]}>
                  <View
                    style={[styles.progressFill, { backgroundColor: c.text, width: `${Math.round(Math.max(0.03, progress) * 100)}%` }]}
                  />
                </View>
              ) : null}
              <ToolButton
                icon="chevron-back"
                label="Kembali"
                disabled={!nav?.canGoBack}
                onPress={() => {
                  allowNext();
                  webRef.current?.goBack();
                }}
              />
              <ToolButton
                icon="chevron-forward"
                label="Maju"
                disabled={!nav?.canGoForward}
                onPress={() => {
                  allowNext();
                  webRef.current?.goForward();
                }}
              />
              <View style={styles.dockCenter}>
                <DockAction
                  phase={phase}
                  configured={configured}
                  nextUrl={nextUrl}
                  nextStatus={aheadEntry?.status ?? null}
                  nextReason={aheadEntry?.reason}
                  readyHere={hereEntry?.status === 'ready'}
                  onScan={startScan}
                  onCancel={cancel}
                  onRestore={(job) => {
                    inject(runRestore());
                    setPhase((p) => ({ kind: 'done', job, showing: false, scanned: p.kind === 'done' ? p.scanned : job.total_pages }));
                  }}
                  onShow={(job) => {
                    const token = ++run.current;
                    const p = phaseRef.current;
                    shownSlots.current.clear();
                    boxedSlots.current.clear();
                    if (follow.current) follow.current.run = token;
                    void monitor(job, p.kind === 'done' ? p.scanned : job.total_pages, token);
                  }}
                  onNext={(u) => open(u)}
                />
              </View>
              <ToolButton
                icon={bookmarked ? 'bookmark' : 'bookmark-outline'}
                label="Bookmark"
                disabled={!nav}
                onPress={() => nav && data.toggleBookmark(nav.url, nav.title)}
              />
              <ToolButton icon="home-outline" label="Beranda" onPress={goHome} />
            </Animated.View>
          </View>
        </>
      )}
    </KeyboardAvoidingView>
  );
}

/** "Terjemahkan halaman" in the address bar: page text to Indonesian, tap again for the original. */
function PageTextButton({ status, onPress }: { status: PageTextStatus; onPress: () => void }) {
  const c = useColors();
  const on = status !== 'off';
  return (
    <Pressable
      onPress={onPress}
      hitSlop={8}
      accessibilityRole="button"
      accessibilityLabel={on ? 'Tampilkan teks asli halaman' : 'Terjemahkan halaman'}
      accessibilityState={{ selected: on, busy: status === 'working' }}
      style={[styles.textBtn, on && { backgroundColor: c.brand }]}
    >
      {status === 'working' ? (
        <ActivityIndicator size="small" color={c.brandInk} style={{ transform: [{ scale: 0.7 }] }} />
      ) : (
        <Text allowFontScaling={false} style={[styles.textGlyph, { color: on ? c.brandInk : c.text }]}>
          文A
        </Text>
      )}
    </Pressable>
  );
}

/** Share of the current run that is done, for the thin line on the bar. */
function barProgress(phase: Phase): number | null {
  if (phase.kind === 'downloading') return phase.total ? phase.done / phase.total : 0;
  if (phase.kind === 'uploading') return phase.progress;
  if (phase.kind === 'translating') return phase.job.progress;
  return null;
}

function ToolButton({
  icon,
  label,
  onPress,
  disabled,
}: {
  icon: ComponentProps<typeof Ionicons>['name'];
  label: string;
  onPress: () => void;
  disabled?: boolean;
}) {
  const c = useColors();
  return (
    <Pressable onPress={onPress} disabled={disabled} style={styles.iconBtn} hitSlop={4} accessibilityLabel={label}>
      <Ionicons name={icon} size={22} color={disabled ? c.border : c.text} />
    </Pressable>
  );
}

/** Small rounded button for the bottom bar. */
function Pill({
  title,
  icon,
  onPress,
  primary,
  label,
}: {
  title?: string;
  icon?: ComponentProps<typeof Ionicons>['name'];
  onPress: () => void;
  primary?: boolean;
  label?: string;
}) {
  const c = useColors();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label ?? title}
      onPress={onPress}
      hitSlop={4}
      style={({ pressed }) => [
        styles.pill,
        { backgroundColor: primary ? c.brand : c.card, opacity: pressed ? 0.75 : 1 },
        !title && styles.pillIcon,
      ]}
    >
      {icon ? <Ionicons name={icon} size={15} color={c.text} /> : null}
      {title ? (
        <Text numberOfLines={1} allowFontScaling={false} style={[styles.pillText, { color: c.text }]}>
          {title}
        </Text>
      ) : null}
    </Pressable>
  );
}

/** Status line with a cancel button. */
function DockStatus({ text, onCancel }: { text: string; onCancel?: () => void }) {
  const c = useColors();
  return (
    <View style={styles.dockStatus}>
      <Text numberOfLines={1} allowFontScaling={false} style={[styles.dockText, { color: c.muted }]}>
        {text}
      </Text>
      {onCancel ? (
        <Pressable onPress={onCancel} hitSlop={8} accessibilityLabel="Batal">
          <Ionicons name="close-circle" size={18} color={c.muted} />
        </Pressable>
      ) : null}
    </View>
  );
}

/** The one action that fits the moment, in the middle of the bottom bar. */
function DockAction({
  phase,
  configured,
  nextUrl,
  nextStatus,
  nextReason,
  readyHere,
  onScan,
  onCancel,
  onRestore,
  onShow,
  onNext,
}: {
  phase: Phase;
  configured: boolean;
  nextUrl: string | null;
  /** How far the next chapter made ahead got */
  nextStatus: AheadStatus | null;
  /** Why it could not be prepared */
  nextReason?: string;
  /** The page on screen was made ahead and its text is ready */
  readyHere: boolean;
  onScan: () => void;
  onCancel: () => void;
  onRestore: (job: Job) => void;
  onShow: (job: Job) => void;
  onNext: (url: string) => void;
}) {
  if (!configured) return <Pill title="Atur server" icon="settings-outline" onPress={() => router.navigate('/settings')} />;
  switch (phase.kind) {
    case 'idle':
      return readyHere ? (
        <Pill title="Terjemahan siap" icon="checkmark-circle-outline" primary label="Tampilkan terjemahan yang sudah siap" onPress={onScan} />
      ) : (
        <Pill title="Terjemahkan" icon="language-outline" primary onPress={onScan} />
      );
    case 'scanning':
      return <DockStatus text="Mencari gambar…" onCancel={onCancel} />;
    case 'waking':
      return <DockStatus text="Server bangun…" onCancel={onCancel} />;
    case 'found':
      return <DockStatus text={`${phase.scan.images.length} gambar`} />;
    case 'downloading':
      return <DockStatus text={`Ambil gambar ${Math.min(phase.done + 1, phase.total)}/${phase.total}`} />;
    case 'fetching':
      return <DockStatus text="Server ambil gambar…" onCancel={onCancel} />;
    case 'uploading':
      return <DockStatus text={phase.progress >= 1 ? 'Menunggu server…' : `Kirim ${Math.round(phase.progress * 100)}%`} />;
    case 'translating': {
      const j = phase.job;
      return <DockStatus text={`Terjemah ${j.done_pages + j.failed_pages}/${j.total_pages}`} onCancel={onCancel} />;
    }
    case 'done': {
      const j = phase.job;
      return (
        <>
          {phase.local && phase.showing ? <LocalMark /> : null}
          {phase.showing ? (
            <Pill title="Asli" icon="image-outline" label="Lihat asli" onPress={() => onRestore(j)} />
          ) : (
            <Pill title="Terjemahan" icon="language-outline" primary label="Tampilkan terjemahan" onPress={() => onShow(j)} />
          )}
          <Pill
            icon="book-outline"
            label="Buka di reader"
            onPress={() => router.push({ pathname: '/reader/[id]', params: { id: j.id } })}
          />
          {nextUrl ? <Pill {...nextButton(nextStatus, nextReason)} onPress={() => onNext(nextUrl)} /> : null}
        </>
      );
    }
  }
}

/** The translation on screen came from the phone, not the server. */
function LocalMark() {
  const c = useColors();
  return (
    <View accessible accessibilityLabel="Terjemahan dari HP" style={styles.localMark}>
      <Ionicons name="phone-portrait-outline" size={14} color={c.muted} />
    </View>
  );
}

/** Card over the page for what needs an answer: an error, or the images found. */
function StatusSheet({
  phase,
  error,
  stitch,
  setStitch,
  onTranslate,
  onCancel,
  onDismissError,
}: {
  phase: Phase;
  error: string | null;
  stitch: boolean;
  setStitch: (v: boolean) => void;
  onTranslate: (scan: Scan) => void;
  onCancel: () => void;
  onDismissError: () => void;
}) {
  const c = useColors();
  const quota = phase.kind === 'translating' ? phase.job.quota_wait_until : null;
  if (!error && phase.kind !== 'found' && !quota) return null;
  return (
    <View style={[styles.sheet, { backgroundColor: c.card, borderColor: c.border }]}>
      {error ? (
        <View style={styles.sheetRow}>
          <View style={{ flex: 1 }}>
            <ErrorText>{error}</ErrorText>
          </View>
          <Pressable onPress={onDismissError} hitSlop={8} accessibilityLabel="Tutup">
            <Ionicons name="close" size={18} color={c.muted} />
          </Pressable>
        </View>
      ) : null}
      {quota ? <Body muted>Kuota LLM habis, lanjut pukul {clockTime(quota)}.</Body> : null}
      {phase.kind === 'found' ? (
        <>
          <Body>{phase.scan.images.length} gambar ditemukan.</Body>
          <Toggle label="Webtoon terpotong: sambung dulu" value={stitch} onChange={setStitch} />
          <View style={styles.row}>
            <Button title="Batal" kind="secondary" small onPress={onCancel} style={{ flex: 1 }} />
            <Button title="Terjemahkan" small onPress={() => onTranslate(phase.scan)} style={{ flex: 2 }} />
          </View>
        </>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  bar: { paddingHorizontal: 12, paddingBottom: 8 },
  address: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    borderWidth: 1,
    borderRadius: 999,
    paddingHorizontal: 14,
  },
  addressInput: { flex: 1, paddingVertical: 9, fontSize: 14, fontWeight: '500' },
  iconBtn: { width: 38, height: 40, alignItems: 'center', justifyContent: 'center' },
  overlays: { position: 'absolute', left: 12, right: 12, bottom: 12, gap: 8 },
  sheet: {
    paddingHorizontal: 12,
    paddingVertical: 10,
    gap: 6,
    borderRadius: 14,
    borderWidth: StyleSheet.hairlineWidth,
  },
  sheetRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  dock: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 6,
    paddingTop: 6,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  dockCenter: { flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, minWidth: 0 },
  dockStatus: { flexDirection: 'row', alignItems: 'center', gap: 6, flexShrink: 1 },
  dockText: { fontSize: 13, fontWeight: '500', flexShrink: 1 },
  pill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    height: 34,
    paddingHorizontal: 12,
    borderRadius: 999,
    flexShrink: 1,
  },
  pillIcon: { width: 34, paddingHorizontal: 0, justifyContent: 'center', flexShrink: 0 },
  pillText: { fontSize: 13, fontWeight: '600', flexShrink: 1 },
  textBtn: { minWidth: 30, height: 24, paddingHorizontal: 5, borderRadius: 999, alignItems: 'center', justifyContent: 'center' },
  textGlyph: { fontSize: 12, fontWeight: '700', letterSpacing: -0.3 },
  localMark: { width: 22, height: 34, alignItems: 'center', justifyContent: 'center' },
  progressTrack: { position: 'absolute', left: 0, right: 0, top: 0, height: 2 },
  progressFill: { height: 2 },
  row: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8 },
});
