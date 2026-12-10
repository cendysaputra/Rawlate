import { useState } from 'react';
import { Text, View } from 'react-native';
import { Image } from 'expo-image';

import { useColors } from './ui';
import { hostOf } from '@/lib/browserData';

/** Favicon dari situsnya sendiri (tanpa layanan pihak ketiga); huruf awal kalau gagal dimuat. */
export function SiteIcon({ url, size = 28 }: { url: string; size?: number }) {
  const c = useColors();
  const [failed, setFailed] = useState(false);
  const host = hostOf(url);
  let origin = '';
  try {
    origin = new URL(url).origin;
  } catch {
    origin = '';
  }
  const radius = Math.round(size * 0.28);
  return (
    <View
      style={{
        width: size,
        height: size,
        borderRadius: radius,
        backgroundColor: failed || !origin ? c.chip : 'transparent',
        alignItems: 'center',
        justifyContent: 'center',
        overflow: 'hidden',
      }}
    >
      {failed || !origin ? (
        <Text style={{ color: c.text, fontWeight: '800', fontSize: size * 0.45 }}>{host.charAt(0).toUpperCase()}</Text>
      ) : (
        <Image
          source={{ uri: `${origin}/favicon.ico` }}
          style={{ width: size * 0.64, height: size * 0.64 }}
          contentFit="contain"
          onError={() => setFailed(true)}
        />
      )}
    </View>
  );
}
