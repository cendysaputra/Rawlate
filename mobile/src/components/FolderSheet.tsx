import { useEffect, useState, type ComponentProps } from 'react';
import Ionicons from '@expo/vector-icons/Ionicons';
import { KeyboardAvoidingView, Modal, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';

import { useColors } from './ui';

export interface SheetAction {
  label: string;
  icon: ComponentProps<typeof Ionicons>['name'];
  danger?: boolean;
  onPress: () => void;
}

/** Pick or name a folder; extra actions on top. */
export function FolderSheet({
  visible,
  title,
  folders,
  current,
  actions = [],
  pickLabel = 'Pindahkan ke folder',
  initialName = '',
  onPick,
  onClose,
}: {
  visible: boolean;
  title: string;
  folders: string[];
  /** Folder the item is in now */
  current?: string | null;
  actions?: SheetAction[];
  pickLabel?: string;
  initialName?: string;
  onPick: (name: string) => void;
  onClose: () => void;
}) {
  const c = useColors();
  const [name, setName] = useState(initialName);

  useEffect(() => {
    if (visible) setName(initialName);
  }, [visible, initialName]);

  const submit = () => {
    const n = name.trim();
    if (!n) return;
    onPick(n);
  };

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
      <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <Pressable style={styles.backdrop} onPress={onClose}>
          <Pressable style={[styles.sheet, { backgroundColor: c.surface }]} onPress={() => undefined}>
            <Text style={[styles.title, { color: c.text }]} numberOfLines={2}>
              {title}
            </Text>
            {actions.map((a) => (
              <Pressable
                key={a.label}
                accessibilityRole="button"
                onPress={a.onPress}
                style={({ pressed }) => [styles.option, { backgroundColor: pressed ? c.card : 'transparent' }]}
              >
                <Ionicons name={a.icon} size={18} color={a.danger ? c.danger : c.text} />
                <Text style={{ color: a.danger ? c.danger : c.text, fontSize: 15, flex: 1 }}>{a.label}</Text>
              </Pressable>
            ))}
            <Text style={[styles.label, { color: c.muted }]}>{pickLabel}</Text>
            <ScrollView style={{ maxHeight: 260 }} keyboardShouldPersistTaps="handled">
              {folders.map((f) => {
                const active = !!current && f.toLowerCase() === current.toLowerCase();
                return (
                  <Pressable
                    key={f}
                    accessibilityRole="radio"
                    accessibilityState={{ selected: active }}
                    onPress={() => onPick(f)}
                    style={({ pressed }) => [
                      styles.option,
                      { backgroundColor: active ? c.brand : pressed ? c.card : 'transparent' },
                    ]}
                  >
                    <Ionicons name="folder-outline" size={18} color={c.text} />
                    <Text style={{ color: c.text, fontSize: 15, flex: 1 }} numberOfLines={1}>
                      {f}
                    </Text>
                    {active ? <Ionicons name="checkmark" size={18} color={c.text} /> : null}
                  </Pressable>
                );
              })}
              {folders.length === 0 ? (
                <Text style={{ color: c.muted, paddingHorizontal: 12, paddingVertical: 6 }}>Belum ada folder.</Text>
              ) : null}
            </ScrollView>
            <View style={[styles.newRow, { backgroundColor: c.card }]}>
              <TextInput
                value={name}
                onChangeText={setName}
                onSubmitEditing={submit}
                placeholder="Nama folder baru"
                placeholderTextColor={c.muted}
                returnKeyType="done"
                style={{ flex: 1, color: c.text, fontSize: 15, paddingVertical: 10 }}
              />
              <Pressable
                onPress={submit}
                disabled={!name.trim()}
                accessibilityLabel="Simpan folder"
                hitSlop={8}
                style={[styles.save, { backgroundColor: c.brand, opacity: name.trim() ? 1 : 0.4 }]}
              >
                <Ionicons name="checkmark" size={18} color={c.brandInk} />
              </Pressable>
            </View>
          </Pressable>
        </Pressable>
      </KeyboardAvoidingView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.35)', justifyContent: 'center', padding: 24 },
  sheet: { borderRadius: 22, padding: 8, width: '100%', maxWidth: 420, alignSelf: 'center', gap: 2 },
  title: { fontSize: 16, fontWeight: '600', paddingHorizontal: 12, paddingTop: 10, paddingBottom: 6 },
  label: { fontSize: 12, fontWeight: '500', paddingHorizontal: 12, paddingTop: 10, paddingBottom: 4 },
  option: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 12, paddingVertical: 12, borderRadius: 14 },
  newRow: { flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 6, paddingLeft: 12, paddingRight: 6, borderRadius: 14 },
  save: { width: 34, height: 34, borderRadius: 17, alignItems: 'center', justifyContent: 'center' },
});
