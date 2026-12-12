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
  placeholder = 'Cari judul atau tempel URL',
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
        <Image
          source={require('../../assets/images/logo.png')}
          style={styles.logo}
          contentFit="contain"
          accessibilityLabel="Rawlate"
        />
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
          <Text style={styles.emptyTitle}>Mulai baca</Text>
          <Text style={styles.emptySub}>Langsung terjemah ke Bahasa Indonesia.</Text>
          <BrandView style={styles.emptyBtn}>
            <Text style={{ color: c.brandInk, fontWeight: '500', flexShrink: 1 }}>Mulai dari Webtoon</Text>
            <Ionicons name="arrow-forward" size={16} color={c.brandInk} />
          </BrandView>
        </Pressable>
      )}

      <SectionHead title="Sumber" />
      <View style={[styles.pad, styles.chipRow]}>
        {FILTERS.map((f) => {
          const active = f.value === filter;
          return (
            <Pressable
              key={f.value}
              onPress={() => setFilter(f.value)}
              style={[styles.chip, { backgroundColor: active ? c.brand : c.card }]}
            >
              <Text style={{ color: c.text, fontSize: 13, fontWeight: '500' }}>{f.label}</Text>
            </Pressable>
          );
        })}
      </View>
      <View style={styles.pad}>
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
          <View style={[styles.pad, styles.outlineCard, { borderColor: c.border, backgroundColor: c.surface }]}>
            {bookmarks.map((b, k) => (
              <View key={b.url} style={k > 0 ? [styles.divider, { borderColor: c.border }] : undefined}>
                <RowCard
                  url={b.url}
                  image={b.image}
                  title={b.title}
                  sub={hostOf(b.url)}
                  onPress={() => onOpen(b.url)}
                />
              </View>
            ))}
          </View>
        </>
      ) : null}

      <View style={[styles.pad, styles.toggleCard, { backgroundColor: c.card }]}>
        <View style={{ flex: 1 }}>
          <Text style={{ color: c.text, fontWeight: '500', fontSize: 15 }}>Terjemah otomatis</Text>
          <Text style={{ color: c.muted, fontSize: 12, marginTop: 2 }}>Saat chapter dibuka</Text>
        </View>
        <Switch
          value={settings.autoTranslate}
          onValueChange={(v) => update({ autoTranslate: v })}
          trackColor={{ true: c.brand, false: c.border }}
          thumbColor={settings.autoTranslate ? c.accent : '#ffffff'}
          {...WEB_THUMB}
        />
      </View>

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
        <Text style={styles.coverTitle} numberOfLines={4}>
          {entry.title}
        </Text>
        <View style={styles.coverMeta}>
          <Text style={styles.coverSub}>
            {hostOf(entry.url)} · {timeAgo(entry.at)}
          </Text>
        </View>
      </View>
    </Pressable>
  );
}

function SectionHead({ title, action }: { title: string; action?: { label: string; onPress: () => void } }) {
  const c = useColors();
  return (
    <View style={[styles.pad, styles.sectionHead]}>
      <View style={styles.sectionLeft}>
        <View style={[styles.sectionMark, { backgroundColor: c.brand }]} />
        <Text style={[styles.sectionTitle, { color: c.text, flex: 1 }]}>{title}</Text>
      </View>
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
      style={({ pressed }) => [styles.row, { opacity: pressed ? 0.7 : 1 }]}
    >
      <View style={[styles.rowThumb, { backgroundColor: c.card }]}>
        {image ? (
          <Image source={{ uri: image }} style={StyleSheet.absoluteFill} contentFit="cover" />
        ) : (
          <SiteIcon url={url} size={58} />
        )}
      </View>
      <View style={{ flex: 1, gap: 3 }}>
        <Text style={{ color: c.text, fontSize: 15, fontWeight: '500' }}>
          {title}
        </Text>
        <Text style={{ color: c.muted, fontSize: 12 }}>
          {sub}
        </Text>
        {tag ? (
          <View style={[styles.tag, { backgroundColor: c.brand }]}>
            <Text style={{ color: c.text, fontSize: 10, fontWeight: '500', letterSpacing: 0.4 }}>{tag.toUpperCase()}</Text>
          </View>
        ) : null}
      </View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  pad: { marginHorizontal: 20 },
  topRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  logo: { width: 88, height: 18 },
  sectionLeft: { flexDirection: 'row', alignItems: 'center', gap: 8, flex: 1 },
  sectionMark: { width: 5, height: 20, borderRadius: 3 },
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
  sectionTitle: { fontSize: 22, fontWeight: '500', letterSpacing: -0.6 },
  cover: { width: CARD_W, height: 180, borderRadius: 22, overflow: 'hidden', backgroundColor: '#0b0b0f' },
  coverFallback: { alignItems: 'center', justifyContent: 'center' },
  coverShade: { position: 'absolute', left: 0, right: 0, bottom: 0, height: '70%' },
  badge: { position: 'absolute', top: 12, left: 12, borderRadius: 999, paddingHorizontal: 9, paddingVertical: 4 },
  badgeText: { fontSize: 10, fontWeight: '500', letterSpacing: 0.6 },
  coverText: { position: 'absolute', left: 14, right: 12, bottom: 12, gap: 6 },
  coverTitle: { color: '#ffffff', fontSize: 16, lineHeight: 20, fontWeight: '500', letterSpacing: -0.2 },
  coverMeta: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  coverSub: { color: 'rgba(255,255,255,0.7)', fontSize: 12, flex: 1 },
  emptyHero: { borderRadius: 22, padding: 20, gap: 8 },
  emptyTitle: { color: '#ffffff', fontSize: 20, fontWeight: '500', letterSpacing: -0.4 },
  emptySub: { color: 'rgba(255,255,255,0.65)', fontSize: 13, lineHeight: 18 },
  emptyBtn: {
    marginTop: 8,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    alignSelf: 'flex-start',
    borderRadius: 20,
    paddingHorizontal: 16,
    paddingVertical: 10,
  },
  chipRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginBottom: 6 },
  chip: { paddingHorizontal: 14, paddingVertical: 8, borderRadius: 999 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 8 },
  rowThumb: {
    width: 58,
    height: 58,
    borderRadius: 16,
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
  },
  tag: { alignSelf: 'flex-start', borderRadius: 9, paddingHorizontal: 7, paddingVertical: 2, marginTop: 2 },
  // Line only, white inside; same radius as the other cards
  outlineCard: { borderWidth: 1, borderRadius: 20, paddingHorizontal: 12, paddingVertical: 4 },
  divider: { borderTopWidth: StyleSheet.hairlineWidth },
  toggleCard: { marginTop: 22, flexDirection: 'row', alignItems: 'center', gap: 12, padding: 16, borderRadius: 20 },
});
