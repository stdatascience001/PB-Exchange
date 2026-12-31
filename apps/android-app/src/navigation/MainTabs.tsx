import { MaterialCommunityIcons, MaterialIcons } from '@expo/vector-icons';
import { createBottomTabNavigator } from '@react-navigation/bottom-tabs';
import React from 'react';
import { StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { AppHeader } from '../components/AppHeader';
import { OfflineBanner } from '../components/OfflineBanner';
import { hasMasterTab, hasReportTab } from '../config/roleAccess';
import { SHOW_USER_CHATS } from '../config';
import { CallOverlay } from '../screens/CallScreens';
import { ChatScreen } from '../screens/ChatScreen';
import { DashboardScreen } from '../screens/DashboardScreen';
import { MasterScreen } from '../screens/MasterScreen';
import { ReportScreen } from '../screens/ReportScreen';
import { useAuth } from '../store/auth';
import { isChatAdmin, totalUnread, useAdminChat, useAdminChatConnection } from '../store/adminChat';
import { useCallConnection, useCalls } from '../store/calls';
import { colors } from '../theme';
import { tap } from '../utils/haptics';
import type { TabParamList } from './types';

const Tab = createBottomTabNavigator<TabParamList>();

// Bottom bar (live app): Dashboard · Master · Report · Chat on navy, the active tab in white.
// Master / Report show only when the role may open something in them (website role rules).
export function MainTabs() {
  const insets = useSafeAreaInsets();
  const role = useAuth((s) => s.user?.roleName);
  // Developer / Super Admin / Admin: chat with the app users — the list + live connection run while
  // signed in, and the Chat tab shows how many user messages are unread
  const chatAdmin = isChatAdmin(role) && SHOW_USER_CHATS;
  useAdminChatConnection(chatAdmin);
  const chatUnread = useAdminChat((s) => totalUnread(s.users));
  // Chat → Call (Developer / Super Admin / Admin): the calls connection runs while signed in, so a
  // call can ring on any screen (CallOverlay); missed calls count on the Chat tab too
  const caller = isChatAdmin(role);
  useCallConnection(caller);
  const missedCalls = useCalls((s) => s.missed);
  const badge = (chatAdmin ? chatUnread : 0) + (caller ? missedCalls : 0);
  return (
    <>
    <Tab.Navigator
      screenOptions={({ route }) => ({
        header: () => (
          <View>
            <AppHeader />
            <OfflineBanner />
          </View>
        ),
        tabBarStyle: [styles.bar, { height: 74 + insets.bottom, paddingBottom: insets.bottom + 8 }],
        tabBarActiveTintColor: colors.white,
        tabBarInactiveTintColor: '#5B6B86',
        tabBarLabelStyle: styles.label,
        tabBarIcon: ({ color }) => tabIcon(route.name, color),
      })}
      screenListeners={{ tabPress: () => tap() }}
    >
      <Tab.Screen name="Dashboard" component={DashboardScreen} />
      {hasMasterTab(role) && <Tab.Screen name="Master" component={MasterScreen} />}
      {hasReportTab(role) && <Tab.Screen name="Report" component={ReportScreen} />}
      <Tab.Screen
        name="Chat"
        component={ChatScreen}
        options={badge > 0 ? { tabBarBadge: badge > 99 ? '99+' : badge, tabBarBadgeStyle: styles.badge } : undefined}
      />
    </Tab.Navigator>
    {caller && <CallOverlay />}
    </>
  );
}

function tabIcon(name: keyof TabParamList, color: string) {
  switch (name) {
    case 'Dashboard': return <MaterialIcons name="desktop-windows" size={30} color={color} />;
    case 'Master': return <MaterialCommunityIcons name="view-dashboard-variant-outline" size={30} color={color} />;
    case 'Report': return <MaterialCommunityIcons name="receipt" size={30} color={color} />;
    default: return <MaterialIcons name="chat" size={30} color={color} />;
  }
}

const styles = StyleSheet.create({
  bar: { backgroundColor: colors.navy, borderTopWidth: 0, paddingTop: 8 },
  label: { fontSize: 15, fontWeight: '600', marginTop: 2 },
  badge: { backgroundColor: colors.crimson, color: colors.white, fontSize: 11, fontWeight: '700' },
});
