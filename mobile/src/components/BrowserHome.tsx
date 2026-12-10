import { useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Switch, Text, TextInput, View } from 'react-native';
import Ionicons from '@expo/vector-icons/Ionicons';
import { router } from 'expo-router';

import { SiteIcon } from './SiteIcon';
import { GradientView, useColors, WEB_THUMB } from './ui';
import { hostOf, QUICK_SITES, type SiteEntry, type SiteKind } from '@/lib/browserData';
import { useSettings } from '@/lib/settings';

type Filter = 'semua' | SiteKind;

const FILTERS: { value: Filter; label: string }[] = [
  { value: 'semua', label: 'Semua' },
  { value: 'manhwa', label: 'Manhwa' },
  { value: 'manga', label: 'Manga' },
  { value: 'manhua', label: 'Manhua' },
];

function greeting(): string {
  const h = new Date().getHours();
  if (h < 11) return 'Selamat pagi';
  if (h < 15) return 'Selamat siang';
  if (h < 18) return 'Selamat sore';
  return 'Selamat malam';
}

function timeAgo(at: number): string {
  const m = Math.floor((Date.now() - at) / 60000);
  if (m < 1) return 'baru saja';
  if (m < 60) return `${m} mnt lalu`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h} jam lalu`;
  const d = Math.floor(h / 24);
  return d < 30 ? `${d} hari lalu` : new Date(at).toLocaleDateString('id-ID');
}

/** Beranda browser: sapaan, cari/URL, lanjut baca, status terjemah, sumber, riwayat. */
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
  const { settings, update } = useSettings();
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<Filter>('semua');
  const last = history[0];
  const sites = QUICK_SITES.filter((s) => filter === 'semua' || s.kind === filter);

  return (
    <ScrollView
      style={{ flex: 1, backgroundColor: c.bg }}
      contentContainerStyle={{ paddingTop: topInset + 12, paddingBottom: 36, paddingHorizontal: 20 }}
      keyboardShouldPersistTaps="handled"
    >
      <View style={styles.topRow}>
        <View style={styles.brandRow}>
          <GradientView style={styles.mark}>
            <Text style={styles.markText}>ID</Text>
          </GradientView>
          <Text style={[styles.brand, { color: c.text }]}>panelingo</Text>
        </View>
        <Pressable
          onPress={() => router.navigate('/settings')}
          hitSlop={10}
          accessibilityLabel="Pengaturan"
          style={[styles.roundBtn, { backgroundColor: c.card }]}
        >
          <Ionicons name="options-outline" size={19} color={c.text} />
        </Pressable>
      </View>

      <Text style={[styles.hello, { color: c.text }]}>
        {greeting()},{'\n'}mau baca apa?
      </Text>

      <View style={[styles.search, { backgroundColor: c.card }]}>
        <Ionicons name="search" size={19} color={c.muted} />
        <TextInput
          value={query}
          onChangeText={setQuery}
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
            <Ionicons name="close-circle" size={19} color={c.muted} />
          </Pressable>
        ) : null}
      </View>

      {/* Kartu utama: lanjut baca */}
      <View style={styles.hero}>
        <GradientView style={styles.heroGlow} />
        <Text style={styles.heroLabel}>{last ? 'Lanjut baca' : 'Mulai membaca'}</Text>
        <Text style={styles.heroTitle} numberOfLines={2}>
          {last ? last.title : 'Buka chapter dari situs mana pun, terjemahannya muncul di tempat'}
        </Text>
        {last ? (
          <Text style={styles.heroMeta} numberOfLines={1}>
            {hostOf(last.url)} · {timeAgo(last.at)}
          </Text>
        ) : null}
        <Pressable
          onPress={() => onOpen(last ? last.url : QUICK_SITES[0].url)}
          style={({ pressed }) => [{ opacity: pressed ? 0.85 : 1, marginTop: 14 }]}
        >
          <GradientView style={styles.heroBtn}>
            <Text style={styles.heroBtnText}>{last ? 'Lanjutkan' : 'Buka Webtoon'}</Text>
            <View style={styles.heroArrow}>
              <Ionicons name="arrow-forward" size={16} color="#ffffff" />
            </View>
          </GradientView>
        </Pressable>
      </View>

      {/* Dua kartu kecil: mode terjemah + bookmark */}
      <View style={styles.statsRow}>
        <Pressable
          onPress={() => update({ autoTranslate: !settings.autoTranslate })}
          style={[styles.stat, { backgroundColor: c.card }]}
          accessibilityLabel="Terjemah otomatis"
        >
          <View style={styles.statTop}>
            <Ionicons name="language" size={18} color={c.text} />
            <Switch
              value={settings.autoTranslate}
              onValueChange={(v) => update({ autoTranslate: v })}
              trackColor={{ true: c.brand, false: c.border }}
              thumbColor="#ffffff"
              {...WEB_THUMB}
              style={{ transform: [{ scale: 0.85 }] }}
            />
          </View>
          <Text style={[styles.statValue, { color: c.text }]}>{settings.autoTranslate ? 'Otomatis' : 'Manual'}</Text>
          <Text style={[styles.statLabel, { color: c.muted }]}>Terjemah halaman</Text>
        </Pressable>
        <View style={[styles.stat, { backgroundColor: c.accent }]}>
          <View style={styles.statTop}>
            <GradientView style={styles.statIcon}>
              <Ionicons name="bookmark" size={13} color="#ffffff" />
            </GradientView>
          </View>
          <Text style={[styles.statValue, { color: '#ffffff' }]}>{bookmarks.length}</Text>
          <Text style={[styles.statLabel, { color: 'rgba(255,255,255,0.6)' }]}>Bookmark</Text>
        </View>
      </View>

      <SectionHead title="Sumber" />
      <View style={styles.chips}>
        {FILTERS.map((f) => {
          const active = f.value === filter;
          return (
            <Pressable
              key={f.value}
              onPress={() => setFilter(f.value)}
              style={[styles.chip, { backgroundColor: active ? c.accent : c.card }]}
            >
              <Text style={{ color: active ? '#ffffff' : c.text, fontSize: 13, fontWeight: active ? '700' : '500' }}>
                {f.label}
              </Text>
            </Pressable>
          );
        })}
      </View>
      <View style={{ gap: 10 }}>
        {sites.map((s) => (
          <RowCard key={s.url} url={s.url} title={s.title} sub={hostOf(s.url)} tag={s.kind} onPress={() => onOpen(s.url)} />
        ))}
      </View>

      {bookmarks.length > 0 ? (
        <>
          <SectionHead title="Bookmark" />
          <View style={{ gap: 10 }}>
            {bookmarks.map((b) => (
              <RowCard key={b.url} url={b.url} title={b.title} sub={hostOf(b.url)} onPress={() => onOpen(b.url)} />
            ))}
          </View>
        </>
      ) : null}

      {history.length > 1 ? (
        <>
          <SectionHead title="Riwayat" action={{ label: 'Hapus', onPress: onClearHistory }} />
          <View style={{ gap: 10 }}>
            {history.slice(1, 8).map((h) => (
              <RowCard
                key={h.url}
                url={h.url}
                title={h.title}
                sub={`${hostOf(h.url)} · ${timeAgo(h.at)}`}
                onPress={() => onOpen(h.url)}
              />
            ))}
          </View>
        </>
      ) : null}

      <Text style={[styles.note, { color: c.muted }]}>
        Gambar chapter dikirim ke server Panelingo milikmu, bukan ke pihak lain. Hasil terjemahan hanya untuk dibaca
        sendiri.
      </Text>
    </ScrollView>
  );
}

function SectionHead({ title, action }: { title: string; action?: { label: string; onPress: () => void } }) {
  const c = useColors();
  return (
    <View style={styles.sectionHead}>
      <Text style={[styles.sectionTitle, { color: c.text }]}>{title}</Text>
      {action ? (
        <Pressable onPress={action.onPress} hitSlop={8}>
          <Text style={{ color: c.muted, fontSize: 13 }}>{action.label}</Text>
        </Pressable>
      ) : null}
    </View>
  );
}

function RowCard({
  url,
  title,
  sub,
  tag,
  onPress,
}: {
  url: string;
  title: string;
  sub: string;
  tag?: string;
  onPress: () => void;
}) {
  const c = useColors();
  return (
    <Pressable
      onPress={onPress}
      style={({ pressed }) => [styles.row, { backgroundColor: c.card, opacity: pressed ? 0.8 : 1 }]}
    >
      <View style={[styles.rowIcon, { backgroundColor: c.surface }]}>
        <SiteIcon url={url} size={30} />
      </View>
      <View style={{ flex: 1, gap: 2 }}>
        {tag ? <Text style={[styles.tag, { color: c.brand }]}>{tag.toUpperCase()}</Text> : null}
        <Text style={{ color: c.text, fontSize: 15, fontWeight: '700' }} numberOfLines={1}>
          {title}
        </Text>
        <Text style={{ color: c.muted, fontSize: 12 }} numberOfLines={1}>
          {sub}
        </Text>
      </View>
      <View style={[styles.rowArrow, { backgroundColor: c.surface }]}>
        <Ionicons name="chevron-forward" size={15} color={c.text} />
      </View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  topRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  brandRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  mark: { width: 30, height: 30, borderRadius: 10, alignItems: 'center', justifyContent: 'center' },
  markText: { color: '#ffffff', fontWeight: '900', fontSize: 12, letterSpacing: 0.5 },
  brand: { fontSize: 17, fontWeight: '800', letterSpacing: -0.4 },
  roundBtn: { width: 42, height: 42, borderRadius: 21, alignItems: 'center', justifyContent: 'center' },
  hello: { fontSize: 34, lineHeight: 38, fontWeight: '800', letterSpacing: -1.2, marginTop: 22 },
  search: {
    marginTop: 18,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 16,
    borderRadius: 999,
  },
  searchInput: { flex: 1, paddingVertical: 14, fontSize: 15 },
  hero: {
    marginTop: 18,
    borderRadius: 26,
    padding: 20,
    backgroundColor: '#0b0b0f',
    overflow: 'hidden',
  },
  heroGlow: {
    position: 'absolute',
    width: 220,
    height: 220,
    borderRadius: 110,
    right: -70,
    top: -90,
    opacity: 0.55,
  },
  heroLabel: { color: 'rgba(255,255,255,0.6)', fontSize: 12, fontWeight: '600' },
  heroTitle: { color: '#ffffff', fontSize: 21, lineHeight: 26, fontWeight: '800', letterSpacing: -0.5, marginTop: 6 },
  heroMeta: { color: 'rgba(255,255,255,0.55)', fontSize: 12, marginTop: 6 },
  heroBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    borderRadius: 999,
    paddingLeft: 18,
    paddingRight: 6,
    paddingVertical: 6,
  },
  heroBtnText: { color: '#ffffff', fontSize: 15, fontWeight: '800' },
  heroArrow: {
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: '#0b0b0f',
    alignItems: 'center',
    justifyContent: 'center',
  },
  statsRow: { flexDirection: 'row', gap: 10, marginTop: 10 },
  stat: { flex: 1, borderRadius: 22, padding: 16, gap: 2 },
  statTop: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', height: 30, marginBottom: 8 },
  statIcon: { width: 28, height: 28, borderRadius: 14, alignItems: 'center', justifyContent: 'center' },
  statValue: { fontSize: 22, fontWeight: '800', letterSpacing: -0.5 },
  statLabel: { fontSize: 12 },
  sectionHead: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginTop: 28,
    marginBottom: 12,
  },
  sectionTitle: { fontSize: 20, fontWeight: '800', letterSpacing: -0.5 },
  chips: { flexDirection: 'row', gap: 8, marginBottom: 12 },
  chip: { paddingHorizontal: 14, paddingVertical: 8, borderRadius: 999 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 12, padding: 12, borderRadius: 20 },
  rowIcon: { width: 46, height: 46, borderRadius: 14, alignItems: 'center', justifyContent: 'center' },
  rowArrow: { width: 32, height: 32, borderRadius: 16, alignItems: 'center', justifyContent: 'center' },
  tag: { fontSize: 10, fontWeight: '800', letterSpacing: 0.8 },
  note: { fontSize: 12, lineHeight: 17, paddingTop: 26 },
});
