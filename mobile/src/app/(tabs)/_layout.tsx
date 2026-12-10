import type { ComponentProps } from 'react';
import type { ColorValue } from 'react-native';
import Ionicons from '@expo/vector-icons/Ionicons';
import { Tabs } from 'expo-router/tabs';

import { useColors } from '@/components/ui';

function Icon({ name, color }: { name: ComponentProps<typeof Ionicons>['name']; color: ColorValue }) {
  return <Ionicons name={name} size={22} color={color as string} />;
}

export default function TabsLayout() {
  const c = useColors();
  return (
    <Tabs
      screenOptions={{
        headerStyle: { backgroundColor: c.bg },
        headerTintColor: c.text,
        tabBarStyle: { backgroundColor: c.bg, borderTopColor: c.border },
        tabBarActiveTintColor: c.accent,
        tabBarInactiveTintColor: c.muted,
        headerShadowVisible: false,
        sceneStyle: { backgroundColor: c.bg },
      }}
    >
      <Tabs.Screen
        name="index"
        options={{ title: 'Browser', headerShown: false, tabBarIcon: ({ color }) => <Icon name="compass-outline" color={color} /> }}
      />
      <Tabs.Screen
        name="library"
        options={{ title: 'Pustaka', tabBarIcon: ({ color }) => <Icon name="library-outline" color={color} /> }}
      />
      <Tabs.Screen
        name="upload"
        options={{ title: 'Unggah', tabBarIcon: ({ color }) => <Icon name="cloud-upload-outline" color={color} /> }}
      />
      <Tabs.Screen
        name="settings"
        options={{ title: 'Pengaturan', tabBarIcon: ({ color }) => <Icon name="settings-outline" color={color} /> }}
      />
    </Tabs>
  );
}
