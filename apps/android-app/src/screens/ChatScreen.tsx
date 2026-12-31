import { MaterialIcons } from '@expo/vector-icons';
import React, { useCallback, useEffect, useState } from 'react';
import { Pressable, RefreshControl, ScrollView, StyleSheet, Text, View } from 'react-native';
import { apiRequest } from '../api/client';
import type { MyMessage } from '../api/types';
import { useAuth } from '../store/auth';
import { isChatAdmin, totalUnread, useAdminChat } from '../store/adminChat';
import { colors, radius, shadow } from '../theme';
import { dmyTime } from '../utils/format';
import { tap } from '../utils/haptics';
import { AdminChatList } from './AdminChatScreens';
import { WhatsAppChatList } from './WhatsAppScreens';
import { SHOW_USER_CHATS } from '../config';
import { CallsView } from './CallScreens';
import { useCalls } from '../store/calls';

// Chat tab.
//   DEVELOPER / SUPER ADMIN / ADMIN: "User Chats" (chat with the chat-app users), "WhatsApp" (the
//   CRM's WhatsApp groups / chats, WhatsAppScreens.tsx) and "Notices".
//   Every other role: Notices only, as before.
// Notices = the messages the admin has set for this user's role (GET /messages/mine — the same
// MESSAGE ticker and flash message the web app shows under its navbar).
export function ChatScreen() {
  const role = useAuth((s) => s.user?.roleName);
  const [tab, setTab] = useState<'chats' | 'whatsapp' | 'notices'>(SHOW_USER_CHATS ? 'chats' : 'whatsapp');
  const unread = useAdminChat((s) => totalUnread(s.users));
  const missedCalls = useCalls((s) => s.missed);
  if (!isChatAdmin(role)) return <NoticesView />;
  // "User Chats" is hidden while SHOW_USER_CHATS (config.ts) is false
  const tabs = SHOW_USER_CHATS ? (['chats', 'whatsapp', 'notices'] as const) : (['whatsapp', 'notices'] as const);
  return (
    <View style={{ flex: 1, backgroundColor: colors.canvas }}>
      <View style={styles.tabs}>
        {tabs.map((t) => (
          <Pressable key={t} onPress={() => { tap(); setTab(t); }} style={[styles.tab, tab === t && styles.tabOn]}>
            <Text style={[styles.tabText, tab === t && styles.tabTextOn]}>
              {t === 'chats' ? 'User Chats' : t === 'whatsapp' ? 'WhatsApp' : 'Call'}
            </Text>
            {t === 'chats' && unread > 0 && (
              <View style={styles.tabBadge}><Text style={styles.tabBadgeText}>{unread > 99 ? '99+' : unread}</Text></View>
            )}
            {t === 'notices' && missedCalls > 0 && (
              <View style={styles.tabBadge}><Text style={styles.tabBadgeText}>{missedCalls > 99 ? '99+' : missedCalls}</Text></View>
            )}
          </Pressable>
        ))}
      </View>
      {/* "Call": user-to-user audio / video calls (CallScreens.tsx); the Notices are its third chip */}
      {tab === 'chats' ? <AdminChatList /> : tab === 'whatsapp' ? <WhatsAppChatList /> : <CallsView notices={<NoticesView />} />}
    </View>
  );
}

function NoticesView() {
  const [data, setData] = useState<MyMessage | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await apiRequest<MyMessage>('/messages/mine');
      setData(res.data || null);
      setError(null);
    } catch (err: any) {
      setError(err?.message || 'Failed to load messages');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  const items = [
    data?.flashMessage ? { title: 'Flash Message', text: data.flashMessage, icon: 'campaign' as const } : null,
    data?.message ? { title: 'Message', text: data.message, icon: 'chat' as const } : null,
  ].filter(Boolean) as Array<{ title: string; text: string; icon: 'campaign' | 'chat' }>;

  return (
    <ScrollView
      style={{ flex: 1, backgroundColor: colors.canvas }}
      contentContainerStyle={{ padding: 22, flexGrow: 1 }}
      refreshControl={<RefreshControl refreshing={loading} onRefresh={load} colors={[colors.navy]} />}
    >
      <Text style={styles.title}>Messages</Text>
      {items.map((m) => (
        <View key={m.title} style={styles.card}>
          <View style={styles.cardHead}>
            <MaterialIcons name={m.icon} size={22} color={colors.navy} />
            <Text style={styles.cardTitle}>{m.title}</Text>
          </View>
          <Text style={styles.text}>{m.text}</Text>
          {!!data?.updatedAt && <Text style={styles.time}>{dmyTime(data.updatedAt)}</Text>}
        </View>
      ))}
      {!loading && items.length === 0 && (
        <Text style={styles.empty}>{error || 'No messages for you right now'}</Text>
      )}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  title: { fontSize: 28, fontWeight: '600', color: colors.text, marginBottom: 18, marginTop: 4 },
  card: { backgroundColor: colors.surface, borderRadius: radius.md, padding: 18, marginBottom: 16, ...shadow },
  cardHead: { flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 8 },
  cardTitle: { fontSize: 16, fontWeight: '700', color: colors.navy, textTransform: 'uppercase' },
  text: { fontSize: 16, color: colors.text, lineHeight: 22 },
  time: { fontSize: 12, color: colors.textMuted, marginTop: 10 },
  empty: { textAlign: 'center', color: colors.textMuted, marginTop: 48, fontSize: 15 },
  tabs: { flexDirection: 'row', backgroundColor: colors.surface, borderBottomWidth: 1, borderBottomColor: colors.border },
  tab: { flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, paddingVertical: 13, borderBottomWidth: 3, borderBottomColor: 'transparent' },
  tabOn: { borderBottomColor: colors.navy },
  tabText: { fontSize: 15, fontWeight: '600', color: colors.textMuted },
  tabTextOn: { color: colors.navy },
  tabBadge: { minWidth: 20, height: 20, borderRadius: 10, backgroundColor: colors.crimson, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 5 },
  tabBadgeText: { color: colors.white, fontSize: 11, fontWeight: '700' },
});
