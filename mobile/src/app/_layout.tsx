import { useEffect } from 'react';
import { Platform } from 'react-native';
import { Stack } from 'expo-router';
import * as ScreenCapture from 'expo-screen-capture';
import * as SplashScreen from 'expo-splash-screen';
import { StatusBar } from 'expo-status-bar';
import { GestureHandlerRootView } from 'react-native-gesture-handler';

import { ShareHandler } from '@/components/ShareHandler';
import { useColors } from '@/components/ui';
import { cleanTempFiles } from '@/lib/cleanup';
import { SettingsProvider } from '@/lib/settings';

function RootStack() {
  const c = useColors();
  return (
    <>
      <StatusBar style="auto" />
      <ShareHandler />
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
// Logo stays up until the first screen has drawn
SplashScreen.preventAutoHideAsync().catch(() => {});
SplashScreen.setOptions({ fade: true, duration: 250 });

export default function RootLayout() {
  // Translated pages stay in the app: no screenshots, recordings, or app switcher preview
  useEffect(() => {
    // Set only for the CI build that takes UI screenshots
    if (process.env.EXPO_PUBLIC_ALLOW_SCREENSHOTS === '1') return;
    ScreenCapture.preventScreenCaptureAsync().catch(() => {});
    if (Platform.OS === 'ios') ScreenCapture.enableAppSwitcherProtectionAsync().catch(() => {});
  }, []);
  return (
    <GestureHandlerRootView style={{ flex: 1 }} onLayout={() => SplashScreen.hideAsync().catch(() => {})}>
      <SettingsProvider>
        <RootStack />
      </SettingsProvider>
    </GestureHandlerRootView>
  );
}
