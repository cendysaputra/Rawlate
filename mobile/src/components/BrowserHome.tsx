import { useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import Ionicons from '@expo/vector-icons/Ionicons';
import { router } from 'expo-router';

import { SiteIcon } from './SiteIcon';
import { useColors } from './ui';
import { hostOf, QUICK_SITES, type SiteEntry } from '@/lib/browserData';
import { useSettings } from '@/lib/settings';

function timeAgo(at: number): string {
  const m = Math.floor((Date.now() - at) / 60000);
  if (m < 1) return 'baru saja';
  if (m < 60) return `${m} mnt lalu`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h} jam lalu`;
  const d = Math.floor(h / 24);
  return d < 30 ? `${d} hari lalu` : new Date(at).toLocaleDateString('id-ID');
}

/** Beranda browser: cari/URL, lanjut baca (riwayat), bookmark, daftar sumber. */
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
  const { settings } = useSettings();
  const [query, setQuery] = useState('');
  const [focused, setFocused] = useState(false);

  return (
    <ScrollView
      style={{ flex: 1, backgroundColor: c.bg }}
      contentContainerStyle={{ paddingTop: topInset + 14, paddingBottom: 32 }}
      keyboardShouldPersistTaps="handled"
    >
      <View style={styles.header}>
        <View style={styles.brandRow}>
          <View style={[styles.mark, { backgroundColor: c.highlight }]}>
            <Text style={styles.markText}>ID</Text>
          </View>
          <Text style={[styles.brand, { color: c.text }]}>panelingo</Text>
        </View>
        <Pressable
          onPress={() => router.navigate('/settings')}
          hitSlop={10}
          accessibilityLabel="Pengaturan"
          style={[styles.roundBtn, { backgroundColor: c.card, borderColor: c.border }]}
        >
          <Ionicons name="options-outline" size={18} color={c.text} />
        </Pressable>
      </View>

      <View style={[styles.search, { backgroundColor: c.card, borderColor: focused ? c.text : c.border }]}>
        <Ionicons name="search" size={18} color={c.muted} />
        <TextInput
          value={query}
          onChangeText={setQuery}
          onFocus={() => setFocused(true)}
          onBlur={() => setFocused(false)}
          onSubmitEditing={() => query.trim() && onOpen(query)}
          placeholder="Cari judul atau tempel URL chapter"
          placeholderTextColor={c.muted}
          autoCapitalize="none"
          autoCorrect={false}
          keyboardType="web-search"
          returnKeyType="go"
          style={[styles.searchInput, { color: c.text }]}
        />
        {query ? (
          <Pressable onPress={() => setQuery('')} hitSlop={8} accessibilityLabel="Kosongkan">
            <Ionicons name="close-circle" size={18} color={c.muted} />
          </Pressable>
        ) : null}
      </View>

      <View style={styles.modeRow}>
        <View style={[styles.dot, { backgroundColor: settings.autoTranslate ? c.ok : c.muted }]} />
        <Text style={{ color: c.muted, fontSize: 12, flex: 1 }}>
          {settings.autoTranslate
            ? 'Terjemahan otomatis aktif: buka chapter, gambarnya langsung diganti'
            : 'Mode manual: ketuk "Terjemahkan" di halaman chapter'}
        </Text>
      </View>

      {history.length > 0 ? (
        <Section title="Lanjut baca" action={{ label: 'Hapus', onPress: onClearHistory }}>
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={{ paddingHorizontal: 16, gap: 10 }}
          >
            {history.slice(0, 15).map((h) => (
              <Pressable
                key={h.url}
                onPress={() => onOpen(h.url)}
                style={({ pressed }) => [
                  styles.recent,
                  { backgroundColor: c.card, borderColor: c.border, opacity: pressed ? 0.85 : 1 },
                ]}
              >
                <View style={styles.recentTop}>
                  <SiteIcon url={h.url} size={22} />
                  <Text style={{ color: c.muted, fontSize: 12, flex: 1 }} numberOfLines={1}>
                    {hostOf(h.url)}
                  </Text>
                </View>
                <Text style={{ color: c.text, fontSize: 14, fontWeight: '600', lineHeight: 19 }} numberOfLines={2}>
                  {h.title}
                </Text>
                <Text style={{ color: c.muted, fontSize: 11 }}>{timeAgo(h.at)}</Text>
              </Pressable>
            ))}
          </ScrollView>
        </Section>
      ) : null}

      {bookmarks.length > 0 ? (
        <Section title="Bookmark">
          <List items={bookmarks.map((b) => ({ url: b.url, title: b.title }))} onOpen={onOpen} />
        </Section>
      ) : null}

      <Section title="Sumber">
        <List items={QUICK_SITES} onOpen={onOpen} />
      </Section>

      <Text style={[styles.note, { color: c.muted }]}>
        Gambar chapter dikirim ke server Panelingo milikmu, bukan ke pihak lain. Hasil terjemahan hanya untuk dibaca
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
    <View style={{ marginTop: 26, gap: 10 }}>
      <View style={styles.sectionHead}>
        <Text style={[styles.sectionTitle, { color: c.muted }]}>{title.toUpperCase()}</Text>
        {action ? (
          <Pressable onPress={action.onPress} hitSlop={8}>
            <Text style={{ color: c.muted, fontSize: 13 }}>{action.label}</Text>
          </Pressable>
        ) : null}
      </View>
      {children}
    </View>
  );
}

function List({ items, onOpen }: { items: { url: string; title: string }[]; onOpen: (url: string) => void }) {
  const c = useColors();
  return (
    <View style={[styles.list, { backgroundColor: c.card, borderColor: c.border }]}>
      {items.map((s, i) => (
        <Pressable
          key={s.url}
          onPress={() => onOpen(s.url)}
          style={({ pressed }) => [styles.listRow, { backgroundColor: pressed ? c.chip : 'transparent' }]}
        >
          <SiteIcon url={s.url} size={34} />
          <View
            style={[
              styles.listText,
              i < items.length - 1 && { borderBottomWidth: StyleSheet.hairlineWidth, borderColor: c.border },
            ]}
          >
            <View style={{ flex: 1 }}>
              <Text style={{ color: c.text, fontSize: 15, fontWeight: '600' }} numberOfLines={1}>
                {s.title}
              </Text>
              <Text style={{ color: c.muted, fontSize: 12 }} numberOfLines={1}>
                {hostOf(s.url)}
              </Text>
            </View>
            <Ionicons name="chevron-forward" size={16} color={c.muted} />
          </View>
        </Pressable>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 16 },
  brandRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  mark: {
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 6,
    borderBottomLeftRadius: 1,
    transform: [{ rotate: '-4deg' }],
  },
  markText: { color: '#151515', fontWeight: '900', fontSize: 13, letterSpacing: 0.5 },
  brand: { fontSize: 24, fontWeight: '800', letterSpacing: -0.8 },
  roundBtn: {
    width: 38,
    height: 38,
    borderRadius: 19,
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: 'center',
    justifyContent: 'center',
  },
  search: {
    marginTop: 18,
    marginHorizontal: 16,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 14,
    borderRadius: 14,
    borderWidth: 1,
  },
  searchInput: { flex: 1, paddingVertical: 13, fontSize: 16 },
  modeRow: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 18, marginTop: 10 },
  dot: { width: 7, height: 7, borderRadius: 4 },
  sectionHead: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingHorizontal: 18 },
  sectionTitle: { fontSize: 12, fontWeight: '700', letterSpacing: 1.2 },
  recent: { width: 196, padding: 12, borderRadius: 14, borderWidth: StyleSheet.hairlineWidth, gap: 8 },
  recentTop: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  list: { marginHorizontal: 16, borderRadius: 14, borderWidth: StyleSheet.hairlineWidth, overflow: 'hidden' },
  listRow: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingLeft: 12 },
  listText: { flex: 1, flexDirection: 'row', alignItems: 'center', paddingVertical: 11, paddingRight: 12, gap: 8 },
  note: { fontSize: 12, lineHeight: 17, paddingHorizontal: 18, paddingTop: 22 },
});
