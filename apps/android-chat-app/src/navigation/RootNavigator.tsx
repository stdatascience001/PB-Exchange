import { Ionicons } from '@expo/vector-icons';
import { createBottomTabNavigator } from '@react-navigation/bottom-tabs';
import { DarkTheme, DefaultTheme, NavigationContainer, NavigationState } from '@react-navigation/native';
import { createNativeStackNavigator } from '@react-navigation/native-stack';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { AppState, Platform, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { apiRequest } from '../api/client';
import { MESSAGES_POLL_MS } from '../config';
import { startPoll, useChatEvent, useChatStream } from '../hooks/useChatEvents';
import { registerForPush } from '../push';
import { AddNumberScreen } from '../screens/AddNumberScreen';
import { ChangePasswordScreen } from '../screens/ChangePasswordScreen';
import { ChatScreen } from '../screens/ChatScreen';
import { HomeScreen } from '../screens/HomeScreen';
import { LoginScreen } from '../screens/LoginScreen';
import { MyEntriesScreen } from '../screens/MyEntriesScreen';
import { NotificationSettingsScreen } from '../screens/NotificationSettingsScreen';
import { ProfileScreen } from '../screens/ProfileScreen';
import { useAuth } from '../store/auth';
import { showDesktopNotification, useNotificationSettings } from '../store/notifications';
import { colors, isDark, themedStyles } from '../theme';
import type { RootStackParamList, TabParamList } from './types';

const Stack = createNativeStackNavigator<RootStackParamList>();
const Tabs = createBottomTabNavigator<TabParamList>();

// Built when the navigator mounts (App remounts it after a Light / Dark switch)
const makeNavTheme = () => {
  const base = isDark() ? DarkTheme : DefaultTheme;
  return { ...base, colors: { ...base.colors, background: colors.canvas, primary: colors.navy, card: colors.navy, text: colors.text } };
};

// The open screen / tab, kept across that remount so a Light / Dark switch stays on Profile
let savedNavState: NavigationState | undefined;

const ICONS: Record<keyof TabParamList, keyof typeof Ionicons.glyphMap> = {
  Home: 'home',
  AddNumber: 'add-circle',
  MyEntries: 'list',
  Chat: 'chatbubbles',
  Profile: 'person',
};

// Unread admin messages, for the Chat tab badge
function useUnread() {
  const [unread, setUnread] = useState(0);
  const lastLoad = useRef(0);
  const load = useCallback(async () => {
    lastLoad.current = Date.now();
    try {
      const res = await apiRequest<{ unread: number }>('/chat/messages/unread');
      setUnread(res.data?.unread || 0);
    } catch { /* next time */ }
  }, []);
  // every 15 s, or 60 s while the live stream is connected (it brings new messages right away)
  useEffect(() => {
    void load();
    const stop = startPoll(load, MESSAGES_POLL_MS);
    // back in the foreground: refresh, unless it was just refreshed (web: a quick window switch)
    const sub = AppState.addEventListener('change', (s) => {
      if (s === 'active' && Date.now() - lastLoad.current > 15_000) void load();
    });
    return () => { stop(); sub.remove(); };
  }, [load]);
  // only an admin's message (or the user reading a conversation) changes the count
  useChatEvent((ev) => { if ((ev.type === 'message' && ev.sender === 'ADMIN') || ev.type === 'read' || ev.type === 'cleared') void load(); });
  return { unread, refresh: load };
}

// Notification settings (Profile → Notifications), and on the web build the browser (desktop)
// notification for what the live stream brings while the tab is in the background
function useNotifications() {
  const load = useNotificationSettings((s) => s.load);
  useEffect(() => { void load(); }, [load]);
  useChatEvent((ev) => {
    if (Platform.OS !== 'web') return;
    if (ev.type === 'message' && ev.sender === 'ADMIN' && !ev.change) {
      if (ev.thread === 'result') showDesktopNotification('result', 'Result declared', 'Open PB Chat to see the result');
      else showDesktopNotification('message', 'New message', 'You have a new message from Admin');
    } else if (ev.type === 'entry' && (ev.status === 'ACCEPTED' || ev.status === 'REJECTED')) {
      showDesktopNotification('entry', ev.status === 'ACCEPTED' ? 'Entry accepted' : 'Entry rejected', 'Open PB Chat to see your entry');
    }
  });
}

function MainTabs() {
  useChatStream();
  useEffect(() => { void registerForPush(); }, []);
  useNotifications();
  const { unread, refresh } = useUnread();
  const insets = useSafeAreaInsets();

  return (
    <Tabs.Navigator
      screenOptions={({ route }) => ({
        headerShown: false,
        // Floating pill-shaped bar: set in from the screen edges, fully rounded, with a shadow.
        // Not position:absolute, so no screen's bottom (Send button, chat box) goes under it.
        // Hidden while a chat conversation is open (Chat tab, threadOpen), so the message box sits at the bottom.
        tabBarStyle: route.name === 'Chat' && (route.params as { threadOpen?: boolean } | undefined)?.threadOpen
          ? { display: 'none' }
          : [tabStyles.bar, { marginBottom: Math.max(insets.bottom, 10) }],
        tabBarItemStyle: tabStyles.item,
        tabBarLabelStyle: tabStyles.label,
        tabBarActiveTintColor: colors.white,
        tabBarInactiveTintColor: '#8FA3C7',
        // the open tab's icon sits on a lighter round chip
        tabBarIcon: ({ color, focused }) => (
          <View style={[tabStyles.iconWrap, focused && tabStyles.iconWrapOn]}>
            <Ionicons name={ICONS[route.name]} color={color} size={20} />
          </View>
        ),
      })}
    >
      <Tabs.Screen name="Home" component={HomeScreen} />
      <Tabs.Screen name="AddNumber" component={AddNumberScreen} options={{ title: 'Add Number' }} />
      <Tabs.Screen name="MyEntries" component={MyEntriesScreen} options={{ title: 'My Entries' }} />
      <Tabs.Screen
        name="Chat"
        component={ChatScreen}
        options={{ tabBarBadge: unread > 0 ? unread : undefined }}
        listeners={{ focus: () => { setTimeout(refresh, 1500); } }}
      />
      <Tabs.Screen name="Profile" component={ProfileScreen} />
    </Tabs.Navigator>
  );
}

const tabStyles = themedStyles(() => StyleSheet.create({
  bar: {
    position: 'relative', marginHorizontal: 12, height: 68, paddingTop: 6, paddingBottom: 8,
    backgroundColor: colors.navy, borderRadius: 34, borderTopWidth: 0,
    ...Platform.select({
      ios: { shadowColor: '#0F1D35', shadowOpacity: 0.25, shadowRadius: 12, shadowOffset: { width: 0, height: 6 } },
      android: { elevation: 10 },
      default: { boxShadow: '0 6px 18px rgba(15,29,53,0.30)' } as any,
    }),
  },
  item: { borderRadius: 26 },
  label: { fontSize: 10, fontWeight: '600', textAlign: 'center' },
  iconWrap: { width: 34, height: 26, borderRadius: 13, alignItems: 'center', justifyContent: 'center' },
  iconWrapOn: { backgroundColor: 'rgba(255,255,255,0.14)' },
}));

function NotificationSettingsRoute({ navigation }: any) {
  return <NotificationSettingsScreen onBack={() => navigation.goBack()} />;
}

function ChangePasswordRoute({ navigation }: any) {
  return <ChangePasswordScreen onDone={() => navigation.goBack()} onBack={() => navigation.goBack()} />;
}

export function RootNavigator() {
  const user = useAuth((s) => s.user);
  const [navTheme] = useState(makeNavTheme);

  return (
    <NavigationContainer
      theme={navTheme}
      initialState={user ? savedNavState : undefined}
      onStateChange={(st) => { savedNavState = st; }}
    >
      <Stack.Navigator screenOptions={{ headerShown: false }}>
        {!user ? (
          <Stack.Screen name="Login" component={LoginScreen} />
        ) : user.mustChangePassword ? (
          // the default password has to be replaced before anything else
          <Stack.Screen name="ForceChangePassword">{() => <ChangePasswordScreen />}</Stack.Screen>
        ) : (
          <>
            <Stack.Screen name="Main" component={MainTabs} />
            <Stack.Screen name="ChangePassword" component={ChangePasswordRoute} />
            <Stack.Screen name="NotificationSettings" component={NotificationSettingsRoute} />
          </>
        )}
      </Stack.Navigator>
    </NavigationContainer>
  );
}
