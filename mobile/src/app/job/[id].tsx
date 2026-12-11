import { useCallback, useEffect, useState } from 'react';
import { Alert, FlatList, Platform, StyleSheet, Text, View } from 'react-native';
import { File, Paths } from 'expo-file-system';
import { Stack, router, useLocalSearchParams } from 'expo-router';
import * as Sharing from 'expo-sharing';

import { Badge, Body, Button, Card, Chips, ErrorText, Label, ProgressBar, Screen, statusColor, useColors } from '@/components/ui';
import { api, authHeaders, LANG_LABELS, STATUS_LABELS, url } from '@/lib/api';
import { clockTime } from '@/lib/format';
import { usePolling } from '@/lib/hooks';
import { deleteOffline, offlineSupported, readOffline, saveOffline, type OfflineMeta } from '@/lib/offline';
import { useSettings } from '@/lib/settings';
import type { Job, PageInfo } from '@/lib/types';

const busyJob = (j?: Job) => !j || j.status === 'queued' || j.status === 'processing' || !!j.pages?.some((p) => p.rerender_pending);

function confirm(title: string, message: string): Promise<boolean> {
  if (Platform.OS === 'web') return Promise.resolve(globalThis.confirm?.(`${title}\n\n${message}`) ?? true);
  return new Promise((resolve) =>
    Alert.alert(title, message, [
      { text: 'Batal', style: 'cancel', onPress: () => resolve(false) },
      { text: 'Ya', style: 'destructive', onPress: () => resolve(true) },
    ]),
  );
}

export default function JobScreen() {
  const c = useColors();
  const { id } = useLocalSearchParams<{ id: string }>();
  const { settings } = useSettings();
  const { data: job, error, refresh } = usePolling(() => api.job(settings, id), {
    key: id,
    intervalMs: 2000,
    shouldPoll: busyJob,
  });
  const [offline, setOffline] = useState<OfflineMeta | null>(null);
  const [savingOffline, setSavingOffline] = useState<string | null>(null);
  const [fonts, setFonts] = useState<string[]>([]);
  const [actionError, setActionError] = useState<string | null>(null);
  const [exporting, setExporting] = useState(false);

  useEffect(() => {
    readOffline(id).then(setOffline).catch(() => undefined);
    api.fonts(settings).then(setFonts).catch(() => undefined);
  }, [id, settings]);

  const run = useCallback(
    async (fn: () => Promise<unknown>) => {
      setActionError(null);
      try {
        await fn();
        await refresh();
      } catch (e) {
        setActionError((e as Error).message);
      }
    },
    [refresh],
  );

  const retry = (page: PageInfo) => run(() => api.retryPage(settings, id, page.index));

  const remove = async () => {
    if (!(await confirm('Hapus chapter?', 'Hasil di server dihapus. Salinan offline juga dihapus.'))) return;
    await run(async () => {
      await api.deleteJob(settings, id);
      deleteOffline(id);
      router.back();
    });
  };

  const exportCbz = async () => {
    if (!job) return;
    setExporting(true);
    setActionError(null);
    try {
      const filename = `${job.name.replace(/[^\w.-]+/g, '_') || 'chapter'}.cbz`;
      if (Platform.OS === 'web') {
        const res = await fetch(url(settings, `/jobs/${id}/download`), { headers: authHeaders(settings) });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const blobUrl = URL.createObjectURL(await res.blob());
        const a = document.createElement('a');
        a.href = blobUrl;
        a.download = filename;
        a.click();
        URL.revokeObjectURL(blobUrl);
      } else {
        const target = new File(Paths.cache, filename);
        if (target.exists) target.delete();
        const file = await File.downloadFileAsync(url(settings, `/jobs/${id}/download`), target, {
          headers: authHeaders(settings),
        });
        await Sharing.shareAsync(file.uri, { mimeType: 'application/vnd.comicbook+zip', dialogTitle: filename });
      }
    } catch (e) {
      setActionError((e as Error).message);
    } finally {
      setExporting(false);
    }
  };

  const toggleOffline = async () => {
    if (!job) return;
    setActionError(null);
    if (offline) {
      deleteOffline(id);
      setOffline(null);
      return;
    }
    try {
      setSavingOffline('0%');
      const meta = await saveOffline(settings, job, (d, t) => setSavingOffline(`${Math.round((d / t) * 100)}%`));
      setOffline(meta);
    } catch (e) {
      setActionError((e as Error).message);
    } finally {
      setSavingOffline(null);
    }
  };

  if (!job) {
    return (
      <Screen style={{ padding: 16 }}>
        {error ? <ErrorText>{error}</ErrorText> : <Body muted>Memuat…</Body>}
      </Screen>
    );
  }

  const finished = job.status === 'done' || job.status === 'failed';
  const editsPending = job.pages?.some((p) => p.rerender_pending);

  return (
    <Screen>
      <Stack.Screen options={{ title: job.name }} />
      <FlatList
        data={job.pages ?? []}
        keyExtractor={(p) => String(p.index)}
        contentContainerStyle={{ padding: 16, gap: 8, paddingBottom: 40 }}
        ListHeaderComponent={
          <View style={{ gap: 12, marginBottom: 6 }}>
            <Card>
              <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
                <Badge text={STATUS_LABELS[job.status] ?? job.status} color={statusColor(c, job.status)} />
                <Body muted>
                  {job.done_pages}/{job.total_pages} selesai{job.failed_pages ? ` · ${job.failed_pages} gagal` : ''}
                </Body>
              </View>
              <ProgressBar value={job.progress} />
              <Body muted>
                {LANG_LABELS[job.options.source_lang]} · honorifik {job.options.honorifics === 'keep' ? 'dipertahankan' : 'diadaptasi'}
                {job.options.translate_sfx ? ' · SFX diterjemahkan' : ''}
                {job.title ? ` · ${job.title}` : ''}
              </Body>
              {job.source_url ? <Body muted>Sumber: {job.source_url}</Body> : null}
              {job.quota_wait_until ? (
                <Body muted>Kuota LLM harian habis; terjemahan lanjut otomatis pukul {clockTime(job.quota_wait_until)}.</Body>
              ) : null}
              {job.stage === 'fetching' ? <Body muted>Server sedang membuka link…</Body> : null}
              {job.stage === 'downloading' ? <Body muted>Server sedang mengunduh gambar chapter…</Body> : null}
              {job.fetch_error ? (
                job.status === 'failed' ? <ErrorText>{job.fetch_error}</ErrorText> : <Body muted>{job.fetch_error}</Body>
              ) : null}
              {editsPending ? <Body muted>Render ulang setelah edit sedang berjalan…</Body> : null}
              {error ? <ErrorText>{error}</ErrorText> : null}
            </Card>

            <View style={styles.actions}>
              <Button
                title="Baca"
                onPress={() => router.push({ pathname: '/reader/[id]', params: { id } })}
                disabled={job.done_pages === 0}
                style={{ flex: 1 }}
              />
              <Button title="Unduh CBZ" kind="secondary" onPress={exportCbz} loading={exporting} disabled={!finished || !!editsPending} style={{ flex: 1 }} />
            </View>
            <View style={styles.actions}>
              {offlineSupported ? (
                <Button
                  title={savingOffline ? `Menyimpan ${savingOffline}` : offline ? 'Hapus offline' : 'Simpan offline'}
                  kind="secondary"
                  onPress={toggleOffline}
                  disabled={!!savingOffline || (!offline && job.done_pages === 0)}
                  style={{ flex: 1 }}
                />
              ) : null}
              <Button title="Hapus" kind="danger" onPress={remove} style={{ flex: 1 }} />
            </View>
            {offline ? <Body muted>Tersimpan offline {new Date(offline.savedAt).toLocaleString()}.</Body> : null}

            {fonts.length > 0 && finished ? (
              <Card>
                <Label>Font chapter ini</Label>
                <Chips<string>
                  value={job.options.font ?? ''}
                  onChange={(f) => run(() => api.changeFont(settings, id, f || null))}
                  options={[{ value: '', label: 'Bawaan' }, ...fonts.map((f) => ({ value: f, label: f.replace(/\.(ttf|otf|ttc)$/i, '') }))]}
                />
                <Body muted>Mengganti font merender ulang semua halaman tanpa memanggil LLM lagi.</Body>
              </Card>
            ) : null}
            <ErrorText>{actionError}</ErrorText>
            <Label>Halaman</Label>
          </View>
        }
        renderItem={({ item }) => (
          <Card style={styles.pageRow}>
            <Text style={{ color: c.text, width: 36, fontWeight: '700' }}>{item.index}</Text>
            <View style={{ flex: 1, gap: 2 }}>
              <Text style={{ color: c.text }} numberOfLines={1}>
                {item.name}
              </Text>
              <Text style={{ color: statusColor(c, item.status), fontSize: 12 }}>
                {STATUS_LABELS[item.status]}
                {item.seconds != null ? ` · ${item.seconds}s` : ''}
                {item.from_cache ? ' · cache' : ''}
                {item.edited ? ' · diedit' : ''}
                {item.rerender_pending ? ' · render ulang…' : ''}
              </Text>
              {item.error ? (
                <Text style={{ color: c.danger, fontSize: 12 }} numberOfLines={3}>
                  {item.error}
                </Text>
              ) : null}
            </View>
            {item.status === 'failed' ? <Button title="Ulangi" small kind="secondary" onPress={() => retry(item)} /> : null}
            {item.status === 'done' ? (
              <Button
                title="Edit"
                small
                kind="secondary"
                onPress={() => router.push({ pathname: '/edit/[id]/[index]', params: { id, index: String(item.index) } })}
              />
            ) : null}
          </Card>
        )}
      />
    </Screen>
  );
}

const styles = StyleSheet.create({
  actions: { flexDirection: 'row', gap: 8 },
  pageRow: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 10 },
});
