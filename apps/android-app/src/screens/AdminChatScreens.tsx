import { MaterialIcons } from '@expo/vector-icons';
import { useFocusEffect, useNavigation } from '@react-navigation/native';
import type { NativeStackNavigationProp, NativeStackScreenProps } from '@react-navigation/native-stack';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator, FlatList, Image, Keyboard, KeyboardAvoidingView, Linking, Modal, Platform, Pressable, RefreshControl, ScrollView, StyleSheet, Text,
  TextInput, View,
} from 'react-native';
import { Swipeable } from 'react-native-gesture-handler';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { apiRequest, errorMessage } from '../api/client';
import type { AdminChatMessage, AdminChatUser } from '../api/types';
import { BackHeader } from '../components/BackHeader';
import { pickImage, type PickedImage } from '../components/ImagePick';
import { fmtDuration, stopActiveVoice, VOICE_MAX_MS, VoicePlayer, VoiceRecorder } from '../components/VoiceMessage';
import { API_FULL_URL, API_URL, CHAT_LIVE_POLL_MS, CHAT_POLL_MS } from '../config';
import type { RootStackParamList } from '../navigation/types';
import { useAuth } from '../store/auth';
import { isChatAdmin, refreshAdminChatSoon, useAdminChat, useAdminChatEvent } from '../store/adminChat';
import { colors, radius, shadow } from '../theme';
import { tap } from '../utils/haptics';

// Admin chat with the chat-app users (Chat tab → User Chats). The same /chat-admin API as the
// CRM's Chat Users page: list of users, a user's whole conversation, send / reply, live updates.
// Text, replies, voice messages (record / play) and photos (send / view).

const pad = (n: number) => String(n).padStart(2, '0');
const sameDay = (a: Date, b: Date) => a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
const clock = (iso: string) => {
  const d = new Date(iso);
  const h = d.getHours();
  return `${h % 12 || 12}:${pad(d.getMinutes())} ${h < 12 ? 'AM' : 'PM'}`;
};
const dmy = (d: Date) => `${pad(d.getDate())}-${pad(d.getMonth() + 1)}-${d.getFullYear()}`;
// list time: today → 10:29 PM, yesterday → Yesterday, older → 21-12-2026
const listTime = (iso?: string | null) => {
  if (!iso) return '';
  const d = new Date(iso);
  const now = new Date();
  if (sameDay(d, now)) return clock(iso);
  const y = new Date(now);
  y.setDate(now.getDate() - 1);
  return sameDay(d, y) ? 'Yesterday' : dmy(d);
};
const initial = (name: string) => (name.trim().charAt(0) || '?').toUpperCase();
// list avatar: two letters (Alex Whitten → AW) on a soft colour picked from the ledger id
const initials = (name: string) => {
  const w = name.trim().split(/\s+/).filter(Boolean);
  if (w.length === 0) return '?';
  return (w.length === 1 ? w[0].slice(0, 2) : w[0][0] + w[w.length - 1][0]).toUpperCase();
};
const AVATAR_TONES = [
  { bg: '#E0F2FE', fg: '#0369A1' }, { bg: '#EDE9FE', fg: '#6D28D9' }, { bg: '#DCFCE7', fg: '#15803D' },
  { bg: '#FFEDD5', fg: '#C2410C' }, { bg: '#FCE7F3', fg: '#BE185D' }, { bg: '#E0E7FF', fg: '#4338CA' },
];
// Emoji panel of the message box (😊): tap one to add it to the text
const EMOJIS = [
  '😀', '😃', '😄', '😁', '😆', '😅', '😂', '🤣', '😊', '🙂', '😉', '😍', '😘', '😎', '🤩', '🥳',
  '🤔', '🤗', '🙏', '👍', '👎', '👌', '✌️', '🤝', '👏', '🙌', '💪', '👋', '☝️', '👉', '👈', '✋',
  '😐', '😑', '😶', '🙄', '😏', '😒', '😔', '😢', '😭', '😤', '😡', '😱', '😴', '🤐', '🥺', '😇',
  '❤️', '💛', '💚', '💙', '💯', '🔥', '⭐', '✨', '🎉', '🎁', '💰', '💵', '🏆', '🍀', '✅', '❌',
  '⚠️', '⏰', '📌', '📞', '📷', '🎤', '🕐', '🆗', '🆕', '🔔', '❓', '❗', '➡️', '⬅️', '🙈', '🤞',
];
const isResult = (m: AdminChatMessage) => m.sender === 'ADMIN' && m.senderName === 'Result';

// Yes / No popup before deleting a user's chat (list swipe → Delete, and User Details)
function DeleteChatDialog({ name, visible, busy, onNo, onYes }: {
  name: string; visible: boolean; busy: boolean; onNo: () => void; onYes: () => void;
}) {
  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={() => { if (!busy) onNo(); }}>
      <Pressable style={styles.dialogBack} onPress={() => { if (!busy) onNo(); }}>
        <Pressable style={styles.dialog} onPress={() => undefined}>
          <View style={styles.dialogIcon}>
            <MaterialIcons name="delete-outline" size={28} color="#DC2626" />
          </View>
          <Text style={styles.dialogTitle}>Delete chat?</Text>
          <Text style={styles.dialogText}>
            All messages with {name} will be deleted for you and for the user. This cannot be undone.
          </Text>
          <View style={styles.dialogBtns}>
            <Pressable onPress={() => { tap(); onNo(); }} disabled={busy} style={[styles.dialogBtn, styles.dialogNo]}>
              <Text style={styles.dialogNoText}>No</Text>
            </Pressable>
            <Pressable onPress={() => { tap(); onYes(); }} disabled={busy} style={[styles.dialogBtn, styles.dialogYes]}>
              {busy ? <ActivityIndicator color={colors.white} /> : <Text style={styles.dialogYesText}>Yes, Delete</Text>}
            </Pressable>
          </View>
        </Pressable>
      </Pressable>
    </Modal>
  );
}

// ================================ chat list ================================================
export function AdminChatList() {
  const navigation = useNavigation<NativeStackNavigationProp<RootStackParamList>>();
  const { users, loaded, error, live, typing, loadUsers } = useAdminChat();
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<'all' | 'unread'>('all');
  const [refreshing, setRefreshing] = useState(false);
  // swipe a row to the left → Details / Delete
  const openSwipe = useRef<Swipeable | null>(null);
  const [toDelete, setToDelete] = useState<AdminChatUser | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const noticeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => { if (noticeTimer.current) clearTimeout(noticeTimer.current); }, []);
  const showNotice = (text: string) => {
    if (noticeTimer.current) clearTimeout(noticeTimer.current);
    setNotice(text);
    noticeTimer.current = setTimeout(() => setNotice(null), 2500);
  };

  const deleteChat = async () => {
    if (!toDelete || deleting) return;
    setDeleting(true);
    try {
      const res = await apiRequest<{ deleted: number }>(`/chat-admin/users/${toDelete.ledgerId}/messages`, { method: 'DELETE' });
      const n = res.data?.deleted ?? 0;
      showNotice(`Chat deleted · ${n === 1 ? '1 message' : `${n} messages`}`);
      refreshAdminChatSoon(0);
    } catch (err) {
      showNotice(errorMessage(err));
    } finally {
      setDeleting(false);
      setToDelete(null);
    }
  };

  const swipeActions = (u: AdminChatUser) => (
    <View style={styles.swipeActions}>
      <Pressable style={[styles.swipeBtn, { backgroundColor: '#8B5CF6' }]} accessibilityLabel="User details"
        onPress={() => { tap(); openSwipe.current?.close(); navigation.navigate('AdminChatUser', { ledgerId: u.ledgerId, partyName: u.partyName }); }}>
        <MaterialIcons name="info-outline" size={22} color={colors.white} />
        <Text style={styles.swipeText}>Details</Text>
      </Pressable>
      <Pressable style={[styles.swipeBtn, { backgroundColor: '#EF4444' }]} accessibilityLabel="Delete chat"
        onPress={() => { tap(); openSwipe.current?.close(); setToDelete(u); }}>
        <MaterialIcons name="delete-outline" size={22} color={colors.white} />
        <Text style={styles.swipeText}>Delete</Text>
      </Pressable>
    </View>
  );

  // opening the tab: fresh list
  useFocusEffect(useCallback(() => { refreshAdminChatSoon(0); }, []));

  const rows = useMemo(() => {
    const q = query.trim().toLowerCase();
    return users
      .filter((u) => filter === 'all' || u.unread > 0)
      .filter((u) => !q || `${u.partyName} ${u.userName}`.toLowerCase().includes(q));
  }, [users, query, filter]);

  const onRefresh = async () => { setRefreshing(true); await loadUsers(); setRefreshing(false); };

  const preview = (u: AdminChatUser) => {
    const m = u.lastMessage;
    if (!m) return u.hasLoggedIn ? 'No messages yet' : 'Has not logged in yet';
    const text = m.deleted ? 'This message was deleted'
      : m.kind === 'image' ? '📷 Photo' : m.kind === 'voice' ? '🎤 Voice message' : m.body.replace(/\s*\n\s*/g, ' · ');
    return `${m.sender === 'ADMIN' ? 'You: ' : ''}${text}`;
  };

  return (
    <View style={{ flex: 1, backgroundColor: colors.surface }}>
      <View style={styles.searchRow}>
        <View style={styles.search}>
          <MaterialIcons name="search" size={20} color={colors.textMuted} />
          <TextInput value={query} onChangeText={setQuery} placeholder="Search" placeholderTextColor={colors.textFaint}
            style={styles.searchInput} autoCapitalize="none" />
          {!!query && (
            <Pressable onPress={() => setQuery('')} hitSlop={8}><MaterialIcons name="close" size={18} color={colors.textMuted} /></Pressable>
          )}
        </View>
      </View>
      <View style={styles.chips}>
        {(['all', 'unread'] as const).map((f) => (
          <Pressable key={f} onPress={() => { tap(); setFilter(f); }} style={[styles.chip, filter === f && styles.chipOn]}>
            <Text style={[styles.chipText, filter === f && styles.chipTextOn]}>{f === 'all' ? 'All' : 'Unread'}</Text>
          </Pressable>
        ))}
        <View style={{ flex: 1 }} />
        <View style={[styles.livePill, live && styles.livePillOn]}>
          <View style={[styles.liveDot, live && styles.liveDotOn]} />
          <Text style={[styles.livePillText, live && styles.livePillTextOn]}>{live ? 'LIVE' : 'Refreshing'}</Text>
        </View>
      </View>

      {!!notice && <Text style={styles.notice}>{notice}</Text>}
      <FlatList
        data={rows}
        keyExtractor={(u) => String(u.ledgerId)}
        style={{ backgroundColor: colors.surface }}
        contentContainerStyle={{ paddingBottom: 24, flexGrow: 1 }}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} colors={[colors.navy]} />}
        onScrollBeginDrag={() => openSwipe.current?.close()}
        ListEmptyComponent={
          !loaded ? <ActivityIndicator style={{ marginTop: 48 }} color={colors.navy} />
            : <Text style={styles.empty}>{error || (filter === 'unread' ? 'No unread chats' : query ? 'No user found' : 'No chat users yet')}</Text>
        }
        renderItem={({ item: u }) => {
          const isTyping = !!typing[u.ledgerId];
          const tone = AVATAR_TONES[u.ledgerId % AVATAR_TONES.length];
          const hasNew = u.unread > 0;
          let ref: Swipeable | null = null;
          return (
            <Swipeable
              ref={(r) => { ref = r; }}
              renderRightActions={() => swipeActions(u)}
              overshootRight={false}
              friction={1.5}
              onSwipeableWillOpen={() => { if (openSwipe.current && openSwipe.current !== ref) openSwipe.current.close(); openSwipe.current = ref; }}
            >
              <Pressable
                onPress={() => { tap(); navigation.navigate('AdminChat', { ledgerId: u.ledgerId, partyName: u.partyName, userName: u.userName }); }}
                style={({ pressed }) => [styles.row, pressed && { backgroundColor: colors.surfaceMuted }]}
              >
                <View>
                  <View style={[styles.avatar, { backgroundColor: tone.bg }]}>
                    <Text style={[styles.avatarText, { color: tone.fg }]}>{initials(u.partyName)}</Text>
                  </View>
                  <View style={[styles.dot, u.isOnline ? styles.dotOn : null]} />
                </View>
                {/* name / time, then last message / badges (the username / ID is not shown; search still finds it) */}
                <View style={styles.rowBody}>
                  <View style={styles.rowTop}>
                    <Text style={[styles.name, hasNew && styles.nameNew]} numberOfLines={1}>{u.partyName}</Text>
                    <Text style={styles.time}>{listTime(u.lastMessage?.createdAt || u.lastMessageAt)}</Text>
                  </View>
                  <View style={styles.rowBottom}>
                    <Text style={[styles.preview, hasNew && styles.previewNew, isTyping && styles.typingText]} numberOfLines={2}>
                      {isTyping ? 'typing…' : preview(u)}
                    </Text>
                    {u.unread > 0 && <View style={styles.unread}><Text style={styles.unreadText}>{u.unread > 99 ? '99+' : u.unread}</Text></View>}
                  </View>
                  {(u.pending > 0 || !u.chatEnabled || u.isLocked) && (
                    <View style={styles.tags}>
                      {u.pending > 0 && <View style={styles.pending}><Text style={styles.pendingText}>{u.pending} pending</Text></View>}
                      {!u.chatEnabled && <Text style={styles.offTag}>Chat OFF</Text>}
                      {u.isLocked && <Text style={styles.offTag}>LOCKED</Text>}
                    </View>
                  )}
                </View>
              </Pressable>
            </Swipeable>
          );
        }}
      />
      <DeleteChatDialog name={toDelete?.partyName || ''} visible={!!toDelete} busy={deleting}
        onNo={() => setToDelete(null)} onYes={() => void deleteChat()} />
    </View>
  );
}

// ================================ conversation =============================================
type ConvProps = NativeStackScreenProps<RootStackParamList, 'AdminChat'>;
type Row = { kind: 'day'; key: string; label: string } | { kind: 'msg'; key: string; m: AdminChatMessage };
const PAGE = 100; // the API sends the last 100 messages; older ones with ?beforeId=

export function AdminChatConversationScreen({ route }: ConvProps) {
  const { ledgerId, partyName } = route.params;
  const navigation = useNavigation<NativeStackNavigationProp<RootStackParamList>>();
  const role = useAuth((s) => s.user?.roleName);
  const insets = useSafeAreaInsets();
  const live = useAdminChat((s) => s.live);
  const isTyping = useAdminChat((s) => !!s.typing[ledgerId]);
  const user = useAdminChat((s) => s.users.find((u) => u.ledgerId === ledgerId));

  const [messages, setMessages] = useState<AdminChatMessage[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [hasOlder, setHasOlder] = useState(false);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const [replyingTo, setReplyingTo] = useState<AdminChatMessage | null>(null);
  const [photo, setPhoto] = useState<string | null>(null);
  // a chosen photo waits above the box until Send; photoMenu = Camera / Gallery choice (phone)
  const [pendingImage, setPendingImage] = useState<PickedImage | null>(null);
  const [imageBusy, setImageBusy] = useState(false);
  const [photoMenu, setPhotoMenu] = useState(false);
  // the admin's own message: long-press → Reply / Edit / Delete
  const [actionMsg, setActionMsg] = useState<AdminChatMessage | null>(null);
  const [editingMsg, setEditingMsg] = useState<AdminChatMessage | null>(null);
  const [deleteMsg, setDeleteMsg] = useState<AdminChatMessage | null>(null);
  const [deletingMsg, setDeletingMsg] = useState(false);
  const [emojiOpen, setEmojiOpen] = useState(false);

  // Voice message being recorded: 🎤 starts, 🗑 drops it, ➤ sends it (2 minutes at most)
  const recorder = useRef(new VoiceRecorder()).current;
  const [recording, setRecording] = useState(false);
  const [recMs, setRecMs] = useState(0);
  const [voiceBusy, setVoiceBusy] = useState(false);
  const voiceBusyRef = useRef(false);
  // leaving the conversation: drop an unfinished recording, stop a playing voice message
  useEffect(() => () => {
    void recorder.cancel();
    void stopActiveVoice();
  }, [recorder]);
  const [highlightId, setHighlightId] = useState<number | null>(null);
  const listRef = useRef<FlatList<Row>>(null);
  const stickToEnd = useRef(true);
  const inputRef = useRef<TextInput>(null);

  // the newest messages (marks the user's messages as read, as on the CRM); older ones stay
  const load = useCallback(async () => {
    try {
      const res = await apiRequest<AdminChatMessage[]>(`/chat-admin/users/${ledgerId}/messages`);
      const latest = res.data || [];
      setMessages((prev) => {
        // fewer than a page = the whole conversation (e.g. after Delete chat nothing older is left)
        if (prev.length === 0 || latest.length < PAGE) return latest;
        const firstLatest = latest[0].id;
        return [...prev.filter((m) => m.id < firstLatest), ...latest];
      });
      setHasOlder((h) => h || latest.length >= PAGE);
      setError(null);
      refreshAdminChatSoon(); // unread count in the list / tab
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setLoading(false);
    }
  }, [ledgerId]);

  useEffect(() => { void load(); }, [load]);
  // back from the user's details (the chat may have been deleted there)
  const seen = useRef(false);
  useFocusEffect(useCallback(() => {
    if (seen.current) void load();
    seen.current = true;
  }, [load]));

  // backup refresh: every 15 s while the live connection is down, once a minute while it is up
  useEffect(() => {
    let last = Date.now();
    const t = setInterval(() => {
      const now = Date.now();
      if (useAdminChat.getState().live && now - last < CHAT_LIVE_POLL_MS) return;
      last = now;
      void load();
    }, CHAT_POLL_MS);
    return () => clearInterval(t);
  }, [load]);

  // live: this user's new / edited / deleted message → refresh (several close together = once)
  const liveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useAdminChatEvent((ev) => {
    if (ev.ledgerId !== ledgerId || ev.type !== 'message') return;
    if (liveTimer.current) clearTimeout(liveTimer.current);
    liveTimer.current = setTimeout(() => void load(), 250);
  });
  useEffect(() => () => { if (liveTimer.current) clearTimeout(liveTimer.current); }, []);

  const loadOlder = async () => {
    if (loadingOlder || messages.length === 0) return;
    setLoadingOlder(true);
    stickToEnd.current = false;
    try {
      const res = await apiRequest<AdminChatMessage[]>(`/chat-admin/users/${ledgerId}/messages?beforeId=${messages[0].id}`);
      const older = res.data || [];
      setMessages((prev) => [...older.filter((o) => !prev.some((p) => p.id === o.id)), ...prev]);
      setHasOlder(older.length >= PAGE);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setLoadingOlder(false);
    }
  };

  const send = async () => {
    const text = draft.trim();
    if (!text || sending) return;
    setSending(true);
    try {
      await apiRequest(`/chat-admin/users/${ledgerId}/messages`, {
        method: 'POST',
        body: replyingTo ? { body: text, replyToId: replyingTo.id } : { body: text },
      });
      setDraft('');
      setReplyingTo(null);
      setEmojiOpen(false);
      stickToEnd.current = true;
      await load();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setSending(false);
    }
  };

  const choosePhoto = async (source: 'camera' | 'library') => {
    setPhotoMenu(false);
    try {
      const picked = await pickImage(source);
      if (picked === 'denied') {
        setError(`${source === 'camera' ? 'Camera' : 'Photos'} not allowed. Please allow it for PB Exchange to send pictures.`);
        return;
      }
      if (picked) { setPendingImage(picked); setError(null); }
    } catch (err) {
      setError(errorMessage(err));
    }
  };

  // 📷: the browser opens its file picker; the phone asks Camera or Gallery
  const askPhoto = () => {
    tap();
    if (Platform.OS === 'web') void choosePhoto('library');
    else setPhotoMenu(true);
  };

  // Send with a photo waiting: the photo (as a reply, if replying), then any typed text after it
  const sendPhoto = async () => {
    if (!pendingImage || imageBusy) return;
    setImageBusy(true);
    try {
      await apiRequest(`/chat-admin/users/${ledgerId}/messages/image`, {
        method: 'POST',
        body: { image: pendingImage.base64, ...(replyingTo ? { replyToId: replyingTo.id } : {}) },
      });
      setPendingImage(null);
      setReplyingTo(null);
      setError(null);
      const text = draft.trim();
      if (text) {
        try {
          await apiRequest(`/chat-admin/users/${ledgerId}/messages`, { method: 'POST', body: { body: text } });
          setDraft('');
        } catch (err) {
          setError(errorMessage(err));
        }
      }
      stickToEnd.current = true;
      await load();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setImageBusy(false);
    }
  };

  const startReply = (m: AdminChatMessage) => {
    if (m.deletedAt || isResult(m)) return;
    tap();
    if (editingMsg) { setEditingMsg(null); setDraft(''); }
    setReplyingTo(m);
    setTimeout(() => inputRef.current?.focus(), 50);
  };

  // an admin message (not a Result): edit = text, until the user read it; delete = any time
  const canEdit = (m: AdminChatMessage) =>
    m.sender === 'ADMIN' && !isResult(m) && !m.deletedAt && m.kind !== 'voice' && m.kind !== 'image' && !m.readAt;
  const canDelete = (m: AdminChatMessage) => m.sender === 'ADMIN' && !isResult(m) && !m.deletedAt;

  // long-press: the admin's own message gets a menu; the user's message is replied to (as before)
  const onLongPress = (m: AdminChatMessage) => {
    if (canDelete(m)) { tap(); setActionMsg(m); return; }
    startReply(m);
  };

  const startEdit = (m: AdminChatMessage) => {
    setActionMsg(null);
    setReplyingTo(null);
    setPendingImage(null);
    setEditingMsg(m);
    setDraft(m.body);
    setTimeout(() => inputRef.current?.focus(), 50);
  };

  const cancelEdit = () => { setEditingMsg(null); setDraft(''); };

  const saveEdit = async () => {
    if (!editingMsg || sending) return;
    const text = draft.trim();
    if (!text) return;
    if (text === editingMsg.body) { cancelEdit(); return; }
    setSending(true);
    try {
      await apiRequest(`/chat-admin/users/${ledgerId}/messages/${editingMsg.id}`, { method: 'PUT', body: { body: text } });
      cancelEdit();
      setError(null);
      await load();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setSending(false);
    }
  };

  const confirmDeleteMsg = async () => {
    if (!deleteMsg || deletingMsg) return;
    setDeletingMsg(true);
    try {
      await apiRequest(`/chat-admin/users/${ledgerId}/messages/${deleteMsg.id}`, { method: 'DELETE' });
      if (editingMsg?.id === deleteMsg.id) cancelEdit();
      if (replyingTo?.id === deleteMsg.id) setReplyingTo(null);
      setError(null);
      await load();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setDeletingMsg(false);
      setDeleteMsg(null);
    }
  };

  // "typing…" in the user's app: a small signal at most every 3 s while typing
  const lastTyping = useRef(0);
  const onDraftChange = (text: string) => {
    setDraft(text);
    if (editingMsg || !text.trim()) return;
    const now = Date.now();
    if (now - lastTyping.current < 3000) return;
    lastTyping.current = now;
    void apiRequest(`/chat-admin/users/${ledgerId}/typing`, { method: 'POST' }).catch(() => undefined);
  };

  const toggleEmoji = () => {
    tap();
    if (!emojiOpen) Keyboard.dismiss();
    setEmojiOpen((o) => !o);
  };

  // date chip wherever the day changes
  const rows = useMemo<Row[]>(() => {
    const out: Row[] = [];
    let last = '';
    for (const m of messages) {
      const d = dmy(new Date(m.createdAt));
      if (d !== last) { out.push({ kind: 'day', key: `d-${d}`, label: d }); last = d; }
      out.push({ kind: 'msg', key: `m-${m.id}`, m });
    }
    return out;
  }, [messages]);

  const jumpTo = (id: number) => {
    const index = rows.findIndex((r) => r.kind === 'msg' && r.m.id === id);
    if (index < 0) return;
    stickToEnd.current = false;
    listRef.current?.scrollToIndex({ index, viewPosition: 0.4, animated: true });
    setHighlightId(id);
    setTimeout(() => setHighlightId(null), 1600);
  };

  const toEnd = () => {
    listRef.current?.scrollToEnd({ animated: false });
    setTimeout(() => { if (stickToEnd.current) listRef.current?.scrollToEnd({ animated: false }); }, 80);
  };

  const startRecording = async () => {
    if (recording || voiceBusyRef.current) return;
    tap();
    setError(null);
    try {
      setRecMs(0);
      const ok = await recorder.start(setRecMs);
      if (!ok) { setError('Microphone is not allowed. Please allow it for PB Exchange to record voice messages.'); return; }
      setRecording(true);
    } catch {
      setError('Voice recording is not available on this device.');
    }
  };

  const cancelRecording = () => {
    tap();
    setRecording(false);
    setRecMs(0);
    void recorder.cancel();
  };

  const sendRecording = async () => {
    if (voiceBusyRef.current) return;
    voiceBusyRef.current = true;
    setVoiceBusy(true);
    try {
      const rec = await recorder.finish();
      setRecording(false);
      setRecMs(0);
      if (!rec) { setError('Too short — record a little longer'); return; }
      await apiRequest(`/chat-admin/users/${ledgerId}/messages/voice`, {
        method: 'POST',
        body: { audio: rec.base64, durationMs: Math.round(rec.durationMs), ...(replyingTo ? { replyToId: replyingTo.id } : {}) },
      });
      setReplyingTo(null);
      setError(null);
      stickToEnd.current = true;
      await load();
    } catch (err) {
      setRecording(false);
      setError(errorMessage(err));
    } finally {
      voiceBusyRef.current = false;
      setVoiceBusy(false);
    }
  };

  // 2 minutes at most: sent on its own when the time is up
  useEffect(() => {
    if (recording && recMs >= VOICE_MAX_MS) void sendRecording();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [recording, recMs]);

  // a voice message that can't play in the app opens in the browser instead
  const openVoice = (url: string) => {
    tap();
    const full = `${Platform.OS === 'web' ? API_URL : API_FULL_URL}${url}`;
    void Linking.openURL(full).catch(() => setError('Could not open the voice message'));
  };

  if (!isChatAdmin(role)) {
    return (
      <View style={{ flex: 1, backgroundColor: colors.canvas }}>
        <BackHeader title="Chat" />
        <Text style={styles.empty}>Only Developer, Super Admin and Admin can open user chats.</Text>
      </View>
    );
  }

  return (
    <KeyboardAvoidingView style={{ flex: 1, backgroundColor: '#EEF2FB' }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      {/* header: ← avatar, name and Online / Offline / typing… (the user ID is not shown), LIVE */}
      <View style={[styles.convHeadWrap, { paddingTop: insets.top + 8 }]}>
        <View style={styles.convHead}>
          <Pressable onPress={() => { tap(); if (navigation.canGoBack()) navigation.goBack(); }} hitSlop={10} style={styles.convBack}
            accessibilityLabel="Back">
            <MaterialIcons name="arrow-back" size={22} color={colors.white} />
          </Pressable>
          {/* avatar + name: opens the user's details (Delete chat is there) */}
          <Pressable
            onPress={() => { tap(); navigation.navigate('AdminChatUser', { ledgerId, partyName }); }}
            style={styles.convWho} accessibilityLabel="User details"
          >
            <View style={styles.convAvatar}>
              <Text style={styles.convAvatarText}>{initial(partyName)}</Text>
            </View>
            <View style={{ flex: 1, minWidth: 0 }}>
              <Text style={styles.convName} numberOfLines={1}>{partyName}</Text>
              <View style={styles.convStatusRow}>
                <View style={[styles.convDot, (user?.isOnline || isTyping) && styles.convDotOn]} />
                <Text style={[styles.convStatus, (user?.isOnline || isTyping) && styles.convStatusOn]} numberOfLines={1}>
                  {isTyping ? 'typing…' : user?.isOnline ? 'Online' : 'Offline'}
                </Text>
              </View>
            </View>
          </Pressable>
          <View style={[styles.convLive, live && styles.convLiveOn]}>
            <View style={[styles.convLiveDot, live && styles.convDotOn]} />
            <Text style={[styles.convLiveText, live && styles.convStatusOn]}>{live ? 'LIVE' : 'Refreshing'}</Text>
          </View>
        </View>
      </View>
      {!!error && <Text style={styles.error}>{error}</Text>}

      <FlatList
        ref={listRef}
        data={rows}
        keyExtractor={(r) => r.key}
        style={{ flex: 1 }}
        contentContainerStyle={{ padding: 12, flexGrow: 1 }}
        initialNumToRender={Math.max(rows.length, 10)}
        maxToRenderPerBatch={100}
        windowSize={41}
        onLayout={() => { if (stickToEnd.current) toEnd(); }}
        onContentSizeChange={() => { if (stickToEnd.current) toEnd(); }}
        onScroll={(e) => {
          const { contentOffset, contentSize, layoutMeasurement } = e.nativeEvent;
          stickToEnd.current = contentSize.height - (contentOffset.y + layoutMeasurement.height) < 80;
        }}
        scrollEventThrottle={100}
        onScrollToIndexFailed={(info) => {
          listRef.current?.scrollToOffset({ offset: info.averageItemLength * info.index, animated: false });
          setTimeout(() => listRef.current?.scrollToIndex({ index: info.index, viewPosition: 0.4, animated: true }), 120);
        }}
        ListHeaderComponent={hasOlder ? (
          <Pressable onPress={() => void loadOlder()} disabled={loadingOlder} style={styles.older}>
            {loadingOlder ? <ActivityIndicator color={colors.navy} /> : <Text style={styles.olderText}>Load older messages</Text>}
          </Pressable>
        ) : null}
        ListEmptyComponent={loading ? <ActivityIndicator style={{ marginTop: 48 }} color={colors.navy} />
          : <Text style={styles.empty}>No messages yet. Say hello!</Text>}
        ListFooterComponent={isTyping ? (
          <View style={[styles.msgRow, styles.rowTheirs]}>
            <View style={[styles.bubble, styles.theirs]}><Text style={styles.typingBubble}>{partyName} is typing…</Text></View>
          </View>
        ) : null}
        renderItem={({ item }) => {
          if (item.kind === 'day') return <View style={styles.dayWrap}><Text style={styles.day}>{item.label}</Text></View>;
          const m = item.m;
          const mine = m.sender === 'ADMIN';
          const result = isResult(m);
          const deleted = !!m.deletedAt;
          // white text on the blue bubble (not on a Result / deleted one)
          const onBlue = mine && !result && !deleted;
          return (
            <View style={[styles.msgRow, mine ? styles.rowMine : styles.rowTheirs]}>
              <Pressable
                onLongPress={() => onLongPress(m)}
                delayLongPress={350}
                // web: right-click opens the same menu
                {...(Platform.OS === 'web' ? {
                  onContextMenu: (ev: any) => { if (canDelete(m)) { ev.preventDefault?.(); onLongPress(m); } },
                } : {})}
                style={[
                  styles.bubble, mine ? (result ? styles.result : styles.mine) : styles.theirs,
                  deleted && styles.bubbleDeleted, m.editedAt && !deleted && !mine && styles.bubbleEdited,
                  (replyingTo?.id === m.id || editingMsg?.id === m.id) && styles.bubbleReplying, highlightId === m.id && styles.bubbleHighlight,
                ]}
              >
                {/* edit / delete (by the user, or by an admin): a badge, and the text it had */}
                {deleted && <Text style={[styles.badge, styles.badgeDeleted]}>{mine ? 'DELETED BY ADMIN' : 'DELETED BY USER'} · {listTime(m.deletedAt)}</Text>}
                {!!m.editedAt && !deleted && <Text style={[styles.badge, styles.badgeEdited]}>EDITED · {listTime(m.editedAt)}</Text>}
                {!!m.replyTo && (
                  <Pressable onPress={() => jumpTo(m.replyTo!.id)} style={[styles.quote, onBlue ? styles.quoteMine : styles.quoteTheirs]}>
                    <Text style={[styles.quoteName, onBlue && styles.onNavyStrong]} numberOfLines={1}>
                      {m.replyTo.sender === 'ADMIN' ? m.replyTo.senderName : partyName}
                    </Text>
                    <Text style={[styles.quoteText, onBlue && styles.onNavy]} numberOfLines={2}>
                      {m.replyTo.deleted ? '(deleted) ' : ''}{m.replyTo.body}
                    </Text>
                  </Pressable>
                )}
                {m.kind === 'image' && m.image ? (
                  <Pressable onPress={() => setPhoto(m.image!.url)} onLongPress={() => onLongPress(m)}>
                    <Image source={{ uri: API_URL + m.image.url }} style={[styles.photo, deleted && { opacity: 0.6 }]} resizeMode="cover" />
                  </Pressable>
                ) : m.kind === 'voice' && m.voice ? (
                  <View style={deleted ? { opacity: 0.6 } : undefined}>
                    <VoicePlayer id={m.id} url={m.voice.url} durationMs={m.voice.durationMs} mine={onBlue}
                      onError={() => openVoice(m.voice!.url)} />
                  </View>
                ) : (
                  <Text style={[styles.body, onBlue && styles.onNavyStrong, deleted && styles.struck]}>{m.body}</Text>
                )}
                {m.originalBody != null && m.originalBody !== m.body && (
                  <Text style={[styles.original, onBlue && styles.originalOnBlue]}><Text style={{ fontWeight: '700' }}>Original: </Text>{m.originalBody}</Text>
                )}
                <View style={styles.meta}>
                  <Text style={[styles.metaText, onBlue && styles.onNavy]}>
                    {mine ? `${m.senderName} · ` : ''}{clock(m.createdAt)}
                  </Text>
                  {/* the user has read the admin's message: two ticks */}
                  {mine && !result && (
                    <MaterialIcons name={m.readAt ? 'done-all' : 'done'} size={15}
                      color={m.readAt ? (deleted ? colors.green : '#6EE7B7') : (deleted ? colors.textMuted : '#BFD0F0')} style={{ marginLeft: 3 }} />
                  )}
                </View>
              </Pressable>
            </View>
          );
        }}
      />

      {/* replying: the message being answered, ✕ to stop */}
      {!!replyingTo && (
        <View style={styles.replyBar}>
          <MaterialIcons name="reply" size={18} color={colors.navy} />
          <View style={{ flex: 1 }}>
            <Text style={styles.replyTitle}>Replying to {replyingTo.sender === 'ADMIN' ? replyingTo.senderName : partyName}</Text>
            <Text style={styles.replyText} numberOfLines={1}>{replyingTo.body}</Text>
          </View>
          <Pressable onPress={() => setReplyingTo(null)} hitSlop={10}><MaterialIcons name="close" size={20} color={colors.textMuted} /></Pressable>
        </View>
      )}
      {/* editing the admin's message: what is being changed, ✕ to stop */}
      {!!editingMsg && (
        <View style={styles.replyBar}>
          <MaterialIcons name="edit" size={18} color={colors.navy} />
          <View style={{ flex: 1 }}>
            <Text style={styles.replyTitle}>Edit message</Text>
            <Text style={styles.replyText} numberOfLines={1}>{editingMsg.body}</Text>
          </View>
          <Pressable onPress={cancelEdit} hitSlop={10} accessibilityLabel="Cancel edit">
            <MaterialIcons name="close" size={20} color={colors.textMuted} />
          </Pressable>
        </View>
      )}
      {/* a chosen photo waits here: Send sends it, ✕ drops it */}
      {!!pendingImage && !recording && (
        <View style={styles.replyBar}>
          <Image source={{ uri: pendingImage.uri }} style={styles.pendingThumb} />
          <View style={{ flex: 1 }}>
            <Text style={styles.replyTitle}>Photo</Text>
            <Text style={styles.replyText} numberOfLines={1}>
              {imageBusy ? 'Sending…' : draft.trim() ? 'Your text is sent after the photo' : 'Tap send to share it'}
            </Text>
          </View>
          <Pressable onPress={() => setPendingImage(null)} disabled={imageBusy} hitSlop={10} accessibilityLabel="Remove photo"
            style={imageBusy ? { opacity: 0.4 } : undefined}>
            <MaterialIcons name="close" size={20} color={colors.textMuted} />
          </Pressable>
        </View>
      )}
      {recording || voiceBusy ? (
        // recording a voice message: 🗑 to drop it, the timer, ➤ to send it
        <View style={[styles.inputBar, { paddingBottom: 10 + insets.bottom }]}>
          <View style={styles.recPill}>
            <Pressable onPress={cancelRecording} disabled={voiceBusy} hitSlop={10} accessibilityLabel="Cancel recording"
              style={voiceBusy ? { opacity: 0.4 } : undefined}>
              <MaterialIcons name="delete-outline" size={24} color="#DC2626" />
            </Pressable>
            <View style={styles.recDot} />
            <Text style={styles.recTime}>{fmtDuration(recMs)}</Text>
            <Text style={styles.recHint} numberOfLines={1}>{voiceBusy ? 'Sending…' : `Recording · max ${fmtDuration(VOICE_MAX_MS)}`}</Text>
          </View>
          <Pressable onPress={() => void sendRecording()} disabled={voiceBusy} style={[styles.send, voiceBusy && { opacity: 0.7 }]}
            accessibilityLabel="Send voice message">
            {voiceBusy ? <ActivityIndicator color={colors.white} /> : <MaterialIcons name="send" size={22} color={colors.white} />}
          </Pressable>
        </View>
      ) : (
        <View style={[styles.inputBar, { paddingBottom: 10 + insets.bottom }]}>
          <View style={styles.inputPill}>
            <Pressable onPress={toggleEmoji} hitSlop={8} style={styles.emojiBtn} accessibilityLabel="Emoji">
              <MaterialIcons name={emojiOpen ? 'keyboard' : 'emoji-emotions'} size={22} color={emojiOpen ? colors.navy : colors.textMuted} />
            </Pressable>
            <TextInput ref={inputRef} value={draft} onChangeText={onDraftChange} onFocus={() => setEmojiOpen(false)}
              placeholder={editingMsg ? 'Edit message' : replyingTo ? 'Reply' : 'Message · long-press a message to reply'}
              placeholderTextColor={colors.textFaint} multiline maxLength={2000} style={styles.input} />
            {!editingMsg && (
              <Pressable onPress={askPhoto} disabled={imageBusy || sending} hitSlop={8} style={styles.attach}
                accessibilityLabel="Send a photo">
                <MaterialIcons name="photo-camera" size={22} color={colors.textMuted} />
              </Pressable>
            )}
          </View>
          {editingMsg ? (
            <Pressable onPress={() => void saveEdit()} disabled={sending || !draft.trim()}
              style={[styles.send, (sending || !draft.trim()) && { opacity: 0.5 }]} accessibilityLabel="Save edit">
              {sending ? <ActivityIndicator color={colors.white} /> : <MaterialIcons name="check" size={24} color={colors.white} />}
            </Pressable>
          ) : pendingImage ? (
            <Pressable onPress={() => void sendPhoto()} disabled={imageBusy} style={[styles.send, imageBusy && { opacity: 0.7 }]}
              accessibilityLabel="Send photo">
              {imageBusy ? <ActivityIndicator color={colors.white} /> : <MaterialIcons name="send" size={22} color={colors.white} />}
            </Pressable>
          ) : !draft.trim() ? (
            // empty box: the round button records a voice message instead of sending text
            <Pressable onPress={() => void startRecording()} disabled={sending} style={[styles.send, sending && { opacity: 0.5 }]}
              accessibilityLabel="Record voice message">
              <MaterialIcons name="mic" size={24} color={colors.white} />
            </Pressable>
          ) : (
            <Pressable onPress={() => void send()} disabled={sending}
              style={[styles.send, sending && { opacity: 0.5 }]} accessibilityLabel="Send">
              {sending ? <ActivityIndicator color={colors.white} /> : <MaterialIcons name="send" size={22} color={colors.white} />}
            </Pressable>
          )}
        </View>
      )}
      {emojiOpen && !recording && !voiceBusy && (
        <View style={[styles.emojiPanel, { paddingBottom: 8 + insets.bottom }]}>
          <ScrollView contentContainerStyle={styles.emojiGrid} keyboardShouldPersistTaps="always">
            {EMOJIS.map((e) => (
              <Pressable key={e} onPress={() => setDraft((d) => (d + e).slice(0, 2000))} style={styles.emojiCell} accessibilityLabel={e}>
                <Text style={styles.emoji}>{e}</Text>
              </Pressable>
            ))}
          </ScrollView>
        </View>
      )}

      {/* long-press on the admin's message: Reply / Edit / Delete */}
      <Modal visible={!!actionMsg} transparent animationType="fade" onRequestClose={() => setActionMsg(null)}>
        <Pressable style={styles.dialogBack} onPress={() => setActionMsg(null)}>
          <Pressable style={styles.menu} onPress={() => undefined}>
            <Text style={styles.menuPreview} numberOfLines={2}>{actionMsg?.body}</Text>
            {!!actionMsg && (
              <>
                <Pressable style={styles.menuItem} onPress={() => { const m = actionMsg; setActionMsg(null); startReply(m); }}>
                  <MaterialIcons name="reply" size={20} color={colors.navy} />
                  <Text style={styles.menuText}>Reply</Text>
                </Pressable>
                {canEdit(actionMsg) ? (
                  <Pressable style={styles.menuItem} onPress={() => { tap(); startEdit(actionMsg); }}>
                    <MaterialIcons name="edit" size={20} color={colors.navy} />
                    <Text style={styles.menuText}>Edit</Text>
                  </Pressable>
                ) : actionMsg.kind !== 'voice' && actionMsg.kind !== 'image' ? (
                  <View style={[styles.menuItem, { opacity: 0.5 }]}>
                    <MaterialIcons name="edit-off" size={20} color={colors.textMuted} />
                    <Text style={[styles.menuText, { color: colors.textMuted }]}>Edit · the user has read it</Text>
                  </View>
                ) : null}
                <Pressable style={styles.menuItem} onPress={() => { tap(); setDeleteMsg(actionMsg); setActionMsg(null); }}>
                  <MaterialIcons name="delete-outline" size={20} color="#DC2626" />
                  <Text style={[styles.menuText, { color: '#DC2626' }]}>Delete</Text>
                </Pressable>
              </>
            )}
          </Pressable>
        </Pressable>
      </Modal>

      {/* Yes / No before deleting one message */}
      <Modal visible={!!deleteMsg} transparent animationType="fade" onRequestClose={() => { if (!deletingMsg) setDeleteMsg(null); }}>
        <Pressable style={styles.dialogBack} onPress={() => { if (!deletingMsg) setDeleteMsg(null); }}>
          <Pressable style={styles.dialog} onPress={() => undefined}>
            <View style={styles.dialogIcon}>
              <MaterialIcons name="delete-outline" size={28} color="#DC2626" />
            </View>
            <Text style={styles.dialogTitle}>Delete message?</Text>
            <Text style={styles.dialogText}>The user will see "This message was deleted" in place of it.</Text>
            <View style={styles.dialogBtns}>
              <Pressable onPress={() => { tap(); setDeleteMsg(null); }} disabled={deletingMsg} style={[styles.dialogBtn, styles.dialogNo]}>
                <Text style={styles.dialogNoText}>No</Text>
              </Pressable>
              <Pressable onPress={() => { tap(); void confirmDeleteMsg(); }} disabled={deletingMsg} style={[styles.dialogBtn, styles.dialogYes]}>
                {deletingMsg ? <ActivityIndicator color={colors.white} /> : <Text style={styles.dialogYesText}>Yes, Delete</Text>}
              </Pressable>
            </View>
          </Pressable>
        </Pressable>
      </Modal>

      {/* phone: Camera or Gallery */}
      <Modal visible={photoMenu} transparent animationType="fade" onRequestClose={() => setPhotoMenu(false)}>
        <Pressable style={styles.dialogBack} onPress={() => setPhotoMenu(false)}>
          <Pressable style={styles.dialog} onPress={() => undefined}>
            <View style={[styles.dialogIcon, { backgroundColor: '#DCFCE7' }]}>
              <MaterialIcons name="photo-camera" size={26} color={colors.green} />
            </View>
            <Text style={styles.dialogTitle}>Send a photo</Text>
            <View style={styles.dialogBtns}>
              <Pressable onPress={() => { tap(); void choosePhoto('camera'); }} style={[styles.dialogBtn, styles.dialogNo, styles.photoOpt]}>
                <MaterialIcons name="photo-camera" size={18} color={colors.text} />
                <Text style={styles.dialogNoText}>Camera</Text>
              </Pressable>
              <Pressable onPress={() => { tap(); void choosePhoto('library'); }} style={[styles.dialogBtn, styles.dialogNo, styles.photoOpt]}>
                <MaterialIcons name="photo-library" size={18} color={colors.text} />
                <Text style={styles.dialogNoText}>Gallery</Text>
              </Pressable>
            </View>
            <Pressable onPress={() => setPhotoMenu(false)} hitSlop={8} style={{ marginTop: 14 }}>
              <Text style={{ fontSize: 14, color: colors.textMuted, fontWeight: '600' }}>Cancel</Text>
            </Pressable>
          </Pressable>
        </Pressable>
      </Modal>

      {/* photo full screen */}
      <Modal visible={!!photo} transparent animationType="fade" onRequestClose={() => setPhoto(null)}>
        <View style={styles.viewer}>
          {!!photo && <Image source={{ uri: API_URL + photo }} style={{ width: '100%', height: '100%' }} resizeMode="contain" />}
          <Pressable onPress={() => setPhoto(null)} hitSlop={12} style={[styles.viewerClose, { top: insets.top + 12 }]}>
            <MaterialIcons name="close" size={26} color={colors.white} />
          </Pressable>
        </View>
      </Modal>
    </KeyboardAvoidingView>
  );
}

// ================================ user details =============================================
type UserProps = NativeStackScreenProps<RootStackParamList, 'AdminChatUser'>;

export function AdminChatUserScreen({ route }: UserProps) {
  const { ledgerId, partyName } = route.params;
  const navigation = useNavigation();
  const role = useAuth((s) => s.user?.roleName);
  const insets = useSafeAreaInsets();
  const user = useAdminChat((s) => s.users.find((u) => u.ledgerId === ledgerId));
  const isTyping = useAdminChat((s) => !!s.typing[ledgerId]);
  const [confirm, setConfirm] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);

  // fresh details (online, last seen, unread, pending)
  useEffect(() => { refreshAdminChatSoon(); }, []);

  const deleteChat = async () => {
    if (deleting) return;
    setDeleting(true);
    setError(null);
    try {
      const res = await apiRequest<{ deleted: number }>(`/chat-admin/users/${ledgerId}/messages`, { method: 'DELETE' });
      setConfirm(false);
      const n = res.data?.deleted ?? 0;
      setDone(n === 1 ? '1 message deleted' : `${n} messages deleted`);
      refreshAdminChatSoon();
    } catch (err) {
      setConfirm(false);
      setError(errorMessage(err));
    } finally {
      setDeleting(false);
    }
  };

  if (!isChatAdmin(role)) {
    return (
      <View style={{ flex: 1, backgroundColor: colors.canvas }}>
        <BackHeader title="User Details" />
        <Text style={styles.empty}>Only Developer, Super Admin and Admin can open user chats.</Text>
      </View>
    );
  }

  const online = !!user?.isOnline;
  const lastSeen = user?.lastSeenAt ? `${listTime(user.lastSeenAt)}${sameDay(new Date(user.lastSeenAt), new Date()) ? '' : `, ${clock(user.lastSeenAt)}`}` : '—';
  const info: Array<{ icon: keyof typeof MaterialIcons.glyphMap; label: string; value: string; tone?: 'good' | 'bad' | 'warn' }> = [
    { icon: 'person-outline', label: 'User Name', value: user?.userName || '—' },
    { icon: 'circle', label: 'Status', value: isTyping ? 'typing…' : online ? 'Online' : 'Offline', tone: online || isTyping ? 'good' : undefined },
    { icon: 'schedule', label: 'Last seen', value: lastSeen },
    { icon: 'chat-bubble-outline', label: 'Chat', value: user ? (user.chatEnabled ? 'ON' : 'OFF') : '—', tone: user ? (user.chatEnabled ? 'good' : 'bad') : undefined },
    { icon: 'lock-outline', label: 'Account', value: user ? (user.isLocked ? 'LOCKED' : 'Active') : '—', tone: user?.isLocked ? 'bad' : undefined },
    { icon: 'login', label: 'Chat app login', value: user ? (user.hasLoggedIn ? 'Has logged in' : 'Never logged in') : '—' },
    ...(user?.device ? [{ icon: 'smartphone' as const, label: 'Device', value: user.device }] : []),
    { icon: 'mark-chat-unread', label: 'Unread messages', value: String(user?.unread ?? 0), tone: user?.unread ? 'good' : undefined },
    { icon: 'pending-actions', label: 'Pending entries', value: String(user?.pending ?? 0), tone: user?.pending ? 'warn' : undefined },
  ];

  return (
    <View style={{ flex: 1, backgroundColor: '#EEF2FB' }}>
      <View style={[styles.convHeadWrap, { paddingTop: insets.top + 8 }]}>
        <View style={styles.convHead}>
          <Pressable onPress={() => { tap(); if (navigation.canGoBack()) navigation.goBack(); }} hitSlop={10} style={styles.convBack}
            accessibilityLabel="Back">
            <MaterialIcons name="arrow-back" size={22} color={colors.white} />
          </Pressable>
          <Text style={[styles.convName, { flex: 1 }]} numberOfLines={1}>User Details</Text>
        </View>
      </View>

      <ScrollView contentContainerStyle={{ padding: 14, paddingBottom: insets.bottom + 24 }}>
        <View style={styles.profile}>
          <View style={styles.profileAvatar}>
            <Text style={styles.profileAvatarText}>{initial(partyName)}</Text>
            <View style={[styles.profileDot, online && styles.dotOn]} />
          </View>
          <Text style={styles.profileName}>{user?.partyName || partyName}</Text>
          <Text style={[styles.profileStatus, (online || isTyping) && { color: colors.green }]}>
            {isTyping ? 'typing…' : online ? 'Online' : user?.lastSeenAt ? `Last seen ${lastSeen}` : 'Offline'}
          </Text>
        </View>

        <View style={styles.infoCard}>
          {info.map((r, i) => (
            <View key={r.label} style={[styles.infoRow, i < info.length - 1 && styles.rowLine]}>
              <MaterialIcons name={r.icon} size={r.icon === 'circle' ? 12 : 20}
                color={r.icon === 'circle' ? (online || isTyping ? '#10B981' : '#9CA3AF') : colors.navy} style={{ width: 22, textAlign: 'center' }} />
              <Text style={styles.infoLabel}>{r.label}</Text>
              <Text style={[styles.infoValue, r.tone === 'good' && { color: colors.green }, r.tone === 'bad' && { color: '#B91C1C' },
                r.tone === 'warn' && { color: '#92400E' }]} numberOfLines={2}>{r.value}</Text>
            </View>
          ))}
        </View>

        {!!error && <Text style={[styles.error, { paddingHorizontal: 4 }]}>{error}</Text>}
        {!!done && (
          <View style={styles.doneBox}>
            <MaterialIcons name="check-circle" size={18} color={colors.green} />
            <Text style={styles.doneText}>Chat deleted · {done}</Text>
          </View>
        )}

        <Pressable onPress={() => { tap(); setError(null); setConfirm(true); }} style={({ pressed }) => [styles.deleteBtn, pressed && { opacity: 0.85 }]}
          accessibilityLabel="Delete chat">
          <MaterialIcons name="delete-outline" size={20} color="#B91C1C" />
          <Text style={styles.deleteText}>Delete Chat</Text>
        </Pressable>
        <Text style={styles.deleteHint}>
          Deletes every message, photo and voice message of this chat, also in the user's app. Result messages and entries stay.
        </Text>
      </ScrollView>

      <DeleteChatDialog name={user?.partyName || partyName} visible={confirm} busy={deleting}
        onNo={() => setConfirm(false)} onYes={() => void deleteChat()} />
    </View>
  );
}

const styles = StyleSheet.create({
  // list
  searchRow: { paddingHorizontal: 14, paddingTop: 12 },
  search: {
    flexDirection: 'row', alignItems: 'center', gap: 8, backgroundColor: '#F1F3F6', borderRadius: 14,
    paddingHorizontal: 14, height: 44,
  },
  searchInput: { flex: 1, fontSize: 15, color: colors.text, paddingVertical: 0 },
  chips: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 14, paddingVertical: 10 },
  chip: { paddingHorizontal: 16, paddingVertical: 6, borderRadius: radius.pill, backgroundColor: colors.surface, borderWidth: 1, borderColor: '#D6DBE6' },
  chipOn: { backgroundColor: colors.navy, borderColor: colors.navy },
  chipText: { fontSize: 13, fontWeight: '600', color: colors.textMuted },
  chipTextOn: { color: colors.white },
  livePill: { flexDirection: 'row', alignItems: 'center', gap: 5, paddingHorizontal: 10, paddingVertical: 4, borderRadius: radius.pill, backgroundColor: '#EEF0F4' },
  livePillOn: { backgroundColor: '#D1FAE5' },
  liveDot: { width: 7, height: 7, borderRadius: 4, backgroundColor: colors.textFaint },
  liveDotOn: { backgroundColor: colors.green },
  livePillText: { fontSize: 11, fontWeight: '700', color: colors.textMuted },
  livePillTextOn: { color: '#047857' },
  // the list: full-width white rows, a thin line between users (from after the avatar)
  row: {
    flexDirection: 'row', alignItems: 'flex-start', gap: 12, paddingLeft: 16, paddingRight: 16, paddingTop: 12,
    backgroundColor: colors.surface,
  },
  rowBody: { flex: 1, minWidth: 0, paddingBottom: 12, borderBottomWidth: 1, borderBottomColor: '#EEF0F4' },
  rowLine: { borderBottomWidth: 1, borderBottomColor: colors.divider },
  rowTop: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  rowBottom: { flexDirection: 'row', alignItems: 'flex-start', gap: 10, marginTop: 3 },
  tags: { flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 6 },
  offTag: { fontSize: 10, fontWeight: '700', color: '#B91C1C', backgroundColor: '#FEE2E2', borderRadius: radius.pill, paddingHorizontal: 6, paddingVertical: 1, overflow: 'hidden' },
  avatar: { width: 52, height: 52, borderRadius: 26, alignItems: 'center', justifyContent: 'center' },
  avatarText: { fontSize: 17, fontWeight: '600' },
  dot: { position: 'absolute', right: 0, bottom: 1, width: 14, height: 14, borderRadius: 7, backgroundColor: '#C4C9D2', borderWidth: 2, borderColor: colors.surface },
  dotOn: { backgroundColor: '#10B981' },
  name: { flex: 1, fontSize: 16, fontWeight: '600', color: colors.text },
  nameNew: { color: '#2563EB' },
  time: { fontSize: 12, color: colors.textMuted },
  preview: { flex: 1, fontSize: 14, color: colors.textMuted, lineHeight: 19 },
  previewNew: { color: colors.text },
  typingText: { color: colors.green, fontStyle: 'italic' },
  pending: { backgroundColor: '#FEF3C7', borderRadius: radius.pill, paddingHorizontal: 9, paddingVertical: 2 },
  pendingText: { fontSize: 11, fontWeight: '700', color: '#92400E' },
  unread: { minWidth: 22, height: 22, borderRadius: 11, backgroundColor: '#3B82F6', alignItems: 'center', justifyContent: 'center', paddingHorizontal: 6, marginTop: 1 },
  unreadText: { color: colors.white, fontSize: 11, fontWeight: '700' },
  swipeActions: { flexDirection: 'row' },
  swipeBtn: { width: 78, alignItems: 'center', justifyContent: 'center', gap: 4 },
  swipeText: { color: colors.white, fontSize: 12, fontWeight: '600' },
  notice: { marginHorizontal: 14, marginBottom: 8, paddingHorizontal: 12, paddingVertical: 8, borderRadius: radius.md, backgroundColor: '#D1FAE5', color: '#047857', fontSize: 13, fontWeight: '600', overflow: 'hidden' },
  empty: { textAlign: 'center', color: colors.textMuted, marginTop: 48, fontSize: 15, paddingHorizontal: 24 },

  // conversation
  convHeadWrap: { paddingHorizontal: 10, paddingBottom: 6, backgroundColor: '#EEF2FB' },
  convHead: {
    flexDirection: 'row', alignItems: 'center', gap: 10, backgroundColor: colors.navy, borderRadius: 24,
    paddingHorizontal: 12, paddingVertical: 10, ...shadow,
  },
  convBack: { padding: 4 },
  convWho: { flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center', gap: 10 },
  convAvatar: { width: 40, height: 40, borderRadius: 20, backgroundColor: '#047857', alignItems: 'center', justifyContent: 'center' },
  convAvatarText: { color: colors.white, fontSize: 17, fontWeight: '700' },
  convName: { color: colors.white, fontSize: 17, fontWeight: '700' },
  convStatusRow: { flexDirection: 'row', alignItems: 'center', gap: 5, marginTop: 2 },
  convDot: { width: 7, height: 7, borderRadius: 4, backgroundColor: '#9CA3AF' },
  convDotOn: { backgroundColor: '#34D399' },
  convStatus: { fontSize: 12, color: '#BFD0F0' },
  convStatusOn: { color: '#6EE7B7' },
  convLive: { flexDirection: 'row', alignItems: 'center', gap: 5, paddingHorizontal: 8, paddingVertical: 3, borderRadius: 999, backgroundColor: 'rgba(255,255,255,0.08)' },
  convLiveOn: { backgroundColor: 'rgba(52,211,153,0.15)' },
  convLiveDot: { width: 6, height: 6, borderRadius: 3, backgroundColor: '#9CA3AF' },
  convLiveText: { fontSize: 10, fontWeight: '700', color: '#BFD0F0' },
  error: { color: colors.crimson, paddingHorizontal: 14, paddingTop: 8 },
  older: { alignSelf: 'center', paddingHorizontal: 16, paddingVertical: 8, borderRadius: radius.pill, backgroundColor: colors.surface, marginBottom: 10, borderWidth: 1, borderColor: colors.border },
  olderText: { fontSize: 13, fontWeight: '600', color: colors.navy },
  dayWrap: { alignItems: 'center', marginVertical: 8 },
  day: { backgroundColor: colors.surface, borderRadius: radius.pill, paddingHorizontal: 12, paddingVertical: 3, fontSize: 12, fontWeight: '600', color: colors.text, overflow: 'hidden', borderWidth: 1, borderColor: colors.border },
  msgRow: { flexDirection: 'row', marginBottom: 8 },
  rowMine: { justifyContent: 'flex-end' },
  rowTheirs: { justifyContent: 'flex-start' },
  bubble: { maxWidth: '82%', borderRadius: 14, paddingHorizontal: 12, paddingVertical: 8, ...shadow },
  mine: { backgroundColor: '#1D4ED8', borderTopRightRadius: 4 },
  result: { backgroundColor: '#D1FAE5', borderTopRightRadius: 4 },
  theirs: { backgroundColor: colors.surface, borderTopLeftRadius: 4, borderWidth: 1, borderColor: colors.border },
  bubbleDeleted: { backgroundColor: '#FEF2F2', borderColor: '#FECACA', borderWidth: 1 },
  bubbleEdited: { backgroundColor: '#FFFBEB', borderColor: '#FDE68A', borderWidth: 1 },
  bubbleReplying: { borderWidth: 2, borderColor: colors.amber },
  bubbleHighlight: { borderWidth: 2, borderColor: colors.amber },
  badge: { alignSelf: 'flex-start', fontSize: 9, fontWeight: '700', color: colors.white, borderRadius: 4, paddingHorizontal: 5, paddingVertical: 1, marginBottom: 4, overflow: 'hidden' },
  badgeDeleted: { backgroundColor: '#DC2626' },
  badgeEdited: { backgroundColor: colors.amber },
  quote: { borderLeftWidth: 3, borderRadius: 8, paddingHorizontal: 8, paddingVertical: 5, marginBottom: 5 },
  quoteMine: { backgroundColor: 'rgba(255,255,255,0.15)', borderLeftColor: 'rgba(255,255,255,0.7)' },
  quoteTheirs: { backgroundColor: '#F1F4FA', borderLeftColor: colors.navy },
  quoteName: { fontSize: 12, fontWeight: '700', color: colors.navy },
  quoteText: { fontSize: 13, color: colors.textMuted, marginTop: 1 },
  body: { fontSize: 15, color: colors.text, lineHeight: 21 },
  struck: { textDecorationLine: 'line-through', color: '#B91C1C' },
  onNavy: { color: '#DCE6FA' },
  onNavyStrong: { color: colors.white },
  original: { fontSize: 12, color: colors.textMuted, marginTop: 5, paddingTop: 5, borderTopWidth: 1, borderTopColor: '#FCD34D', borderStyle: 'dashed' },
  photo: { width: 220, height: 220, borderRadius: 10, backgroundColor: '#E5E9F0' },
  meta: { flexDirection: 'row', alignItems: 'center', justifyContent: 'flex-end', marginTop: 4 },
  metaText: { fontSize: 11, color: colors.textMuted },
  typingBubble: { fontSize: 13, fontStyle: 'italic', color: colors.textMuted },
  replyBar: {
    flexDirection: 'row', alignItems: 'center', gap: 10, marginHorizontal: 10, marginTop: 6, padding: 10,
    backgroundColor: colors.surface, borderRadius: radius.md, borderLeftWidth: 3, borderLeftColor: colors.navy,
  },
  replyTitle: { fontSize: 12, fontWeight: '700', color: colors.navy },
  replyText: { fontSize: 13, color: colors.textMuted },
  inputBar: { flexDirection: 'row', alignItems: 'flex-end', gap: 8, paddingHorizontal: 10, paddingTop: 8, backgroundColor: '#EEF2FB' },
  inputPill: {
    flex: 1, minHeight: 46, flexDirection: 'row', alignItems: 'flex-end', backgroundColor: colors.surface, borderRadius: 23,
    borderWidth: 1, borderColor: colors.border, paddingLeft: 16, paddingRight: 6,
  },
  input: { flex: 1, maxHeight: 120, paddingTop: 12, paddingBottom: 12, fontSize: 15, color: colors.text },
  attach: { width: 36, height: 44, alignItems: 'center', justifyContent: 'center' },
  emojiBtn: { width: 32, height: 44, alignItems: 'center', justifyContent: 'center', marginLeft: -8, marginRight: 2 },
  emojiPanel: { height: 230, backgroundColor: colors.surface, borderTopWidth: 1, borderTopColor: colors.border },
  emojiGrid: { flexDirection: 'row', flexWrap: 'wrap', padding: 6 },
  emojiCell: { width: '12.5%', height: 44, alignItems: 'center', justifyContent: 'center' },
  emoji: { fontSize: 26 },
  menu: { width: '100%', maxWidth: 340, backgroundColor: colors.surface, borderRadius: 18, paddingVertical: 8, overflow: 'hidden' },
  menuPreview: { fontSize: 13, color: colors.textMuted, paddingHorizontal: 18, paddingVertical: 8, borderBottomWidth: 1, borderBottomColor: colors.divider },
  menuItem: { flexDirection: 'row', alignItems: 'center', gap: 14, paddingHorizontal: 18, paddingVertical: 14 },
  menuText: { fontSize: 15, fontWeight: '600', color: colors.text },
  originalOnBlue: { color: '#DCE6FA', borderTopColor: 'rgba(255,255,255,0.4)' },
  pendingThumb: { width: 44, height: 44, borderRadius: 8, backgroundColor: '#E5E9F0' },
  photoOpt: { flexDirection: 'row', gap: 6 },
  recPill: {
    flex: 1, minHeight: 46, flexDirection: 'row', alignItems: 'center', gap: 10, backgroundColor: colors.surface,
    borderRadius: 23, borderWidth: 1, borderColor: colors.border, paddingHorizontal: 14,
  },
  recDot: { width: 10, height: 10, borderRadius: 5, backgroundColor: '#DC2626' },
  recTime: { fontSize: 16, fontWeight: '600', color: colors.text, minWidth: 40 },
  recHint: { flex: 1, fontSize: 12, color: colors.textMuted },
  send: { width: 46, height: 46, borderRadius: 23, backgroundColor: colors.green, alignItems: 'center', justifyContent: 'center' },
  // user details
  profile: { alignItems: 'center', paddingVertical: 18 },
  profileAvatar: { width: 84, height: 84, borderRadius: 42, backgroundColor: '#047857', alignItems: 'center', justifyContent: 'center', ...shadow },
  profileAvatarText: { color: colors.white, fontSize: 34, fontWeight: '700' },
  profileDot: { position: 'absolute', right: 4, bottom: 4, width: 18, height: 18, borderRadius: 9, backgroundColor: '#9CA3AF', borderWidth: 3, borderColor: '#EEF2FB' },
  profileName: { fontSize: 20, fontWeight: '700', color: colors.text, marginTop: 12, textAlign: 'center' },
  profileStatus: { fontSize: 13, color: colors.textMuted, marginTop: 3 },
  infoCard: { backgroundColor: colors.surface, borderRadius: radius.lg, borderWidth: 1, borderColor: '#D6DBE6', overflow: 'hidden' },
  infoRow: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 14, paddingVertical: 13 },
  infoLabel: { flex: 1, fontSize: 14, color: colors.textMuted },
  infoValue: { maxWidth: '55%', fontSize: 14, fontWeight: '600', color: colors.text, textAlign: 'right' },
  doneBox: { flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 14, padding: 12, borderRadius: radius.md, backgroundColor: '#D1FAE5' },
  doneText: { fontSize: 14, fontWeight: '600', color: '#047857' },
  deleteBtn: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, marginTop: 18, height: 50,
    borderRadius: radius.pill, backgroundColor: '#FEF2F2', borderWidth: 1, borderColor: '#FECACA',
  },
  deleteText: { fontSize: 15, fontWeight: '700', color: '#B91C1C' },
  deleteHint: { fontSize: 12, color: colors.textMuted, textAlign: 'center', marginTop: 8, paddingHorizontal: 12 },
  dialogBack: { flex: 1, backgroundColor: 'rgba(0,0,0,0.45)', alignItems: 'center', justifyContent: 'center', padding: 24 },
  dialog: { width: '100%', maxWidth: 360, backgroundColor: colors.surface, borderRadius: 20, padding: 22, alignItems: 'center' },
  dialogIcon: { width: 56, height: 56, borderRadius: 28, backgroundColor: '#FEE2E2', alignItems: 'center', justifyContent: 'center' },
  dialogTitle: { fontSize: 18, fontWeight: '700', color: colors.text, marginTop: 12 },
  dialogText: { fontSize: 14, color: colors.textMuted, textAlign: 'center', marginTop: 6, lineHeight: 20 },
  dialogBtns: { flexDirection: 'row', gap: 10, marginTop: 20, alignSelf: 'stretch' },
  dialogBtn: { flex: 1, height: 46, borderRadius: radius.pill, alignItems: 'center', justifyContent: 'center' },
  dialogNo: { backgroundColor: '#EEF0F4' },
  dialogNoText: { fontSize: 15, fontWeight: '700', color: colors.text },
  dialogYes: { backgroundColor: '#DC2626' },
  dialogYesText: { fontSize: 15, fontWeight: '700', color: colors.white },
  viewer: { flex: 1, backgroundColor: '#000', alignItems: 'center', justifyContent: 'center' },
  viewerClose: { position: 'absolute', right: 16, width: 42, height: 42, borderRadius: 21, backgroundColor: 'rgba(255,255,255,0.15)', alignItems: 'center', justifyContent: 'center' },
});
