import { Pressable, StyleSheet, Text, View } from 'react-native';
import Ionicons from '@expo/vector-icons/Ionicons';

import { Button, useColors } from './ui';
import { downloadUpdate, useUpdate } from '@/lib/useUpdate';

/** A newer app version to download, until it is closed. */
export function UpdateNotice() {
  const c = useColors();
  const { update, dismissed, dismiss } = useUpdate();
  if (!update || dismissed) return null;
  return (
    <View style={[styles.box, { backgroundColor: c.card }]}>
      <View style={{ flex: 1 }}>
        <Text style={{ color: c.text, fontSize: 14, fontWeight: '500' }}>Versi baru tersedia</Text>
        <Text style={{ color: c.muted, fontSize: 12, marginTop: 2 }}>Rawlate {update.version}</Text>
      </View>
      <Button title="Unduh" small onPress={() => downloadUpdate(update)} />
      <Pressable onPress={dismiss} hitSlop={10} accessibilityRole="button" accessibilityLabel="Tutup">
        <Ionicons name="close" size={20} color={c.muted} />
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  box: {
    marginTop: 14,
    borderRadius: 20,
    paddingLeft: 16,
    paddingRight: 14,
    paddingVertical: 12,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
});
