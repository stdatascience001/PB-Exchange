import * as Device from 'expo-device';
import React, { useState } from 'react';
import { KeyboardAvoidingView, Platform, ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { errorMessage } from '../api/client';
import { Button, Card, Field } from '../components/ui';
import { useAuth } from '../store/auth';
import { colors, font, space, themedStyles } from '../theme';

// Login with the ledger's User Name + password (the same the admin sets on Ledgers → Update)
export function LoginScreen() {
  const login = useAuth((s) => s.login);
  const endedReason = useAuth((s) => s.endedReason);
  const clearEndedReason = useAuth((s) => s.clearEndedReason);
  const [userName, setUserName] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async () => {
    if (!userName.trim() || !password) { setError('Please enter User Name and Password'); return; }
    setBusy(true);
    setError(null);
    clearEndedReason();
    try {
      const device = [Device.manufacturer, Device.modelName].filter(Boolean).join(' ') || Platform.OS;
      await login(userName, password, device);
    } catch (err) {
      setError(errorMessage(err, 'Login failed'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <SafeAreaView style={styles.root}>
      <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <ScrollView contentContainerStyle={styles.scroll} keyboardShouldPersistTaps="handled">
          <View style={styles.brand}>
            <Text style={styles.logo}>PB Chat</Text>
            <Text style={styles.tag}>Send your numbers · Chat with admin</Text>
          </View>
          <Card>
            <Text style={[font.h2, { marginBottom: space.lg }]}>Login</Text>
            {!!(error || endedReason) && <Text style={styles.error}>{error || endedReason}</Text>}
            <Field label="User Name" value={userName} onChangeText={setUserName} autoCapitalize="none"
              autoCorrect={false} keyboardType="number-pad" placeholder="e.g. 49498065" returnKeyType="next" />
            <Field label="Password" value={password} onChangeText={setPassword} secureTextEntry
              autoCapitalize="none" placeholder="Password" returnKeyType="go" onSubmitEditing={submit} />
            <Button title="Login" onPress={submit} busy={busy} />
          </Card>
          <Text style={styles.help}>Forgot password? Please contact your admin.</Text>
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

const styles = themedStyles(() => StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.navy },
  scroll: { flexGrow: 1, justifyContent: 'center', padding: space.xl },
  brand: { alignItems: 'center', marginBottom: space.xxl },
  logo: { color: colors.white, fontSize: 34, fontWeight: '600', letterSpacing: 1 },
  tag: { color: '#C7D2FE', marginTop: 6 },
  error: { color: colors.red, backgroundColor: colors.redSoft, padding: space.sm, borderRadius: 6, marginBottom: space.md },
  help: { color: '#C7D2FE', textAlign: 'center', marginTop: space.lg, fontSize: 12 },
}));
