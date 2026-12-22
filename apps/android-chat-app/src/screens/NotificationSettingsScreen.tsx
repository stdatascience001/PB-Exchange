import { Ionicons } from '@expo/vector-icons';
import React, { useEffect, useState } from 'react';
import { ActivityIndicator, Linking, Platform, Pressable, ScrollView, StyleSheet, Switch, Text, TextInput, View } from 'react-native';
import { errorMessage } from '../api/client';
import type { NotificationSettings } from '../api/types';
import { showDialog } from '../components/AppDialog';
import { Header } from '../components/ui';
import {
  desktopPermission, desktopSupported, inDnd, requestDesktopPermission, useNotificationSettings,
} from '../store/notifications';
import { colors, dk, shadow, space, themedStyles } from '../theme';

type BoolKey = { [K in keyof NotificationSettings]: NotificationSettings[K] extends boolean ? K : never }[keyof NotificationSettings];

const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

// "2330" / "23.30" / "9:5" → "23:30" / "09:05"; anything else → null
function normaliseTime(raw: string): string | null {
  const t = raw.trim().replace('.', ':');
  let h: string, m: string;
  if (t.includes(':')) [h, m] = t.split(':');
  else if (/^\d{3,4}$/.test(t)) { h = t.slice(0, t.length - 2); m = t.slice(-2); }
  else if (/^\d{1,2}$/.test(t)) { h = t; m = '00'; }
  else return null;
  const out = `${(h || '').padStart(2, '0')}:${(m || '').padStart(2, '0')}`;
  return TIME_RE.test(out) ? out : null;
}

// Profile → Notifications: all on/off, mobile push, desktop, per kind, sound, preview, mute chats, Do Not Disturb
export function NotificationSettingsScreen({ onBack }: { onBack?: () => void }) {
  const settings = useNotificationSettings((s) => s.settings);
  const loaded = useNotificationSettings((s) => s.loaded);
  const load = useNotificationSettings((s) => s.load);
  const save = useNotificationSettings((s) => s.save);
  const [loading, setLoading] = useState(!loaded);
  const [from, setFrom] = useState(settings.dndFrom);
  const [to, setTo] = useState(settings.dndTo);
  const [deskPerm, setDeskPerm] = useState(desktopPermission());
  const web = Platform.OS === 'web';
  const off = !settings.enabled;

  useEffect(() => {
    void load().finally(() => setLoading(false));
  }, [load]);
  useEffect(() => { setFrom(settings.dndFrom); setTo(settings.dndTo); }, [settings.dndFrom, settings.dndTo]);

  const change = async (patch: Partial<NotificationSettings>) => {
    try {
      await save(patch);
    } catch (err) {
      showDialog({ title: 'Not saved', message: errorMessage(err), icon: 'alert-circle', buttons: [{ text: 'OK' }] });
    }
  };

  const toggleDesktop = async (v: boolean) => {
    if (v) {
      const ok = await requestDesktopPermission();
      setDeskPerm(desktopPermission());
      if (!ok) {
        showDialog({
          title: 'Notifications blocked',
          message: 'Allow notifications for this site in your browser settings, then turn this on again.',
          icon: 'notifications-off',
          buttons: [{ text: 'OK' }],
        });
        return;
      }
    }
    void change({ desktop: v });
  };

  const saveTime = (key: 'dndFrom' | 'dndTo', raw: string, reset: (v: string) => void) => {
    const t = normaliseTime(raw);
    if (!t) {
      reset(settings[key]);
      showDialog({ title: 'Invalid time', message: 'Use 24-hour time, for example 23:00 or 08:00.', icon: 'time', buttons: [{ text: 'OK' }] });
      return;
    }
    reset(t);
    if (t !== settings[key]) void change({ [key]: t });
  };

  const row = (
    icon: keyof typeof Ionicons.glyphMap, label: string, hint: string, key: BoolKey,
    opts: { last?: boolean; disabled?: boolean; onChange?: (v: boolean) => void } = {},
  ) => {
    const disabled = !!opts.disabled;
    return (
      <View style={[styles.row, !opts.last && styles.rowLine, disabled && { opacity: 0.45 }]}>
        <View style={styles.iconBox}><Ionicons name={icon} size={17} color={colors.accent} /></View>
        <View style={{ flex: 1, paddingRight: space.sm }}>
          <Text style={styles.rowTitle}>{label}</Text>
          {!!hint && <Text style={styles.rowHint}>{hint}</Text>}
        </View>
        <Switch
          value={settings[key]}
          disabled={disabled}
          onValueChange={(v) => (opts.onChange ? opts.onChange(v) : void change({ [key]: v }))}
          trackColor={{ false: dk('#CBD2DE', '#2E3A50'), true: colors.green }}
          thumbColor={Platform.OS === 'android' ? colors.white : undefined}
          {...(web ? ({ activeThumbColor: colors.white } as any) : {})}
          accessibilityLabel={label}
        />
      </View>
    );
  };

  const section = (title: string) => <Text style={styles.section}>{title}</Text>;
  const dndNow = inDnd(settings);

  return (
    <View style={styles.root}>
      <Header title="Notifications" subtitle="Choose what you get notified about" onBack={onBack} />
      {loading && !loaded ? (
        <View style={styles.center}><ActivityIndicator color={colors.accent} /></View>
      ) : (
        <ScrollView contentContainerStyle={{ padding: space.md, paddingBottom: space.xxl * 2 }} keyboardShouldPersistTaps="handled">
          {/* Master switch */}
          <View style={[styles.card, styles.master]}>
            {row(off ? 'notifications-off-outline' : 'notifications-outline', 'All notifications',
              off ? 'Off — you will not get any notification' : 'On', 'enabled', { last: true })}
          </View>

          {section('WHERE')}
          <View style={styles.card}>
            {row('phone-portrait-outline', 'Mobile push notifications',
              web ? 'On your phone, in the Android app' : 'On this phone, even when the app is closed', 'mobilePush', { disabled: off, last: !web })}
            {web && row('desktop-outline', 'Desktop notifications',
              !desktopSupported() ? 'This browser does not support notifications'
                : deskPerm === 'denied' ? 'Blocked in the browser — allow it in site settings'
                  : 'In this browser, while the app tab is open', 'desktop',
              { disabled: off || !desktopSupported(), last: true, onChange: (v) => void toggleDesktop(v) })}
          </View>

          {section('NOTIFY ME ABOUT')}
          <View style={styles.card}>
            {row('chatbubble-ellipses-outline', 'New messages', 'Message from Admin', 'messages', { disabled: off })}
            {row('checkmark-done-outline', 'Entry updates', 'Entry accepted or rejected', 'entries', { disabled: off })}
            {row('trophy-outline', 'Results', 'Result declared for a shift you played', 'results', { disabled: off, last: true })}
          </View>

          {section('SOUND & PREVIEW')}
          <View style={styles.card}>
            {row('volume-high-outline', 'Message sound', 'Play a sound with each notification', 'sound', { disabled: off })}
            {row('eye-outline', 'Notification preview', 'Show the message text in the notification', 'preview', { disabled: off, last: true })}
          </View>

          {section('MUTE CHATS')}
          <View style={styles.card}>
            {row('person-circle-outline', 'Mute Admin chat', 'No notification for Admin messages', 'muteAdmin', { disabled: off })}
            {row('megaphone-outline', 'Mute Result chat', 'No notification for results', 'muteResult', { disabled: off, last: true })}
          </View>
          <Text style={styles.note}>Muted chats still show the unread count inside the app.</Text>

          {section('DO NOT DISTURB')}
          <View style={styles.card}>
            {row('moon-outline', 'Do Not Disturb',
              settings.dndEnabled ? (dndNow ? 'Active now — notifications are paused' : `Pauses notifications ${settings.dndFrom} – ${settings.dndTo}`) : 'Pause notifications at set hours',
              'dndEnabled', { disabled: off, last: !settings.dndEnabled })}
            {settings.dndEnabled && (
              <View style={[styles.timeRow, off && { opacity: 0.45 }]}>
                <View style={styles.timeCol}>
                  <Text style={styles.timeLabel}>FROM</Text>
                  <TextInput
                    value={from}
                    onChangeText={setFrom}
                    onBlur={() => saveTime('dndFrom', from, setFrom)}
                    onSubmitEditing={() => saveTime('dndFrom', from, setFrom)}
                    editable={!off}
                    maxLength={5}
                    keyboardType="numbers-and-punctuation"
                    placeholder="23:00"
                    placeholderTextColor={colors.textMuted}
                    style={styles.timeInput}
                  />
                </View>
                <Ionicons name="arrow-forward" size={16} color={colors.textMuted} style={{ marginTop: 18 }} />
                <View style={styles.timeCol}>
                  <Text style={styles.timeLabel}>TO</Text>
                  <TextInput
                    value={to}
                    onChangeText={setTo}
                    onBlur={() => saveTime('dndTo', to, setTo)}
                    onSubmitEditing={() => saveTime('dndTo', to, setTo)}
                    editable={!off}
                    maxLength={5}
                    keyboardType="numbers-and-punctuation"
                    placeholder="08:00"
                    placeholderTextColor={colors.textMuted}
                    style={styles.timeInput}
                  />
                </View>
              </View>
            )}
          </View>
          {settings.dndEnabled && <Text style={styles.note}>24-hour India time. Messages still arrive in the app.</Text>}

          {/* The phone's own switch for this app's notifications can only be changed in the phone settings */}
          {!web && (
            <Pressable onPress={() => void Linking.openSettings()} style={({ pressed }) => [styles.linkBtn, pressed && { opacity: 0.7 }]}>
              <Ionicons name="settings-outline" size={16} color={colors.accent} />
              <Text style={styles.linkText}>Open phone notification settings</Text>
            </Pressable>
          )}
        </ScrollView>
      )}
    </View>
  );
}

const styles = themedStyles(() => StyleSheet.create({
  root: { flex: 1, backgroundColor: dk('#EEF2FB', '#0B1220') },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  card: { backgroundColor: colors.surface, borderRadius: 16, borderWidth: 1, borderColor: dk('#D6DBE6', '#2A3548'), paddingHorizontal: space.lg, ...shadow },
  master: { marginTop: space.sm },
  section: { fontSize: 11, fontWeight: '600', color: colors.textMuted, letterSpacing: 0.5, marginTop: space.xl, marginBottom: space.sm, marginLeft: space.xs },
  row: { flexDirection: 'row', alignItems: 'center', paddingVertical: space.md },
  rowLine: { borderBottomWidth: 1, borderBottomColor: colors.divider },
  iconBox: {
    width: 32, height: 32, borderRadius: 10, backgroundColor: dk('#EEF2FF', '#1E2A44'),
    alignItems: 'center', justifyContent: 'center', marginRight: space.md,
  },
  rowTitle: { fontSize: 15, fontWeight: '500', color: colors.text },
  rowHint: { fontSize: 12, color: colors.textMuted, marginTop: 2 },
  note: { fontSize: 12, color: colors.textMuted, marginTop: space.sm, marginLeft: space.xs },
  timeRow: { flexDirection: 'row', alignItems: 'center', gap: space.md, paddingBottom: space.md, paddingLeft: 44 },
  timeCol: { flex: 1 },
  timeLabel: { fontSize: 11, fontWeight: '600', color: colors.textMuted, letterSpacing: 0.4, marginBottom: 4 },
  timeInput: {
    height: 42, borderRadius: 12, borderWidth: 1, borderColor: dk('#CBD2DE', '#2E3A50'), backgroundColor: colors.surfaceMuted,
    paddingHorizontal: space.md, fontSize: 16, fontWeight: '500', color: colors.text, fontFamily: 'monospace',
  },
  linkBtn: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, marginTop: space.xl, paddingVertical: space.md },
  linkText: { color: colors.accent, fontSize: 14, fontWeight: '500' },
}));
