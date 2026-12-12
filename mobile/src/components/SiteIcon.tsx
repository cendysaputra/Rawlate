import { useState } from 'react';
import { Text, View } from 'react-native';
import { Image } from 'expo-image';

import { useColors } from './ui';
import { hostOf, siteIconOf } from '@/lib/browserData';

/** Icon share of the box */
const FILL = 0.72;

/** Site icon: the known platform icon, then the site's favicon, then its initial. */
export function SiteIcon({ url, size = 28 }: { url: string; size?: number }) {
  const c = useColors();
  const host = hostOf(url);
  let origin = '';
  try {
    origin = new URL(url).origin;
  } catch {
    origin = '';
  }
  const known = siteIconOf(url);
  const sources = [...(known ? [known] : []), ...(origin ? [`${origin}/favicon.ico`] : [])];
  // Next source after each failure
  const [tried, setTried] = useState(0);
  const source = sources[tried];
  const radius = Math.round(size * 0.28);
  return (
    <View
      style={{
        width: size,
        height: size,
        borderRadius: radius,
        backgroundColor: source ? 'transparent' : c.chip,
        alignItems: 'center',
        justifyContent: 'center',
        overflow: 'hidden',
      }}
    >
      {source ? (
        <Image
          key={source}
          source={{ uri: source }}
          style={{ width: size * FILL, height: size * FILL, borderRadius: Math.round(size * FILL * 0.22) }}
          contentFit="contain"
          onError={() => setTried((n) => n + 1)}
        />
      ) : (
        <Text style={{ color: c.text, fontWeight: '500', fontSize: size * 0.45 }}>{host.charAt(0).toUpperCase()}</Text>
      )}
    </View>
  );
}
