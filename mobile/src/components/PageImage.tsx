import { useState } from 'react';
import { ActivityIndicator, StyleSheet, Text, View, type StyleProp, type ViewStyle } from 'react-native';
import { Image, type ImageContentFit } from 'expo-image';

import { useColors } from './ui';

/**
 * Authenticated page image. When the source changes (original <->
 * translation) the last loaded image stays on screen until the new one is
 * ready, so the reader never flashes black.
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
  /** Last source that loaded */
  const [shown, setShown] = useState<string | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [width, setWidth] = useState(0);

  const loading = shown !== uri && failed !== uri;
  // Previous image as underlay
  const keep = shown && shown !== uri ? shown : null;

  // Explicit height
  const sizeStyle: ViewStyle = fitWidth
    ? { width: '100%', height: width ? width / (ratio ?? 0.7) : 400 }
    : { flex: 1, alignSelf: 'stretch' };

  return (
    <View style={[sizeStyle, style]} onLayout={(e) => fitWidth && setWidth(e.nativeEvent.layout.width)}>
      {keep ? (
        <Image
          source={{ uri: keep, headers }}
          style={styles.image}
          contentFit={contentFit}
          cachePolicy="memory-disk"
          accessible={false}
        />
      ) : null}
      <Image
        source={{ uri, headers }}
        style={styles.image}
        contentFit={contentFit}
        cachePolicy="memory-disk"
        onLoad={(e) => {
          setShown(uri);
          setFailed(null);
          if (e.source.width && e.source.height) setRatio(e.source.width / e.source.height);
        }}
        onError={() => setFailed(uri)}
      />
      {loading && !keep ? (
        <View style={styles.center} pointerEvents="none">
          <ActivityIndicator color={c.accent} />
          {label ? <Text style={{ color: c.muted, marginTop: 6 }}>{label}</Text> : null}
        </View>
      ) : null}
      {failed === uri ? (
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
