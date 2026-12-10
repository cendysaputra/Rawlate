import type { ReactNode } from 'react';
import { StyleSheet, View, type LayoutChangeEvent } from 'react-native';
import {
  GestureDetector,
  usePanGesture,
  usePinchGesture,
  useSimultaneousGestures,
  useExclusiveGestures,
  useTapGesture,
} from 'react-native-gesture-handler';
import Animated, { useAnimatedStyle, useSharedValue, withTiming } from 'react-native-reanimated';

const MIN_SCALE = 1;
const MAX_SCALE = 5;

/**
 * Pinch untuk zoom, geser saat diperbesar, ketuk dua kali untuk zoom 2.5x / kembali.
 * Geser hanya aktif saat zoom > 1 supaya swipe pindah halaman tetap jalan.
 */
export function ZoomableView({ children, onSingleTap }: { children: ReactNode; onSingleTap?: () => void }) {
  const scale = useSharedValue(1);
  const savedScale = useSharedValue(1);
  const tx = useSharedValue(0);
  const ty = useSharedValue(0);
  const savedTx = useSharedValue(0);
  const savedTy = useSharedValue(0);
  const width = useSharedValue(0);
  const height = useSharedValue(0);
  const zoomed = useSharedValue(false);

  const clamp = (value: number, s: number, size: number) => {
    'worklet';
    const max = ((s - 1) * size) / 2;
    return Math.min(max, Math.max(-max, value));
  };

  const reset = () => {
    'worklet';
    scale.value = withTiming(1);
    savedScale.value = 1;
    tx.value = withTiming(0);
    ty.value = withTiming(0);
    savedTx.value = 0;
    savedTy.value = 0;
    zoomed.value = false;
  };

  const pinch = usePinchGesture({
    onUpdate: (e) => {
      'worklet';
      scale.value = Math.min(MAX_SCALE, Math.max(0.8, savedScale.value * e.scale));
    },
    onDeactivate: () => {
      'worklet';
      if (scale.value <= MIN_SCALE) {
        reset();
        return;
      }
      savedScale.value = scale.value;
      zoomed.value = true;
      tx.value = withTiming(clamp(tx.value, scale.value, width.value));
      ty.value = withTiming(clamp(ty.value, scale.value, height.value));
      savedTx.value = clamp(tx.value, scale.value, width.value);
      savedTy.value = clamp(ty.value, scale.value, height.value);
    },
  });

  const pan = usePanGesture({
    enabled: zoomed,
    minPointers: 1,
    onUpdate: (e) => {
      'worklet';
      tx.value = clamp(savedTx.value + e.translationX, scale.value, width.value);
      ty.value = clamp(savedTy.value + e.translationY, scale.value, height.value);
    },
    onDeactivate: () => {
      'worklet';
      savedTx.value = tx.value;
      savedTy.value = ty.value;
    },
  });

  const doubleTap = useTapGesture({
    numberOfTaps: 2,
    onActivate: () => {
      'worklet';
      if (scale.value > 1) {
        reset();
      } else {
        scale.value = withTiming(2.5);
        savedScale.value = 2.5;
        zoomed.value = true;
      }
    },
  });

  const singleTap = useTapGesture({
    numberOfTaps: 1,
    runOnJS: true,
    onActivate: () => {
      onSingleTap?.();
    },
  });

  const taps = useExclusiveGestures(doubleTap, singleTap);
  const gesture = useSimultaneousGestures(pinch, pan, taps);

  const animated = useAnimatedStyle(() => ({
    transform: [{ translateX: tx.value }, { translateY: ty.value }, { scale: scale.value }],
  }));

  const onLayout = (e: LayoutChangeEvent) => {
    width.value = e.nativeEvent.layout.width;
    height.value = e.nativeEvent.layout.height;
  };

  return (
    <GestureDetector gesture={gesture}>
      <View style={styles.container} onLayout={onLayout} collapsable={false}>
        <Animated.View style={[styles.container, animated]}>{children}</Animated.View>
      </View>
    </GestureDetector>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, overflow: 'hidden' },
});
