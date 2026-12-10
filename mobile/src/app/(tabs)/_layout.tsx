import { Text, type ColorValue } from 'react-native';
import { Tabs } from 'expo-router/tabs';

import { useColors } from '@/components/ui';

function Icon({ glyph, color }: { glyph: string; color: ColorValue }) {
  return <Text style={{ fontSize: 18, color }}>{glyph}</Text>;
}

export default function TabsLayout() {
  const c = useColors();
  return (
    <Tabs
      screenOptions={{
        headerStyle: { backgroundColor: c.card },
        headerTintColor: c.text,
        tabBarStyle: { backgroundColor: c.card, borderTopColor: c.border },
        tabBarActiveTintColor: c.accent,
        tabBarInactiveTintColor: c.muted,
        sceneStyle: { backgroundColor: c.bg },
      }}
    >
      <Tabs.Screen
        name="index"
        options={{ title: 'Pustaka', tabBarIcon: ({ color }) => <Icon glyph="▤" color={color} /> }}
      />
      <Tabs.Screen
        name="upload"
        options={{ title: 'Unggah', tabBarIcon: ({ color }) => <Icon glyph="⇪" color={color} /> }}
      />
      <Tabs.Screen
        name="browser"
        options={{ title: 'Browser', headerShown: false, tabBarIcon: ({ color }) => <Icon glyph="◎" color={color} /> }}
      />
      <Tabs.Screen
        name="settings"
        options={{ title: 'Pengaturan', tabBarIcon: ({ color }) => <Icon glyph="⚙" color={color} /> }}
      />
    </Tabs>
  );
}
