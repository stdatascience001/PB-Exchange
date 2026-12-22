import React, { useState } from 'react';
import { Alert, KeyboardAvoidingView, Platform, ScrollView, StyleSheet, Text } from 'react-native';
import { apiRequest, errorMessage } from '../api/client';
import { Button, Card, Field, Header } from '../components/ui';
import { useAuth } from '../store/auth';
import { colors, font, space, themedStyles, dk } from '../theme';

// Change Password. Forced on first login while the ledger still has the default password.
// onBack: shown as a back arrow when opened from Profile (not on the forced first-login change)
export function ChangePasswordScreen({ onDone, onBack }: { onDone?: () => void; onBack?: () => void }) {
  const user = useAuth((s) => s.user);
  const setUser = useAuth((s) => s.setUser);
  const logout = useAuth((s) => s.logout);
  const forced = !!user?.mustChangePassword;
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async () => {
    setError(null);
    if (!current || !next) { setError('Please fill all fields'); return; }
    if (next !== confirm) { setError('New passwords do not match'); return; }
    if (next.length < 8 || !/\d/.test(next) || !/[A-Za-z]/.test(next)) {
      setError('Password must be at least 8 characters, with at least 1 number and at least 1 letter');
      return;
    }
    setBusy(true);
    try {
      await apiRequest('/chat-auth/change-password', { method: 'POST', body: { currentPassword: current, newPassword: next } });
      if (user) await setUser({ ...user, mustChangePassword: false });
      Alert.alert('Success', 'Password changed successfully');
      setCurrent(''); setNext(''); setConfirm('');
      onDone?.();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <KeyboardAvoidingView style={{ flex: 1, backgroundColor: colors.canvas }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <Header title="Change Password" subtitle={user?.partyName} onBack={onBack} />
      <ScrollView contentContainerStyle={{ padding: space.lg }} keyboardShouldPersistTaps="handled">
        {forced && (
          <Text style={styles.notice}>
            For your security, please set your own password before using the app.
          </Text>
        )}
        <Card>
          {!!error && <Text style={styles.error}>{error}</Text>}
          <Field label="Current Password" value={current} onChangeText={setCurrent} secureTextEntry autoCapitalize="none" />
          <Field label="New Password" value={next} onChangeText={setNext} secureTextEntry autoCapitalize="none" />
          <Field label="Confirm New Password" value={confirm} onChangeText={setConfirm} secureTextEntry autoCapitalize="none" onSubmitEditing={submit} />
          <Text style={[font.small, { marginBottom: space.md }]}>At least 8 characters, with a number and a letter.</Text>
          <Button title="Save Password" onPress={submit} busy={busy} />
          {forced && <Button title="Logout" color={colors.red} onPress={() => logout(null, true)} style={{ marginTop: space.md }} />}
        </Card>
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

const styles = themedStyles(() => StyleSheet.create({
  notice: { backgroundColor: colors.amberSoft, color: dk('#92400E', '#FCD34D'), padding: space.md, borderRadius: 8, marginBottom: space.md },
  error: { color: colors.red, backgroundColor: colors.redSoft, padding: space.sm, borderRadius: 6, marginBottom: space.md },
}));
