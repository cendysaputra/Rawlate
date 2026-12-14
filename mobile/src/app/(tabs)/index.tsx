import { useEffect, useRef, useState, type ComponentProps, type ReactNode } from 'react';
import { KeyboardAvoidingView, Platform, Pressable, StyleSheet, TextInput, View } from 'react-native';
import { Directory, File, Paths } from 'expo-file-system';
import { router, useLocalSearchParams } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Ionicons from '@expo/vector-icons/Ionicons';

import { BrowserHome } from '@/components/BrowserHome';
import { Body, Button, ErrorText, ProgressBar, Toggle, useColors } from '@/components/ui';
import {
  WebViewCompat,
  type ShouldStartLoadRequest,
  type WebView,
  type WebViewMessageEvent,
  type WebViewNavigation,
  type WebViewOpenWindowEvent,
} from '@/components/WebViewCompat';
import { buildAdblockScript, decideNavigation, decidePopup, GRACE_MS, type NavIntent } from '@/lib/adblock';
import { addPages, api, ApiError, authHeaders, createJob, pageImageUrl, resultType, wakeServer } from '@/lib/api';
import { clockTime } from '@/lib/format';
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
  | { kind: 'done'; job: Job; showing: boolean; scanned: number };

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

export default function BrowserScreen() {
  return <NativeBrowser />;
}

function NativeBrowser() {
  const c = useColors();
  const insets = useSafeAreaInsets();
  const params = useLocalSearchParams<{ url?: string }>();
  const { settings } = useSettings();
  const data = useBrowserData();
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

  const inject = (js: string) => webRef.current?.injectJavaScript(js);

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
    setUrl(u);
    setAddress(u);
  };

  useEffect(() => {
    if (params.url) open(params.url);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [params.url]);

  const goHome = () => {
    cancel();
    setUrl(null);
    setAddress('');
    setNav(null);
  };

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
        const type = file.type || 'image/jpeg';
        if (type.startsWith('image/')) return { uri: file.uri, name: target.name, type };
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
    const dir = new Directory(Paths.cache, 'browser-result');
    if (!dir.exists) dir.create({ intermediates: true, idempotent: true });
    const file = await File.downloadFileAsync(
      pageImageUrl(settings, job.id, pageIndex, version),
      new File(dir, `${job.id}-${pageIndex}.${ext}`),
      { headers: authHeaders(settings), idempotent: true },
    );
    const b64 = await file.base64();
    file.delete();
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

  /** Map the scanned images to the job's pages, then watch it. */
  const begin = async (job: Job, scan: Scan, token: number) => {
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

  /** Reuse or upload. */
  const translate = async (scan: Scan, useStitch: boolean) => {
    // New run: a second tap replaces the first
    const token = ++run.current;
    setError(null);
    setPhase({ kind: 'downloading', done: 0, total: scan.images.length });
    try {
      await wakeServer(settings, () => {
        if (token === run.current) setPhase({ kind: 'waking' });
      });
      if (token !== run.current) return;
      const sourceUrl = normalizeSourceUrl(scan.pageUrl);
      const existing = (await api.jobsBySourceUrl(settings, sourceUrl)).find((j) => j.status !== 'failed');
      if (existing) {
        await begin(await api.job(settings, existing.id), scan, token);
        return;
      }
      const options = {
        source_lang: settings.sourceLang,
        honorifics: settings.honorifics,
        translate_sfx: settings.translateSfx,
        font: settings.font || undefined,
        model: settings.model || undefined,
        name: scan.title.slice(0, 120) || undefined,
        stitch: useStitch,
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
    const scan: Scan = {
      images: msg.images,
      pageUrl: msg.pageUrl,
      title: msg.title,
      userAgent: msg.userAgent,
      nextUrl: msg.nextUrl,
    };
    setNextUrl(msg.nextUrl ?? null);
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
    if (n.loading && prev && n.url !== prev.url) {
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
    }
  };

  const bookmarked = !!nav && data.isBookmarked(nav.url);
  // Current URL
  const secure = (nav?.url ?? url ?? '').startsWith('https://');

  return (
    <KeyboardAvoidingView style={{ flex: 1, backgroundColor: c.bg }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      {url === null ? (
        <BrowserHome
          history={data.history}
          bookmarks={data.bookmarks}
          onOpen={open}
          onClearHistory={data.clearHistory}
          topInset={insets.top}
        />
      ) : (
        <>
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
                onSubmitEditing={() => open(address)}
                selectTextOnFocus
                autoCapitalize="none"
                autoCorrect={false}
                keyboardType="url"
                returnKeyType="go"
                placeholder="Cari atau masukkan URL"
                placeholderTextColor={c.muted}
                style={[styles.addressInput, { color: c.text, textAlign: editing ? 'left' : 'center' }]}
              />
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
          <WebViewCompat
            ref={webRef}
            source={{ uri: url }}
            style={{ flex: 1 }}
            onMessage={onMessage}
            onNavigationStateChange={onNavigation}
            setSupportMultipleWindows={adBlock}
            injectedJavaScriptBeforeContentLoaded={adBlock ? ADBLOCK_SCRIPT : undefined}
            onShouldStartLoadWithRequest={adBlock ? onShouldStart : undefined}
            onOpenWindow={adBlock ? onOpenWindow : undefined}
            allowsBackForwardNavigationGestures
            sharedCookiesEnabled
            thirdPartyCookiesEnabled
            javaScriptEnabled
            domStorageEnabled
            mediaPlaybackRequiresUserAction
            pullToRefreshEnabled
          />
          {blocked ? (
            <View style={[styles.blocked, { backgroundColor: c.card, borderColor: c.border }]}>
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
          <StatusPanel
            phase={phase}
            error={error}
            configured={configured}
            stitch={stitch}
            setStitch={setStitch}
            onScan={startScan}
            onTranslate={(scan) => void translate(scan, stitch)}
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
            nextUrl={nextUrl}
            onNext={(u) => open(u)}
          />
        </>
      )}

      <View style={[styles.toolbar, { paddingBottom: insets.bottom ? 4 : 8, backgroundColor: c.bg, borderColor: c.border }]}>
        <ToolButton
          icon="chevron-back"
          label="Kembali"
          disabled={!nav?.canGoBack || url === null}
          onPress={() => {
            allowNext();
            webRef.current?.goBack();
          }}
        />
        <ToolButton
          icon="chevron-forward"
          label="Maju"
          disabled={!nav?.canGoForward || url === null}
          onPress={() => {
            allowNext();
            webRef.current?.goForward();
          }}
        />
        <ToolButton
          icon={bookmarked ? 'bookmark' : 'bookmark-outline'}
          label="Bookmark"
          disabled={!nav || url === null}
          onPress={() => nav && data.toggleBookmark(nav.url, nav.title)}
        />
        <ToolButton icon="home-outline" label="Beranda" onPress={goHome} />
      </View>
    </KeyboardAvoidingView>
  );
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
    <Pressable onPress={onPress} disabled={disabled} style={styles.iconBtn} hitSlop={6} accessibilityLabel={label}>
      <Ionicons name={icon} size={22} color={disabled ? c.border : c.text} />
    </Pressable>
  );
}

function StatusPanel({
  phase,
  error,
  configured,
  stitch,
  setStitch,
  onScan,
  onTranslate,
  onCancel,
  onRestore,
  onShow,
  nextUrl,
  onNext,
}: {
  phase: Phase;
  error: string | null;
  configured: boolean;
  stitch: boolean;
  setStitch: (v: boolean) => void;
  onScan: () => void;
  onTranslate: (scan: Scan) => void;
  onCancel: () => void;
  onRestore: (job: Job) => void;
  onShow: (job: Job) => void;
  nextUrl: string | null;
  onNext: (url: string) => void;
}) {
  const c = useColors();
  let body: ReactNode = null;
  if (!configured) {
    body = <Button title="Atur server dulu" kind="secondary" small onPress={() => router.navigate('/settings')} />;
  } else if (phase.kind === 'idle') {
    body = <Button title="Terjemahkan halaman ini" small onPress={onScan} />;
  } else if (phase.kind === 'scanning') {
    body = <Body muted>Mencari gambar chapter…</Body>;
  } else if (phase.kind === 'waking') {
    body = (
      <View style={styles.row}>
        <Body muted style={{ flex: 1 }}>Server sedang bangun…</Body>
        <Button title="Batal" kind="secondary" small onPress={onCancel} />
      </View>
    );
  } else if (phase.kind === 'found') {
    body = (
      <>
        <Body>{phase.scan.images.length} gambar ditemukan.</Body>
        <Toggle label="Webtoon terpotong: sambung dulu" value={stitch} onChange={setStitch} />
        <View style={styles.row}>
          <Button title="Batal" kind="secondary" small onPress={onCancel} style={{ flex: 1 }} />
          <Button title="Terjemahkan" small onPress={() => onTranslate(phase.scan)} style={{ flex: 2 }} />
        </View>
      </>
    );
  } else if (phase.kind === 'downloading') {
    body = (
      <>
        <Body muted>
          Mengambil gambar {Math.min(phase.done + 1, phase.total)}/{phase.total}…
        </Body>
        <ProgressBar value={phase.done / phase.total} />
      </>
    );
  } else if (phase.kind === 'fetching') {
    body = (
      <View style={styles.row}>
        <Body muted style={{ flex: 1 }}>Server mengambil gambar…</Body>
        <Button title="Batal" kind="secondary" small onPress={onCancel} />
      </View>
    );
  } else if (phase.kind === 'uploading') {
    const sent = phase.progress >= 1;
    body = (
      <>
        <Body muted>{sent ? 'Menunggu server…' : `Mengirim ke server… ${Math.round(phase.progress * 100)}%`}</Body>
        <ProgressBar value={phase.progress} />
      </>
    );
  } else if (phase.kind === 'translating') {
    const j = phase.job;
    body = (
      <>
        <Body muted>
          Menerjemahkan {j.done_pages + j.failed_pages}/{j.total_pages}
          {phase.replaced ? ` · ${phase.replaced} sudah tampil` : ''}
          {phase.overlaid > phase.replaced ? ` · teks di ${phase.overlaid} halaman` : ''}…
        </Body>
        {j.quota_wait_until ? (
          <Body muted>Kuota LLM harian habis; lanjut otomatis pukul {clockTime(j.quota_wait_until)}.</Body>
        ) : null}
        <ProgressBar value={j.progress} />
      </>
    );
  } else {
    const j = phase.job;
    body = (
      <View style={styles.row}>
        {phase.showing ? (
          <Button title="Lihat asli" kind="secondary" small onPress={() => onRestore(j)} style={{ flexGrow: 1 }} />
        ) : (
          <Button title="Tampilkan terjemahan" small onPress={() => onShow(j)} style={{ flexGrow: 1 }} />
        )}
        <Button
          title="Buka di reader"
          kind="secondary"
          small
          onPress={() => router.push({ pathname: '/reader/[id]', params: { id: j.id } })}
          style={{ flexGrow: 1 }}
        />
        {nextUrl ? (
          <Button title="Berikutnya" kind="secondary" small onPress={() => onNext(nextUrl)} style={{ flexGrow: 1 }} />
        ) : null}
      </View>
    );
  }
  return (
    <View style={[styles.panel, { backgroundColor: c.card, borderColor: c.border }]}>
      <ErrorText>{error}</ErrorText>
      {body}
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
  iconBtn: { minWidth: 40, height: 40, alignItems: 'center', justifyContent: 'center' },
  blocked: {
    position: 'absolute',
    left: 12,
    right: 12,
    bottom: 120,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderRadius: 14,
    borderWidth: StyleSheet.hairlineWidth,
  },
  panel: { paddingHorizontal: 10, paddingVertical: 8, gap: 6, borderTopWidth: StyleSheet.hairlineWidth },
  toolbar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-around',
    paddingTop: 4,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  row: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8 },
});
