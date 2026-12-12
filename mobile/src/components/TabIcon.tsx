import { useEffect, type ReactNode } from 'react';
import { View, type ColorValue } from 'react-native';
import Animated, { useAnimatedStyle, useSharedValue, withSpring } from 'react-native-reanimated';
import Svg, { Circle, Path, Rect } from 'react-native-svg';

import { useColors } from '@/components/ui';

export type TabIconName = 'browser' | 'library' | 'upload' | 'settings';

/** Thin line */
const STROKE = 1.35;
const SIZE = 24;
const DOT = 17;

const SHAPES: Record<TabIconName, ReactNode> = {
  browser: (
    <>
      <Circle cx={12} cy={12} r={8.5} />
      <Path d="M15.4 8.6l-1.9 4.9-4.9 1.9 1.9-4.9z" />
    </>
  ),
  library: (
    <>
      <Rect x={3.8} y={4.5} width={4.2} height={15} rx={1} />
      <Rect x={9.9} y={4.5} width={4.2} height={15} rx={1} />
      <Path d="M14.8 7.4l2.7-.7a1 1 0 0 1 1.2.7l2.800 10.500a1 1 0 0 1-.7 1.200l-2.700.7a1 1 0 0 1-1.200-.7L14.100 8.600a1 1 0 0 1 .7-1.200z" />
    </>
  ),
  upload: (
    <>
      <Rect x={4} y={4} width={16} height={16} rx={5} />
      <Path d="M12 8.600v6.800M8.600 12h6.800" />
    </>
  ),
  settings: (
    <>
      <Path d="M4 8h8.500M17.500 8H20M4 16h2.500M11.500 16H20" />
      <Circle cx={15} cy={8} r={2.4} />
      <Circle cx={9} cy={16} r={2.4} />
    </>
  ),
};

/** Line icon; the active tab gets a brand dot popping in behind its corner. */
export function TabIcon({ name, focused, color }: { name: TabIconName; focused: boolean; color: ColorValue }) {
  const c = useColors();
  const on = useSharedValue(focused ? 1 : 0);
  useEffect(() => {
    on.value = withSpring(focused ? 1 : 0, { damping: 14, stiffness: 220, mass: 0.7 });
  }, [focused, on]);
  const dot = useAnimatedStyle(() => ({
    opacity: Math.min(1, on.value * 2),
    transform: [{ scale: on.value }],
  }));
  const lift = useAnimatedStyle(() => ({ transform: [{ translateY: -1.5 * on.value }] }));
  return (
    <View style={{ width: SIZE + 4, height: SIZE + 4 }}>
      <Animated.View
        style={[
          { position: 'absolute', right: -3, bottom: -1, width: DOT, height: DOT, borderRadius: DOT / 2, backgroundColor: c.brand },
          dot,
        ]}
      />
      <Animated.View style={[{ position: 'absolute', left: 2, top: 2 }, lift]}>
        <Svg
          width={SIZE}
          height={SIZE}
          viewBox="0 0 24 24"
          fill="none"
          stroke={color}
          strokeWidth={STROKE}
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          {SHAPES[name]}
        </Svg>
      </Animated.View>
    </View>
  );
}
