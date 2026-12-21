import { Ionicons } from '@expo/vector-icons';
import { useFocusEffect, useNavigation } from '@react-navigation/native';
import type { BottomTabNavigationProp } from '@react-navigation/bottom-tabs';
import React, { useCallback, useMemo, useRef, useState } from 'react';
import { FlatList, KeyboardAvoidingView, Platform, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { apiRequest, errorMessage } from '../api/client';
import type { ChatMessage } from '../api/types';
import { Empty } from '../components/ui';
import { MESSAGES_POLL_MS } from '../config';
import { useChatEvent } from '../hooks/useChatEvents';
import type { TabParamList } from '../navigation/types';
import { colors, shadow, space } from '../theme';

// Chat with the admins (one conversation per user). Messaging-app look: a rounded header with
// the admin, date separators, my messages on the right (green, ticks = seen), the admin's on
// the left with their name.

const pad = (n: number) => String(n).padStart(2, '0');
const dayKey = (iso: string) => { const d = new Date(iso); return `${pad(d.getDate())}-${pad(d.getMonth() + 1)}-${d.getFullYear()}`; };
const clock = (iso: string) => new Date(iso).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit', hour12: true }).toUpperCase();

type Row = { kind: 'day'; key: string; label: string } | { kind: 'msg'; key: string; m: ChatMessage };

export function ChatScreen() {
  const navigation = useNavigation<BottomTabNavigationProp<TabParamList>>();
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const listRef = useRef<FlatList<Row>>(null);

  const load = useCallback(async () => {
    try {
      const res = await apiRequest<ChatMessage[]>('/chat/messages');
      setMessages(res.data || []);
      setError(null);
      void apiRequest('/chat/messages/read', { method: 'POST' }).catch(() => undefined);
    } catch (err) {
      setError(errorMessage(err));
    }
  }, []);

  useFocusEffect(useCallback(() => {
    void load();
    const t = setInterval(load, MESSAGES_POLL_MS);
    return () => clearInterval(t);
  }, [load]));

  useChatEvent((ev) => { if (ev.type === 'message' && ev.sender === 'ADMIN') void load(); });

  const send = async () => {
    const text = draft.trim();
    if (!text || sending) return;
    setSending(true);
    try {
      const res = await apiRequest<ChatMessage>('/chat/messages', { method: 'POST', body: { body: text } });
      setDraft('');
      if (res.data) setMessages((m) => [...m, res.data!]);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setSending(false);
    }
  };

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
    for (let i = messages.length - 1; i >= 0; i--) if (messages[i].sender === 'ADMIN') return messages[i].senderName;
    return 'Admin';
  }, [messages]);

  const canSend = !!draft.trim() && !sending;

  return (
    <KeyboardAvoidingView style={styles.root} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <SafeAreaView edges={['top']} style={styles.headWrap}>
        <View style={styles.head}>
          <Pressable onPress={() => navigation.navigate('Home')} hitSlop={10} style={styles.back}>
            <Ionicons name="arrow-back" size={20} color={colors.white} />
          </Pressable>
          <View style={styles.avatar}><Text style={styles.avatarText}>{adminName.charAt(0).toUpperCase()}</Text></View>
          <View style={{ flex: 1 }}>
            <Text style={styles.headName} numberOfLines={1}>{adminName}</Text>
            <View style={styles.headSubRow}>
              <View style={styles.headDot} />
              <Text style={styles.headSub}>Admin</Text>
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
        ListEmptyComponent={<Empty text="No messages yet. Say hello!" />}
        renderItem={({ item }) => {
          if (item.kind === 'day') {
            return (
              <View style={styles.dayWrap}><Text style={styles.day}>{item.label}</Text></View>
            );
          }
          const m = item.m;
          const mine = m.sender === 'USER';
          return (
            <View style={[styles.row, mine ? styles.rowMine : styles.rowTheirs]}>
              <View style={[styles.bubble, mine ? styles.mine : styles.theirs]}>
                {!mine && <Text style={styles.sender}>{m.senderName}</Text>}
                <View style={styles.bodyLine}>
                  <Text style={styles.body}>{m.body}</Text>
                  <View style={styles.meta}>
                    <Text style={[styles.time, mine && styles.timeMine]}>{clock(m.createdAt)}</Text>
                    {/* ticks: two (green) once the admin has seen it, one before that */}
                    {mine && (
                      <Ionicons name={m.readAt ? 'checkmark-done' : 'checkmark'} size={14}
                        color={m.readAt ? colors.green : '#6B7280'} style={{ marginLeft: 3 }} />
                    )}
                  </View>
                </View>
              </View>
            </View>
          );
        }}
      />

      <View style={styles.inputBar}>
        <View style={styles.inputPill}>
          <TextInput value={draft} onChangeText={setDraft} placeholder="Message" multiline maxLength={2000}
            style={styles.input} placeholderTextColor={colors.textFaint} />
        </View>
        <Pressable onPress={send} disabled={!canSend} style={[styles.send, !canSend && { opacity: 0.5 }]}>
          <Ionicons name="send" size={18} color={colors.white} style={{ marginLeft: 2 }} />
        </Pressable>
      </View>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: '#EEF2FB' },

  // rounded header with the admin
  headWrap: { backgroundColor: '#EEF2FB', paddingHorizontal: space.md, paddingTop: space.sm },
  head: {
    flexDirection: 'row', alignItems: 'center', backgroundColor: colors.navy, borderRadius: 26,
    paddingVertical: 10, paddingHorizontal: space.md, gap: 10, ...shadow,
  },
  back: { padding: 2 },
  avatar: { width: 38, height: 38, borderRadius: 19, backgroundColor: '#047857', alignItems: 'center', justifyContent: 'center' },
  avatarText: { color: colors.white, fontWeight: '800', fontSize: 16 },
  headName: { color: colors.white, fontSize: 17, fontWeight: '800' },
  headSubRow: { flexDirection: 'row', alignItems: 'center', gap: 5, marginTop: 1 },
  headDot: { width: 7, height: 7, borderRadius: 4, backgroundColor: '#34D399' },
  headSub: { color: '#A7F3D0', fontSize: 12, fontWeight: '600' },

  error: { color: colors.red, paddingHorizontal: space.lg, marginTop: space.sm },
  list: { flex: 1 },

  dayWrap: { alignItems: 'center', marginVertical: space.sm },
  day: {
    backgroundColor: colors.surface, borderWidth: 1, borderColor: '#D6DBE6', borderRadius: 999,
    paddingHorizontal: 12, paddingVertical: 3, fontSize: 12, fontWeight: '700', color: colors.text, overflow: 'hidden',
  },

  row: { flexDirection: 'row', marginBottom: 8 },
  rowMine: { justifyContent: 'flex-end' },
  rowTheirs: { justifyContent: 'flex-start' },
  bubble: { maxWidth: '80%', borderRadius: 14, paddingHorizontal: 12, paddingVertical: 7, ...shadow },
  mine: { backgroundColor: '#C8F5D9', borderTopRightRadius: 4 },
  theirs: { backgroundColor: colors.surface, borderWidth: 1, borderColor: '#D6DBE6', borderTopLeftRadius: 4 },
  sender: { fontSize: 12, fontWeight: '800', color: '#C2410C', marginBottom: 2, letterSpacing: 0.3 },
  bodyLine: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'flex-end' },
  body: { fontSize: 15, color: colors.text, flexShrink: 1, marginRight: 8 },
  meta: { flexDirection: 'row', alignItems: 'center', marginLeft: 'auto', marginTop: 2 },
  time: { fontSize: 11, color: colors.textMuted },
  timeMine: { color: '#065F46', fontWeight: '600' },

  // message pill + round send button
  inputBar: { flexDirection: 'row', alignItems: 'flex-end', paddingHorizontal: space.md, paddingVertical: space.sm, gap: space.sm },
  inputPill: {
    flex: 1, flexBasis: 0, minWidth: 0, flexDirection: 'row', alignItems: 'center', backgroundColor: colors.surface,
    borderRadius: 24, borderWidth: 1, borderColor: '#D6DBE6', paddingHorizontal: space.lg, ...shadow,
  },
  input: { flex: 1, flexBasis: 0, minWidth: 0, width: 0, minHeight: 44, maxHeight: 120, paddingVertical: 10, fontSize: 15, color: colors.text },
  send: { width: 46, height: 46, borderRadius: 23, backgroundColor: '#047857', alignItems: 'center', justifyContent: 'center', ...shadow },
});
