import { useCallback, useEffect, useMemo, useState } from 'react';
import { FlatList, Pressable, StyleSheet, Text, View } from 'react-native';
import { useLocalSearchParams } from 'expo-router';

import { Badge, Body, Button, Card, ErrorText, Field, Screen, useColors } from '@/components/ui';
import { api } from '@/lib/api';
import { filterEntries, learnedCount, sortEntries } from '@/lib/glossary';
import { useSettings } from '@/lib/settings';
import type { GlossaryEntry } from '@/lib/types';

export default function GlossaryScreen() {
  const c = useColors();
  const { titleId, name } = useLocalSearchParams<{ titleId: string; name?: string }>();
  const id = Number(titleId);
  const { settings } = useSettings();
  const [items, setItems] = useState<GlossaryEntry[]>([]);
  const [source, setSource] = useState('');
  const [target, setTarget] = useState('');
  const [note, setNote] = useState('');
  const [query, setQuery] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const load = useCallback(() => {
    api
      .glossary(settings, id)
      .then(setItems)
      .catch((e: Error) => setError(e.message));
  }, [settings, id]);

  useEffect(load, [load]);

  const shown = useMemo(() => filterEntries(sortEntries(items), query), [items, query]);
  const learned = learnedCount(items);
  const [forgetting, setForgetting] = useState(false);

  /** Two taps: the first asks, the second forgets every learned name. */
  const forget = async () => {
    if (!forgetting) {
      setForgetting(true);
      return;
    }
    setForgetting(false);
    try {
      await api.clearLearned(settings, id);
      load();
    } catch (e) {
      setError((e as Error).message);
    }
  };

  const save = async () => {
    setSaving(true);
    setError(null);
    try {
      await api.putGlossary(settings, id, { source: source.trim(), target: target.trim(), note: note.trim() || null });
      setSource('');
      setTarget('');
      setNote('');
      load();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSaving(false);
    }
  };

  /** Keep a learned name as it is: it becomes the user's term. */
  const confirm = async (entry: GlossaryEntry) => {
    try {
      await api.putGlossary(settings, id, { source: entry.source, target: entry.target, note: entry.note });
      load();
    } catch (e) {
      setError((e as Error).message);
    }
  };

  const remove = async (entry: GlossaryEntry) => {
    try {
      await api.deleteGlossary(settings, id, entry.source);
      load();
    } catch (e) {
      setError((e as Error).message);
    }
  };

  return (
    <Screen>
      <FlatList
        data={shown}
        keyExtractor={(e) => String(e.id)}
        contentContainerStyle={{ padding: 16, gap: 10 }}
        keyboardShouldPersistTaps="handled"
        ListHeaderComponent={
          <View style={{ gap: 10, marginBottom: 6 }}>
            <Card>
              {name ? <Text style={{ color: c.text, fontSize: 17, fontWeight: '500' }}>{name}</Text> : null}
              <Body muted>Nama tokoh, jurus, dan tempat. Nama baru dari terjemahan masuk sendiri dengan tanda otomatis.</Body>
              <Field label="Teks sumber" value={source} onChangeText={setSource} placeholder="先輩" autoCapitalize="none" />
              <Field label="Terjemahan" value={target} onChangeText={setTarget} placeholder="Senpai" />
              <Field label="Catatan (opsional)" value={note} onChangeText={setNote} placeholder="kakak kelas" />
              <Button title="Simpan istilah" onPress={save} loading={saving} disabled={!source.trim() || !target.trim()} />
              <ErrorText>{error}</ErrorText>
            </Card>
            {learned ? (
              <View style={styles.meta}>
                <Body muted style={{ flex: 1 }}>
                  {forgetting ? `Hapus ${learned} nama otomatis? Istilah buatanmu tetap ada.` : `${learned} nama otomatis`}
                </Body>
                {forgetting ? <Button title="Batal" kind="secondary" small onPress={() => setForgetting(false)} /> : null}
                <Button title={forgetting ? 'Ya, hapus' : 'Lupakan'} kind="secondary" small onPress={forget} />
              </View>
            ) : null}
            {items.length > 5 ? (
              <Field value={query} onChangeText={setQuery} placeholder="Cari istilah" autoCapitalize="none" />
            ) : null}
          </View>
        }
        ListEmptyComponent={<Body muted>{query.trim() ? 'Tidak ada yang cocok.' : 'Belum ada istilah.'}</Body>}
        renderItem={({ item }) => (
          <Pressable
            onPress={() => {
              setSource(item.source);
              setTarget(item.target);
              setNote(item.note ?? '');
            }}
          >
            <Card style={styles.row}>
              <View style={{ flex: 1, gap: 4 }}>
                <Text style={{ color: c.text, fontSize: 16 }}>
                  {item.source} → <Text style={{ fontWeight: '500' }}>{item.target}</Text>
                </Text>
                {item.note ? <Text style={{ color: c.muted }}>{item.note}</Text> : null}
                {item.auto ? (
                  <View style={styles.meta}>
                    <Badge text="Otomatis" />
                    {item.hits ? <Text style={{ color: c.muted, fontSize: 12 }}>{item.hits} halaman</Text> : null}
                  </View>
                ) : null}
              </View>
              {item.auto ? <Button title="Pakai" small onPress={() => confirm(item)} /> : null}
              <Button title="Hapus" kind="secondary" small onPress={() => remove(item)} />
            </Card>
          </Pressable>
        )}
      />
    </Screen>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  meta: { flexDirection: 'row', alignItems: 'center', gap: 8 },
});
