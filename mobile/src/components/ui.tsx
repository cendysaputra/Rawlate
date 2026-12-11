import type { ReactNode } from 'react';
import {
  ActivityIndicator,
  Pressable,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  View,
  type StyleProp,
  type TextInputProps,
  type TextStyle,
  type ViewStyle,
} from 'react-native';

// Light palette
const light = {
  bg: '#ffffff',
  card: '#f4f4f5',
  surface: '#ffffff',
  text: '#0b0b0f',
  muted: '#86868f',
  border: '#e8e8eb',
  accent: '#0b0b0f',
  accentText: '#ffffff',
  brand: '#c6ff3d',
  brandInk: '#0b0b0f',
  danger: '#d92d20',
  ok: '#16a34a',
  chip: '#efeff1',
};

export type Palette = typeof light;

/** Light theme only. */
export function useColors(): Palette {
  return light;
}

/** Web switch thumb. */
export const WEB_THUMB = { activeThumbColor: '#0b0b0f' } as object;

/** Lime accent view. */
export function BrandView({ children, style }: { children?: ReactNode; style?: StyleProp<ViewStyle> }) {
  return <View style={[{ backgroundColor: light.brand }, style]}>{children}</View>;
}

export function Screen({ children, style }: { children: ReactNode; style?: StyleProp<ViewStyle> }) {
  const c = useColors();
  return <View style={[{ flex: 1, backgroundColor: c.bg }, style]}>{children}</View>;
}

export function Card({ children, style }: { children: ReactNode; style?: StyleProp<ViewStyle> }) {
  const c = useColors();
  return (
    <View style={[styles.card, { backgroundColor: c.card }, style]}>{children}</View>
  );
}

export function Title({ children }: { children: ReactNode }) {
  const c = useColors();
  return <Text style={[styles.title, { color: c.text }]}>{children}</Text>;
}

export function Label({ children }: { children: ReactNode }) {
  const c = useColors();
  return <Text style={[styles.label, { color: c.muted }]}>{children}</Text>;
}

export function Body({ children, muted, style }: { children: ReactNode; muted?: boolean; style?: StyleProp<TextStyle> }) {
  const c = useColors();
  return <Text style={[styles.body, { color: muted ? c.muted : c.text }, style]}>{children}</Text>;
}

export function ErrorText({ children }: { children: ReactNode }) {
  const c = useColors();
  if (!children) return null;
  return <Text style={[styles.body, { color: c.danger }]}>{children}</Text>;
}

type ButtonKind = 'primary' | 'secondary' | 'danger';

export function Button({
  title,
  onPress,
  kind = 'primary',
  disabled,
  loading,
  style,
  small,
}: {
  title: string;
  onPress: () => void;
  kind?: ButtonKind;
  disabled?: boolean;
  loading?: boolean;
  style?: StyleProp<ViewStyle>;
  small?: boolean;
}) {
  const c = useColors();
  const bg = kind === 'primary' ? c.brand : kind === 'danger' ? c.danger : c.surface;
  const fg = kind === 'danger' ? '#fff' : c.text;
  return (
    <Pressable
      accessibilityRole="button"
      onPress={onPress}
      disabled={disabled || loading}
      style={({ pressed }) => [
        styles.button,
        small && styles.buttonSmall,
        { backgroundColor: bg, opacity: disabled ? 0.45 : pressed ? 0.8 : 1 },
        style,
      ]}
    >
      {loading ? (
        <ActivityIndicator color={fg} />
      ) : (
        <Text style={[styles.buttonText, small && { fontSize: 13 }, { color: fg }]}>{title}</Text>
      )}
    </Pressable>
  );
}

export function Field(props: TextInputProps & { label?: string }) {
  const c = useColors();
  const { label, style, ...rest } = props;
  return (
    <View style={{ gap: 6 }}>
      {label ? <Label>{label}</Label> : null}
      <TextInput
        placeholderTextColor={c.muted}
        {...rest}
        style={[styles.input, { color: c.text, borderColor: c.surface, backgroundColor: c.surface }, style]}
      />
    </View>
  );
}

export function Chips<T extends string>({
  options,
  value,
  onChange,
}: {
  options: { value: T; label: string }[];
  value: T;
  onChange: (v: T) => void;
}) {
  const c = useColors();
  return (
    <View style={styles.chips}>
      {options.map((o) => {
        const active = o.value === value;
        return (
          <Pressable
            key={o.value}
            accessibilityRole="radio"
            accessibilityState={{ selected: active }}
            onPress={() => onChange(o.value)}
            style={[styles.chip, { backgroundColor: active ? c.brand : c.surface }]}
          >
            <Text style={{ color: c.text, fontSize: 13, fontWeight: active ? '500' : '500' }}>{o.label}</Text>
          </Pressable>
        );
      })}
    </View>
  );
}

export function Toggle({ label, value, onChange, hint }: { label: string; value: boolean; onChange: (v: boolean) => void; hint?: string }) {
  const c = useColors();
  return (
    <View style={styles.toggle}>
      <View style={{ flex: 1 }}>
        <Text style={{ color: c.text, fontSize: 15 }}>{label}</Text>
        {hint ? <Text style={{ color: c.muted, fontSize: 12, marginTop: 2 }}>{hint}</Text> : null}
      </View>
      <Switch
        value={value}
        onValueChange={onChange}
        trackColor={{ true: c.brand, false: c.border }}
        thumbColor={value ? c.accent : '#ffffff'}
        {...WEB_THUMB}
      />
    </View>
  );
}

/** Titled group of rows. */
export function Section({ title, children, style }: { title: string; children: ReactNode; style?: StyleProp<ViewStyle> }) {
  const c = useColors();
  return (
    <View style={{ gap: 10 }}>
      <View style={styles.sectionHead}>
        <View style={[styles.sectionMark, { backgroundColor: c.brand }]} />
        <Text style={[styles.sectionTitle, { color: c.text }]}>{title}</Text>
      </View>
      <View style={[styles.card, { backgroundColor: c.card }, style]}>{children}</View>
    </View>
  );
}

export function Divider() {
  const c = useColors();
  return <View style={{ height: StyleSheet.hairlineWidth, backgroundColor: c.border }} />;
}

export function ProgressBar({ value }: { value: number }) {
  const c = useColors();
  const pct = Math.max(0, Math.min(1, value)) * 100;
  return (
    <View style={[styles.progress, { backgroundColor: c.chip }]}>
      <View style={{ width: `${pct}%`, height: '100%', borderRadius: 4, backgroundColor: c.accent }} />
    </View>
  );
}

export function Badge({ text, color }: { text: string; color?: string }) {
  const c = useColors();
  return (
    <View style={[styles.badge, { borderColor: color ?? c.border }]}>
      <Text style={{ color: color ?? c.muted, fontSize: 11, fontWeight: '600' }}>{text}</Text>
    </View>
  );
}

export function statusColor(c: Palette, status: string): string {
  if (status === 'done') return c.ok;
  if (status === 'failed') return c.danger;
  if (status === 'processing') return c.text;
  return c.muted;
}

const styles = StyleSheet.create({
  card: { borderRadius: 22, padding: 16, gap: 10 },
  title: { fontSize: 22, fontWeight: '500', letterSpacing: -0.5 },
  label: { fontSize: 12, fontWeight: '600', letterSpacing: 0.2 },
  body: { fontSize: 15, lineHeight: 21 },
  button: { minHeight: 50, borderRadius: 999, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 20 },
  buttonSmall: { minHeight: 38, paddingHorizontal: 14 },
  buttonText: { fontSize: 15, fontWeight: '500' },
  input: { borderWidth: 1, borderRadius: 14, paddingHorizontal: 14, paddingVertical: 12, fontSize: 15 },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  chip: { paddingHorizontal: 14, paddingVertical: 8, borderRadius: 999 },
  sectionHead: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 4 },
  sectionMark: { width: 4, height: 16, borderRadius: 2 },
  sectionTitle: { fontSize: 15, fontWeight: '500', letterSpacing: -0.2 },
  toggle: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  progress: { height: 8, borderRadius: 4, overflow: 'hidden' },
  badge: { borderWidth: 1, borderRadius: 999, paddingHorizontal: 8, paddingVertical: 2, alignSelf: 'flex-start' },
});
