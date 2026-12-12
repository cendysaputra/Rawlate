import { useEffect } from 'react';
import { Platform } from 'react-native';
import { Stack } from 'expo-router';
import * as ScreenCapture from 'expo-screen-capture';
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
      {Platform.OS !== 'web' ? <ShareHandler /> : null}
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
        <Stack.Screen name="edit/[id]/[index]" options={{ title: 'Edit balon' }} />
        <Stack.Screen name="glossary/[titleId]" options={{ title: 'Glosarium' }} />
      </Stack>
    </>
  );
}

// Startup cleanup
cleanTempFiles();

export default function RootLayout() {
  // Translated pages stay in the app: no screenshots, recordings, or app switcher preview
  useEffect(() => {
    if (Platform.OS === 'web') return;
    ScreenCapture.preventScreenCaptureAsync().catch(() => {});
    if (Platform.OS === 'ios') ScreenCapture.enableAppSwitcherProtectionAsync().catch(() => {});
  }, []);
  return (
    <GestureHandlerRootView style={{ flex: 1 }}>
      <SettingsProvider>
        <RootStack />
      </SettingsProvider>
    </GestureHandlerRootView>
  );
}
