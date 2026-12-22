import { StatusBar } from 'expo-status-bar';
import React, { useEffect, useState } from 'react';
import { ActivityIndicator, Alert, Platform, StyleSheet, View } from 'react-native';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { DialogHost, showDialog } from './src/components/AppDialog';
import { RootNavigator } from './src/navigation/RootNavigator';
import { useAuth } from './src/store/auth';
import { useThemeMode } from './src/store/theme';
import { colors, themedStyles } from './src/theme';

// Web build (testing in a browser): react-native-web's Alert.alert does nothing, so it shows the
// app's own popup (AppDialog) — not the browser's alert / confirm window. Android keeps the
// native dialogs.
if (Platform.OS === 'web' && typeof window !== 'undefined') {
  Alert.alert = (title, message, buttons) => {
    showDialog({
      title: title || '',
      message: message || undefined,
      buttons: (buttons || []).map((b) => ({ text: b.text || 'OK', style: b.style, onPress: b.onPress ? () => b.onPress?.() : undefined })),
    });
  };
}

// PB Chat (Expo): the chat app for the parties (ledgers) — restore the saved session, then the app
export default function App() {
  const ready = useAuth((s) => s.ready);
  const hydrate = useAuth((s) => s.hydrate);

  // Light / Dark mode: read before the first screen draws; a change redraws every screen
  const mode = useThemeMode((s) => s.mode);
  const hydrateTheme = useThemeMode((s) => s.hydrate);
  const [themeReady, setThemeReady] = useState(false);

  useEffect(() => { void hydrate(); }, [hydrate]);
  useEffect(() => { void hydrateTheme().finally(() => setThemeReady(true)); }, [hydrateTheme]);

  return (
    <GestureHandlerRootView style={{ flex: 1 }}>
      <SafeAreaProvider>
        <StatusBar style="light" backgroundColor={colors.navyDark} />
        {ready && themeReady ? <RootNavigator key={mode} /> : (
          <View style={styles.splash}>
            <ActivityIndicator size="large" color={colors.white} />
          </View>
        )}
        <DialogHost key={`dialog-${mode}`} />
      </SafeAreaProvider>
    </GestureHandlerRootView>
  );
}

const styles = themedStyles(() => StyleSheet.create({
  splash: { flex: 1, backgroundColor: colors.navy, alignItems: 'center', justifyContent: 'center' },
}));
