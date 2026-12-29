import Ionicons from '@expo/vector-icons/Ionicons';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  FlatList,
  Pressable,
  StyleSheet,
  Text,
  View,
  useWindowDimensions,
  type ListViewToken,
} from 'react-native';
import { Image } from 'expo-image';
import { router, useLocalSearchParams } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { PageImage } from '@/components/PageImage';
import { ZoomableView } from '@/components/ZoomableView';
import { api, authHeaders, originalImageUrl, pageImageUrl } from '@/lib/api';
import { usePolling } from '@/lib/hooks';
import { shouldSendAhead } from '@/lib/ahead';
import { cachedPageUri, loadChapterCache } from '@/lib/chapterCache';
import { aheadServerOff, startAhead, useAhead } from '@/lib/useAhead';
import { normalizeSourceUrl } from '@/lib/browserScript';
import { offlinePageUri, readOffline, type OfflineMeta } from '@/lib/offline';
import { nearbyPages } from '@/lib/prefetch';
import { useSettings } from '@/lib/settings';
import type { Job, PageInfo, ReaderMode } from '@/lib/types';

const MODES: { value: ReaderMode; label: string }[] = [
  { value: 'vertical', label: 'Webtoon' },
  { value: 'rtl', label: 'Manga' },
  { value: 'ltr', label: 'Buku' },
];

export default function ReaderScreen() {
  const { id, page: startPage } = useLocalSearchParams<{ id: string; page?: string }>();
  const { settings, update } = useSettings();
  const insets = useSafeAreaInsets();
  const { width, height } = useWindowDimensions();
  const [mode, setMode] = useState<ReaderMode>(settings.readerMode);
  const [showOriginal, setShowOriginal] = useState(false);
  const [chrome, setChrome] = useState(true);
  const [current, setCurrent] = useState(Number(startPage ?? 1));
  const [offline, setOffline] = useState<OfflineMeta | null>(null);
  const listRef = useRef<FlatList<PageInfo>>(null);
  const jumpTries = useRef(0);

  const [phoneCacheReady, setPhoneCacheReady] = useState(false);

  useEffect(() => {
    readOffline(id).then(setOffline).catch(() => undefined);
    loadChapterCache()
      .then(() => setPhoneCacheReady(true))
      .catch(() => undefined);
  }, [id]);

  const { data, error } = usePolling(() => api.job(settings, id), {
    key: id,
    intervalMs: 3000,
    shouldPoll: (j) => !!j && (j.status === 'queued' || j.status === 'processing' || !!j.pages?.some((p) => p.rerender_pending)),
  });

  // Offline fallback
  const job: Job | undefined = data ?? (error && offline ? offline.job : undefined);
  const usingOffline = !data && !!offline;

  const pages = useMemo(() => (job?.pages ?? []).filter((p) => p.status === 'done' || p.status === 'failed'), [job]);
  const headers = useMemo(() => authHeaders(settings), [settings]);

  const sourceFor = useCallback(
    (p: PageInfo): string => {
      if (showOriginal && !usingOffline) return originalImageUrl(settings, id, p.index);
      if (p.status === 'failed') return originalImageUrl(settings, id, p.index);
      // Matching version only
      if (offline) {
        const local = offlinePageUri(id, offline, p.index);
        const savedVersion = offline.job.pages?.find((x) => x.index === p.index)?.version;
        if (local && (usingOffline || savedVersion === p.version)) return local;
      }
      // Kept by the browser: same version, no download
      const kept = phoneCacheReady ? cachedPageUri(id, p.index, p.version) : null;
      if (kept) return kept;
      return pageImageUrl(settings, id, p.index, p.version);
    },
    [showOriginal, usingOffline, settings, id, offline, phoneCacheReady],
  );

  // Warm the originals near the page being read, so the switch is instant.
  // Skipped while this chapter is still translating, to leave the server free.
  const busy = !job || job.status === 'queued' || job.status === 'processing';
  const prefetched = useRef(new Set<string>());
  useEffect(() => {
    if (busy || usingOffline || !pages.length) return;
    const urls = nearbyPages(
      pages.map((p) => p.index),
      current,
    )
      .map((i) => originalImageUrl(settings, id, i))
      .filter((u) => !prefetched.current.has(u));
    if (!urls.length) return;
    urls.forEach((u) => prefetched.current.add(u));
    Image.prefetch(urls, { cachePolicy: 'memory-disk', headers }).catch(() => undefined);
  }, [busy, usingOffline, pages, current, settings, id, headers]);

  // Reading a chapter made ahead: it gets normal priority from now on
  const opened = useRef(false);
  useEffect(() => {
    if (!data?.prefetch || opened.current) return;
    opened.current = true;
    api.openJob(settings, id).catch(() => {
      opened.current = false;
    });
  }, [data?.prefetch, settings, id]);

  // Near the end of a chapter, prepare the next one
  const ahead = useAhead();
  const nextLink = job?.next_url ? normalizeSourceUrl(job.next_url) : null;
  const nextEntry = ahead.entry(nextLink);
  const nearEnd = !!job && job.total_pages > 0 && current >= Math.max(1, job.total_pages - 2);
  useEffect(() => {
    if (!job || !nextLink || !nearEnd || usingOffline) return;
    const send = shouldSendAhead({
      enabled: settings.prefetchNext,
      serverAllows: !aheadServerOff(settings.serverUrl),
      nextUrl: nextLink,
      current: job,
      entry: nextEntry,
      now: Date.now(),
    });
    if (send) void startAhead(settings, { url: nextLink, title: job.title ?? undefined, referer: job.source_url ?? undefined });
  }, [job, nextLink, nextEntry, nearEnd, usingOffline, settings]);

  const changeMode = (m: ReaderMode) => {
    setMode(m);
    void update({ readerMode: m });
  };

  const onViewable = useRef(({ viewableItems }: { viewableItems: ListViewToken[] }) => {
    const first = viewableItems.find((v) => v.isViewable);
    if (first?.item) setCurrent((first.item as PageInfo).index);
  }).current;

  const horizontal = mode !== 'vertical';

  useEffect(() => {
    // Jump to start
    const idx = pages.findIndex((p) => p.index === current);
    if (idx > 0) {
      jumpTries.current = 0;
      requestAnimationFrame(() => listRef.current?.scrollToIndex({ index: idx, animated: false }));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode, pages.length > 0]);

  if (!job) {
    return (
      <View style={[styles.root, styles.center]}>
        <Text style={styles.text}>{error ? `Gagal memuat: ${error}` : 'Memuat…'}</Text>
        <Pressable onPress={() => router.back()} style={styles.backBtn}>
          <Text style={styles.text}>Kembali</Text>
        </Pressable>
      </View>
    );
  }

  const renderPage = ({ item }: { item: PageInfo }) => {
    const uri = sourceFor(item);
    if (horizontal) {
      return (
        <View style={{ width, height }}>
          <ZoomableView onSingleTap={() => setChrome((v) => !v)}>
            <PageImage uri={uri} headers={uri.startsWith('http') ? headers : undefined} label={`Halaman ${item.index}`} />
          </ZoomableView>
        </View>
      );
    }
    return (
      <Pressable onPress={() => setChrome((v) => !v)}>
        <PageImage uri={uri} headers={uri.startsWith('http') ? headers : undefined} fitWidth label={`Halaman ${item.index}`} />
      </Pressable>
    );
  };

  const total = job.total_pages;
  const processing = job.status === 'processing' || job.status === 'queued';

  return (
    <View style={styles.root}>
      <StatusBar hidden={!chrome} style="light" />
      <FlatList
        key={mode}
        ref={listRef}
        data={pages}
        keyExtractor={(p) => `${p.index}-${p.version ?? ''}`}
        renderItem={renderPage}
        horizontal={horizontal}
        pagingEnabled={horizontal}
        inverted={mode === 'rtl'}
        showsHorizontalScrollIndicator={false}
        onViewableItemsChanged={onViewable}
        viewabilityConfig={{ itemVisiblePercentThreshold: horizontal ? 60 : 10 }}
        getItemLayout={horizontal ? (_, index) => ({ length: width, offset: width * index, index }) : undefined}
        onScrollToIndexFailed={(info) => {
          // The row is not drawn yet: move near it first so it gets drawn, then try once more.
          // Retrying scrollToIndex alone loops forever, because nothing new is drawn.
          listRef.current?.scrollToOffset({ offset: info.averageItemLength * info.index, animated: false });
          if (++jumpTries.current > 5) return;
          setTimeout(() => {
            if (info.index < pages.length) listRef.current?.scrollToIndex({ index: info.index, animated: false });
          }, 100);
        }}
        windowSize={horizontal ? 3 : 7}
        initialNumToRender={horizontal ? 1 : 3}
        ListFooterComponent={
          !horizontal ? (
            <View style={[styles.footer, { paddingBottom: insets.bottom + 40 }]}>
              <Text style={styles.muted}>
                {processing ? `Masih diproses: ${job.done_pages + job.failed_pages}/${total} halaman…` : 'Akhir chapter'}
              </Text>
              {job.next_url && !processing ? (
                <Pressable
                  onPress={() => router.navigate({ pathname: '/', params: { url: job.next_url ?? '', t: String(Date.now()) } })}
                  style={styles.backBtn}
                >
                  <Text style={styles.text}>Chapter berikutnya</Text>
                </Pressable>
              ) : null}
            </View>
          ) : undefined
        }
      />

      {chrome ? (
        <>
          <View style={[styles.topBar, { paddingTop: insets.top + 6 }]}>
            <Pressable onPress={() => router.back()} style={styles.iconBtn} accessibilityLabel="Kembali" hitSlop={6}>
              <Ionicons name="chevron-back" size={20} color="#fff" />
            </Pressable>
            <Text style={[styles.text, { flex: 1 }]} numberOfLines={1}>
              {job.name}
            </Text>
            <Text style={styles.muted}>
              {usingOffline ? 'offline · ' : ''}
              {current}/{total}
            </Text>
          </View>
          <View style={[styles.bottomBar, { paddingBottom: insets.bottom + 10 }]}>
            <View style={styles.segment}>
              {MODES.map((m) => (
                <Pressable
                  key={m.value}
                  onPress={() => changeMode(m.value)}
                  style={[styles.segItem, mode === m.value && styles.segActive]}
                >
                  <Text style={[styles.segText, mode === m.value && styles.segActiveText]} numberOfLines={1}>
                    {m.label}
                  </Text>
                </Pressable>
              ))}
            </View>
            <Pressable
              onPress={() => setShowOriginal((v) => !v)}
              disabled={usingOffline}
              accessibilityLabel={showOriginal ? 'Tampilkan terjemahan' : 'Tampilkan asli'}
              style={[styles.iconBtn, showOriginal && styles.segActive, usingOffline && { opacity: 0.4 }]}
            >
              <Ionicons name="language" size={18} color={showOriginal ? '#0b0b0f' : '#fff'} />
            </Pressable>
            {job.next_url ? (
              <Pressable
                onPress={() => router.navigate({ pathname: '/', params: { url: job.next_url ?? '', t: String(Date.now()) } })}
                accessibilityLabel="Buka chapter berikutnya di browser"
                style={styles.iconBtn}
              >
                <Ionicons name="play-skip-forward" size={18} color="#fff" />
              </Pressable>
            ) : null}
          </View>
        </>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: '#000' },
  center: { alignItems: 'center', justifyContent: 'center', gap: 16 },
  text: { color: '#fff', fontSize: 14, fontWeight: '500' },
  muted: { color: '#aaa', fontSize: 13 },
  topBar: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 12,
    paddingBottom: 8,
    backgroundColor: 'rgba(0,0,0,0.72)',
  },
  bottomBar: {
    position: 'absolute',
    bottom: 0,
    left: 0,
    right: 0,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 12,
    paddingTop: 10,
    backgroundColor: 'rgba(0,0,0,0.72)',
  },
  segment: { flex: 1, flexDirection: 'row', padding: 3, borderRadius: 18, backgroundColor: 'rgba(255,255,255,0.12)' },
  segItem: { flex: 1, alignItems: 'center', paddingVertical: 7, borderRadius: 15 },
  segText: { color: '#fff', fontSize: 13, fontWeight: '500' },
  segActive: { backgroundColor: '#c6ff3d' },
  segActiveText: { color: '#0b0b0f' },
  iconBtn: {
    width: 36,
    height: 36,
    borderRadius: 18,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(255,255,255,0.12)',
  },
  backBtn: { paddingHorizontal: 16, paddingVertical: 8, borderRadius: 18, backgroundColor: 'rgba(255,255,255,0.12)' },
  footer: { alignItems: 'center', paddingTop: 24, gap: 12 },
});
