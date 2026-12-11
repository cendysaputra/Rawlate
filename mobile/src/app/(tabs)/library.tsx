import { useCallback, useEffect, useMemo, useState } from 'react';
import { Pressable, RefreshControl, SectionList, StyleSheet, Text, View } from 'react-native';
import Ionicons from '@expo/vector-icons/Ionicons';
import { Image } from 'expo-image';
import { router, useFocusEffect } from 'expo-router';
import { Tabs } from 'expo-router/tabs';

import { Badge, Body, Button, Card, ErrorText, ProgressBar, Screen, statusColor, useColors } from '@/components/ui';
import { api, authHeaders, originalImageUrl, pageImageUrl, STATUS_LABELS } from '@/lib/api';
import { usePolling } from '@/lib/hooks';
import { groupJobs, type JobGroup } from '@/lib/library';
import { listOffline, type OfflineMeta } from '@/lib/offline';
import { isConfigured, useSettings } from '@/lib/settings';
import type { Job } from '@/lib/types';

type Filter = 'all' | 'active' | 'done' | 'offline';

const ACTIVE = new Set(['queued', 'processing']);

export default function LibraryScreen() {
  const c = useColors();
  const { settings, loaded } = useSettings();
  const configured = isConfigured(settings);
  const [filter, setFilter] = useState<Filter>('all');
  const [offline, setOffline] = useState<OfflineMeta[]>([]);
  const [grouped, setGrouped] = useState(true);

  const { data, error, loading, refresh } = usePolling(() => api.library(settings), {
    enabled: loaded && configured,
    key: `${settings.serverUrl}|${settings.apiKey}`,
    intervalMs: 3000,
    shouldPoll: (jobs) => !jobs || jobs.some((j) => ACTIVE.has(j.status)),
  });

  const loadOffline = useCallback(() => {
    listOffline().then(setOffline).catch(() => setOffline([]));
  }, []);

  useFocusEffect(
    useCallback(() => {
      loadOffline();
      if (configured) void refresh();
    }, [configured, loadOffline, refresh]),
  );
  useEffect(loadOffline, [loadOffline]);

  const offlineIds = useMemo(() => new Set(offline.map((o) => o.job.id)), [offline]);

  const items: Job[] = useMemo(() => {
    if (filter === 'offline') return offline.map((o) => o.job);
    const jobs = data ?? (error ? offline.map((o) => o.job) : []);
    if (filter === 'active') return jobs.filter((j) => ACTIVE.has(j.status));
    if (filter === 'done') return jobs.filter((j) => j.status === 'done');
    return jobs;
  }, [data, error, filter, offline]);

  const sections: JobGroup[] = useMemo(
    () => (grouped ? groupJobs(items) : [{ key: 'all', title: '', kind: 'none', data: items }]),
    [grouped, items],
  );

  if (loaded && !configured) {
    return (
      <Screen style={{ padding: 16, gap: 16 }}>
        <Card>
          <Body>Isi API key di Pengaturan dulu.</Body>
          <Button title="Buka Pengaturan" onPress={() => router.navigate('/settings')} />
        </Card>
      </Screen>
    );
  }

  const open = (job: Job) => {
    const isOffline = offlineIds.has(job.id);
    if (job.status === 'done' || (error && isOffline) || filter === 'offline') {
      router.push({ pathname: '/reader/[id]', params: { id: job.id } });
    } else {
      router.push({ pathname: '/job/[id]', params: { id: job.id } });
    }
  };

  return (
    <Screen>
      <Tabs.Screen
        options={{
          headerRight: () => (
            <Pressable
              onPress={() => setGrouped((g) => !g)}
              accessibilityLabel={grouped ? 'Urutkan terbaru' : 'Kelompokkan per judul'}
              hitSlop={6}
              style={[styles.viewBtn, { backgroundColor: c.card }]}
            >
              <Ionicons name={grouped ? 'albums-outline' : 'time-outline'} size={18} color={c.text} />
            </Pressable>
          ),
        }}
      />
      <View style={styles.filterBar}>
        <View style={styles.filterRow}>
          {(
            [
              { value: 'all', label: 'Semua' },
              { value: 'active', label: 'Diproses' },
              { value: 'done', label: 'Selesai' },
              { value: 'offline', label: offline.length ? `Offline · ${offline.length}` : 'Offline' },
            ] as { value: Filter; label: string }[]
          ).map((f) => {
            const active = f.value === filter;
            return (
              <Pressable
                key={f.value}
                onPress={() => setFilter(f.value)}
                accessibilityRole="radio"
                accessibilityState={{ selected: active }}
                style={[styles.chip, { backgroundColor: active ? c.brand : c.card }]}
              >
                <Text style={{ color: c.text, fontSize: 13, fontWeight: active ? '500' : '500' }}>{f.label}</Text>
              </Pressable>
            );
          })}
        </View>
      </View>
      {error && filter !== 'offline' ? (
        <View style={{ paddingHorizontal: 16 }}>
          <ErrorText>{error}</ErrorText>
        </View>
      ) : null}
      <SectionList
        sections={items.length ? sections : []}
        keyExtractor={(j) => j.id}
        stickySectionHeadersEnabled={false}
        contentContainerStyle={{ paddingHorizontal: 16, paddingBottom: 24 }}
        renderSectionHeader={({ section }) =>
          grouped && section.title ? (
            <Text style={[styles.section, { color: c.muted }]} accessibilityRole="header">
              {section.title} · {section.data.length}
            </Text>
          ) : null
        }
        refreshControl={
          <RefreshControl
            refreshing={loading && !!data}
            onRefresh={() => {
              loadOffline();
              void refresh();
            }}
            tintColor={c.accent}
          />
        }
        ListEmptyComponent={
          <Body muted>
            {filter === 'offline'
              ? 'Belum ada chapter offline.'
              : loading
                ? 'Memuat…'
                : 'Belum ada chapter.'}
          </Body>
        }
        renderItem={({ item }) => (
          <JobRow
            job={item}
            offline={offlineIds.has(item.id)}
            cover={
              item.status === 'done' ? pageImageUrl(settings, item.id, 1) : originalImageUrl(settings, item.id, 1)
            }
            headers={authHeaders(settings)}
            onPress={() => open(item)}
            onLongPress={() => router.push({ pathname: '/job/[id]', params: { id: item.id } })}
          />
        )}
      />
    </Screen>
  );
}

function JobRow({
  job,
  cover,
  headers,
  offline,
  onPress,
  onLongPress,
}: {
  job: Job;
  cover: string;
  headers: Record<string, string>;
  offline: boolean;
  onPress: () => void;
  onLongPress: () => void;
}) {
  const c = useColors();
  return (
    <Pressable onPress={onPress} onLongPress={onLongPress} accessibilityRole="button">
      <View style={styles.jobRow}>
        <Image source={{ uri: cover, headers }} style={[styles.cover, { backgroundColor: c.chip }]} contentFit="cover" />
        <View style={{ flex: 1, gap: 6 }}>
          <Text style={{ color: c.text, fontSize: 16, fontWeight: '500' }} numberOfLines={2}>
            {job.name}
          </Text>
          {job.title ? (
            <Text style={{ color: c.muted }} numberOfLines={1}>
              {job.title}
            </Text>
          ) : null}
          <View style={{ flexDirection: 'row', gap: 6, flexWrap: 'wrap' }}>
            <Badge text={STATUS_LABELS[job.status] ?? job.status} color={statusColor(c, job.status)} />
            <Badge text={`${job.done_pages}/${job.total_pages} hlm`} />
            {job.failed_pages ? <Badge text={`${job.failed_pages} gagal`} color={c.danger} /> : null}
            {offline ? <Badge text="offline" color={c.ok} /> : null}
            {job.source !== 'upload' ? <Badge text={job.source} /> : null}
          </View>
          {ACTIVE.has(job.status) ? <ProgressBar value={job.progress} /> : null}
        </View>
      </View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  filterBar: { paddingTop: 4, paddingBottom: 10 },
  filterRow: { paddingHorizontal: 16, gap: 8, flexDirection: 'row', flexWrap: 'wrap' },
  chip: { paddingHorizontal: 14, paddingVertical: 8, borderRadius: 999 },
  viewBtn: { marginRight: 16, width: 38, height: 38, borderRadius: 19, alignItems: 'center', justifyContent: 'center' },
  cover: { width: 64, height: 90, borderRadius: 12 },
  jobRow: { flexDirection: 'row', gap: 12, paddingVertical: 8 },
  section: { fontSize: 13, fontWeight: '500', textTransform: 'uppercase', letterSpacing: 0.5, marginTop: 8 },
});
