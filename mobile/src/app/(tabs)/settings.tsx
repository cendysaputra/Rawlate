import { useCallback, useEffect, useState } from 'react';
import { Alert, Platform, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import Ionicons from '@expo/vector-icons/Ionicons';
import { router, useFocusEffect } from 'expo-router';

import { Body, Button, Chips, ErrorText, Field, Label, Screen, Section, Select, Toggle, useColors } from '@/components/ui';
import { api, LANG_LABELS } from '@/lib/api';
import { clockTime, megabytes } from '@/lib/format';
import { chapterCacheStats, clearChapterCache, loadChapterCache, trimChapterCache } from '@/lib/chapterCache';
import { clearImageCache } from '@/lib/cleanup';
import { isInsecureRemoteUrl } from '@/lib/serverUrl';
import { normalizeServerUrl, useSettings } from '@/lib/settings';
import type { Health, Honorifics, ReaderMode, SourceLang, TitleInfo } from '@/lib/types';

const INSECURE_TITLE = 'Koneksi tidak terenkripsi';
const INSECURE_MESSAGE =
  'Alamat ini memakai http:// dan bukan alamat jaringan lokal, jadi API key dan gambar dikirim tanpa enkripsi ' +
  'dan bisa dibaca orang lain di jaringan. Pakai https:// jika server mendukungnya. Tetap simpan?';

/** Ask before saving an http:// address outside the local network. */
function confirmInsecure(): Promise<boolean> {
  if (Platform.OS === 'web') return Promise.resolve(globalThis.confirm?.(`${INSECURE_TITLE}\n\n${INSECURE_MESSAGE}`) ?? false);
  return new Promise((resolve) =>
    Alert.alert(
      INSECURE_TITLE,
      INSECURE_MESSAGE,
      [
        { text: 'Batal', style: 'cancel', onPress: () => resolve(false) },
        { text: 'Tetap simpan', style: 'destructive', onPress: () => resolve(true) },
      ],
      { cancelable: true, onDismiss: () => resolve(false) },
    ),
  );
}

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
  const [phoneCache, setPhoneCache] = useState<{ chapters: number; mb: number } | null>(null);

  const loadPhoneCache = useCallback(() => {
    loadChapterCache()
      .then(() => setPhoneCache(chapterCacheStats()))
      .catch(() => setPhoneCache(null));
  }, []);
  useFocusEffect(loadPhoneCache);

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
    const conn = { serverUrl: normalizeServerUrl(serverUrl), apiKey: apiKey.trim() };
    if (isInsecureRemoteUrl(conn.serverUrl) && !(await confirmInsecure())) return;
    setTesting(true);
    setError(null);
    setHealth(null);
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
        <Section title="Server">
          <Field
            label="Alamat server"
            value={serverUrl}
            onChangeText={setServerUrl}
            placeholder="https://alamat-server"
            autoCapitalize="none"
            autoCorrect={false}
            keyboardType="url"
            secret
          />
          <Field
            label="API key"
            value={apiKey}
            onChangeText={setApiKey}
            placeholder="kunci rahasia"
            autoCapitalize="none"
            autoCorrect={false}
            secret
          />
          <Field
            label="Model (opsional)"
            value={model}
            onChangeText={setModel}
            placeholder={health?.llm?.model ?? 'default server'}
            autoCapitalize="none"
            autoCorrect={false}
          />
          <Button title="Simpan & tes koneksi" onPress={saveAndTest} loading={testing} />
          <ErrorText>{error}</ErrorText>
          {health && !error ? (
            <View style={{ gap: 2 }}>
              <Text style={{ color: c.ok, fontWeight: '500' }}>Terhubung · backend v{health.version}</Text>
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
                  {health.cache?.pages ? (
                    <Body muted>
                      Cache server: {health.cache.pages} halaman ({megabytes(health.cache.size_mb)}), dipakai ulang{' '}
                      {health.cache.reused} kali tanpa LLM
                    </Body>
                  ) : null}
                </>
              ) : null}
            </View>
          ) : null}
        </Section>

        <Section title="Terjemahan">
          <Select<SourceLang>
            label="Bahasa sumber"
            value={settings.sourceLang}
            onChange={(v) => update({ sourceLang: v })}
            options={(['auto', 'ja', 'ko', 'zh', 'en'] as SourceLang[]).map((v) => ({ value: v, label: LANG_LABELS[v] }))}
          />
          <Label>Honorifik</Label>
          <Chips<Honorifics>
            value={settings.honorifics}
            onChange={(v) => update({ honorifics: v })}
            options={[
              { value: 'keep', label: 'Pertahankan' },
              { value: 'adapt', label: 'Adaptasi' },
            ]}
          />
          <Toggle label="Terjemahkan SFX" value={settings.translateSfx} onChange={(v) => update({ translateSfx: v })} />
        </Section>

        <Section title="Reader">
          <Chips<ReaderMode>
            value={settings.readerMode}
            onChange={(v) => update({ readerMode: v })}
            options={[
              { value: 'vertical', label: 'Webtoon' },
              { value: 'rtl', label: 'Manga' },
              { value: 'ltr', label: 'Buku' },
            ]}
          />
        </Section>

        <Section title="Browser">
          <Toggle
            label="Blokir iklan"
            hint="Tahan pop-up, redirect ke situs lain, dan slot iklan di browser dalam app."
            value={settings.adBlock}
            onChange={(v) => update({ adBlock: v })}
          />
        </Section>

        <Section title="Chapter berikutnya">
          <Toggle
            label="Siapkan chapter berikutnya"
            hint="Selagi kamu baca, chapter berikutnya diterjemahkan di server. Giliran chapter yang sedang dibaca tetap duluan; kuota LLM ikut terpakai."
            value={settings.prefetchNext}
            onChange={(v) => update({ prefetchNext: v })}
          />
          {health?.prefetch && !health.prefetch.enabled ? (
            <Body muted>Server ini mematikan chapter yang disiapkan duluan (PREFETCH_ENABLED).</Body>
          ) : null}
          {health?.prefetch?.enabled && health.prefetch.queued ? (
            <Body muted>
              Sedang disiapkan: {health.prefetch.queued} dari maksimal {health.prefetch.max_queued} chapter.
            </Body>
          ) : null}
        </Section>

        <Section title="Glosarium">
          {titles.length === 0 ? <Body muted>Belum ada judul.</Body> : null}
          {titles.map((t) => (
            <Pressable
              key={t.id}
              onPress={() => router.push({ pathname: '/glossary/[titleId]', params: { titleId: String(t.id), name: t.name } })}
              style={styles.titleRow}
            >
              <Text style={{ color: c.text, flex: 1, fontSize: 15 }}>{t.name}</Text>
              <Text style={{ color: c.muted, fontSize: 13 }}>
                {t.terms} istilah{t.learned ? ` (${t.learned} otomatis)` : ''} · {t.chapters} ch
              </Text>
              <Ionicons name="chevron-forward" size={16} color={c.muted} />
            </Pressable>
          ))}
          <View style={{ flexDirection: 'row', gap: 8, alignItems: 'center' }}>
            <View style={{ flex: 1 }}>
              <Field value={newTitle} onChangeText={setNewTitle} placeholder="Judul baru" />
            </View>
            <Button title="Tambah" onPress={addTitle} disabled={!newTitle.trim()} />
          </View>
        </Section>

        <Section title="Penyimpanan">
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
          <Body muted>
            Terjemahan di HP: {phoneCache?.chapters ?? 0} chapter ({megabytes(Math.round(phoneCache?.mb ?? 0))}). Chapter
            yang pernah dibaca langsung tampil tanpa menunggu server.
          </Body>
          <Toggle
            label="Simpan terjemahan di HP"
            hint="Halaman terjemahan disimpan di folder cache HP. Yang paling lama tidak dibuka dihapus duluan."
            value={settings.cacheTranslations}
            onChange={(v) => update({ cacheTranslations: v })}
          />
          {settings.cacheTranslations ? (
            <Chips<string>
              value={String(settings.cacheLimitMb)}
              onChange={(v) => {
                const mb = Number(v);
                void update({ cacheLimitMb: mb });
                trimChapterCache(mb);
                setPhoneCache(chapterCacheStats());
              }}
              options={[100, 300, 1000].map((mb) => ({ value: String(mb), label: `Maks ${megabytes(mb)}` }))}
            />
          ) : null}
          <Button
            title="Hapus terjemahan di HP"
            kind="secondary"
            disabled={!phoneCache?.chapters}
            onPress={() => {
              clearChapterCache();
              setPhoneCache({ chapters: 0, mb: 0 });
            }}
          />
        </Section>

      </ScrollView>
    </Screen>
  );
}

const styles = StyleSheet.create({
  content: { padding: 16, gap: 22, paddingBottom: 40 },
  titleRow: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 8 },
});
