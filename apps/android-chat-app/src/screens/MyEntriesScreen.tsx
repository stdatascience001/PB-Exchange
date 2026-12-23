import { Ionicons } from '@expo/vector-icons';
import { useFocusEffect, useNavigation } from '@react-navigation/native';
import type { BottomTabNavigationProp } from '@react-navigation/bottom-tabs';
import React, { useCallback, useState } from 'react';
import { Alert, FlatList, Pressable, RefreshControl, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { apiRequest, errorMessage } from '../api/client';
import type { ChatBatch } from '../api/types';
import { JantriView } from '../components/JantriView';
import { Empty } from '../components/ui';
import { ENTRIES_POLL_MS } from '../config';
import type { TabParamList } from '../navigation/types';
import { startPoll, useChatEvent } from '../hooks/useChatEvents';
import { colors, radius, shadow, space, STATUS_COLORS, themedStyles, dk } from '../theme';
import { fmtAmount, fmtDate, fmtTime, todayYmd } from '../utils/format';

// My Entries: everything sent, with its status (Pending → Accepted / Rejected with reason)
export function MyEntriesScreen() {
  const navigation = useNavigation<BottomTabNavigationProp<TabParamList>>();
  const [rows, setRows] = useState<ChatBatch[]>([]);
  const [onlyToday, setOnlyToday] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [viewing, setViewing] = useState<ChatBatch | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await apiRequest<ChatBatch[]>(`/chat/entries${onlyToday ? `?date=${todayYmd()}` : ''}`);
      setRows(res.data || []);
      setError(null);
    } catch (err) {
      setError(errorMessage(err));
    }
  }, [onlyToday]);

  useFocusEffect(useCallback(() => {
    void load();
    // every 20 s, or once a minute while the live stream brings entry updates
    return startPoll(load, ENTRIES_POLL_MS);
  }, [load]));

  useChatEvent((ev) => { if (ev.type === 'entry') void load(); });

  const onRefresh = async () => { setRefreshing(true); await load(); setRefreshing(false); };

  const cancel = (b: ChatBatch) => {
    Alert.alert('Cancel entry?', `${b.shiftName} · ₹${fmtAmount(b.totalAmount)}`, [
      { text: 'No', style: 'cancel' },
      {
        text: 'Yes, cancel', style: 'destructive', onPress: async () => {
          try {
            await apiRequest(`/chat/entries/${b.id}/cancel`, { method: 'POST' });
            void load();
          } catch (err) {
            Alert.alert('Error', errorMessage(err));
          }
        },
      },
    ]);
  };

  const pendingTotal = rows.filter((r) => r.status === 'PENDING').reduce((s, r) => s + r.totalAmount, 0);
  const acceptedTotal = rows.filter((r) => r.status === 'ACCEPTED').reduce((s, r) => s + r.totalAmount, 0);

  const renderEntry = ({ item: b }: { item: ChatBatch }) => {
    const c = STATUS_COLORS[b.status] || STATUS_COLORS.CANCELLED;
    const hasFooterInfo = b.status === 'ACCEPTED' || !!b.editCount;
    return (
      <View style={styles.card}>
        <View style={styles.top}>
          <View style={{ flex: 1, paddingRight: space.sm }}>
            <Text style={styles.shift}>{b.shiftName}</Text>
            <View style={styles.metaRow}>
              <Ionicons name="time-outline" size={13} color={colors.coral} style={{ marginTop: 1 }} />
              <Text style={styles.meta}>{fmtDate(b.businessDate)} · sent {fmtTime(b.createdAt)}</Text>
            </View>
          </View>
          <View style={[styles.statusPill, { backgroundColor: c.bg }]}>
            <View style={[styles.statusDot, { backgroundColor: c.fg }]} />
            <Text style={[styles.statusText, { color: c.fg }]}>{b.status}</Text>
          </View>
        </View>

        {!!b.note && <Text style={styles.note}>Note: {b.note}</Text>}

        <View style={styles.divider} />

        <View style={styles.bottom}>
          <Text style={styles.totalLabel}>
            Total <Text style={styles.totalInline}>₹{fmtAmount(b.totalAmount)}</Text>
          </Text>
          <View style={styles.actions}>
            {/* View: this entry's numbers in a Jantri grid */}
            <Pressable onPress={() => setViewing(b)} style={styles.viewBtn}>
              <Ionicons name="grid-outline" size={13} color={colors.white} />
              <Text style={styles.viewText}>View</Text>
            </Pressable>
            {b.status === 'PENDING' && (<>
              {/* Edit: opens the entry in Add Number to change its numbers (pending only) */}
              <Pressable onPress={() => navigation.navigate('AddNumber', { editBatch: b })} style={styles.editBtn}>
                <Text style={styles.editText}>Edit</Text>
              </Pressable>
              <Pressable onPress={() => cancel(b)} style={styles.cancelBtn}>
                <Text style={styles.cancel}>Cancel</Text>
              </Pressable>
            </>)}
          </View>
        </View>

        {hasFooterInfo && (
          <View style={styles.infoRow}>
            {b.status === 'ACCEPTED' ? <Text style={styles.ok}>Accepted {fmtTime(b.actionAt)}</Text> : <View />}
            {!!b.editCount && <Text style={styles.edited}>Edited {fmtTime(b.editedAt ?? null)}</Text>}
          </View>
        )}
        {b.status === 'REJECTED' && !!b.rejectReason && (
          <View style={styles.reasonBox}>
            <Text style={styles.reason}>Reason: {b.rejectReason}</Text>
          </View>
        )}
      </View>
    );
  };

  return (
    <View style={styles.root}>
      <SafeAreaView edges={['top']} style={styles.heroWrap}>
        <View style={styles.hero}>
          <View style={{ flex: 1 }}>
            <Text style={styles.heroTitle}>My Entries</Text>
            <Text style={styles.heroSub} numberOfLines={1}>
              Pending ₹{fmtAmount(pendingTotal)} · Accepted ₹{fmtAmount(acceptedTotal)}
            </Text>
          </View>
          <View style={styles.totalBox}>
            <Text style={styles.totalBoxLabel}>TOTAL</Text>
            <Text style={styles.totalBoxValue}>₹{fmtAmount(pendingTotal + acceptedTotal)}</Text>
          </View>
        </View>
      </SafeAreaView>

      <View style={styles.tabs}>
        {[true, false].map((v) => (
          <Pressable key={String(v)} onPress={() => setOnlyToday(v)} style={[styles.tab, onlyToday === v && styles.tabOn]}>
            <Text style={[styles.tabText, onlyToday === v && styles.tabTextOn]}>{v ? 'Today' : 'All'}</Text>
          </Pressable>
        ))}
      </View>
      {!!error && <Text style={styles.error}>{error}</Text>}
      <FlatList
        data={rows}
        keyExtractor={(b) => String(b.id)}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} />}
        contentContainerStyle={{ padding: space.lg, paddingTop: space.sm }}
        ListEmptyComponent={<Empty text="No entries yet." />}
        renderItem={renderEntry}
      />
      <JantriView batch={viewing} onClose={() => setViewing(null)} />
    </View>
  );
}

const styles = themedStyles(() => StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.canvas },

  // top card: title, pending/accepted, total
  heroWrap: { backgroundColor: colors.canvas, paddingHorizontal: space.md, paddingTop: space.sm },
  hero: {
    flexDirection: 'row', alignItems: 'center', backgroundColor: colors.navy, borderRadius: 28,
    paddingVertical: space.lg, paddingLeft: space.xl, paddingRight: space.md, ...shadow,
  },
  heroTitle: { color: colors.white, fontSize: 22, fontWeight: '600', letterSpacing: 0.3 },
  heroSub: { color: '#E0E7FF', fontSize: 12, fontWeight: '500', marginTop: 4 },
  totalBox: { backgroundColor: 'rgba(255,255,255,0.08)', borderRadius: radius.lg, paddingVertical: space.sm, paddingHorizontal: space.md, alignItems: 'flex-end' },
  totalBoxLabel: { color: '#C7D2FE', fontSize: 10, fontWeight: '600', letterSpacing: 0.6 },
  totalBoxValue: { color: colors.white, fontSize: 18, fontWeight: '600', marginTop: 2, fontVariant: ['tabular-nums'] },

  // Today / All
  tabs: { flexDirection: 'row', gap: space.sm, paddingHorizontal: space.lg, paddingTop: space.lg, paddingBottom: space.sm },
  tab: { paddingHorizontal: space.xl, paddingVertical: 8, borderRadius: radius.pill, backgroundColor: colors.surface, borderWidth: 1, borderColor: dk('#D6DBE6', '#2A3548') },
  tabOn: { backgroundColor: colors.navy, borderColor: colors.navy },
  tabText: { fontWeight: '600', color: colors.text },
  tabTextOn: { color: colors.white },
  error: { color: colors.red, paddingHorizontal: space.lg, marginTop: space.sm },

  // entry card
  card: {
    backgroundColor: colors.surface, borderRadius: radius.lg, borderWidth: 1, borderColor: dk('#D6DBE6', '#2A3548'),
    padding: space.lg, marginBottom: space.md, ...shadow,
  },
  top: { flexDirection: 'row', alignItems: 'flex-start' },
  shift: { fontWeight: '600', fontSize: 16, color: colors.text, textTransform: 'uppercase' },
  metaRow: { flexDirection: 'row', alignItems: 'flex-start', gap: 5, marginTop: 4 },
  meta: { flex: 1, color: colors.text, fontSize: 12, fontWeight: '500' },
  statusPill: { flexDirection: 'row', alignItems: 'center', gap: 5, borderRadius: radius.pill, paddingHorizontal: 10, paddingVertical: 3 },
  statusDot: { width: 7, height: 7, borderRadius: 4 },
  statusText: { fontWeight: '600', fontSize: 11, letterSpacing: 0.3 },

  nums: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm, marginTop: space.md },
  num: {
    minWidth: 46, backgroundColor: dk('#EEF2FA', '#1A2333'), borderWidth: 1, borderColor: dk('#D6DBE6', '#2A3548'), borderRadius: 10,
    paddingHorizontal: 10, paddingVertical: 6, alignItems: 'center',
  },
  numText: { fontWeight: '600', fontSize: 15, color: colors.accent },
  numAmt: { fontSize: 11, color: colors.textMuted, marginTop: 2, fontVariant: ['tabular-nums'] },
  note: { color: colors.textMuted, marginTop: space.sm, fontStyle: 'italic', fontSize: 12 },

  divider: { height: 1, backgroundColor: colors.divider, marginVertical: space.md },
  bottom: { flexDirection: 'row', alignItems: 'center' },
  totalLabel: { flex: 1, color: colors.text, fontSize: 14, fontWeight: '500' },
  totalInline: { fontSize: 17, fontWeight: '600', fontVariant: ['tabular-nums'] },
  totalValue: { color: colors.text, fontSize: 18, fontWeight: '600', fontVariant: ['tabular-nums'] },
  actions: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  viewBtn: { flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: space.md, paddingVertical: 6, borderRadius: radius.pill, backgroundColor: colors.navy },
  viewText: { color: colors.white, fontWeight: '600' },
  editBtn: { paddingHorizontal: space.lg, paddingVertical: 6, borderRadius: radius.pill, borderWidth: 1, borderColor: colors.accent },
  editText: { color: colors.accent, fontWeight: '600' },
  cancelBtn: { paddingHorizontal: space.md, paddingVertical: 6 },
  cancel: { color: colors.red, fontWeight: '600' },

  infoRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginTop: 6 },
  ok: { color: dk('#065F46', '#6EE7B7'), fontSize: 12, fontWeight: '600' },
  edited: { color: colors.text, fontSize: 12, fontWeight: '500' },
  reasonBox: { backgroundColor: colors.redSoft, borderRadius: radius.sm, padding: space.sm, marginTop: space.sm },
  reason: { color: dk('#991B1B', '#FCA5A5'), fontSize: 12, fontWeight: '500' },
}));
