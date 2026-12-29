import { useCallback, useEffect, useState, type ComponentProps } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import Ionicons from '@expo/vector-icons/Ionicons';
import * as DocumentPicker from 'expo-document-picker';
import * as ImagePicker from 'expo-image-picker';
import { router, useFocusEffect } from 'expo-router';

import { Body, Button, Card, Chips, ErrorText, Field, Label, ProgressBar, Screen, Section, Select, Toggle, useColors } from '@/components/ui';
import { api, createJob, guessMime, LANG_LABELS } from '@/lib/api';
import { notifyWhenDone } from '@/lib/notify';
import { onPendingUpload, takePendingUpload, type PendingUpload } from '@/lib/pending';
import { isConfigured, useSettings } from '@/lib/settings';
import type { Honorifics, SourceLang, TitleInfo, UploadFile } from '@/lib/types';

const naturalCompare = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });

/** The picked name with the extension of the file it points to (a converted HEIC keeps its old name). */
function nameLikeFile(name: string, uri: string): string {
  const ext = uri.split(/[?#]/)[0].split('/').pop()?.match(/\.([a-z0-9]+)$/i)?.[1];
  if (!ext) return name;
  const dot = name.lastIndexOf('.');
  const base = dot > 0 ? name.slice(0, dot) : name;
  return `${base}.${ext.toLowerCase()}`;
}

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

  // Sync defaults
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
      // iPhone photos are HEIC, which the server does not take: ask iOS for a JPEG copy
      preferredAssetRepresentationMode: ImagePicker.UIImagePickerPreferredAssetRepresentationMode.Compatible,
    });
    if (res.canceled) return;
    addFiles(
      res.assets.map((a, i) => {
        const n = nameLikeFile(a.fileName ?? `halaman-${String(i + 1).padStart(3, '0')}.jpg`, a.uri);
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
      void notifyWhenDone(job, settings.serverUrl);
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
          <Body>Isi API key di Pengaturan dulu.</Body>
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
        <Section title="Halaman">
          <View style={{ flexDirection: 'row', gap: 10 }}>
            <PickTile icon="images-outline" label="Galeri" onPress={pickImages} disabled={busy} />
            <PickTile icon="folder-open-outline" label="File / CBZ / ZIP" onPress={pickFiles} disabled={busy} />
          </View>
          {origin?.source === 'share' ? <Body muted>Dari menu Bagikan</Body> : null}
          {origin?.source === 'browser' ? (
            <Body muted style={{ fontSize: 13 }}>
              Dari browser: {origin.sourceUrl}
            </Body>
          ) : null}
          {files.length === 0 ? null : (
            <View style={{ gap: 2 }}>
              <View style={styles.listHead}>
                <Text style={{ color: c.text, fontWeight: '500' }}>{files.length} file</Text>
                <Pressable onPress={() => setFiles([])} hitSlop={8}>
                  <Text style={{ color: c.muted, fontSize: 13 }}>Kosongkan</Text>
                </Pressable>
              </View>
              {files.map((f, i) => (
                <View key={f.uri} style={styles.fileRow}>
                  <Text style={{ color: c.muted, width: 26, fontSize: 13 }}>{i + 1}</Text>
                  <Text style={{ color: c.text, flex: 1 }}>
                    {f.name}
                  </Text>
                  <Pressable
                    accessibilityLabel={`Hapus ${f.name}`}
                    hitSlop={8}
                    onPress={() => setFiles((prev) => prev.filter((x) => x.uri !== f.uri))}
                  >
                    <Ionicons name="close" size={18} color={c.muted} />
                  </Pressable>
                </View>
              ))}
            </View>
          )}
        </Section>

        <Section title="Terjemahan">
          <Select<SourceLang>
            label="Bahasa sumber"
            value={sourceLang}
            onChange={setSourceLang}
            options={(['auto', 'ja', 'ko', 'zh', 'en'] as SourceLang[]).map((v) => ({ value: v, label: LANG_LABELS[v] }))}
          />
          <Label>Honorifik</Label>
          <Chips<Honorifics>
            value={honorifics}
            onChange={setHonorifics}
            options={[
              { value: 'keep', label: 'Pertahankan' },
              { value: 'adapt', label: 'Adaptasi' },
            ]}
          />
          <Toggle label="Terjemahkan SFX" value={translateSfx} onChange={setTranslateSfx} />
          <Toggle label="Sambung potongan webtoon" value={stitch} onChange={setStitch} />
        </Section>

        <Section title="Detail">
          <Field label="Judul" value={title} onChangeText={setTitle} placeholder="mis. Solo Leveling" />
          {titleMatches.length ? (
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
              {titleMatches.map((t) => (
                <Pressable key={t.id} onPress={() => setTitle(t.name)} style={[styles.suggest, { backgroundColor: c.card }]}>
                  <Text style={{ color: c.text }}>{t.name}</Text>
                </Pressable>
              ))}
            </View>
          ) : null}
          <Field label="Nama chapter" value={name} onChangeText={setName} placeholder="Otomatis dari nama file" />
          <Field
            label="Instruksi tambahan"
            value={instructions}
            onChangeText={setInstructions}
            placeholder="mis. tokoh utama bicara kasar"
            multiline
            style={{ minHeight: 70, textAlignVertical: 'top' }}
          />
          {fonts.length ? (
            <Select<string>
              label="Font"
              value={font}
              onChange={setFont}
              options={[{ value: '', label: 'Bawaan' }, ...fonts.map((f) => ({ value: f, label: f.replace(/\.(ttf|otf|ttc)$/i, '') }))]}
            />
          ) : null}
        </Section>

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

function PickTile({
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
    <Pressable
      onPress={onPress}
      disabled={disabled}
      accessibilityRole="button"
      style={({ pressed }) => [styles.tile, { backgroundColor: c.surface, opacity: disabled ? 0.45 : pressed ? 0.8 : 1 }]}
    >
      <View style={[styles.tileIcon, { backgroundColor: c.brand }]}>
        <Ionicons name={icon} size={20} color={c.brandInk} />
      </View>
      <Text style={{ color: c.text, fontWeight: '500', fontSize: 13, textAlign: 'center' }}>{label}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  content: { padding: 16, gap: 22, paddingBottom: 40 },
  listHead: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4 },
  fileRow: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingVertical: 5 },
  tile: { flex: 1, alignItems: 'center', gap: 8, paddingVertical: 18, paddingHorizontal: 10, borderRadius: 18 },
  tileIcon: { width: 40, height: 40, borderRadius: 20, alignItems: 'center', justifyContent: 'center' },
  suggest: { paddingHorizontal: 10, paddingVertical: 6, borderRadius: 14, maxWidth: '100%' },
});
