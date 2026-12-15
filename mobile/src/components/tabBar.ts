import type { ViewStyle } from 'react-native';

import type { Palette } from '@/components/ui';

/** Style of the app's bottom tab bar, kept above the Android nav bar. */
export function tabBarStyle(c: Palette, bottomInset: number): ViewStyle {
  const size = bottomInset > 0 ? { height: 64 + bottomInset, paddingBottom: bottomInset } : { height: 64 };
  return { backgroundColor: c.bg, borderTopColor: c.border, ...size };
}
