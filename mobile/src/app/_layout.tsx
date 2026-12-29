import { useEffect } from 'react';
import { requireOptionalNativeModule } from 'expo';
import { AppState, Platform } from 'react-native';
import { Stack, usePathname } from 'expo-router';
import * as ScreenCapture from 'expo-screen-capture';
import * as SplashScreen from 'expo-splash-screen';
import { StatusBar } from 'expo-status-bar';
import { GestureHandlerRootView } from 'react-native-gesture-handler';

import { NotificationHandler } from '@/components/NotificationHandler';
import { ShareHandler } from '@/components/ShareHandler';
import { useColors } from '@/components/ui';
import { loadChapterCache } from '@/lib/chapterCache';
import { cleanTempFiles } from '@/lib/cleanup';
import { SettingsProvider } from '@/lib/settings';

function RootStack() {
  const c = useColors();
  return (
    <>
      <StatusBar style="auto" />
      {/* iOS has no share extension (it needs an App Group, which a free Apple ID
          cannot sign), and expo-sharing throws there without one. */}
      {Platform.OS === 'android' ? <ShareHandler /> : null}
      <NotificationHandler />
      <Stack
        screenOptions={{
          headerStyle: { backgroundColor: c.card },
          headerTintColor: c.text,
          contentStyle: { backgroundColor: c.bg },
          headerBackButtonDisplayMode: 'minimal',
        }}
      >
        <Stack.Screen name="(tabs)" options={{ headerShown: false }} />
        <Stack.Screen name="job/[id]" options={{ title: 'Chapter' }} />
        <Stack.Screen name="reader/[id]" options={{ headerShown: false }} />
        <Stack.Screen name="glossary/[titleId]" options={{ title: 'Glosarium' }} />
      </Stack>
    </>
  );
}

// Startup cleanup
cleanTempFiles();
// Read the phone translation index early, so a chapter read before opens at once
void loadChapterCache();
// Logo stays up until the first screen has drawn
SplashScreen.preventAutoHideAsync().catch(() => {});
SplashScreen.setOptions({ fade: true, duration: 250 });

// The library only calls Android once per key, so a call that ran too early is never
// repeated. On Android the native call is made directly each time (it only adds a flag).
const NativeScreenCapture =
  Platform.OS === 'android'
    ? requireOptionalNativeModule<{ preventScreenCapture?: () => Promise<void> }>('ExpoScreenCapture')
    : null;

function blockScreenCapture() {
  if (NativeScreenCapture?.preventScreenCapture) {
    NativeScreenCapture.preventScreenCapture().catch(() => {});
    return;
  }
  ScreenCapture.preventScreenCaptureAsync().catch(() => {});
  if (Platform.OS === 'ios') ScreenCapture.enableAppSwitcherProtectionAsync().catch(() => {});
}

export default function RootLayout() {
  // Translated pages stay in the app: no screenshots, recordings, or app switcher preview.
  // Android also sets the block natively at startup (plugins/with-secure-window.js);
  // this re-applies it on start, a moment later, on every return to the app and every screen change.
  const pathname = usePathname();
  useEffect(() => {
    blockScreenCapture();
    const retry = setTimeout(blockScreenCapture, 800);
    const sub = AppState.addEventListener('change', (s) => {
      if (s === 'active') blockScreenCapture();
    });
    return () => {
      clearTimeout(retry);
      sub.remove();
    };
  }, []);
  useEffect(() => {
    blockScreenCapture();
  }, [pathname]);
  return (
    <GestureHandlerRootView style={{ flex: 1 }} onLayout={() => SplashScreen.hideAsync().catch(() => {})}>
      <SettingsProvider>
        <RootStack />
      </SettingsProvider>
    </GestureHandlerRootView>
  );
}
