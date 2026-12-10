import { useCallback, useEffect, useState } from 'react';
import { FlatList, Pressable, StyleSheet, Text, View } from 'react-native';
import { Stack, useLocalSearchParams } from 'expo-router';

import { Body, Button, Card, ErrorText, Field, Screen, useColors } from '@/components/ui';
import { api } from '@/lib/api';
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
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const load = useCallback(() => {
    api
      .glossary(settings, id)
      .then(setItems)
      .catch((e: Error) => setError(e.message));
  }, [settings, id]);

  useEffect(load, [load]);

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
      <Stack.Screen options={{ title: name ? `Glosarium · ${name}` : 'Glosarium' }} />
      <FlatList
        data={items}
        keyExtractor={(e) => String(e.id)}
        contentContainerStyle={{ padding: 16, gap: 10 }}
        ListHeaderComponent={
          <Card style={{ marginBottom: 6 }}>
            <Body muted>Istilah di sini dikirim ke LLM untuk setiap halaman judul ini (nama tokoh, jurus, tempat).</Body>
            <Field label="Teks sumber" value={source} onChangeText={setSource} placeholder="先輩" autoCapitalize="none" />
            <Field label="Terjemahan" value={target} onChangeText={setTarget} placeholder="Senpai" />
            <Field label="Catatan (opsional)" value={note} onChangeText={setNote} placeholder="kakak kelas" />
            <Button title="Simpan istilah" onPress={save} loading={saving} disabled={!source.trim() || !target.trim()} />
            <ErrorText>{error}</ErrorText>
          </Card>
        }
        ListEmptyComponent={<Body muted>Belum ada istilah.</Body>}
        renderItem={({ item }) => (
          <Pressable
            onPress={() => {
              setSource(item.source);
              setTarget(item.target);
              setNote(item.note ?? '');
            }}
          >
            <Card style={styles.row}>
              <View style={{ flex: 1 }}>
                <Text style={{ color: c.text, fontSize: 16 }}>
                  {item.source} → <Text style={{ fontWeight: '700' }}>{item.target}</Text>
                </Text>
                {item.note ? <Text style={{ color: c.muted }}>{item.note}</Text> : null}
              </View>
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
});
