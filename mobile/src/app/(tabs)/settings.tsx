import { useCallback, useEffect, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { router, useFocusEffect } from 'expo-router';

import { Body, Button, Card, Chips, ErrorText, Field, Label, Screen, Toggle, useColors } from '@/components/ui';
import { api, LANG_LABELS } from '@/lib/api';
import { clockTime, megabytes } from '@/lib/format';
import { clearImageCache } from '@/lib/cleanup';
import { normalizeServerUrl, useSettings } from '@/lib/settings';
import type { Health, Honorifics, ReaderMode, SourceLang, TitleInfo } from '@/lib/types';

export default function SettingsScreen() {
  const c = useColors();
  const { settings, update } = useSettings();
  const [serverUrl, setServerUrl] = useState(settings.serverUrl);
  const [apiKey, setApiKey] = useState(settings.apiKey);
  const [model, setModel] = useState(settings.model);
  const [health, setHealth] = useState<Health | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [testing, setTesting] = useState(false);
  const [titles, setTitles] = useState<TitleInfo[]>([]);
  const [newTitle, setNewTitle] = useState('');
  const [cacheNote, setCacheNote] = useState<string | null>(null);

  useEffect(() => {
    setServerUrl(settings.serverUrl);
    setApiKey(settings.apiKey);
    setModel(settings.model);
  }, [settings.serverUrl, settings.apiKey, settings.model]);

  const loadTitles = useCallback(() => {
    if (!settings.serverUrl || !settings.apiKey) return;
    api.titles(settings).then(setTitles).catch(() => undefined);
  }, [settings]);

  useFocusEffect(loadTitles);

  const saveAndTest = async () => {
    setTesting(true);
    setError(null);
    setHealth(null);
    const conn = { serverUrl: normalizeServerUrl(serverUrl), apiKey: apiKey.trim() };
    try {
      await update({ serverUrl: conn.serverUrl, apiKey: conn.apiKey, model: model.trim() });
      const h = await api.health(conn);
      setHealth(h);
      // Verify API key
      await api.fonts(conn);
      loadTitles();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setTesting(false);
    }
  };

  const addTitle = async () => {
    if (!newTitle.trim()) return;
    try {
      await api.createTitle(settings, newTitle.trim());
      setNewTitle('');
      loadTitles();
    } catch (e) {
      setError((e as Error).message);
    }
  };

  return (
    <Screen>
      <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
        <Card>
          <Label>Server</Label>
          <Field
            label="Alamat backend"
            value={serverUrl}
            onChangeText={setServerUrl}
            placeholder="http://192.168.1.10:8000"
            autoCapitalize="none"
            autoCorrect={false}
            keyboardType="url"
          />
          <Field
            label="API key (sama dengan API_KEY di backend/.env)"
            value={apiKey}
            onChangeText={setApiKey}
            placeholder="kunci rahasia"
            autoCapitalize="none"
            autoCorrect={false}
            secureTextEntry
          />
          <Field
            label="Model LLM (kosong = default server; bisa juga provider:model)"
            value={model}
            onChangeText={setModel}
            placeholder={health?.llm?.model ?? 'claude-opus-5-5'}
            autoCapitalize="none"
            autoCorrect={false}
          />
          <Button title="Simpan & tes koneksi" onPress={saveAndTest} loading={testing} />
          <ErrorText>{error}</ErrorText>
          {health && !error ? (
            <View style={{ gap: 2 }}>
              <Text style={{ color: c.ok, fontWeight: '700' }}>Terhubung · backend v{health.version}</Text>
              {health.llm && health.gpu && health.queue ? (
                <>
                  <Body muted>
                    LLM: {health.llm.provider} / {health.llm.model}
                  </Body>
                  <Body muted>
                    GPU: {health.gpu.enabled ? (health.gpu.name ?? 'aktif') : 'tidak dipakai (CPU)'} · antrean{' '}
                    {health.queue.pending_pages} halaman
                  </Body>
                  {health.quota?.daily_limit ? (
                    <Body muted>
                      Kuota LLM hari ini: {health.quota.used_today}/{health.quota.daily_limit} halaman
                      {health.quota.exhausted ? ` · habis, lanjut pukul ${clockTime(health.quota.resets_at)}` : ''}
                    </Body>
                  ) : null}
                  {health.storage ? (
                    health.storage.low ? (
                      <ErrorText>
                        Ruang server hampir penuh: sisa {megabytes(health.storage.free_mb)} dari{' '}
                        {megabytes(health.storage.total_mb)}. Hapus chapter lama atau atur JOB_RETENTION_DAYS.
                      </ErrorText>
                    ) : (
                      <Body muted>
                        Ruang server: sisa {megabytes(health.storage.free_mb)} dari {megabytes(health.storage.total_mb)}
                      </Body>
                    )
                  ) : null}
                </>
              ) : null}
            </View>
          ) : null}
        </Card>

        <Card>
          <Label>Default terjemahan</Label>
          <Body muted>Bahasa sumber</Body>
          <Chips<SourceLang>
            value={settings.sourceLang}
            onChange={(v) => update({ sourceLang: v })}
            options={(['auto', 'ja', 'ko', 'zh', 'en'] as SourceLang[]).map((v) => ({ value: v, label: LANG_LABELS[v] }))}
          />
          <Body muted>Honorifik</Body>
          <Chips<Honorifics>
            value={settings.honorifics}
            onChange={(v) => update({ honorifics: v })}
            options={[
              { value: 'keep', label: 'Pertahankan' },
              { value: 'adapt', label: 'Adaptasi' },
            ]}
          />
          <Toggle label="Terjemahkan SFX" value={settings.translateSfx} onChange={(v) => update({ translateSfx: v })} />
        </Card>

        <Card>
          <Label>Reader</Label>
          <Chips<ReaderMode>
            value={settings.readerMode}
            onChange={(v) => update({ readerMode: v })}
            options={[
              { value: 'vertical', label: 'Webtoon (vertikal)' },
              { value: 'rtl', label: 'Manga (kanan→kiri)' },
              { value: 'ltr', label: 'Kiri→kanan' },
            ]}
          />
        </Card>

        <Card>
          <Label>Glosarium per judul</Label>
          {titles.length === 0 ? <Body muted>Belum ada judul.</Body> : null}
          {titles.map((t) => (
            <Pressable
              key={t.id}
              onPress={() => router.push({ pathname: '/glossary/[titleId]', params: { titleId: String(t.id), name: t.name } })}
              style={[styles.titleRow, { borderColor: c.border }]}
            >
              <Text style={{ color: c.text, flex: 1, fontSize: 15 }}>{t.name}</Text>
              <Text style={{ color: c.muted }}>
                {t.terms} istilah · {t.chapters} ch
              </Text>
            </Pressable>
          ))}
          <View style={{ flexDirection: 'row', gap: 8, alignItems: 'flex-end' }}>
            <View style={{ flex: 1 }}>
              <Field value={newTitle} onChangeText={setNewTitle} placeholder="Judul baru" />
            </View>
            <Button title="Tambah" kind="secondary" onPress={addTitle} disabled={!newTitle.trim()} />
          </View>
        </Card>

        <Card>
          <Label>Penyimpanan</Label>
          <Body muted>Hapus gambar yang tersimpan sementara di perangkat. Chapter offline tidak ikut terhapus.</Body>
          <Button
            title="Hapus cache gambar"
            kind="secondary"
            onPress={() => {
              clearImageCache()
                .then(() => setCacheNote('Cache dihapus.'))
                .catch((e: Error) => setCacheNote(e.message));
            }}
          />
          {cacheNote ? <Body muted>{cacheNote}</Body> : null}
        </Card>

        <Body muted style={{ fontSize: 12 }}>
          Untuk pemakaian pribadi. Jangan sebarkan hasil terjemahan (hak cipta).
        </Body>
      </ScrollView>
    </Screen>
  );
}

const styles = StyleSheet.create({
  content: { padding: 16, gap: 14, paddingBottom: 40 },
  titleRow: { flexDirection: 'row', alignItems: 'center', paddingVertical: 10, borderBottomWidth: StyleSheet.hairlineWidth },
});
