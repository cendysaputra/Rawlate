import { useCallback, useEffect, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import * as DocumentPicker from 'expo-document-picker';
import * as ImagePicker from 'expo-image-picker';
import { router, useFocusEffect } from 'expo-router';

import { Body, Button, Card, Chips, ErrorText, Field, Label, ProgressBar, Screen, Toggle, useColors } from '@/components/ui';
import { api, createJob, guessMime, LANG_LABELS } from '@/lib/api';
import { onPendingUpload, takePendingUpload, type PendingUpload } from '@/lib/pending';
import { isConfigured, useSettings } from '@/lib/settings';
import type { Honorifics, SourceLang, TitleInfo, UploadFile } from '@/lib/types';

const naturalCompare = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });

export default function UploadScreen() {
  const c = useColors();
  const { settings } = useSettings();
  const [files, setFiles] = useState<UploadFile[]>([]);
  const [origin, setOrigin] = useState<Omit<PendingUpload, 'files'> | null>(null);
  const [sourceLang, setSourceLang] = useState<SourceLang>(settings.sourceLang);
  const [honorifics, setHonorifics] = useState<Honorifics>(settings.honorifics);
  const [translateSfx, setTranslateSfx] = useState(settings.translateSfx);
  const [stitch, setStitch] = useState(false);
  const [title, setTitle] = useState('');
  const [name, setName] = useState('');
  const [instructions, setInstructions] = useState('');
  const [font, setFont] = useState(settings.font);
  const [fonts, setFonts] = useState<string[]>([]);
  const [titles, setTitles] = useState<TitleInfo[]>([]);
  const [progress, setProgress] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Ikuti default dari Pengaturan kalau berubah.
  useEffect(() => {
    setSourceLang(settings.sourceLang);
    setHonorifics(settings.honorifics);
    setTranslateSfx(settings.translateSfx);
    setFont(settings.font);
  }, [settings.sourceLang, settings.honorifics, settings.translateSfx, settings.font]);

  const consumePending = useCallback(() => {
    const p = takePendingUpload();
    if (!p) return;
    setFiles(p.files);
    setOrigin({ source: p.source, sourceUrl: p.sourceUrl, name: p.name });
    if (p.name) setName(p.name);
  }, []);

  useEffect(() => onPendingUpload(consumePending), [consumePending]);

  useFocusEffect(
    useCallback(() => {
      consumePending();
      if (!isConfigured(settings)) return;
      api.fonts(settings).then(setFonts).catch(() => undefined);
      api.titles(settings).then(setTitles).catch(() => undefined);
    }, [consumePending, settings]),
  );

  const addFiles = (more: UploadFile[]) => {
    setError(null);
    setFiles((prev) => {
      const seen = new Set(prev.map((f) => f.uri));
      return [...prev, ...more.filter((f) => !seen.has(f.uri))];
    });
  };

  const pickImages = async () => {
    const res = await ImagePicker.launchImageLibraryAsync({
      mediaTypes: ['images'],
      allowsMultipleSelection: true,
      orderedSelection: true,
      selectionLimit: 0,
      quality: 1,
    });
    if (res.canceled) return;
    addFiles(
      res.assets.map((a, i) => {
        const n = a.fileName ?? `halaman-${String(i + 1).padStart(3, '0')}.jpg`;
        return { uri: a.uri, name: n, type: a.mimeType ?? guessMime(n, 'image/jpeg') };
      }),
    );
  };

  const pickFiles = async () => {
    const res = await DocumentPicker.getDocumentAsync({
      multiple: true,
      copyToCacheDirectory: true,
      type: ['image/*', 'application/zip', 'application/x-cbz', 'application/vnd.comicbook+zip', 'application/octet-stream'],
    });
    if (res.canceled) return;
    const picked = res.assets.map((a) => ({ uri: a.uri, name: a.name, type: a.mimeType ?? guessMime(a.name) }));
    addFiles(picked.sort((a, b) => naturalCompare(a.name, b.name)));
  };

  const submit = async () => {
    setError(null);
    setProgress(0);
    try {
      const job = await createJob(
        settings,
        {
          files,
          source_lang: sourceLang,
          honorifics,
          translate_sfx: translateSfx,
          instructions: instructions.trim() || undefined,
          font: font || undefined,
          model: settings.model || undefined,
          title: title.trim() || undefined,
          name: name.trim() || undefined,
          source: origin?.source ?? 'upload',
          source_url: origin?.sourceUrl,
          stitch,
        },
        setProgress,
      );
      setFiles([]);
      setOrigin(null);
      setName('');
      setInstructions('');
      router.push({ pathname: '/job/[id]', params: { id: job.id } });
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setProgress(null);
    }
  };

  if (!isConfigured(settings)) {
    return (
      <Screen style={{ padding: 16 }}>
        <Card>
          <Body>Isi alamat server dan API key di Pengaturan dulu.</Body>
          <Button title="Buka Pengaturan" onPress={() => router.navigate('/settings')} />
        </Card>
      </Screen>
    );
  }

  const busy = progress !== null;
  const titleMatches = title
    ? titles.filter((t) => t.name.toLowerCase().includes(title.toLowerCase()) && t.name !== title).slice(0, 4)
    : [];

  return (
    <Screen>
      <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
        <Card>
          <Label>Halaman</Label>
          <View style={{ flexDirection: 'row', gap: 8 }}>
            <Button title="Dari galeri" kind="secondary" onPress={pickImages} style={{ flex: 1 }} disabled={busy} />
            <Button title="File / CBZ / ZIP" kind="secondary" onPress={pickFiles} style={{ flex: 1 }} disabled={busy} />
          </View>
          {origin?.source === 'share' ? <Body muted>Diterima dari menu Bagikan.</Body> : null}
          {origin?.source === 'browser' ? <Body muted>Dari browser: {origin.sourceUrl}</Body> : null}
          {files.length === 0 ? (
            <Body muted>Belum ada file. Urutan halaman mengikuti urutan pilih (galeri) atau nama file.</Body>
          ) : (
            <View style={{ gap: 4 }}>
              {files.map((f, i) => (
                <View key={f.uri} style={styles.fileRow}>
                  <Text style={{ color: c.muted, width: 28 }}>{i + 1}.</Text>
                  <Text style={{ color: c.text, flex: 1 }} numberOfLines={1}>
                    {f.name}
                  </Text>
                  <Pressable
                    accessibilityLabel={`Hapus ${f.name}`}
                    hitSlop={8}
                    onPress={() => setFiles((prev) => prev.filter((x) => x.uri !== f.uri))}
                  >
                    <Text style={{ color: c.danger, fontWeight: '700' }}>✕</Text>
                  </Pressable>
                </View>
              ))}
              <Pressable onPress={() => setFiles([])}>
                <Text style={{ color: c.muted, marginTop: 4 }}>Kosongkan</Text>
              </Pressable>
            </View>
          )}
        </Card>

        <Card>
          <Label>Bahasa sumber</Label>
          <Chips<SourceLang>
            value={sourceLang}
            onChange={setSourceLang}
            options={(['auto', 'ja', 'ko', 'zh', 'en'] as SourceLang[]).map((v) => ({ value: v, label: LANG_LABELS[v] }))}
          />
          <Label>Honorifik</Label>
          <Chips<Honorifics>
            value={honorifics}
            onChange={setHonorifics}
            options={[
              { value: 'keep', label: 'Pertahankan (-san, senpai)' },
              { value: 'adapt', label: 'Adaptasi (Kak, Pak)' },
            ]}
          />
          <Toggle
            label="Terjemahkan efek suara (SFX)"
            hint="Mati: SFX dibiarkan asli"
            value={translateSfx}
            onChange={setTranslateSfx}
          />
          <Toggle
            label="Webtoon terpotong: sambung dulu"
            hint="Untuk potongan pendek berlebar sama; jangan dipakai untuk halaman manga biasa"
            value={stitch}
            onChange={setStitch}
          />
        </Card>

        <Card>
          <Field label="Judul (untuk glosarium)" value={title} onChangeText={setTitle} placeholder="mis. Solo Leveling" />
          {titleMatches.length ? (
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
              {titleMatches.map((t) => (
                <Pressable key={t.id} onPress={() => setTitle(t.name)} style={[styles.suggest, { backgroundColor: c.chip }]}>
                  <Text style={{ color: c.text }}>{t.name}</Text>
                </Pressable>
              ))}
            </View>
          ) : null}
          <Field label="Nama chapter" value={name} onChangeText={setName} placeholder="Otomatis dari nama file" />
          <Field
            label="Instruksi tambahan untuk penerjemah"
            value={instructions}
            onChangeText={setInstructions}
            placeholder="mis. tokoh utama bicara kasar"
            multiline
            style={{ minHeight: 70, textAlignVertical: 'top' }}
          />
          {fonts.length ? (
            <>
              <Label>Font</Label>
              <Chips<string>
                value={font}
                onChange={setFont}
                options={[{ value: '', label: 'Bawaan' }, ...fonts.map((f) => ({ value: f, label: f.replace(/\.(ttf|otf|ttc)$/i, '') }))]}
              />
            </>
          ) : null}
        </Card>

        <ErrorText>{error}</ErrorText>
        {busy ? (
          <View style={{ gap: 6 }}>
            <Body muted>Mengunggah… {Math.round((progress ?? 0) * 100)}%</Body>
            <ProgressBar value={progress ?? 0} />
          </View>
        ) : null}
        <Button
          title={files.length ? `Terjemahkan ${files.length} file` : 'Pilih file dulu'}
          onPress={submit}
          disabled={files.length === 0}
          loading={busy}
        />
      </ScrollView>
    </Screen>
  );
}

const styles = StyleSheet.create({
  content: { padding: 16, gap: 14, paddingBottom: 40 },
  fileRow: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingVertical: 3 },
  suggest: { paddingHorizontal: 10, paddingVertical: 6, borderRadius: 14 },
});
