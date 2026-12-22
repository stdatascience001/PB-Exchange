import { Ionicons } from '@expo/vector-icons';
import React from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, TextInput, TextInputProps, View, ViewStyle } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { colors, font, radius, shadow, space, STATUS_COLORS, themedStyles } from '../theme';

// onBack (optional): a back arrow on the left of the title
export function Header({ title, subtitle, right, onBack }: { title: string; subtitle?: string; right?: React.ReactNode; onBack?: () => void }) {
  return (
    <SafeAreaView edges={['top']} style={styles.headerWrap}>
      <View style={styles.header}>
        {!!onBack && (
          <Pressable onPress={onBack} hitSlop={12} style={styles.headerBack} accessibilityLabel="Back">
            <Ionicons name="arrow-back" size={22} color={colors.white} />
          </Pressable>
        )}
        <View style={{ flex: 1 }}>
          <Text style={font.title} numberOfLines={1}>{title}</Text>
          {!!subtitle && <Text style={styles.headerSub} numberOfLines={1}>{subtitle}</Text>}
        </View>
        {right}
      </View>
    </SafeAreaView>
  );
}

export function Card({ children, style }: { children: React.ReactNode; style?: ViewStyle }) {
  return <View style={[styles.card, style]}>{children}</View>;
}

export function Button({ title, onPress, disabled, busy, color = colors.navy, style }: {
  title: string; onPress: () => void; disabled?: boolean; busy?: boolean; color?: string; style?: ViewStyle;
}) {
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled || busy}
      style={({ pressed }) => [styles.btn, { backgroundColor: color, opacity: disabled ? 0.5 : pressed ? 0.85 : 1 }, style]}
    >
      {busy ? <ActivityIndicator color={colors.white} /> : <Text style={styles.btnText}>{title}</Text>}
    </Pressable>
  );
}

export function Field({ label, ...props }: TextInputProps & { label: string }) {
  return (
    <View style={{ marginBottom: space.md }}>
      <Text style={[font.label, { marginBottom: 6 }]}>{label}</Text>
      <TextInput placeholderTextColor={colors.textFaint} {...props} style={[styles.input, props.style]} />
    </View>
  );
}

export function StatusPill({ status }: { status: string }) {
  const c = STATUS_COLORS[status] || STATUS_COLORS.CANCELLED;
  return (
    <View style={[styles.pill, { backgroundColor: c.bg }]}>
      <Text style={[styles.pillText, { color: c.fg }]}>{status}</Text>
    </View>
  );
}

export function Empty({ text }: { text: string }) {
  return <Text style={styles.empty}>{text}</Text>;
}

const styles = themedStyles(() => StyleSheet.create({
  headerWrap: { backgroundColor: colors.navy },
  header: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: space.lg, paddingVertical: space.md },
  headerSub: { color: '#C7D2FE', fontSize: 12, marginTop: 2 },
  headerBack: { marginRight: space.md, padding: 2 },
  card: { backgroundColor: colors.surface, borderRadius: radius.md, padding: space.lg, ...shadow },
  btn: { height: 48, borderRadius: radius.sm, alignItems: 'center', justifyContent: 'center', paddingHorizontal: space.lg },
  btnText: { color: colors.white, fontWeight: '600', fontSize: 15, letterSpacing: 0.5, textTransform: 'uppercase' },
  input: {
    height: 48, borderWidth: 1, borderColor: colors.border, borderRadius: radius.sm, paddingHorizontal: space.md,
    backgroundColor: colors.surface, fontSize: 16, color: colors.text,
  },
  pill: { paddingHorizontal: 8, paddingVertical: 3, borderRadius: radius.pill, alignSelf: 'flex-start' },
  pillText: { fontSize: 11, fontWeight: '600', letterSpacing: 0.3 },
  empty: { textAlign: 'center', color: colors.textFaint, marginTop: 40, fontSize: 14 },
}));
