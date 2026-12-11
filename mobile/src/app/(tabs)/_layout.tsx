import type { ComponentProps } from 'react';
import { Pressable, View, type ColorValue } from 'react-native';
import Ionicons from '@expo/vector-icons/Ionicons';
import { Tabs } from 'expo-router/tabs';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { useColors } from '@/components/ui';

type IconName = ComponentProps<typeof Ionicons>['name'];

function Icon({ name, focused, color }: { name: string; focused: boolean; color: ColorValue }) {
  const c = useColors();
  const full = (focused ? name : `${name}-outline`) as IconName;
  return (
    <View style={{ alignItems: 'center' }}>
      <View style={{ height: 3, width: 20, borderRadius: 2, marginBottom: 5, backgroundColor: focused ? c.brand : 'transparent' }} />
      <Ionicons name={full} size={22} color={color as string} />
    </View>
  );
}

/** Tab button without ripple. */
function TabButton(props: ComponentProps<typeof Pressable> & Record<string, unknown>) {
  const { android_ripple: _ripple, hoverEffect: _hover, pressOpacity: _opacity, ref: _ref, href: _href, ...rest } = props;
  return <Pressable {...rest} />;
}

export default function TabsLayout() {
  const c = useColors();
  const insets = useSafeAreaInsets();
  // Stay above Android nav bar
  const barSize = insets.bottom > 0 ? { height: 64 + insets.bottom, paddingBottom: insets.bottom } : { height: 64 };
  const icon = (name: string) =>
    function TabIcon({ color, focused }: { color: ColorValue; focused: boolean }) {
      return <Icon name={name} focused={focused} color={color} />;
    };
  return (
    <Tabs
      screenOptions={{
        headerStyle: { backgroundColor: c.bg },
        headerTintColor: c.text,
        headerTitleStyle: { fontWeight: '500', fontSize: 22, letterSpacing: -0.4 },
        headerShadowVisible: false,
        tabBarStyle: { backgroundColor: c.bg, borderTopColor: c.border, ...barSize },
        tabBarActiveTintColor: c.text,
        tabBarInactiveTintColor: c.muted,
        tabBarLabelStyle: { fontWeight: '500', fontSize: 11 },
        tabBarIconStyle: { height: 32 },
        tabBarAllowFontScaling: false,
        tabBarButton: (props) => <TabButton {...(props as ComponentProps<typeof TabButton>)} />,
        sceneStyle: { backgroundColor: c.bg },
      }}
    >
      <Tabs.Screen name="index" options={{ title: 'Browser', headerShown: false, tabBarIcon: icon('compass') }} />
      <Tabs.Screen name="library" options={{ title: 'Pustaka', tabBarIcon: icon('library') }} />
      <Tabs.Screen name="upload" options={{ title: 'Unggah', tabBarIcon: icon('add-circle') }} />
      <Tabs.Screen name="settings" options={{ title: 'Pengaturan', tabBarIcon: icon('settings') }} />
    </Tabs>
  );
}
