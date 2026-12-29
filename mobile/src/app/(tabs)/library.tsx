import { useCallback, useEffect, useMemo, useState } from 'react';
import { LayoutAnimation, Pressable, RefreshControl, SectionList, StyleSheet, Text, View } from 'react-native';
import Ionicons from '@expo/vector-icons/Ionicons';
import { Image } from 'expo-image';
import { router, useFocusEffect } from 'expo-router';
import { Tabs } from 'expo-router/tabs';

import { Badge, Body, Button, Card, ErrorText, ProgressBar, Screen, statusColor, useColors } from '@/components/ui';
import { api, authHeaders, originalImageUrl, pageImageUrl, STATUS_LABELS } from '@/lib/api';
import { usePolling } from '@/lib/hooks';
import { FolderSheet, type SheetAction } from '@/components/FolderSheet';
import { useFolders } from '@/lib/folders';
import {
  autoGroup,
  folderNames,
  groupJobs,
  mergeGroup,
  moveJob,
  planSeriesSync,
  type FolderState,
  type JobGroup,
} from '@/lib/library';
import { seenInApp } from '@/lib/notify';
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
  const [folders, setLocalFolders] = useFolders();
  const [syncError, setSyncError] = useState<string | null>(null);
  /** Sheet target: one chapter or a whole group */
  const [sheet, setSheet] = useState<{ job: Job } | { group: JobGroup } | null>(null);
  /** Folders the user opened; every folder starts closed */
  const [openKeys, setOpenKeys] = useState<Set<string>>(() => new Set());
  /** Pull to refresh in progress; the 3-second polls do not show the spinner */
  const [pulling, setPulling] = useState(false);

  const { data, error, loading, refresh } = usePolling(() => api.library(settings), {
    enabled: loaded && configured,
    key: `${settings.serverUrl}|${settings.apiKey}`,
    intervalMs: 3000,
    shouldPoll: (jobs) => !jobs || jobs.some((j) => ACTIVE.has(j.status)),
  });

  useEffect(() => {
    if (data) seenInApp(data);
  }, [data]);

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

  const groups: JobGroup[] = useMemo(
    () => (grouped ? groupJobs(items, folders) : [{ key: 'all', title: '', kind: 'none', data: items }]),
    [grouped, items, folders],
  );
  /** A closed folder keeps its header but lists no chapters */
  const sections = useMemo(
    () => groups.map((g) => ({ ...g, group: g, data: !grouped || openKeys.has(g.key) ? g.data : [] })),
    [groups, grouped, openKeys],
  );
  const toggleFolder = (key: string) => {
    LayoutAnimation.configureNext(LayoutAnimation.create(180, 'easeInEaseOut', 'opacity'));
    setOpenKeys((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };
  const names = useMemo(() => folderNames(groupJobs(items, folders), folders), [items, folders]);

  /** Change folders, then move the chapters' series on the server so the glossary follows. */
  const setFolders = (next: (s: FolderState) => FolderState) => {
    const before = folders;
    const after = next(before);
    setLocalFolders(() => after);
    const jobs = data ?? [];
    if (!configured || !jobs.length) return;
    const plan = planSeriesSync(jobs, before, after);
    if (!plan.merges.length && !plan.moves.length) return;
    void (async () => {
      try {
        for (const m of plan.merges) {
          const title = await api.createTitle(settings, m.from);
          await api.mergeTitle(settings, title.id, m.to);
        }
        for (const m of plan.moves) await api.setJobTitle(settings, m.jobId, m.to);
        setSyncError(null);
      } catch (e) {
        setSyncError(`Glosarium seri belum ikut pindah: ${(e as Error).message}`);
      }
      void refresh();
    })();
  };

  /** The series glossary behind a group. */
  const openGlossary = async (group: JobGroup) => {
    try {
      const title = await api.createTitle(settings, group.title);
      router.push({ pathname: '/glossary/[titleId]', params: { titleId: String(title.id), name: title.name } });
    } catch (e) {
      setSyncError((e as Error).message);
    }
  };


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

  const sheetProps = (() => {
    if (!sheet) return null;
    if ('job' in sheet) {
      const { job } = sheet;
      const manual = folders.assign[job.id] ?? null;
      const actions: SheetAction[] = [
        {
          label: 'Detail chapter',
          icon: 'information-circle-outline',
          onPress: () => {
            setSheet(null);
            router.push({ pathname: '/job/[id]', params: { id: job.id } });
          },
        },
      ];
      if (manual) {
        actions.push({
          label: 'Keluarkan dari folder',
          icon: 'return-up-back-outline',
          onPress: () => {
            setFolders((s) => moveJob(s, job.id, null));
            setSheet(null);
          },
        });
      }
      return {
        title: job.name,
        current: manual ?? folders.merge[autoGroup(job).key] ?? null,
        actions,
        pickLabel: 'Pindahkan ke folder',
        initialName: '',
        onPick: (name: string) => {
          setFolders((s) => moveJob(s, job.id, name));
          setSheet(null);
        },
      };
    }
    const { group } = sheet;
    const isFolder = group.kind === 'folder';
    const actions: SheetAction[] = [];
    if (configured && (isFolder || group.kind === 'title')) {
      actions.push({
        label: 'Glosarium seri',
        icon: 'book-outline',
        onPress: () => {
          setSheet(null);
          void openGlossary(group);
        },
      });
    }
    if (isFolder) {
      actions.push({
        label: 'Bubarkan folder',
        icon: 'folder-open-outline',
        danger: true,
        onPress: () => {
          setFolders((s) => mergeGroup(s, group, null));
          setSheet(null);
        },
      });
    }
    return {
      title: `${group.title} · ${group.data.length} chapter`,
      current: isFolder ? group.title : null,
      actions,
      pickLabel: isFolder ? 'Gabungkan ke folder lain, atau ketik nama baru' : 'Gabungkan semua ke folder',
      initialName: isFolder ? group.title : '',
      onPick: (name: string) => {
        setFolders((s) => mergeGroup(s, group, name));
        setSheet(null);
      },
    };
  })();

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
                <Text style={{ color: c.text, fontSize: 13, fontWeight: '500' }}>{f.label}</Text>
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
      {syncError ? (
        <Pressable onPress={() => setSyncError(null)} style={{ paddingHorizontal: 16 }} accessibilityLabel="Tutup pesan">
          <ErrorText>{syncError}</ErrorText>
        </Pressable>
      ) : null}
      <SectionList
        sections={items.length ? sections : []}
        keyExtractor={(j) => j.id}
        stickySectionHeadersEnabled={false}
        contentContainerStyle={{ paddingHorizontal: 16, paddingBottom: 24 }}
        renderSectionHeader={({ section }) => {
          if (!grouped || !section.title) return null;
          const group = section.group;
          const isOpen = openKeys.has(group.key);
          const first = group.data[0];
          return (
            <Pressable
              onPress={() => toggleFolder(group.key)}
              onLongPress={group.kind !== 'none' ? () => setSheet({ group }) : undefined}
              accessibilityRole="button"
              accessibilityState={{ expanded: isOpen }}
              accessibilityLabel={`${isOpen ? 'Tutup' : 'Buka'} folder ${group.title}, ${group.data.length} chapter`}
              style={({ pressed }) => [styles.folder, { backgroundColor: pressed ? c.chip : c.card }]}
            >
              {first ? (
                <Image
                  source={{
                    uri:
                      first.status === 'done'
                        ? pageImageUrl(settings, first.id, 1)
                        : originalImageUrl(settings, first.id, 1),
                    headers: authHeaders(settings),
                  }}
                  style={[styles.folderCover, { backgroundColor: c.chip }]}
                  contentFit="cover"
                />
              ) : null}
              <View style={{ flex: 1, gap: 2 }}>
                <View style={styles.sectionRow}>
                  <Ionicons name={isOpen ? 'folder-open-outline' : 'folder-outline'} size={15} color={c.muted} />
                  <Text style={{ color: c.text, fontSize: 15, fontWeight: '600', flex: 1 }} numberOfLines={1}>
                    {group.title}
                  </Text>
                </View>
                <Text style={{ color: c.muted, fontSize: 13 }}>{group.data.length} chapter</Text>
              </View>
              {group.kind !== 'none' ? (
                <Pressable
                  onPress={() => setSheet({ group })}
                  hitSlop={8}
                  accessibilityLabel={`Atur folder ${group.title}`}
                  style={styles.sectionBtn}
                >
                  <Ionicons name="ellipsis-horizontal" size={16} color={c.muted} />
                </Pressable>
              ) : null}
              <Ionicons name={isOpen ? 'chevron-up' : 'chevron-down'} size={18} color={c.muted} />
            </Pressable>
          );
        }}
        refreshControl={
          <RefreshControl
            refreshing={pulling}
            onRefresh={() => {
              loadOffline();
              setPulling(true);
              void refresh().finally(() => setPulling(false));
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
            onLongPress={() => setSheet({ job: item })}
          />
        )}
      />
      <FolderSheet
        visible={!!sheetProps}
        title={sheetProps?.title ?? ''}
        folders={names}
        current={sheetProps?.current}
        actions={sheetProps?.actions}
        pickLabel={sheetProps?.pickLabel}
        initialName={sheetProps?.initialName}
        onPick={(name) => sheetProps?.onPick(name)}
        onClose={() => setSheet(null)}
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
          <Text style={{ color: c.text, fontSize: 16, fontWeight: '500' }}>
            {job.name}
          </Text>
          {job.title ? (
            <Text style={{ color: c.muted }}>
              {job.title}
            </Text>
          ) : null}
          <View style={{ flexDirection: 'row', gap: 6, flexWrap: 'wrap' }}>
            <Badge text={STATUS_LABELS[job.status] ?? job.status} color={statusColor(c, job.status)} />
            <Badge text={`${job.done_pages}/${job.total_pages} hlm`} />
            {job.failed_pages ? <Badge text={`${job.failed_pages} gagal`} color={c.danger} /> : null}
            {offline ? <Badge text="offline" color={c.ok} /> : null}
            {job.prefetch ? <Badge text="disiapkan" color={c.accent} /> : null}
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
  sectionRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  sectionBtn: { width: 32, height: 32, alignItems: 'center', justifyContent: 'center' },
  folder: { flexDirection: 'row', alignItems: 'center', gap: 12, padding: 10, borderRadius: 18, marginTop: 10 },
  folderCover: { width: 40, height: 56, borderRadius: 8 },
});
