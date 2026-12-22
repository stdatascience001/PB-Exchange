import { Ionicons } from '@expo/vector-icons';
import React from 'react';
import { Modal, Pressable, StyleSheet, Text, View } from 'react-native';
import { create } from 'zustand';
import { colors, dk, radius, shadow, space, themedStyles } from '../theme';

// The app's own popup (in place of the browser's alert / confirm window on the web build):
// a card in the middle of the screen with a title, a message and its buttons.
//   showDialog({ title, message, buttons: [{ text: 'No', style: 'cancel' }, { text: 'Yes', onPress }] })
// <DialogHost /> (App.tsx) draws it. One popup at a time; a new one replaces the open one.
export interface DialogButton {
  text: string;
  style?: 'default' | 'cancel' | 'destructive';
  onPress?: () => void;
}

export interface DialogOptions {
  title: string;
  message?: string;
  // optional detail lines shown in a box under the message (e.g. shift · date, total)
  details?: Array<{ label: string; value: string }>;
  icon?: keyof typeof Ionicons.glyphMap;
  buttons?: DialogButton[];
}

const useDialog = create<{ dialog: DialogOptions | null }>(() => ({ dialog: null }));

export function showDialog(opts: DialogOptions) {
  useDialog.setState({ dialog: opts });
}

const close = () => useDialog.setState({ dialog: null });

export function DialogHost() {
  const dialog = useDialog((s) => s.dialog);
  if (!dialog) return null;
  const buttons = dialog.buttons && dialog.buttons.length ? dialog.buttons : [{ text: 'OK' }];
  const cancel = buttons.find((b) => b.style === 'cancel');

  const press = (b: DialogButton) => {
    close();
    b.onPress?.();
  };

  return (
    <Modal transparent visible animationType="fade" onRequestClose={() => (cancel ? press(cancel) : close())}>
      <Pressable style={styles.backdrop} onPress={() => { if (cancel) press(cancel); }}>
        {/* the card itself doesn't close the popup */}
        <Pressable style={styles.card} onPress={() => undefined}>
          {!!dialog.icon && (
            <View style={styles.iconWrap}>
              <Ionicons name={dialog.icon} size={26} color={colors.accent} />
            </View>
          )}
          <Text style={styles.title}>{dialog.title}</Text>
          {!!dialog.message && <Text style={styles.message}>{dialog.message}</Text>}
          {!!dialog.details?.length && (
            <View style={styles.details}>
              {dialog.details.map((d, i) => (
                <View key={`${d.label}-${i}`} style={[styles.detailRow, i > 0 && styles.detailLine]}>
                  <Text style={styles.detailLabel}>{d.label}</Text>
                  <Text style={styles.detailValue}>{d.value}</Text>
                </View>
              ))}
            </View>
          )}
          <View style={styles.buttons}>
            {buttons.map((b, i) => {
              const isCancel = b.style === 'cancel';
              const isDanger = b.style === 'destructive';
              return (
                <Pressable
                  key={`${b.text}-${i}`}
                  onPress={() => press(b)}
                  style={({ pressed }) => [
                    styles.btn,
                    isCancel ? styles.btnCancel : isDanger ? styles.btnDanger : styles.btnOk,
                    pressed && { opacity: 0.85 },
                  ]}
                >
                  <Text style={[styles.btnText, isCancel && styles.btnTextCancel]}>{b.text}</Text>
                </Pressable>
              );
            })}
          </View>
        </Pressable>
      </Pressable>
    </Modal>
  );
}

const styles = themedStyles(() => StyleSheet.create({
  backdrop: { flex: 1, backgroundColor: colors.overlay, alignItems: 'center', justifyContent: 'center', padding: space.xl },
  card: {
    width: '100%', maxWidth: 360, backgroundColor: colors.surface, borderRadius: 20, padding: space.xl,
    borderWidth: 1, borderColor: dk('#D6DBE6', '#2A3548'), alignItems: 'center', ...shadow,
  },
  iconWrap: {
    width: 52, height: 52, borderRadius: 26, backgroundColor: dk('#EEF2FF', '#1E2A44'),
    alignItems: 'center', justifyContent: 'center', marginBottom: space.md,
  },
  title: { fontSize: 18, fontWeight: '600', color: colors.text, textAlign: 'center' },
  message: { fontSize: 14, color: colors.textMuted, textAlign: 'center', marginTop: 6, lineHeight: 20 },
  details: {
    alignSelf: 'stretch', marginTop: space.md, borderRadius: radius.md, borderWidth: 1,
    borderColor: dk('#E0E7FF', '#2A3548'), backgroundColor: dk('#F5F7FF', '#1A2333'), paddingHorizontal: space.md,
  },
  detailRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingVertical: 9 },
  detailLine: { borderTopWidth: 1, borderTopColor: colors.divider },
  detailLabel: { fontSize: 13, color: colors.textMuted },
  detailValue: { fontSize: 14, fontWeight: '600', color: colors.text, fontVariant: ['tabular-nums'], flexShrink: 1, textAlign: 'right', marginLeft: space.sm },
  buttons: { flexDirection: 'row', gap: space.sm, alignSelf: 'stretch', marginTop: space.lg },
  btn: { flex: 1, height: 46, borderRadius: radius.pill, alignItems: 'center', justifyContent: 'center' },
  btnOk: { backgroundColor: dk('#047857', '#059669') },
  btnDanger: { backgroundColor: colors.red },
  btnCancel: { backgroundColor: colors.surface, borderWidth: 1, borderColor: dk('#D6DBE6', '#2A3548') },
  btnText: { color: colors.white, fontSize: 15, fontWeight: '600' },
  btnTextCancel: { color: colors.text },
}));
