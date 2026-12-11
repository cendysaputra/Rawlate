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
import { router, useLocalSearchParams } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { PageImage } from '@/components/PageImage';
import { ZoomableView } from '@/components/ZoomableView';
import { api, authHeaders, originalImageUrl, pageImageUrl } from '@/lib/api';
import { usePolling } from '@/lib/hooks';
import { offlinePageUri, readOffline, type OfflineMeta } from '@/lib/offline';
import { useSettings } from '@/lib/settings';
import type { Job, PageInfo, ReaderMode } from '@/lib/types';

const MODES: { value: ReaderMode; label: string }[] = [
  { value: 'vertical', label: 'Webtoon' },
  { value: 'rtl', label: 'Manga ←' },
  { value: 'ltr', label: 'Buku →' },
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

  useEffect(() => {
    readOffline(id).then(setOffline).catch(() => undefined);
  }, [id]);

  const { data, error } = usePolling(() => api.job(settings, id), {
    key: id,
    intervalMs: 3000,
    shouldPoll: (j) => !!j && (j.status === 'queued' || j.status === 'processing' || !!j.pages?.some((p) => p.rerender_pending)),
  });

  // Server tidak bisa dihubungi → pakai salinan offline.
  const job: Job | undefined = data ?? (error && offline ? offline.job : undefined);
  const usingOffline = !data && !!offline;

  const pages = useMemo(() => (job?.pages ?? []).filter((p) => p.status === 'done' || p.status === 'failed'), [job]);
  const headers = useMemo(() => authHeaders(settings), [settings]);

  const sourceFor = useCallback(
    (p: PageInfo): string => {
      if (showOriginal && !usingOffline) return originalImageUrl(settings, id, p.index);
      if (p.status === 'failed') return originalImageUrl(settings, id, p.index);
      // Pakai file offline hanya kalau versinya sama dengan yang di server (belum diedit sesudahnya).
      if (offline) {
        const local = offlinePageUri(id, offline, p.index);
        const savedVersion = offline.job.pages?.find((x) => x.index === p.index)?.version;
        if (local && (usingOffline || savedVersion === p.version)) return local;
      }
      return pageImageUrl(settings, id, p.index, p.version);
    },
    [showOriginal, usingOffline, settings, id, offline],
  );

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
    // Lompat ke halaman awal (dari parameter atau saat ganti mode).
    const idx = pages.findIndex((p) => p.index === current);
    if (idx > 0) {
      requestAnimationFrame(() => listRef.current?.scrollToIndex({ index: idx, animated: false }));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode, pages.length > 0]);

  if (!job) {
    return (
      <View style={[styles.root, styles.center]}>
        <Text style={styles.text}>{error ? `Gagal memuat: ${error}` : 'Memuat…'}</Text>
        <Pressable onPress={() => router.back()} style={styles.pill}>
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
      <Pressable
        onPress={() => setChrome((v) => !v)}
        onLongPress={() => router.push({ pathname: '/edit/[id]/[index]', params: { id, index: String(item.index) } })}
      >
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
          setTimeout(() => listRef.current?.scrollToIndex({ index: info.index, animated: false }), 100);
        }}
        windowSize={horizontal ? 3 : 7}
        initialNumToRender={horizontal ? 1 : 3}
        ListFooterComponent={
          !horizontal ? (
            <View style={[styles.footer, { paddingBottom: insets.bottom + 40 }]}>
              <Text style={styles.muted}>
                {processing ? `Masih diproses: ${job.done_pages + job.failed_pages}/${total} halaman…` : 'Akhir chapter'}
              </Text>
            </View>
          ) : undefined
        }
      />

      {chrome ? (
        <>
          <View style={[styles.topBar, { paddingTop: insets.top + 6 }]}>
            <Pressable onPress={() => router.back()} style={styles.pill} accessibilityLabel="Kembali">
              <Text style={styles.text}>‹ Kembali</Text>
            </Pressable>
            <Text style={[styles.text, { flex: 1, textAlign: 'center' }]} numberOfLines={1}>
              {job.name}
            </Text>
            <Text style={styles.muted}>
              {current}/{total}
            </Text>
          </View>
          <View style={[styles.bottomBar, { paddingBottom: insets.bottom + 8 }]}>
            <View style={styles.row}>
              {MODES.map((m) => (
                <Pressable
                  key={m.value}
                  onPress={() => changeMode(m.value)}
                  style={[styles.pill, mode === m.value && styles.pillActive]}
                >
                  <Text style={[styles.text, mode === m.value && styles.pillActiveText]}>{m.label}</Text>
                </Pressable>
              ))}
            </View>
            <View style={styles.row}>
              <Pressable
                onPress={() => setShowOriginal((v) => !v)}
                disabled={usingOffline}
                style={[styles.pill, showOriginal && styles.pillActive, usingOffline && { opacity: 0.4 }]}
              >
                <Text style={[styles.text, showOriginal && styles.pillActiveText]}>{showOriginal ? 'Asli' : 'Terjemahan'}</Text>
              </Pressable>
              <Pressable
                onPress={() => router.push({ pathname: '/edit/[id]/[index]', params: { id, index: String(current) } })}
                disabled={usingOffline}
                style={[styles.pill, usingOffline && { opacity: 0.4 }]}
              >
                <Text style={styles.text}>Edit hlm {current}</Text>
              </Pressable>
              {usingOffline ? <Text style={styles.muted}>offline</Text> : null}
            </View>
          </View>
        </>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: '#000' },
  center: { alignItems: 'center', justifyContent: 'center', gap: 16 },
  text: { color: '#fff', fontSize: 14, fontWeight: '600' },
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
    gap: 8,
    paddingHorizontal: 12,
    paddingTop: 8,
    backgroundColor: 'rgba(0,0,0,0.72)',
  },
  row: { flexDirection: 'row', gap: 8, alignItems: 'center', flexWrap: 'wrap' },
  pill: { paddingHorizontal: 12, paddingVertical: 7, borderRadius: 16, backgroundColor: 'rgba(255,255,255,0.14)' },
  pillActive: { backgroundColor: '#c6ff3d' },
  pillActiveText: { color: '#0b0b0f', fontWeight: '700' },
  footer: { alignItems: 'center', paddingTop: 24 },
});
