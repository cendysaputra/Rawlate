import type { ComponentProps } from 'react';
import { View, type ColorValue } from 'react-native';
import Ionicons from '@expo/vector-icons/Ionicons';
import { Tabs } from 'expo-router/tabs';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { BrandView, useColors } from '@/components/ui';

type IconName = ComponentProps<typeof Ionicons>['name'];

function Icon({ name, focused, color }: { name: string; focused: boolean; color: ColorValue }) {
  const full = (focused ? name : `${name}-outline`) as IconName;
  return <Ionicons name={full} size={22} color={color as string} />;
}

/** Center upload button. */
function UploadIcon({ focused }: { focused: boolean }) {
  const box = { width: 46, height: 46, borderRadius: 23, alignItems: 'center' as const, justifyContent: 'center' as const };
  return focused ? (
    <BrandView style={box}>
      <Ionicons name="add" size={26} color="#0b0b0f" />
    </BrandView>
  ) : (
    <View style={[box, { backgroundColor: '#0b0b0f' }]}>
      <Ionicons name="add" size={26} color="#c6ff3d" />
    </View>
  );
}

export default function TabsLayout() {
  const c = useColors();
  const insets = useSafeAreaInsets();
  // Android edge-to-edge: keep the tab bar above the system navigation bar.
  const barSize = insets.bottom > 0 ? { height: 64 + insets.bottom, paddingBottom: insets.bottom } : { height: 64 };
  return (
    <Tabs
      screenOptions={{
        headerStyle: { backgroundColor: c.bg },
        headerTintColor: c.text,
        headerTitleStyle: { fontWeight: '800', fontSize: 20 },
        headerShadowVisible: false,
        tabBarStyle: { backgroundColor: c.bg, borderTopColor: c.border, paddingTop: 6, ...barSize },
        tabBarActiveTintColor: c.text,
        tabBarInactiveTintColor: c.muted,
        sceneStyle: { backgroundColor: c.bg },
      }}
    >
      <Tabs.Screen
        name="index"
        options={{
          title: 'Browser',
          headerShown: false,
          tabBarIcon: ({ color, focused }) => <Icon name="compass" focused={focused} color={color} />,
        }}
      />
      <Tabs.Screen
        name="library"
        options={{
          title: 'Pustaka',
          tabBarIcon: ({ color, focused }) => <Icon name="library" focused={focused} color={color} />,
        }}
      />
      <Tabs.Screen
        name="upload"
        options={{
          title: 'Unggah',
          tabBarLabel: () => null,
          tabBarAccessibilityLabel: 'Unggah',
          tabBarIcon: ({ focused }) => <UploadIcon focused={focused} />,
        }}
      />
      <Tabs.Screen
        name="settings"
        options={{
          title: 'Pengaturan',
          tabBarIcon: ({ color, focused }) => <Icon name="settings" focused={focused} color={color} />,
        }}
      />
    </Tabs>
  );
}
