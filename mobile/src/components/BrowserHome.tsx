import { useState, type ReactNode } from 'react';
import { Pressable, ScrollView, StyleSheet, Switch, Text, TextInput, View } from 'react-native';
import Ionicons from '@expo/vector-icons/Ionicons';
import { Image } from 'expo-image';
import { LinearGradient } from 'expo-linear-gradient';
import { router } from 'expo-router';

import { SiteIcon } from './SiteIcon';
import { BrandView, useColors, WEB_THUMB } from './ui';
import { hostOf, QUICK_SITES, type SiteEntry, type SiteKind } from '@/lib/browserData';
import { useSettings } from '@/lib/settings';

type Filter = 'semua' | SiteKind;

const FILTERS: { value: Filter; label: string }[] = [
  { value: 'semua', label: 'Semua' },
  { value: 'manhwa', label: 'Manhwa' },
  { value: 'manga', label: 'Manga' },
  { value: 'manhua', label: 'Manhua' },
];

const KIND_LABEL: Record<SiteKind, string> = { manhwa: 'Korea', manga: 'Jepang', manhua: 'China' };

function timeAgo(at: number): string {
  const m = Math.floor((Date.now() - at) / 60000);
  if (m < 1) return 'baru saja';
  if (m < 60) return `${m} mnt lalu`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h} jam lalu`;
  const d = Math.floor(h / 24);
  return d < 30 ? `${d} hari lalu` : new Date(at).toLocaleDateString('id-ID');
}

/** Browser home screen. */
export function BrowserHome({
  history,
  bookmarks,
  onOpen,
  onClearHistory,
  topInset,
  notice,
  placeholder = 'Cari judul atau tempel URL chapter',
}: {
  history: SiteEntry[];
  bookmarks: SiteEntry[];
  onOpen: (urlOrQuery: string) => void;
  onClearHistory: () => void;
  topInset: number;
  /** Shown under the search box. */
  notice?: ReactNode;
  placeholder?: string;
}) {
  const c = useColors();
  const { settings, update } = useSettings();
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<Filter>('semua');
  const sites = QUICK_SITES.filter((s) => filter === 'semua' || s.kind === filter);

  return (
    <ScrollView
      style={{ flex: 1, backgroundColor: c.bg }}
      contentContainerStyle={{ paddingTop: topInset + 12, paddingBottom: 36 }}
      keyboardShouldPersistTaps="handled"
    >
      <View style={[styles.pad, styles.topRow]}>
        <View style={styles.brandRow}>
          <View style={[styles.mark, { backgroundColor: c.accent }]}>
            <Text style={[styles.markText, { color: c.brand }]}>ID</Text>
          </View>
          <View>
            <Text style={[styles.hello, { color: c.text }]}>Halo, pembaca!</Text>
            <Pressable onPress={() => update({ autoTranslate: !settings.autoTranslate })} style={styles.modeRow}>
              <View style={[styles.dot, { backgroundColor: settings.autoTranslate ? c.ok : c.muted }]} />
              <Text style={{ color: c.muted, fontSize: 12 }}>
                {settings.autoTranslate
                  ? `Otomatis di ${settings.autoSites.length} situs`
                  : 'Terjemah manual'}
              </Text>
            </Pressable>
          </View>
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

      <View style={[styles.pad, styles.search, { backgroundColor: c.card }]}>
        <Ionicons name="search" size={19} color={c.muted} />
        <TextInput
          value={query}
          onChangeText={setQuery}
          onSubmitEditing={() => query.trim() && onOpen(query)}
          placeholder={placeholder}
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
      {notice ? <View style={styles.pad}>{notice}</View> : null}

      <SectionHead
        title="Lanjut baca"
        action={history.length ? { label: 'Hapus', onPress: onClearHistory } : undefined}
      />
      {history.length ? (
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          snapToInterval={CARD_W + 12}
          decelerationRate="fast"
          contentContainerStyle={{ paddingHorizontal: 20, gap: 12 }}
        >
          {history.slice(0, 12).map((h, i) => (
            <CoverCard key={h.url} entry={h} badge={i === 0 ? 'TERAKHIR' : undefined} onPress={() => onOpen(h.url)} />
          ))}
        </ScrollView>
      ) : (
        <Pressable onPress={() => onOpen(QUICK_SITES[0].url)} style={[styles.pad, styles.emptyHero, { backgroundColor: c.accent }]}>
          <Text style={styles.emptyTitle}>Buka chapter dari situs mana pun.</Text>
          <Text style={styles.emptySub}>Gambarnya diganti terjemahan Bahasa Indonesia saat kamu membaca.</Text>
          <BrandView style={styles.emptyBtn}>
            <Text style={{ color: c.brandInk, fontWeight: '800' }}>Mulai dari Webtoon</Text>
            <Ionicons name="arrow-forward" size={16} color={c.brandInk} />
          </BrandView>
        </Pressable>
      )}

      <SectionHead title="Sumber" />
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={{ paddingHorizontal: 20, gap: 8, marginBottom: 14 }}
      >
        {FILTERS.map((f) => {
          const active = f.value === filter;
          return (
            <Pressable
              key={f.value}
              onPress={() => setFilter(f.value)}
              style={[styles.chip, { backgroundColor: active ? c.brand : c.card }]}
            >
              <Text style={{ color: c.text, fontSize: 13, fontWeight: active ? '800' : '500' }}>{f.label}</Text>
            </Pressable>
          );
        })}
      </ScrollView>
      <View style={[styles.pad, { gap: 10 }]}>
        {sites.map((s) => (
          <RowCard
            key={s.url}
            url={s.url}
            title={s.title}
            sub={hostOf(s.url)}
            tag={`${s.kind} · ${KIND_LABEL[s.kind]}`}
            onPress={() => onOpen(s.url)}
          />
        ))}
      </View>

      {bookmarks.length > 0 ? (
        <>
          <SectionHead title="Bookmark" />
          <View style={[styles.pad, { gap: 10 }]}>
            {bookmarks.map((b) => (
              <RowCard
                key={b.url}
                url={b.url}
                image={b.image}
                title={b.title}
                sub={hostOf(b.url)}
                onPress={() => onOpen(b.url)}
              />
            ))}
          </View>
        </>
      ) : null}

      <View style={[styles.pad, styles.toggleCard, { backgroundColor: c.card }]}>
        <View style={{ flex: 1 }}>
          <Text style={{ color: c.text, fontWeight: '700', fontSize: 15 }}>Terjemah otomatis</Text>
          <Text style={{ color: c.muted, fontSize: 12, marginTop: 2 }}>
            Di situs yang dipilih (tombol ID di bilah bawah browser), chapter langsung diterjemahkan begitu terbuka
          </Text>
        </View>
        <Switch
          value={settings.autoTranslate}
          onValueChange={(v) => update({ autoTranslate: v })}
          trackColor={{ true: c.accent, false: c.border }}
          thumbColor={settings.autoTranslate ? c.brand : '#ffffff'}
          {...WEB_THUMB}
        />
      </View>

      <Text style={[styles.pad, styles.note, { color: c.muted }]}>
        Gambar chapter dikirim ke server Panelingo milikmu, bukan ke pihak lain. Hasil terjemahan hanya untuk dibaca
        sendiri.
      </Text>
    </ScrollView>
  );
}

const CARD_W = 248;

function CoverCard({ entry, badge, onPress }: { entry: SiteEntry; badge?: string; onPress: () => void }) {
  const c = useColors();
  return (
    <Pressable onPress={onPress} style={({ pressed }) => [styles.cover, { opacity: pressed ? 0.9 : 1 }]}>
      {entry.image ? (
        <Image source={{ uri: entry.image }} style={StyleSheet.absoluteFill} contentFit="cover" transition={150} />
      ) : (
        <View style={[StyleSheet.absoluteFill, styles.coverFallback, { backgroundColor: c.accent }]}>
          <SiteIcon url={entry.url} size={44} />
        </View>
      )}
      <LinearGradient
        colors={['rgba(11,11,15,0)', 'rgba(11,11,15,0.85)']}
        style={styles.coverShade}
        start={{ x: 0, y: 0 }}
        end={{ x: 0, y: 1 }}
      />
      {badge ? (
        <BrandView style={styles.badge}>
          <Text style={[styles.badgeText, { color: c.brandInk }]}>{badge}</Text>
        </BrandView>
      ) : null}
      <View style={styles.coverText}>
        <Text style={styles.coverTitle} numberOfLines={2}>
          {entry.title}
        </Text>
        <View style={styles.coverMeta}>
          <Text style={styles.coverSub} numberOfLines={1}>
            {hostOf(entry.url)} · {timeAgo(entry.at)}
          </Text>
          <View style={styles.coverPlay}>
            <Ionicons name="arrow-forward" size={14} color="#0b0b0f" />
          </View>
        </View>
      </View>
    </Pressable>
  );
}

function SectionHead({ title, action }: { title: string; action?: { label: string; onPress: () => void } }) {
  const c = useColors();
  return (
    <View style={[styles.pad, styles.sectionHead]}>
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
  image,
  title,
  sub,
  tag,
  onPress,
}: {
  url: string;
  image?: string;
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
      <View style={[styles.rowThumb, { backgroundColor: c.surface }]}>
        {image ? (
          <Image source={{ uri: image }} style={StyleSheet.absoluteFill} contentFit="cover" />
        ) : (
          <SiteIcon url={url} size={30} />
        )}
      </View>
      <View style={{ flex: 1, gap: 3 }}>
        <Text style={{ color: c.text, fontSize: 15, fontWeight: '700' }} numberOfLines={1}>
          {title}
        </Text>
        <Text style={{ color: c.muted, fontSize: 12 }} numberOfLines={1}>
          {sub}
        </Text>
        {tag ? (
          <View style={[styles.tag, { backgroundColor: c.surface }]}>
            <Text style={{ color: c.text, fontSize: 10, fontWeight: '700', letterSpacing: 0.4 }}>{tag.toUpperCase()}</Text>
          </View>
        ) : null}
      </View>
      <View style={[styles.rowArrow, { backgroundColor: c.accent }]}>
        <Ionicons name="arrow-forward" size={15} color={c.brand} />
      </View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  pad: { marginHorizontal: 20 },
  topRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  brandRow: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  mark: { width: 42, height: 42, borderRadius: 21, alignItems: 'center', justifyContent: 'center' },
  markText: { fontWeight: '900', fontSize: 14, letterSpacing: 0.5 },
  hello: { fontSize: 17, fontWeight: '800', letterSpacing: -0.3 },
  modeRow: { flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 2 },
  dot: { width: 7, height: 7, borderRadius: 4 },
  roundBtn: { width: 42, height: 42, borderRadius: 21, alignItems: 'center', justifyContent: 'center' },
  search: {
    marginTop: 18,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 16,
    borderRadius: 999,
  },
  searchInput: { flex: 1, paddingVertical: 14, fontSize: 15 },
  sectionHead: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginTop: 26,
    marginBottom: 12,
  },
  sectionTitle: { fontSize: 22, fontWeight: '800', letterSpacing: -0.6 },
  cover: { width: CARD_W, height: 180, borderRadius: 22, overflow: 'hidden', backgroundColor: '#0b0b0f' },
  coverFallback: { alignItems: 'center', justifyContent: 'center' },
  coverShade: { position: 'absolute', left: 0, right: 0, bottom: 0, height: '70%' },
  badge: { position: 'absolute', top: 12, left: 12, borderRadius: 999, paddingHorizontal: 9, paddingVertical: 4 },
  badgeText: { fontSize: 10, fontWeight: '900', letterSpacing: 0.6 },
  coverText: { position: 'absolute', left: 14, right: 12, bottom: 12, gap: 6 },
  coverTitle: { color: '#ffffff', fontSize: 16, lineHeight: 20, fontWeight: '800', letterSpacing: -0.2 },
  coverMeta: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  coverSub: { color: 'rgba(255,255,255,0.7)', fontSize: 12, flex: 1 },
  coverPlay: {
    width: 28,
    height: 28,
    borderRadius: 14,
    backgroundColor: '#c6ff3d',
    alignItems: 'center',
    justifyContent: 'center',
  },
  emptyHero: { borderRadius: 22, padding: 20, gap: 8 },
  emptyTitle: { color: '#ffffff', fontSize: 20, fontWeight: '800', letterSpacing: -0.4 },
  emptySub: { color: 'rgba(255,255,255,0.65)', fontSize: 13, lineHeight: 18 },
  emptyBtn: {
    marginTop: 8,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    alignSelf: 'flex-start',
    borderRadius: 999,
    paddingHorizontal: 16,
    paddingVertical: 10,
  },
  chip: { paddingHorizontal: 16, paddingVertical: 9, borderRadius: 999 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 12, padding: 10, borderRadius: 20 },
  rowThumb: {
    width: 58,
    height: 58,
    borderRadius: 16,
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
  },
  rowArrow: { width: 34, height: 34, borderRadius: 17, alignItems: 'center', justifyContent: 'center' },
  tag: { alignSelf: 'flex-start', borderRadius: 999, paddingHorizontal: 7, paddingVertical: 2, marginTop: 2 },
  toggleCard: { marginTop: 26, flexDirection: 'row', alignItems: 'center', gap: 12, padding: 16, borderRadius: 20 },
  note: { fontSize: 12, lineHeight: 17, paddingTop: 18 },
});
