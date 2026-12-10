import { useCallback, useEffect, useMemo, useState } from 'react';
import { KeyboardAvoidingView, Platform, ScrollView, StyleSheet, Text, View } from 'react-native';
import { Stack, router, useLocalSearchParams } from 'expo-router';

import { PageImage } from '@/components/PageImage';
import { ZoomableView } from '@/components/ZoomableView';
import { Body, Button, Card, Chips, ErrorText, Field, Label, Screen, useColors } from '@/components/ui';
import { api, authHeaders, originalImageUrl, pageImageUrl } from '@/lib/api';
import { usePolling } from '@/lib/hooks';
import { useSettings } from '@/lib/settings';
import type { Region } from '@/lib/types';

type View_ = 'result' | 'original';

/**
 * Fase 4: edit terjemahan per balon. Simpan → backend render ulang halaman (tanpa LLM),
 * layar ini menunggu versi gambar berubah lalu menampilkan hasil baru.
 */
export default function EditPageScreen() {
  const c = useColors();
  const { id, index: indexParam } = useLocalSearchParams<{ id: string; index: string }>();
  const index = Number(indexParam);
  const { settings } = useSettings();
  const headers = useMemo(() => authHeaders(settings), [settings]);
  const [drafts, setDrafts] = useState<Record<number, string>>({});
  const [regions, setRegions] = useState<Region[] | null>(null);
  const [view, setView] = useState<View_>('result');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const { data: job, refresh } = usePolling(() => api.job(settings, id), {
    key: `${id}/${index}`,
    intervalMs: 1500,
    shouldPoll: (j) => !!j?.pages?.find((p) => p.index === index)?.rerender_pending,
  });
  const page = job?.pages?.find((p) => p.index === index);

  const loadText = useCallback(() => {
    api
      .pageText(settings, id, index)
      .then((t) => {
        setRegions(t.regions);
        setDrafts(Object.fromEntries(t.regions.map((r) => [r.id, r.translation])));
      })
      .catch((e: Error) => setError(e.message));
  }, [settings, id, index]);

  useEffect(loadText, [loadText]);

  const changed = (regions ?? []).filter((r) => (drafts[r.id] ?? '') !== r.translation);

  const save = async () => {
    setSaving(true);
    setError(null);
    try {
      const res = await api.updatePageText(
        settings,
        id,
        index,
        changed.map((r) => ({ id: r.id, translation: drafts[r.id] ?? '' })),
      );
      setRegions(res.regions);
      setDrafts(Object.fromEntries(res.regions.map((r) => [r.id, r.translation])));
      setView('result');
      await refresh();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSaving(false);
    }
  };

  const uri =
    view === 'original' ? originalImageUrl(settings, id, index) : pageImageUrl(settings, id, index, page?.version);
  const total = job?.total_pages ?? 0;

  const go = (target: number) =>
    router.replace({ pathname: '/edit/[id]/[index]', params: { id, index: String(target) } });

  return (
    <Screen>
      <Stack.Screen options={{ title: `Edit halaman ${index}${total ? `/${total}` : ''}` }} />
      <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <View style={[styles.preview, { backgroundColor: '#000' }]}>
          <ZoomableView>
            <PageImage uri={uri} headers={headers} />
          </ZoomableView>
          {page?.rerender_pending ? (
            <View style={styles.overlay} pointerEvents="none">
              <Text style={{ color: '#fff', fontWeight: '700' }}>Merender ulang…</Text>
            </View>
          ) : null}
        </View>
        <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
            <View style={{ flex: 1 }}>
              <Chips<View_>
                value={view}
                onChange={setView}
                options={[
                  { value: 'result', label: 'Hasil' },
                  { value: 'original', label: 'Asli' },
                ]}
              />
            </View>
            <Button title="‹" small kind="secondary" onPress={() => go(index - 1)} disabled={index <= 1} />
            <Button title="›" small kind="secondary" onPress={() => go(index + 1)} disabled={!total || index >= total} />
          </View>
          <Body muted>Pinch untuk zoom. Kosongkan terjemahan untuk membiarkan teks asli (mis. SFX).</Body>
          <ErrorText>{error}</ErrorText>
          {regions === null ? <Body muted>Memuat teks…</Body> : null}
          {regions?.length === 0 ? <Body muted>Tidak ada balon teks terdeteksi di halaman ini.</Body> : null}
          {regions?.map((r) => (
            <Card key={r.id} style={{ gap: 6 }}>
              <Label>Balon {r.id + 1}</Label>
              <Text style={{ color: c.muted, fontSize: 15 }} selectable>
                {r.text}
              </Text>
              <Field
                value={drafts[r.id] ?? ''}
                onChangeText={(t) => setDrafts((d) => ({ ...d, [r.id]: t }))}
                multiline
                placeholder="(dibiarkan asli)"
                style={{ minHeight: 44, textAlignVertical: 'top' }}
              />
            </Card>
          ))}
          <Button
            title={changed.length ? `Simpan ${changed.length} perubahan & render ulang` : 'Belum ada perubahan'}
            onPress={save}
            disabled={changed.length === 0 || !!page?.rerender_pending}
            loading={saving}
          />
        </ScrollView>
      </KeyboardAvoidingView>
    </Screen>
  );
}

const styles = StyleSheet.create({
  preview: { height: '45%' },
  overlay: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(0,0,0,0.45)',
  },
  content: { padding: 16, gap: 12, paddingBottom: 60 },
});
