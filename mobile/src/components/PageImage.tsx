import { useState } from 'react';
import { ActivityIndicator, StyleSheet, Text, View, type StyleProp, type ViewStyle } from 'react-native';
import { Image, type ImageContentFit } from 'expo-image';

import { useColors } from './ui';

/**
 * Gambar halaman. Kirim header X-API-Key (expo-image mendukung header di native dan web).
 * `fitWidth`: tinggi mengikuti rasio gambar (untuk mode webtoon vertikal).
 */
export function PageImage({
  uri,
  headers,
  fitWidth,
  contentFit = 'contain',
  style,
  label,
}: {
  uri: string;
  headers?: Record<string, string>;
  fitWidth?: boolean;
  contentFit?: ImageContentFit;
  style?: StyleProp<ViewStyle>;
  label?: string;
}) {
  const c = useColors();
  const [ratio, setRatio] = useState<number | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [width, setWidth] = useState(0);

  // Tinggi dihitung eksplisit dari lebar (aspectRatio tidak konsisten di react-native-web).
  const sizeStyle: ViewStyle = fitWidth
    ? { width: '100%', height: width ? width / (ratio ?? 0.7) : 400 }
    : { flex: 1, alignSelf: 'stretch' };

  return (
    <View style={[sizeStyle, style]} onLayout={(e) => fitWidth && setWidth(e.nativeEvent.layout.width)}>
      <Image
        source={{ uri, headers }}
        style={styles.image}
        contentFit={contentFit}
        cachePolicy="memory-disk"
        recyclingKey={uri}
        onLoad={(e) => {
          setLoading(false);
          setError(null);
          if (e.source.width && e.source.height) setRatio(e.source.width / e.source.height);
        }}
        onError={(e) => {
          setLoading(false);
          setError(e.error);
        }}
      />
      {loading ? (
        <View style={styles.center} pointerEvents="none">
          <ActivityIndicator color={c.accent} />
          {label ? <Text style={{ color: c.muted, marginTop: 6 }}>{label}</Text> : null}
        </View>
      ) : null}
      {error ? (
        <View style={styles.center} pointerEvents="none">
          <Text style={{ color: c.danger, textAlign: 'center', paddingHorizontal: 16 }}>Gambar gagal dimuat</Text>
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  image: { position: 'absolute', top: 0, left: 0, width: '100%', height: '100%' },
  center: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, alignItems: 'center', justifyContent: 'center' },
});
