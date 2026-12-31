import { MaterialIcons } from '@expo/vector-icons';
import { useFocusEffect, useNavigation } from '@react-navigation/native';
import type { NativeStackNavigationProp, NativeStackScreenProps } from '@react-navigation/native-stack';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator, FlatList, Image, KeyboardAvoidingView, Platform, Pressable, RefreshControl, StyleSheet, Text,
  TextInput, View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { apiRequest, errorMessage } from '../api/client';
import type { RootStackParamList } from '../navigation/types';
import { colors, radius, shadow } from '../theme';
import { tap } from '../utils/haptics';

// Chat tab → "WhatsApp": the CRM's WhatsApp groups / chats (web: Transactions → WhatsApp Groups),
// read from the same /whatsapp API. The number is connected (QR) and the settings are changed on
// the CRM web page only; here the chats are listed, read and replied to (text, reply to a message).
// Refresh like the web page: the list every 5 s, an open chat every 3 s (while the screen is shown).

type WaGroup = {
  jid: string;
  subject: string;
  isGroup: boolean;
  avatarUrl: string | null;
  participants: number;
  enabled: boolean;
  leftGroup: boolean;
  lastMessageAt: string | null;
  lastMessagePreview: string | null;
  unread: number;
};
type WaMessage = {
  id: number;
  senderName: string;
  senderPhone: string;
  fromMe: boolean;
  kind: string;
  body: string;
  quotedBody: string | null;
  status: 'RECEIVED' | 'QUEUED' | 'SENDING' | 'SENT' | 'FAILED';
  error: string | null;
  autoReply: boolean;
  sentByName: string | null;
  createdAt: string;
  entryStatus?: string | null;
  entryNote?: string | null;
  entrySlip?: string | null;
};
type WaStatus = { enabled: boolean; status: string; phone: string | null; displayName: string | null; workerAlive?: boolean };

const LIST_POLL_MS = 5000;
const CHAT_POLL_MS = 3000;

const KIND_NAME: Record<string, string> = {
  image: '📷 Photo', video: '🎥 Video', voice: '🎤 Voice message', audio: '🎵 Audio', document: '📄 Document',
  sticker: 'Sticker', location: '📍 Location', contact: '👤 Contact', poll: '📊 Poll',
};
const ENTRY_BADGE: Record<string, { label: string; bg: string; fg: string }> = {
  PENDING: { label: '⏳ Entry pending approval', bg: '#FFFBEB', fg: '#92400E' },
  PROCESSING: { label: '⏳ Entry being accepted', bg: '#FFFBEB', fg: '#92400E' },
  ACCEPTED: { label: '✅ Entry accepted', bg: '#ECFDF5', fg: '#065F46' },
  REJECTED: { label: '❌ Entry rejected', bg: '#FEF2F2', fg: '#B91C1C' },
  CANCELLED: { label: 'Entry cancelled', bg: '#F8FAFC', fg: '#475569' },
  ERROR: { label: '⚠️ Entry not added', bg: '#FEF2F2', fg: '#B91C1C' },
  DUPLICATE: { label: '⚠️ Duplicate message — no new entry', bg: '#FFF7ED', fg: '#9A3412' },
  UNREGISTERED: { label: '⚠️ Number not registered', bg: '#FEF2F2', fg: '#B91C1C' },
};
const STATUS_TEXT: Record<string, string> = {
  CONNECTED: 'Connected', QR: 'Waiting for QR scan', CONNECTING: 'Connecting…', IDLE: 'Not connected', DISABLED: 'Turned off',
};
const AVATAR_COLORS = ['#0d9488', '#2563eb', '#7c3aed', '#db2777', '#ea580c', '#059669', '#4f46e5', '#b45309'];

const letterOf = (name: string, isGroup: boolean) =>
  (name.match(/[A-Za-z0-9\u0900-\u0A7F]/)?.[0] || (isGroup ? 'G' : '?')).toUpperCase();
const colorOf = (name: string) => AVATAR_COLORS[[...name].reduce((a, ch) => a + ch.charCodeAt(0), 0) % AVATAR_COLORS.length];

const fmtTime = (iso: string | null) => {
  if (!iso) return '';
  const d = new Date(iso);
  const time = d.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', hour12: true });
  if (d.toDateString() === new Date().toDateString()) return time;
  return `${String(d.getDate()).padStart(2, '0')}-${String(d.getMonth() + 1).padStart(2, '0')}-${d.getFullYear()}`;
};
const fmtClock = (iso: string) =>
  new Date(iso).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', hour12: true });

// Round WhatsApp profile photo; without one (or an expired link) the name's first letter
function WaAvatar({ url, name, isGroup, size }: { url: string | null; name: string; isGroup: boolean; size: number }) {
  const [broken, setBroken] = useState(false);
  useEffect(() => { setBroken(false); }, [url]);
  const box = { width: size, height: size, borderRadius: size / 2 };
  if (url && !broken) {
    return <Image source={{ uri: url }} style={[box, { backgroundColor: '#E5E9F0' }]} onError={() => setBroken(true)} />;
  }
  return (
    <View style={[box, { backgroundColor: colorOf(name), alignItems: 'center', justifyContent: 'center' }]}>
      <Text style={{ color: colors.white, fontWeight: '700', fontSize: Math.round(size * 0.4) }}>{letterOf(name, isGroup)}</Text>
    </View>
  );
}

// ─── list ──────────────────────────────────────────────────────────────────────────────────────
export function WhatsAppChatList() {
  const navigation = useNavigation<NativeStackNavigationProp<RootStackParamList>>();
  const [status, setStatus] = useState<WaStatus | null>(null);
  const [groups, setGroups] = useState<WaGroup[] | null>(null);
  const [error, setError] = useState('');
  const [query, setQuery] = useState('');
  const [onlyUnread, setOnlyUnread] = useState(false);
  const [refreshing, setRefreshing] = useState(false);

  const load = useCallback(async () => {
    try {
      const s = await apiRequest<WaStatus>('/whatsapp/status');
      setStatus(s.data ?? null);
      if (!s.data?.enabled) { setGroups([]); setError(''); return; }
      const g = await apiRequest<WaGroup[]>('/whatsapp/groups');
      setGroups(g.data ?? []);
      setError('');
    } catch (e) {
      setError(errorMessage(e, 'Could not load WhatsApp chats'));
      setGroups((prev) => prev ?? []);
    }
  }, []);

  useFocusEffect(useCallback(() => {
    load();
    const t = setInterval(load, LIST_POLL_MS);
    return () => clearInterval(t);
  }, [load]));

  const onRefresh = async () => { setRefreshing(true); await load(); setRefreshing(false); };

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    return (groups ?? []).filter((g) =>
      (!onlyUnread || g.unread > 0) && (!q || g.subject.toLowerCase().includes(q) || g.jid.includes(q)));
  }, [groups, query, onlyUnread]);

  const connected = status?.status === 'CONNECTED';

  if (groups === null) {
    return <View style={styles.center}><ActivityIndicator color={colors.navy} /></View>;
  }

  return (
    <View style={{ flex: 1, backgroundColor: colors.surface }}>
      <View style={styles.searchRow}>
        <View style={styles.search}>
          <MaterialIcons name="search" size={20} color={colors.textMuted} />
          <TextInput
            value={query} onChangeText={setQuery} placeholder="Search" placeholderTextColor={colors.textFaint}
            style={styles.searchInput}
          />
          {!!query && (
            <Pressable onPress={() => setQuery('')} hitSlop={8}><MaterialIcons name="close" size={18} color={colors.textMuted} /></Pressable>
          )}
        </View>
      </View>
      <View style={styles.chips}>
        {([false, true] as const).map((u) => (
          <Pressable key={String(u)} onPress={() => { tap(); setOnlyUnread(u); }} style={[styles.chip, onlyUnread === u && styles.chipOn]}>
            <Text style={[styles.chipText, onlyUnread === u && styles.chipTextOn]}>{u ? 'Unread' : 'All'}</Text>
          </Pressable>
        ))}
        <View style={{ flex: 1 }} />
        {status && (
          <View style={[styles.statusPill, connected && styles.statusPillOn]}>
            <View style={[styles.statusDot, connected && styles.statusDotOn]} />
            <Text style={[styles.statusText, connected && styles.statusTextOn]} numberOfLines={1}>
              {STATUS_TEXT[status.status] || status.status}
            </Text>
          </View>
        )}
      </View>
      {connected && !!(status?.displayName || status?.phone) && (
        <Text style={styles.linked} numberOfLines={1}>
          Linked: {status?.displayName || ''}{status?.phone ? ` · +${status.phone}` : ''}
        </Text>
      )}
      {!!error && <Text style={styles.error}>{error}</Text>}

      <FlatList
        data={shown}
        keyExtractor={(g) => g.jid}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} />}
        contentContainerStyle={{ paddingBottom: 24 }}
        ListEmptyComponent={
          <Text style={styles.empty}>
            {status && !status.enabled
              ? 'WhatsApp is turned off on the server.'
              : !connected && (groups ?? []).length === 0
                ? 'WhatsApp is not connected. Connect the number from the CRM (WhatsApp Groups page).'
                : query || onlyUnread ? 'No chats match.' : 'No WhatsApp chats yet.'}
          </Text>
        }
        renderItem={({ item: g }) => {
          const isNew = g.unread > 0;
          return (
            <Pressable
              onPress={() => { tap(); navigation.navigate('WhatsAppChat', { jid: g.jid, subject: g.subject, isGroup: g.isGroup, avatarUrl: g.avatarUrl }); }}
              style={({ pressed }) => [styles.row, pressed && { backgroundColor: '#F5F7FB' }]}
            >
              <WaAvatar url={g.avatarUrl} name={g.subject} isGroup={g.isGroup} size={52} />
              <View style={styles.rowBody}>
                <View style={styles.rowTop}>
                  <Text style={[styles.name, isNew && styles.nameNew]} numberOfLines={1}>{g.subject}</Text>
                  <Text style={[styles.time, isNew && { color: '#2563EB' }]}>{fmtTime(g.lastMessageAt)}</Text>
                </View>
                <View style={styles.rowBottom}>
                  <Text style={[styles.preview, isNew && { color: colors.text }]} numberOfLines={2}>
                    {g.lastMessagePreview || (g.isGroup ? `${g.participants} members` : 'No messages yet')}
                  </Text>
                  {isNew && (
                    <View style={styles.unread}><Text style={styles.unreadText}>{g.unread > 99 ? '99+' : g.unread}</Text></View>
                  )}
                </View>
                {(g.leftGroup || g.isGroup) && (
                  <View style={styles.tags}>
                    {g.isGroup && <Text style={styles.groupTag}>GROUP</Text>}
                    {g.leftGroup && <Text style={styles.leftTag}>Left group</Text>}
                  </View>
                )}
              </View>
            </Pressable>
          );
        }}
      />
    </View>
  );
}

// ─── conversation ──────────────────────────────────────────────────────────────────────────────
type ConvProps = NativeStackScreenProps<RootStackParamList, 'WhatsAppChat'>;

export function WhatsAppConversationScreen({ route }: ConvProps) {
  const { jid, subject, isGroup, avatarUrl } = route.params;
  const navigation = useNavigation();
  const insets = useSafeAreaInsets();
  const [messages, setMessages] = useState<WaMessage[] | null>(null);
  const [error, setError] = useState('');
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const [replyTo, setReplyTo] = useState<WaMessage | null>(null);
  const [olderBusy, setOlderBusy] = useState(false);
  const [noOlder, setNoOlder] = useState(false);
  const listRef = useRef<FlatList<WaMessage>>(null);
  const lastId = useRef(0);
  const path = `/whatsapp/groups/${encodeURIComponent(jid)}`;

  // The latest 100; earlier pages loaded with "Load earlier" are kept
  const load = useCallback(async () => {
    try {
      const res = await apiRequest<WaMessage[]>(`${path}/messages`);
      const latest = res.data ?? [];
      setMessages((prev) => {
        if (!prev || prev.length === 0 || latest.length < 100) return latest;
        const firstLatest = latest[0]?.id ?? 0;
        return [...prev.filter((m) => m.id < firstLatest), ...latest];
      });
      setError('');
      const newest = latest[latest.length - 1]?.id ?? 0;
      if (newest !== lastId.current) {
        lastId.current = newest;
        apiRequest(`${path}/read`, { method: 'POST' }).catch(() => undefined);
      }
    } catch (e) {
      setError(errorMessage(e, 'Could not load messages'));
      setMessages((prev) => prev ?? []);
    }
  }, [path]);

  useFocusEffect(useCallback(() => {
    load();
    const t = setInterval(load, CHAT_POLL_MS);
    return () => clearInterval(t);
  }, [load]));

  const loadOlder = async () => {
    const first = messages?.[0]?.id;
    if (!first || olderBusy) return;
    setOlderBusy(true);
    try {
      const res = await apiRequest<WaMessage[]>(`${path}/messages?beforeId=${first}`);
      const older = res.data ?? [];
      if (older.length < 100) setNoOlder(true);
      setMessages((prev) => [...older, ...(prev ?? [])]);
    } catch (e) {
      setError(errorMessage(e, 'Could not load earlier messages'));
    } finally {
      setOlderBusy(false);
    }
  };

  const send = async () => {
    const text = draft.trim();
    if (!text || sending) return;
    setSending(true);
    try {
      const res = await apiRequest<WaMessage>(`${path}/messages`, { method: 'POST', body: { text, quotedId: replyTo?.id ?? null } });
      setDraft('');
      setReplyTo(null);
      if (res.data) setMessages((prev) => [...(prev ?? []), res.data as WaMessage]);
      setTimeout(() => listRef.current?.scrollToEnd({ animated: true }), 50);
    } catch (e) {
      setError(errorMessage(e, 'Message not sent'));
    } finally {
      setSending(false);
    }
  };

  const retry = async (m: WaMessage) => {
    try {
      await apiRequest(`/whatsapp/messages/${m.id}/retry`, { method: 'POST' });
      load();
    } catch (e) {
      setError(errorMessage(e, 'Could not send again'));
    }
  };

  const rows = messages ?? [];

  return (
    <KeyboardAvoidingView style={{ flex: 1, backgroundColor: '#EFEAE2' }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <View style={[styles.convHeadWrap, { paddingTop: insets.top + 8 }]}>
        <View style={styles.convHead}>
          <Pressable onPress={() => { tap(); if (navigation.canGoBack()) navigation.goBack(); }} hitSlop={10} style={{ padding: 4 }}
            accessibilityLabel="Back">
            <MaterialIcons name="arrow-back" size={22} color={colors.white} />
          </Pressable>
          <WaAvatar url={avatarUrl} name={subject} isGroup={isGroup} size={40} />
          <View style={{ flex: 1, minWidth: 0 }}>
            <Text style={styles.convName} numberOfLines={1}>{subject}</Text>
            <Text style={styles.convSub} numberOfLines={1}>{isGroup ? 'WhatsApp group' : 'WhatsApp chat'}</Text>
          </View>
          <MaterialIcons name="chat" size={20} color="#6EE7B7" />
        </View>
      </View>
      {!!error && <Text style={styles.error}>{error}</Text>}

      {messages === null ? (
        <View style={styles.center}><ActivityIndicator color={colors.navy} /></View>
      ) : (
        <FlatList
          ref={listRef}
          data={rows}
          keyExtractor={(m) => String(m.id)}
          contentContainerStyle={{ padding: 10, paddingBottom: 16 }}
          onContentSizeChange={() => { if (!olderBusy) listRef.current?.scrollToEnd({ animated: false }); }}
          ListHeaderComponent={rows.length >= 100 && !noOlder ? (
            <Pressable onPress={loadOlder} style={styles.older}>
              {olderBusy ? <ActivityIndicator size="small" color={colors.navy} /> : <Text style={styles.olderText}>Load earlier messages</Text>}
            </Pressable>
          ) : null}
          ListEmptyComponent={<Text style={styles.empty}>No messages yet</Text>}
          renderItem={({ item: m }) => {
            const badge = !m.fromMe && m.entryStatus ? ENTRY_BADGE[m.entryStatus] : null;
            return (
              <View style={[styles.msgRow, m.fromMe ? styles.rowMine : styles.rowTheirs]}>
                <Pressable
                  onLongPress={() => { if (m.status !== 'FAILED') { tap(); setReplyTo(m); } }}
                  style={[styles.bubble, m.fromMe ? styles.mine : styles.theirs, replyTo?.id === m.id && styles.bubbleReplying]}
                >
                  {!m.fromMe && isGroup && (
                    <Text style={styles.sender} numberOfLines={1}>
                      {m.senderName}
                      {m.senderPhone && m.senderName !== m.senderPhone ? <Text style={styles.senderPhone}> · +{m.senderPhone}</Text> : null}
                    </Text>
                  )}
                  {m.fromMe && (m.sentByName || m.autoReply) && (
                    <Text style={styles.sentBy}>{m.autoReply ? (m.sentByName === 'Shift entry' ? 'Shift entry' : 'Auto reply') : m.sentByName}</Text>
                  )}
                  {!!m.quotedBody && (
                    <View style={styles.quote}><Text style={styles.quoteText} numberOfLines={2}>{m.quotedBody}</Text></View>
                  )}
                  {m.kind !== 'text' && <Text style={styles.kind}>{KIND_NAME[m.kind] || m.kind}</Text>}
                  {!!m.body && <Text style={styles.body} selectable>{m.body}</Text>}
                  <View style={styles.meta}>
                    <Text style={styles.metaText}>{fmtClock(m.createdAt)}</Text>
                    {m.fromMe && m.status === 'SENT' && <MaterialIcons name="done-all" size={15} color="#0f6b4f" style={{ marginLeft: 4 }} />}
                    {m.fromMe && (m.status === 'QUEUED' || m.status === 'SENDING') && (
                      <MaterialIcons name="schedule" size={13} color={colors.textMuted} style={{ marginLeft: 4 }} />
                    )}
                  </View>
                  {badge && (
                    <View style={[styles.entry, { backgroundColor: badge.bg }]}>
                      <Text style={[styles.entryText, { color: badge.fg }]}>{badge.label}{m.entrySlip ? ` · ${m.entrySlip}` : ''}</Text>
                      {!!m.entryNote && <Text style={[styles.entryNote, { color: badge.fg }]}>{m.entryNote}</Text>}
                    </View>
                  )}
                  {m.status === 'FAILED' && (
                    <View style={styles.failed}>
                      <Text style={styles.failedText}>⚠️ Not sent{m.error ? `: ${m.error}` : ''}</Text>
                      <Pressable onPress={() => retry(m)} hitSlop={6}><Text style={styles.retry}>Retry</Text></Pressable>
                    </View>
                  )}
                </Pressable>
              </View>
            );
          }}
        />
      )}

      {replyTo && (
        <View style={styles.replyBar}>
          <View style={{ flex: 1, minWidth: 0 }}>
            <Text style={styles.replyTitle}>Replying to {replyTo.fromMe ? 'yourself' : replyTo.senderName}</Text>
            <Text style={styles.replyText} numberOfLines={1}>{replyTo.body || KIND_NAME[replyTo.kind] || replyTo.kind}</Text>
          </View>
          <Pressable onPress={() => setReplyTo(null)} hitSlop={8}><MaterialIcons name="close" size={20} color={colors.textMuted} /></Pressable>
        </View>
      )}
      <View style={[styles.inputBar, { paddingBottom: insets.bottom + 8 }]}>
        <View style={styles.inputPill}>
          <TextInput
            value={draft} onChangeText={setDraft} placeholder="Type a message" placeholderTextColor={colors.textFaint}
            style={styles.input} multiline maxLength={4000}
          />
        </View>
        <Pressable onPress={send} disabled={!draft.trim() || sending} style={[styles.send, (!draft.trim() || sending) && { opacity: 0.5 }]}
          accessibilityLabel="Send">
          {sending ? <ActivityIndicator size="small" color={colors.white} /> : <MaterialIcons name="send" size={20} color={colors.white} />}
        </Pressable>
      </View>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 24 },
  searchRow: { paddingHorizontal: 14, paddingTop: 12 },
  search: { flexDirection: 'row', alignItems: 'center', gap: 8, backgroundColor: '#F1F3F6', borderRadius: 14, paddingHorizontal: 14, height: 44 },
  searchInput: { flex: 1, fontSize: 15, color: colors.text, paddingVertical: 0 },
  chips: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 14, paddingVertical: 10 },
  chip: { paddingHorizontal: 16, paddingVertical: 6, borderRadius: radius.pill, backgroundColor: colors.surface, borderWidth: 1, borderColor: '#D6DBE6' },
  chipOn: { backgroundColor: colors.navy, borderColor: colors.navy },
  chipText: { fontSize: 13, fontWeight: '600', color: colors.textMuted },
  chipTextOn: { color: colors.white },
  statusPill: { flexDirection: 'row', alignItems: 'center', gap: 5, paddingHorizontal: 10, paddingVertical: 4, borderRadius: radius.pill, backgroundColor: '#EEF0F4', maxWidth: 170 },
  statusPillOn: { backgroundColor: '#D1FAE5' },
  statusDot: { width: 7, height: 7, borderRadius: 4, backgroundColor: colors.amber },
  statusDotOn: { backgroundColor: colors.green },
  statusText: { fontSize: 11, fontWeight: '700', color: colors.textMuted },
  statusTextOn: { color: '#047857' },
  linked: { fontSize: 12, color: colors.textMuted, paddingHorizontal: 16, marginTop: -4, marginBottom: 4 },
  error: { color: colors.crimson, paddingHorizontal: 14, paddingVertical: 6 },
  empty: { textAlign: 'center', color: colors.textMuted, marginTop: 48, fontSize: 15, paddingHorizontal: 24 },
  row: { flexDirection: 'row', alignItems: 'flex-start', gap: 12, paddingHorizontal: 16, paddingTop: 12, backgroundColor: colors.surface },
  rowBody: { flex: 1, minWidth: 0, paddingBottom: 12, borderBottomWidth: 1, borderBottomColor: '#EEF0F4' },
  rowTop: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  rowBottom: { flexDirection: 'row', alignItems: 'flex-start', gap: 10, marginTop: 3 },
  name: { flex: 1, fontSize: 16, fontWeight: '600', color: colors.text },
  nameNew: { color: '#2563EB' },
  time: { fontSize: 12, color: colors.textMuted },
  preview: { flex: 1, fontSize: 14, color: colors.textMuted, lineHeight: 19 },
  unread: { minWidth: 22, height: 22, borderRadius: 11, backgroundColor: '#25D366', alignItems: 'center', justifyContent: 'center', paddingHorizontal: 6, marginTop: 1 },
  unreadText: { color: colors.white, fontSize: 11, fontWeight: '700' },
  tags: { flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 6 },
  groupTag: { fontSize: 10, fontWeight: '700', color: '#047857', backgroundColor: '#D1FAE5', borderRadius: radius.pill, paddingHorizontal: 6, paddingVertical: 1, overflow: 'hidden' },
  leftTag: { fontSize: 10, fontWeight: '700', color: '#B91C1C', backgroundColor: '#FEE2E2', borderRadius: radius.pill, paddingHorizontal: 6, paddingVertical: 1, overflow: 'hidden' },

  convHeadWrap: { paddingHorizontal: 10, paddingBottom: 6, backgroundColor: '#EFEAE2' },
  convHead: { flexDirection: 'row', alignItems: 'center', gap: 10, backgroundColor: colors.navy, borderRadius: 24, paddingHorizontal: 12, paddingVertical: 10, ...shadow },
  convName: { color: colors.white, fontSize: 17, fontWeight: '700' },
  convSub: { fontSize: 12, color: '#BFD0F0', marginTop: 2 },
  older: { alignSelf: 'center', paddingHorizontal: 16, paddingVertical: 8, borderRadius: radius.pill, backgroundColor: colors.surface, marginBottom: 10, borderWidth: 1, borderColor: colors.border },
  olderText: { fontSize: 13, fontWeight: '600', color: colors.navy },
  msgRow: { flexDirection: 'row', marginBottom: 8 },
  rowMine: { justifyContent: 'flex-end' },
  rowTheirs: { justifyContent: 'flex-start' },
  bubble: { maxWidth: '84%', borderRadius: 14, paddingHorizontal: 12, paddingVertical: 8, ...shadow },
  mine: { backgroundColor: '#DCFCE7', borderTopRightRadius: 4, borderWidth: 1, borderColor: '#BBF7D0' },
  theirs: { backgroundColor: colors.surface, borderTopLeftRadius: 4, borderWidth: 1, borderColor: colors.border },
  bubbleReplying: { borderWidth: 2, borderColor: colors.amber },
  sender: { fontSize: 12, fontWeight: '700', color: '#0f6b4f', marginBottom: 2 },
  senderPhone: { fontWeight: '400', color: colors.textFaint },
  sentBy: { fontSize: 11, fontWeight: '600', color: '#0f6b4f', marginBottom: 2 },
  quote: { borderLeftWidth: 3, borderLeftColor: '#0f6b4f', backgroundColor: 'rgba(255,255,255,0.8)', borderRadius: 8, paddingHorizontal: 8, paddingVertical: 5, marginBottom: 5 },
  quoteText: { fontSize: 13, color: colors.textMuted },
  kind: { fontSize: 12, color: colors.textMuted, marginBottom: 2 },
  body: { fontSize: 15, color: colors.text, lineHeight: 21 },
  meta: { flexDirection: 'row', alignItems: 'center', justifyContent: 'flex-end', marginTop: 4 },
  metaText: { fontSize: 11, color: colors.textMuted },
  entry: { marginTop: 6, borderRadius: 10, paddingHorizontal: 9, paddingVertical: 5 },
  entryText: { fontSize: 12, fontWeight: '600' },
  entryNote: { fontSize: 12, marginTop: 2 },
  failed: { flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 4, flexWrap: 'wrap' },
  failedText: { fontSize: 12, color: '#DC2626' },
  retry: { fontSize: 12, fontWeight: '700', color: '#DC2626', textDecorationLine: 'underline' },
  replyBar: { flexDirection: 'row', alignItems: 'center', gap: 10, marginHorizontal: 10, marginTop: 6, padding: 10, backgroundColor: colors.surface, borderRadius: radius.md, borderLeftWidth: 3, borderLeftColor: '#0f6b4f' },
  replyTitle: { fontSize: 12, fontWeight: '700', color: '#0f6b4f' },
  replyText: { fontSize: 13, color: colors.textMuted },
  inputBar: { flexDirection: 'row', alignItems: 'flex-end', gap: 8, paddingHorizontal: 10, paddingTop: 8, backgroundColor: '#EFEAE2' },
  inputPill: { flex: 1, minHeight: 46, backgroundColor: colors.surface, borderRadius: 23, borderWidth: 1, borderColor: colors.border, paddingHorizontal: 16 },
  input: { maxHeight: 120, paddingTop: 12, paddingBottom: 12, fontSize: 15, color: colors.text },
  send: { width: 46, height: 46, borderRadius: 23, backgroundColor: '#25D366', alignItems: 'center', justifyContent: 'center' },
});
