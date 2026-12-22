import { Ionicons } from '@expo/vector-icons';
import { useFocusEffect, useNavigation } from '@react-navigation/native';
import type { BottomTabNavigationProp } from '@react-navigation/bottom-tabs';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  BackHandler, FlatList, GestureResponderEvent, KeyboardAvoidingView, Modal, Platform, Pressable, ScrollView, StyleSheet, Text,
  TextInput, useWindowDimensions, View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { apiRequest, errorMessage } from '../api/client';
import type { ChatMessage, ChatThread, ChatThreadSummary } from '../api/types';
import { showDialog } from '../components/AppDialog';
import { Empty } from '../components/ui';
import { MESSAGES_POLL_MS } from '../config';
import { useChatEvent } from '../hooks/useChatEvents';
import type { TabParamList } from '../navigation/types';
import { useAuth } from '../store/auth';
import { colors, shadow, space, themedStyles, dk } from '../theme';

// Chat tab. First a list of two conversations:
//   1. the Admin chat — talk to the admins (send messages, ticks = seen), as before
//   2. Result — the shift results declared for this user (read only)
// Tapping one opens it; the back arrow (or the phone's back button) returns to the list.

const pad = (n: number) => String(n).padStart(2, '0');
const dayKey = (iso: string) => { const d = new Date(iso); return `${pad(d.getDate())}-${pad(d.getMonth() + 1)}-${d.getFullYear()}`; };
const clock = (iso: string) => new Date(iso).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit', hour12: true }).toUpperCase();
const todayKey = () => dayKey(new Date().toISOString());
// A new-entry summary is the entry's record: changed only via My Entries → Edit / Cancel
const ENTRY_PREFIX = 'New Entry · ';
// list time: "now", "23 mins", "5 hrs", then the date
const listTime = (iso: string) => {
  const mins = Math.floor((Date.now() - new Date(iso).getTime()) / 60000);
  if (mins < 1) return 'now';
  if (mins < 60) return `${mins} min${mins === 1 ? '' : 's'}`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs} hr${hrs === 1 ? '' : 's'}`;
  return dayKey(iso);
};

export function ChatScreen() {
  const navigation = useNavigation<BottomTabNavigationProp<TabParamList>>();
  const [open, setOpen] = useState<ChatThread | null>(null);

  // The bottom tab bar is hidden while a conversation is open, shown again on the list
  useEffect(() => { navigation.setParams({ threadOpen: !!open }); }, [open, navigation]);

  // Android back button: from a conversation back to the list
  useEffect(() => {
    if (!open) return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => { setOpen(null); return true; });
    return () => sub.remove();
  }, [open]);

  if (open) return <ThreadView thread={open} onBack={() => setOpen(null)} />;
  return <ChatList onOpen={setOpen} />;
}

// ---- 1. list of conversations ----------------------------------------------------------------

function ChatList({ onOpen }: { onOpen: (t: ChatThread) => void }) {
  const user = useAuth((s) => s.user);
  const [threads, setThreads] = useState<ChatThreadSummary[]>([]);
  const [query, setQuery] = useState('');
  const [tab, setTab] = useState<'all' | 'unread'>('all');
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await apiRequest<ChatThreadSummary[]>('/chat/threads');
      setThreads(res.data || []);
      setError(null);
    } catch (err) {
      setError(errorMessage(err));
    }
  }, []);

  useFocusEffect(useCallback(() => {
    void load();
    const t = setInterval(load, MESSAGES_POLL_MS);
    return () => clearInterval(t);
  }, [load]));

  useChatEvent((ev) => { if (ev.type === 'message') void load(); });

  const admin = threads.find((t) => t.thread === 'admin');
  const result = threads.find((t) => t.thread === 'result');

  const rows = useMemo(() => {
    const list = [
      {
        thread: 'admin' as const,
        name: admin?.name || 'Admin',
        badge: 'Admin',
        preview: admin?.last ? admin.last.body.replace(/\s*\n\s*/g, ' · ') : 'Tap to chat with Admin',
        mine: admin?.last?.sender === 'USER',
        seen: !!admin?.last?.readAt,
        time: admin?.last ? listTime(admin.last.createdAt) : '',
        unread: admin?.unread || 0,
      },
      {
        thread: 'result' as const,
        name: 'Result',
        badge: 'Shift Result',
        preview: result?.results.length
          ? result.results.map((r) => `${r.shift}: ${r.number}`).join(' · ')
          : 'Declared shift results will show here',
        mine: false,
        seen: false,
        time: result?.last ? listTime(result.last.createdAt) : '',
        unread: result?.unread || 0,
      },
    ];
    const q = query.trim().toLowerCase();
    return list
      .filter((r) => tab === 'all' || r.unread > 0)
      .filter((r) => !q || `${r.name} ${r.badge} ${r.preview}`.toLowerCase().includes(q));
  }, [admin, result, query, tab]);

  // new (unread) messages in both chats, for the header and the Unread tab
  const totalUnread = (admin?.unread || 0) + (result?.unread || 0);

  return (
    <View style={styles.root}>
      <SafeAreaView edges={['top']} style={styles.headWrap}>
        <View style={[styles.head, styles.listHead]}>
          <View style={{ flex: 1 }}>
            <Text style={styles.listTitle}>Chats</Text>
            <Text style={styles.listSub} numberOfLines={1}>User Name: {user?.userName || ''}</Text>
          </View>
          {/* notification: how many new messages are waiting */}
          <View style={[styles.countPill, totalUnread > 0 && styles.countPillNew]}>
            <Ionicons name={totalUnread > 0 ? 'notifications' : 'notifications-outline'} size={13}
              color={totalUnread > 0 ? colors.white : '#A7F3D0'} />
            <Text style={[styles.countText, totalUnread > 0 && { color: colors.white }]}>
              {totalUnread > 0 ? `${totalUnread} new` : '2 Chats'}
            </Text>
          </View>
        </View>
      </SafeAreaView>

      <ScrollView contentContainerStyle={{ padding: space.md, paddingTop: space.sm }} keyboardShouldPersistTaps="handled">
        {/* Chats / Unread tabs */}
        <View style={styles.tabs}>
          {([['all', 'Chats'], ['unread', `Unread${totalUnread > 0 ? ` (${totalUnread})` : ''}`]] as const).map(([k, label]) => (
            <Pressable key={k} onPress={() => setTab(k)} style={[styles.tab, tab === k && styles.tabOn]}>
              <Text style={[styles.tabText, tab === k && styles.tabTextOn]}>{label}</Text>
            </Pressable>
          ))}
        </View>

        <View style={styles.search}>
          <Ionicons name="search" size={20} color={colors.text} />
          <TextInput value={query} onChangeText={setQuery} placeholder="Search.."
            placeholderTextColor={colors.textFaint} style={styles.searchInput} />
          {!!query && (
            <Pressable onPress={() => setQuery('')} hitSlop={8}>
              <Ionicons name="close-circle" size={16} color={colors.textFaint} />
            </Pressable>
          )}
        </View>

        <View style={styles.sectionRow}>
          <Text style={styles.section}>CONVERSATIONS</Text>
          <Text style={styles.sectionDate}>{todayKey()}</Text>
        </View>
        {!!error && <Text style={styles.error}>{error}</Text>}

        <View style={styles.card}>
          {rows.length === 0 && (
            <Text style={styles.noMatch}>{query ? `No chat matches "${query}".` : 'No new messages.'}</Text>
          )}
          {rows.map((r, i) => {
            const isNew = r.unread > 0;
            return (
              <Pressable key={r.thread} onPress={() => onOpen(r.thread)}
                style={({ pressed }) => [styles.item, i > 0 && styles.itemBorder, pressed && { backgroundColor: dk('#F1F4FA', '#1C2638') }]}>
                <View>
                  <View style={[styles.itemAvatar, r.thread === 'result' && styles.itemAvatarResult]}>
                    <Ionicons name={r.thread === 'result' ? 'trophy' : 'person'} size={22} color={colors.white} />
                  </View>
                  {/* blue dot = new messages, grey = all read */}
                  <View style={[styles.statusDot, isNew && styles.statusDotNew]} />
                </View>
                <View style={{ flex: 1, minWidth: 0 }}>
                  <View style={styles.itemTop}>
                    <Text style={styles.itemName} numberOfLines={1}>{r.name}</Text>
                    <View style={[styles.badge, r.thread === 'result' ? styles.badgeResult : styles.badgeAdmin]}>
                      <Text style={[styles.badgeText, r.thread === 'result' ? styles.badgeResultText : styles.badgeAdminText]}>{r.badge}</Text>
                    </View>
                  </View>
                  <View style={styles.itemBottom}>
                    {r.mine && (
                      <Ionicons name={r.seen ? 'checkmark-done' : 'checkmark'} size={14}
                        color={r.seen ? colors.green : dk('#6B7280', '#9CA3AF')} style={{ marginRight: 3 }} />
                    )}
                    <Text style={[styles.preview, isNew && styles.previewNew]} numberOfLines={1}>{r.preview}</Text>
                  </View>
                </View>
                <View style={styles.itemRight}>
                  <Text style={[styles.itemTime, isNew && styles.itemTimeNew]}>{r.time}</Text>
                  {isNew
                    ? <View style={styles.unread}><Text style={styles.unreadText}>{r.unread}</Text></View>
                    : <View style={{ height: 22 }} />}
                </View>
              </Pressable>
            );
          })}
        </View>

        <View style={styles.info}>
          <Ionicons name="shield-checkmark-outline" size={16} color={colors.accent} style={{ marginTop: 1 }} />
          <Text style={styles.infoText}>
            Chat directly with Admin for support, or open Result to check live declared shift results.
          </Text>
        </View>
      </ScrollView>
    </View>
  );
}

// ---- 2. one conversation (Admin chat, or Result) ------------------------------------------

type Row = { kind: 'day'; key: string; label: string } | { kind: 'msg'; key: string; m: ChatMessage };

function ThreadView({ thread, onBack }: { thread: ChatThread; onBack: () => void }) {
  const isResult = thread === 'result';
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const listRef = useRef<FlatList<Row>>(null);
  // the message being edited (its text is in the box; Send saves the change)
  const [editingMsg, setEditingMsg] = useState<ChatMessage | null>(null);
  // the small Edit / Delete menu next to a tapped message (x / y = where it was tapped)
  const [menu, setMenu] = useState<{ m: ChatMessage; x: number; y: number } | null>(null);
  const win = useWindowDimensions();

  const load = useCallback(async () => {
    try {
      const res = await apiRequest<ChatMessage[]>(`/chat/messages?thread=${thread}`);
      setMessages(res.data || []);
      setError(null);
      // only this conversation's messages are marked as seen
      void apiRequest('/chat/messages/read', { method: 'POST', body: { thread } }).catch(() => undefined);
    } catch (err) {
      setError(errorMessage(err));
    }
  }, [thread]);

  useFocusEffect(useCallback(() => {
    void load();
    const t = setInterval(load, MESSAGES_POLL_MS);
    return () => clearInterval(t);
  }, [load]));

  useChatEvent((ev) => { if (ev.type === 'message' && ev.sender === 'ADMIN') void load(); });

  const replaceMessage = (msg: ChatMessage) => setMessages((list) => list.map((x) => (x.id === msg.id ? msg : x)));

  const send = async () => {
    const text = draft.trim();
    if (!text || sending) return;
    setSending(true);
    try {
      if (editingMsg) {
        // edit: refused by the server once the admin has read the message
        const res = await apiRequest<ChatMessage>(`/chat/messages/${editingMsg.id}`, { method: 'PUT', body: { body: text } });
        if (res.data) replaceMessage(res.data);
        setEditingMsg(null);
        setDraft('');
        setError(null);
        return;
      }
      const res = await apiRequest<ChatMessage>('/chat/messages', { method: 'POST', body: { body: text } });
      setDraft('');
      if (res.data) setMessages((m) => [...m, res.data!]);
    } catch (err) {
      setError(errorMessage(err));
      if (editingMsg) { setEditingMsg(null); setDraft(''); void load(); }
    } finally {
      setSending(false);
    }
  };

  // Own plain message the admin hasn't read yet: Edit / Delete (long-press)
  const canChange = (m: ChatMessage) =>
    !isResult && m.sender === 'USER' && !m.readAt && !m.deletedAt && !m.body.startsWith(ENTRY_PREFIX);

  const removeMessage = async (m: ChatMessage) => {
    try {
      const res = await apiRequest<ChatMessage>(`/chat/messages/${m.id}`, { method: 'DELETE' });
      if (res.data) replaceMessage(res.data);
      if (editingMsg?.id === m.id) { setEditingMsg(null); setDraft(''); }
      setError(null);
    } catch (err) {
      setError(errorMessage(err));
      void load();
    }
  };

  // Tap / long-press (or right-click on the web) on an own message → the Edit / Delete menu
  const openActions = (m: ChatMessage, e?: GestureResponderEvent | { nativeEvent: { pageX: number; pageY: number } }) => {
    if (!canChange(m)) return;
    const x = e?.nativeEvent?.pageX ?? win.width - 24;
    const y = e?.nativeEvent?.pageY ?? win.height / 2;
    setMenu({ m, x, y });
  };

  const startEdit = (m: ChatMessage) => { setMenu(null); setEditingMsg(m); setDraft(m.body); setError(null); };

  const askDelete = (m: ChatMessage) => {
    setMenu(null);
    showDialog({
      icon: 'trash-outline',
      title: 'Delete message?',
      message: 'It will show as "This message was deleted".',
      buttons: [
        { text: 'No', style: 'cancel' },
        { text: 'Yes', style: 'destructive', onPress: () => { void removeMessage(m); } },
      ],
    });
  };

  // where the menu sits: by the tap, kept inside the screen
  const MENU_W = 190;
  const MENU_H = 128;
  const menuLeft = menu ? Math.min(Math.max(menu.x - MENU_W, 8), win.width - MENU_W - 8) : 0;
  const menuTop = menu ? Math.min(Math.max(menu.y + 8, 8), win.height - MENU_H - 8) : 0;

  // Messages with a date chip wherever the day changes
  const rows = useMemo<Row[]>(() => {
    const out: Row[] = [];
    let last = '';
    for (const m of messages) {
      const d = dayKey(m.createdAt);
      if (d !== last) { out.push({ kind: 'day', key: `d-${d}`, label: d }); last = d; }
      out.push({ kind: 'msg', key: `m-${m.id}`, m });
    }
    return out;
  }, [messages]);

  // The admin shown in the header: whoever replied last (else just "Admin")
  const adminName = useMemo(() => {
    if (isResult) return 'Result';
    for (let i = messages.length - 1; i >= 0; i--) if (messages[i].sender === 'ADMIN') return messages[i].senderName;
    return 'Admin';
  }, [messages, isResult]);

  const canSend = !!draft.trim() && !sending && (!editingMsg || draft.trim() !== editingMsg.body);

  return (
    <KeyboardAvoidingView style={styles.root} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <SafeAreaView edges={['top']} style={styles.headWrap}>
        <View style={styles.head}>
          <Pressable onPress={onBack} hitSlop={10} style={styles.back}>
            <Ionicons name="arrow-back" size={20} color={colors.white} />
          </Pressable>
          <View style={[styles.avatar, isResult && styles.itemAvatarResult]}>
            <Text style={styles.avatarText}>{adminName.charAt(0).toUpperCase()}</Text>
          </View>
          <View style={{ flex: 1 }}>
            <Text style={styles.headName} numberOfLines={1}>{adminName}</Text>
            <View style={styles.headSubRow}>
              <View style={styles.headDot} />
              <Text style={styles.headSub}>{isResult ? 'Shift Result' : 'Admin'}</Text>
            </View>
          </View>
        </View>
      </SafeAreaView>

      {!!error && <Text style={styles.error}>{error}</Text>}

      <FlatList
        ref={listRef}
        data={rows}
        keyExtractor={(r) => r.key}
        style={styles.list}
        contentContainerStyle={{ padding: space.md, flexGrow: 1 }}
        onContentSizeChange={() => listRef.current?.scrollToEnd({ animated: false })}
        ListEmptyComponent={<Empty text={isResult ? 'No results yet. Results of the shifts you play will show here.' : 'No messages yet. Say hello!'} />}
        renderItem={({ item }) => {
          if (item.kind === 'day') {
            return (
              <View style={styles.dayWrap}><Text style={styles.day}>{item.label}</Text></View>
            );
          }
          const m = item.m;
          const mine = m.sender === 'USER';
          const deleted = !!m.deletedAt;
          return (
            <View style={[styles.row, mine ? styles.rowMine : styles.rowTheirs]}>
              <Pressable
                onPress={(e) => openActions(m, e)}
                onLongPress={(e) => openActions(m, e)}
                delayLongPress={350}
                disabled={!canChange(m)}
                // web: right-click opens the same menu (instead of the browser's)
                {...(Platform.OS === 'web' ? {
                  onContextMenu: (ev: any) => { if (canChange(m)) { ev.preventDefault?.(); openActions(m, { nativeEvent: { pageX: ev.pageX, pageY: ev.pageY } }); } },
                } : {})}
                style={[styles.bubble, mine ? styles.mine : styles.theirs, deleted && styles.bubbleDeleted, editingMsg?.id === m.id && styles.bubbleEditing]}
              >
                {!mine && <Text style={styles.sender}>{m.senderName}</Text>}
                <View style={styles.bodyLine}>
                  {deleted ? (
                    <View style={styles.deletedRow}>
                      <Ionicons name="ban-outline" size={14} color={colors.textMuted} />
                      <Text style={styles.deletedText}>This message was deleted</Text>
                    </View>
                  ) : (
                    <Text style={styles.body}>{m.body}</Text>
                  )}
                  <View style={styles.meta}>
                    {!!m.editedAt && !deleted && <Text style={[styles.edited, mine && styles.timeMine]}>edited</Text>}
                    <Text style={[styles.time, mine && styles.timeMine]}>{clock(m.createdAt)}</Text>
                    {/* ticks: two (green) once the admin has seen it, one before that */}
                    {mine && (
                      <Ionicons name={m.readAt ? 'checkmark-done' : 'checkmark'} size={14}
                        color={m.readAt ? colors.green : dk('#6B7280', '#9CA3AF')} style={{ marginLeft: 3 }} />
                    )}
                  </View>
                </View>
              </Pressable>
            </View>
          );
        }}
      />

      {/* Result is read only; messages go to the Admin chat */}
      {isResult ? (
        <View style={styles.readOnly}>
          <Ionicons name="information-circle-outline" size={15} color={colors.textMuted} />
          <Text style={styles.readOnlyText}>Results are sent automatically. Use the Admin chat to send a message.</Text>
        </View>
      ) : (
        <View>
        {/* editing a message: what is being changed, ✕ to stop */}
        {!!editingMsg && (
          <View style={styles.editBar}>
            <Ionicons name="create-outline" size={16} color={colors.accent} />
            <View style={{ flex: 1 }}>
              <Text style={styles.editTitle}>Edit message</Text>
              <Text style={styles.editPreview} numberOfLines={1}>{editingMsg.body}</Text>
            </View>
            <Pressable onPress={() => { setEditingMsg(null); setDraft(''); }} hitSlop={10} accessibilityLabel="Cancel edit">
              <Ionicons name="close" size={20} color={colors.textMuted} />
            </Pressable>
          </View>
        )}
        <View style={styles.inputBar}>
          <View style={styles.inputPill}>
            <TextInput value={draft} onChangeText={setDraft} placeholder="Message" multiline maxLength={2000}
              style={styles.input} placeholderTextColor={colors.textFaint} />
          </View>
          <Pressable onPress={send} disabled={!canSend} style={[styles.send, !canSend && { opacity: 0.5 }]}>
            <Ionicons name={editingMsg ? 'checkmark' : 'send'} size={editingMsg ? 22 : 18} color={colors.white} style={{ marginLeft: editingMsg ? 0 : 2 }} />
          </Pressable>
        </View>
        </View>
      )}

      {/* Edit / Delete menu by the tapped message */}
      <Modal transparent visible={!!menu} animationType="fade" onRequestClose={() => setMenu(null)}>
        <Pressable style={styles.menuBackdrop} onPress={() => setMenu(null)}>
          {!!menu && (
            <View style={[styles.menu, { left: menuLeft, top: menuTop, width: MENU_W }]}>
              <Pressable onPress={() => startEdit(menu.m)} style={({ pressed }) => [styles.menuItem, pressed && styles.menuItemPressed]}>
                <Text style={styles.menuText}>Edit</Text>
                <Ionicons name="pencil-outline" size={17} color={colors.text} />
              </Pressable>
              <View style={styles.menuLine} />
              <Pressable onPress={() => askDelete(menu.m)} style={({ pressed }) => [styles.menuItem, pressed && styles.menuItemPressed]}>
                <Text style={[styles.menuText, styles.menuDanger]}>Delete</Text>
                <Ionicons name="trash-outline" size={17} color={colors.red} />
              </Pressable>
              <View style={styles.menuLine} />
              <Text style={styles.menuHint}>Until the admin reads it</Text>
            </View>
          )}
        </Pressable>
      </Modal>
    </KeyboardAvoidingView>
  );
}

const styles = themedStyles(() => StyleSheet.create({
  root: { flex: 1, backgroundColor: dk('#EEF2FB', '#0B1220') },

  // rounded header
  headWrap: { backgroundColor: dk('#EEF2FB', '#0B1220'), paddingHorizontal: space.md, paddingTop: space.sm },
  head: {
    flexDirection: 'row', alignItems: 'center', backgroundColor: colors.navy, borderRadius: 26,
    paddingVertical: 10, paddingHorizontal: space.md, gap: 10, ...shadow,
  },
  back: { padding: 2 },
  avatar: { width: 38, height: 38, borderRadius: 19, backgroundColor: '#047857', alignItems: 'center', justifyContent: 'center' },
  avatarText: { color: colors.white, fontWeight: '600', fontSize: 16 },
  headName: { color: colors.white, fontSize: 17, fontWeight: '600' },
  headSubRow: { flexDirection: 'row', alignItems: 'center', gap: 5, marginTop: 1 },
  headDot: { width: 7, height: 7, borderRadius: 4, backgroundColor: '#34D399' },
  headSub: { color: '#A7F3D0', fontSize: 12, fontWeight: '500' },

  // list header
  listHead: { paddingVertical: space.md, paddingHorizontal: space.lg },
  listTitle: { color: colors.white, fontSize: 20, fontWeight: '600' },
  listSub: { color: '#C7D2FE', fontSize: 12, fontWeight: '500', marginTop: 2 },
  countPill: {
    flexDirection: 'row', alignItems: 'center', gap: 5, backgroundColor: 'rgba(255,255,255,0.10)',
    borderRadius: 999, paddingHorizontal: 10, paddingVertical: 4,
  },
  countText: { color: '#A7F3D0', fontSize: 12, fontWeight: '600' },
  countPillNew: { backgroundColor: '#047857' },

  tabs: { flexDirection: 'row', borderBottomWidth: 1, borderBottomColor: dk('#D6DBE6', '#2A3548'), marginBottom: space.md },
  tab: { flex: 1, alignItems: 'center', paddingVertical: 10, borderBottomWidth: 2, borderBottomColor: 'transparent', marginBottom: -1 },
  tabOn: { borderBottomColor: '#3B82F6' },
  tabText: { fontSize: 14, fontWeight: '500', color: colors.textMuted },
  tabTextOn: { color: dk('#2563EB', '#60A5FA'), fontWeight: '600' },

  search: {
    flexDirection: 'row', alignItems: 'center', gap: 10, backgroundColor: colors.surface, borderRadius: 12,
    borderWidth: 1, borderColor: dk('#D6DBE6', '#2A3548'), paddingHorizontal: space.lg, height: 50,
  },
  searchInput: { flex: 1, flexBasis: 0, minWidth: 0, width: 0, fontSize: 16, color: colors.text, paddingVertical: 0 },
  sectionRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginTop: space.md, marginBottom: space.sm, paddingHorizontal: 4 },
  section: { fontSize: 11, fontWeight: '600', color: colors.textMuted, letterSpacing: 0.6 },
  sectionDate: { fontSize: 11, fontWeight: '600', color: colors.text },

  card: { backgroundColor: colors.surface, borderRadius: 18, borderWidth: 1, borderColor: dk('#D6DBE6', '#2A3548'), overflow: 'hidden', ...shadow },
  noMatch: { textAlign: 'center', color: colors.textMuted, padding: space.lg },
  item: { flexDirection: 'row', alignItems: 'center', gap: space.md, paddingHorizontal: space.md, paddingVertical: 14 },
  itemBorder: { borderTopWidth: 1, borderTopColor: colors.divider },
  itemAvatar: { width: 48, height: 48, borderRadius: 12, backgroundColor: colors.navy, alignItems: 'center', justifyContent: 'center' },
  statusDot: {
    position: 'absolute', left: -2, bottom: -2, width: 12, height: 12, borderRadius: 6,
    backgroundColor: '#9CA3AF', borderWidth: 2, borderColor: colors.surface,
  },
  statusDotNew: { backgroundColor: '#3B82F6' },
  itemRight: { alignItems: 'flex-end', gap: 6, marginLeft: 4 },
  itemTimeNew: { color: colors.text },
  previewNew: { color: colors.text, fontWeight: '500' },
  itemAvatarResult: { backgroundColor: '#047857' },
  onlineDot: {
    position: 'absolute', right: 0, bottom: 0, width: 12, height: 12, borderRadius: 6,
    backgroundColor: '#10B981', borderWidth: 2, borderColor: colors.surface,
  },
  itemTop: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  itemName: { fontSize: 16, fontWeight: '600', color: colors.text, flexShrink: 1 },
  badge: { borderRadius: 999, paddingHorizontal: 7, paddingVertical: 1 },
  badgeAdmin: { backgroundColor: colors.amberSoft },
  badgeAdminText: { color: dk('#92400E', '#FCD34D') },
  badgeResult: { backgroundColor: colors.greenSoft },
  badgeResultText: { color: dk('#065F46', '#6EE7B7') },
  badgeText: { fontSize: 10, fontWeight: '600' },
  itemTime: { fontSize: 12, fontWeight: '500', color: colors.textMuted },
  itemBottom: { flexDirection: 'row', alignItems: 'center', marginTop: 4 },
  preview: { flex: 1, flexBasis: 0, minWidth: 0, fontSize: 14, color: colors.textFaint },
  unread: {
    minWidth: 22, height: 22, borderRadius: 11, backgroundColor: '#22A06B', alignItems: 'center', justifyContent: 'center',
    paddingHorizontal: 6,
  },
  unreadText: { color: colors.white, fontSize: 11, fontWeight: '600' },

  info: {
    flexDirection: 'row', gap: 8, marginTop: space.md, backgroundColor: dk('#E8EDFB', '#18233A'), borderRadius: 14,
    borderWidth: 1, borderColor: dk('#D6DBE6', '#2A3548'), padding: space.md,
  },
  infoText: { flex: 1, fontSize: 12, color: colors.text, lineHeight: 17 },

  error: { color: colors.red, paddingHorizontal: space.lg, marginTop: space.sm },
  list: { flex: 1 },

  dayWrap: { alignItems: 'center', marginVertical: space.sm },
  day: {
    backgroundColor: colors.surface, borderWidth: 1, borderColor: dk('#D6DBE6', '#2A3548'), borderRadius: 999,
    paddingHorizontal: 12, paddingVertical: 3, fontSize: 12, fontWeight: '600', color: colors.text, overflow: 'hidden',
  },

  row: { flexDirection: 'row', marginBottom: 8 },
  rowMine: { justifyContent: 'flex-end' },
  rowTheirs: { justifyContent: 'flex-start' },
  bubble: { maxWidth: '80%', borderRadius: 14, paddingHorizontal: 12, paddingVertical: 7, ...shadow },
  mine: { backgroundColor: dk('#C8F5D9', '#14532D'), borderTopRightRadius: 4 },
  theirs: { backgroundColor: colors.surface, borderWidth: 1, borderColor: dk('#D6DBE6', '#2A3548'), borderTopLeftRadius: 4 },
  sender: { fontSize: 12, fontWeight: '600', color: dk('#C2410C', '#FB923C'), marginBottom: 2, letterSpacing: 0.3 },
  bodyLine: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'flex-end' },
  body: { fontSize: 15, color: colors.text, flexShrink: 1, marginRight: 8 },
  meta: { flexDirection: 'row', alignItems: 'center', marginLeft: 'auto', marginTop: 2 },
  time: { fontSize: 11, color: colors.textMuted },
  edited: { fontSize: 11, color: colors.textMuted, fontStyle: 'italic', marginRight: 5 },
  bubbleDeleted: { opacity: 0.75 },
  menuBackdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.12)' },
  menu: {
    position: 'absolute', backgroundColor: colors.surface, borderRadius: 14, paddingVertical: 4,
    borderWidth: 1, borderColor: dk('#E3E6EC', '#2A3548'), ...shadow,
  },
  menuItem: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: space.lg, paddingVertical: 11 },
  menuItemPressed: { backgroundColor: dk('#F1F4FA', '#1C2638') },
  menuText: { fontSize: 15, color: colors.text },
  menuDanger: { color: colors.red },
  menuLine: { height: 1, backgroundColor: colors.divider },
  menuHint: { fontSize: 11, color: colors.textMuted, paddingHorizontal: space.lg, paddingVertical: 7 },
  bubbleEditing: { borderWidth: 1.5, borderColor: colors.accent },
  deletedRow: { flexDirection: 'row', alignItems: 'center', gap: 5 },
  deletedText: { fontSize: 14, fontStyle: 'italic', color: colors.textMuted },
  editBar: {
    flexDirection: 'row', alignItems: 'center', gap: 10, marginHorizontal: space.md, marginTop: space.xs,
    paddingHorizontal: space.md, paddingVertical: 8, borderRadius: 14, backgroundColor: colors.surface,
    borderLeftWidth: 3, borderLeftColor: colors.accent,
  },
  editTitle: { fontSize: 12, fontWeight: '600', color: colors.accent },
  editPreview: { fontSize: 13, color: colors.textMuted, marginTop: 1 },
  timeMine: { color: dk('#065F46', '#6EE7B7'), fontWeight: '500' },

  readOnly: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: space.lg, paddingVertical: space.md },
  readOnlyText: { flex: 1, fontSize: 12, color: colors.textMuted },

  // message pill + round send button
  inputBar: { flexDirection: 'row', alignItems: 'flex-end', paddingHorizontal: space.md, paddingVertical: space.sm, gap: space.sm },
  inputPill: {
    flex: 1, flexBasis: 0, minWidth: 0, flexDirection: 'row', alignItems: 'center', backgroundColor: colors.surface,
    borderRadius: 24, borderWidth: 1, borderColor: dk('#D6DBE6', '#2A3548'), paddingHorizontal: space.lg, ...shadow,
  },
  input: { flex: 1, flexBasis: 0, minWidth: 0, width: 0, minHeight: 44, maxHeight: 120, paddingVertical: 10, fontSize: 15, color: colors.text },
  send: { width: 46, height: 46, borderRadius: 23, backgroundColor: '#047857', alignItems: 'center', justifyContent: 'center', ...shadow },
}));
