import { useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';

import { useColors } from './ui';
import { hostOf, QUICK_SITES, type SiteEntry } from '@/lib/browserData';

/** Beranda browser: bilah cari/URL, riwayat, bookmark, pintasan situs. */
export function BrowserHome({
  history,
  bookmarks,
  onOpen,
  onClearHistory,
  topInset,
}: {
  history: SiteEntry[];
  bookmarks: SiteEntry[];
  onOpen: (urlOrQuery: string) => void;
  onClearHistory: () => void;
  topInset: number;
}) {
  const c = useColors();
  const [query, setQuery] = useState('');

  return (
    <ScrollView style={{ flex: 1, backgroundColor: c.bg }} keyboardShouldPersistTaps="handled">
      <View style={[styles.hero, { paddingTop: topInset + 18, backgroundColor: c.accent }]}>
        <Text style={styles.brand}>Panelingo</Text>
        <Text style={styles.tagline}>Baca manga, manhwa, manhua langsung dalam Bahasa Indonesia</Text>
        <TextInput
          value={query}
          onChangeText={setQuery}
          onSubmitEditing={() => query.trim() && onOpen(query)}
          placeholder="Cari atau masukkan URL"
          placeholderTextColor="#8a8a93"
          autoCapitalize="none"
          autoCorrect={false}
          keyboardType="web-search"
          returnKeyType="go"
          style={styles.search}
        />
      </View>

      <Section title="Riwayat" action={history.length ? { label: 'Hapus', onPress: onClearHistory } : undefined}>
        {history.length === 0 ? (
          <Text style={{ color: c.muted, paddingHorizontal: 16 }}>Belum ada. Situs yang kamu buka muncul di sini.</Text>
        ) : (
          <Row items={history.slice(0, 20)} onOpen={onOpen} />
        )}
      </Section>

      <Section title="Bookmark">
        {bookmarks.length === 0 ? (
          <Text style={{ color: c.muted, paddingHorizontal: 16 }}>Tekan ☆ di bilah bawah untuk menyimpan halaman.</Text>
        ) : (
          <Row items={bookmarks} onOpen={onOpen} />
        )}
      </Section>

      <Section title="Situs populer">
        <View style={styles.grid}>
          {QUICK_SITES.map((s) => (
            <Tile key={s.url} title={s.title} url={s.url} onPress={() => onOpen(s.url)} />
          ))}
        </View>
      </Section>
      <Text style={[styles.note, { color: c.muted }]}>
        Saat halaman chapter dibuka, gambar dikirim ke server Panelingo kamu dan diganti hasil terjemahan. Hanya untuk dibaca
        sendiri.
      </Text>
    </ScrollView>
  );
}

function Section({
  title,
  action,
  children,
}: {
  title: string;
  action?: { label: string; onPress: () => void };
  children: React.ReactNode;
}) {
  const c = useColors();
  return (
    <View style={{ marginTop: 20, gap: 10 }}>
      <View style={styles.sectionHead}>
        <Text style={{ color: c.text, fontSize: 19, fontWeight: '700' }}>{title}</Text>
        {action ? (
          <Pressable onPress={action.onPress} hitSlop={8}>
            <Text style={{ color: c.muted }}>{action.label}</Text>
          </Pressable>
        ) : null}
      </View>
      {children}
    </View>
  );
}

function Row({ items, onOpen }: { items: SiteEntry[]; onOpen: (url: string) => void }) {
  return (
    <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ paddingHorizontal: 16, gap: 10 }}>
      {items.map((h) => (
        <Tile key={h.url} title={h.title} url={h.url} onPress={() => onOpen(h.url)} />
      ))}
    </ScrollView>
  );
}

function Tile({ title, url, onPress }: { title: string; url: string; onPress: () => void }) {
  const c = useColors();
  const host = hostOf(url);
  return (
    <Pressable
      onPress={onPress}
      style={({ pressed }) => [styles.tile, { backgroundColor: c.card, borderColor: c.border, opacity: pressed ? 0.8 : 1 }]}
    >
      <View style={[styles.badge, { backgroundColor: c.chip }]}>
        <Text style={{ color: c.accent, fontWeight: '800', fontSize: 20 }}>{host.charAt(0).toUpperCase()}</Text>
      </View>
      <Text style={{ color: c.text, fontSize: 13 }} numberOfLines={1}>
        {title}
      </Text>
      <Text style={{ color: c.muted, fontSize: 11 }} numberOfLines={1}>
        {host}
      </Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  hero: { paddingHorizontal: 16, paddingBottom: 18, gap: 8 },
  brand: { color: '#fff', fontSize: 26, fontWeight: '800', textAlign: 'center' },
  tagline: { color: 'rgba(255,255,255,0.85)', textAlign: 'center', marginBottom: 6 },
  search: { backgroundColor: '#fff', borderRadius: 10, paddingHorizontal: 14, paddingVertical: 12, fontSize: 16, color: '#16161a' },
  sectionHead: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingHorizontal: 16 },
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: 10, paddingHorizontal: 16 },
  tile: { width: 108, padding: 10, borderRadius: 12, borderWidth: StyleSheet.hairlineWidth, alignItems: 'center', gap: 6 },
  badge: { width: 44, height: 44, borderRadius: 10, alignItems: 'center', justifyContent: 'center' },
  note: { fontSize: 12, padding: 16, paddingBottom: 30 },
});
