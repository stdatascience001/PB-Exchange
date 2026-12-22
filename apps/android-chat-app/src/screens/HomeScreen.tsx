import { Ionicons } from '@expo/vector-icons';
import { useFocusEffect, useNavigation } from '@react-navigation/native';
import type { BottomTabNavigationProp } from '@react-navigation/bottom-tabs';
import React, { useCallback, useEffect, useState } from 'react';
import { FlatList, Pressable, RefreshControl, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { apiRequest, errorMessage } from '../api/client';
import type { ChatProfile, ChatShift } from '../api/types';
import { Card, Empty } from '../components/ui';
import { SHIFTS_POLL_MS } from '../config';
import type { TabParamList } from '../navigation/types';
import { useAuth } from '../store/auth';
import { colors, font, radius, shadow, space, themedStyles, dk } from '../theme';
import { fmtAmount, fmtCountdown, fmtDate } from '../utils/format';

const ACCEPTED_BAR = '#34D399';
const PENDING_BAR = '#EA580C';

// Home (dashboard): the party with today's total, then the shifts — each with its date, the
// time left to send numbers, and what this party has sent in it (pending / accepted).
export function HomeScreen() {
  const navigation = useNavigation<BottomTabNavigationProp<TabParamList>>();
  const user = useAuth((s) => s.user);
  const setUser = useAuth((s) => s.setUser);
  const [shifts, setShifts] = useState<ChatShift[]>([]);
  const [loadedAt, setLoadedAt] = useState(Date.now());
  const [now, setNow] = useState(Date.now());
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const [res, me] = await Promise.all([
        apiRequest<ChatShift[]>('/chat/shifts'),
        apiRequest<ChatProfile>('/chat-auth/me'),
      ]);
      setShifts(res.data || []);
      setLoadedAt(Date.now());
      setError(null);
      if (me.data && user && (me.data.isLocked !== user.isLocked || me.data.partyName !== user.partyName)) await setUser(me.data);
    } catch (err) {
      setError(errorMessage(err));
    }
  }, [user, setUser]);

  useFocusEffect(useCallback(() => {
    void load();
    const t = setInterval(load, SHIFTS_POLL_MS);
    return () => clearInterval(t);
  }, [load]));

  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);

  const onRefresh = async () => { setRefreshing(true); await load(); setRefreshing(false); };
  const open = shifts.filter((s) => s.isOpen);
  const closed = shifts.filter((s) => !s.isOpen);
  // Today's total: everything this party has sent across the shifts (pending + accepted)
  const todayTotal = shifts.reduce((sum, s) => sum + (s.myPending || 0) + (s.myAccepted || 0), 0);
  const todayAccepted = shifts.reduce((sum, s) => sum + (s.myAccepted || 0), 0);
  const todayPending = shifts.reduce((sum, s) => sum + (s.myPending || 0), 0);

  const renderShift = (s: ChatShift) => {
    const left = s.isOpen ? Math.max(0, s.timeRemainingSeconds - Math.floor((now - loadedAt) / 1000)) : 0;
    const mine = (s.myPending || 0) + (s.myAccepted || 0);
    const hasPills = (s.myCount || 0) > 0 && (!!s.myPending || !!s.myAccepted);
    const canEnter = s.isOpen && !user?.isLocked;
    const goEnter = () => navigation.navigate('AddNumber', { shiftId: s.id });
    const enterBtn = (
      <Pressable onPress={goEnter} hitSlop={6} style={({ pressed }) => [styles.enterBtn, pressed && { opacity: 0.85 }]}>
        <Text style={styles.enterText}>Enter</Text>
        <Ionicons name="arrow-forward" size={13} color={colors.white} />
      </Pressable>
    );
    return (
      <Pressable
        key={s.id}
        disabled={!s.isOpen || !!user?.isLocked}
        onPress={goEnter}
        style={({ pressed }) => [styles.shift, !s.isOpen && styles.shiftClosed, pressed && { opacity: 0.85 }]}
      >
        <View style={styles.shiftTop}>
          <View style={{ flex: 1 }}>
            <Text style={[styles.shiftName, !s.isOpen && styles.shiftNameClosed]} numberOfLines={1}>{s.name}</Text>
            <View style={styles.dateRow}>
              <Ionicons name="calendar-outline" size={13} color={colors.coral} />
              <Text style={styles.shiftDate}>{fmtDate(s.businessDate)}</Text>
            </View>
          </View>
          {s.isOpen ? (
            <View style={{ alignItems: 'flex-end' }}>
              <View style={styles.openPill}>
                <View style={styles.openDot} />
                <Text style={styles.openText}>OPEN</Text>
              </View>
              <View style={styles.timeBox}>
                <Ionicons name="time-outline" size={15} color={colors.accent} />
                <Text style={styles.countdown}>{fmtCountdown(left)}</Text>
              </View>
            </View>
          ) : (
            <View style={styles.closedPill}>
              <Text style={styles.closedText} numberOfLines={1}>{s.reason || 'Closed'}</Text>
            </View>
          )}
        </View>

        <View style={styles.divider} />

        {/* What this party has sent in the shift (pending + accepted) */}
        {canEnter && !hasPills ? (
          // nothing sent yet: "My Amount ₹0" on the left, Enter on the right
          <View style={styles.amountRow}>
            <View style={styles.amountInline}>
              <Text style={styles.amountLabel}>My Amount</Text>
              <Text style={styles.amountValue}>₹{fmtAmount(mine)}</Text>
            </View>
            {enterBtn}
          </View>
        ) : (
          <>
            <View style={styles.amountRow}>
              <Text style={styles.amountLabel}>My Amount</Text>
              <Text style={styles.amountValue}>₹{fmtAmount(mine)}</Text>
            </View>
            {(hasPills || canEnter) && (
              <View style={styles.bottomRow}>
                <View style={styles.pills}>
                  {!!s.myPending && (
                    <View style={[styles.pill, styles.pillPending]}>
                      <Text style={styles.pillPendingText}>Pending ₹{fmtAmount(s.myPending)}</Text>
                    </View>
                  )}
                  {!!s.myAccepted && (
                    <View style={[styles.pill, styles.pillAccepted]}>
                      <Text style={styles.pillAcceptedText}>Accepted ₹{fmtAmount(s.myAccepted)}</Text>
                    </View>
                  )}
                </View>
                {canEnter && enterBtn}
              </View>
            )}
          </>
        )}
      </Pressable>
    );
  };

  return (
    <View style={styles.root}>
      <SafeAreaView edges={['top']} style={styles.heroWrap}>
        <View style={styles.hero}>
          <View style={styles.heroTop}>
            <View style={{ flex: 1 }}>
              <View style={styles.heroNameRow}>
                <Text style={styles.heroName} numberOfLines={1}>{user?.partyName || 'PB Chat'}</Text>
                <View style={[styles.statusPill, user?.isLocked && styles.statusPillLocked]}>
                  <View style={[styles.statusDot, user?.isLocked && styles.statusDotLocked]} />
                  <Text style={[styles.statusText, user?.isLocked && styles.statusTextLocked]}>{user?.isLocked ? 'LOCKED' : 'ACTIVE'}</Text>
                </View>
              </View>
            </View>
            <View style={styles.totalBox}>
              <Text style={styles.totalLabel}>TODAY'S TOTAL</Text>
              <Text style={styles.totalValue}>₹{fmtAmount(todayTotal)}</Text>
            </View>
          </View>

          {/* Accepted vs Pending of today's total */}
          <View style={styles.splitBox}>
            <View style={styles.splitRow}>
              <View style={styles.splitItem}>
                <View style={[styles.splitDot, { backgroundColor: ACCEPTED_BAR }]} />
                <Text style={styles.splitText}>Accepted ₹{fmtAmount(todayAccepted)}</Text>
              </View>
              <View style={styles.splitItem}>
                <View style={[styles.splitDot, { backgroundColor: PENDING_BAR }]} />
                <Text style={styles.splitText}>Pending ₹{fmtAmount(todayPending)}</Text>
              </View>
            </View>
            <View style={styles.bar}>
              {todayTotal > 0 ? (
                <>
                  <View style={{ flex: todayAccepted, backgroundColor: ACCEPTED_BAR }} />
                  <View style={{ flex: todayPending, backgroundColor: PENDING_BAR }} />
                </>
              ) : null}
            </View>
          </View>
        </View>
      </SafeAreaView>

      <FlatList
        data={[0]}
        keyExtractor={() => 'home'}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} />}
        contentContainerStyle={{ padding: space.lg, paddingTop: space.sm }}
        renderItem={() => (
          <View>
            {user?.isLocked && (
              <Card style={styles.locked}>
                <Text style={styles.lockedText}>Your account is locked. You can chat with the admin, but numbers cannot be sent.</Text>
              </Card>
            )}
            {!!error && <Text style={styles.error}>{error}</Text>}

            <View style={styles.sectionRow}>
              <Text style={[font.label, styles.sectionText]}>Open Shifts</Text>
              <View style={styles.countBadge}><Text style={styles.countText}>{open.length}</Text></View>
            </View>
            {open.length ? open.map(renderShift) : <Empty text="No shift is open right now." />}

            {closed.length > 0 && (
              <View style={styles.sectionRow}>
                <Text style={[font.label, styles.sectionText]}>Other Shifts</Text>
              </View>
            )}
            {closed.map(renderShift)}
          </View>
        )}
      />
    </View>
  );
}

const styles = themedStyles(() => StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.canvas },

  // top card: party, user name, today's total
  heroWrap: { backgroundColor: colors.canvas, paddingHorizontal: space.md, paddingTop: space.sm },
  hero: {
    backgroundColor: colors.navy, borderRadius: 24,
    paddingVertical: space.lg, paddingLeft: space.xl, paddingRight: space.md, ...shadow,
  },
  heroTop: { flexDirection: 'row', alignItems: 'center' },
  heroNameRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  heroName: { color: colors.white, fontSize: 24, fontWeight: '600', letterSpacing: 0.3, flexShrink: 1 },
  statusPill: { flexDirection: 'row', alignItems: 'center', gap: 4, backgroundColor: 'rgba(52,211,153,0.15)', borderRadius: radius.pill, paddingHorizontal: 8, paddingVertical: 2 },
  statusPillLocked: { backgroundColor: 'rgba(248,113,113,0.18)' },
  statusDot: { width: 6, height: 6, borderRadius: 3, backgroundColor: '#34D399' },
  statusDotLocked: { backgroundColor: '#F87171' },
  statusText: { color: '#A7F3D0', fontSize: 10, fontWeight: '600', letterSpacing: 0.5 },
  statusTextLocked: { color: '#FECACA' },
  splitBox: { marginTop: space.md, marginRight: space.sm, backgroundColor: 'rgba(0,0,0,0.18)', borderRadius: radius.md, padding: space.sm + 2 },
  splitRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  splitItem: { flexDirection: 'row', alignItems: 'center', gap: 5 },
  splitDot: { width: 7, height: 7, borderRadius: 4 },
  splitText: { color: colors.white, fontSize: 11, fontWeight: '600', fontVariant: ['tabular-nums'] },
  bar: { flexDirection: 'row', height: 6, borderRadius: 3, overflow: 'hidden', backgroundColor: 'rgba(255,255,255,0.15)', marginTop: 8 },
  heroUserRow: { flexDirection: 'row', alignItems: 'center', gap: 5, marginTop: 4 },
  heroUser: { color: '#E0E7FF', fontSize: 12, fontWeight: '500' },
  totalBox: { backgroundColor: 'rgba(255,255,255,0.08)', borderRadius: radius.lg, paddingVertical: space.sm, paddingHorizontal: space.md, alignItems: 'flex-end' },
  totalLabel: { color: '#C7D2FE', fontSize: 10, fontWeight: '600', letterSpacing: 0.6 },
  totalValue: { color: colors.white, fontSize: 18, fontWeight: '600', marginTop: 2, fontVariant: ['tabular-nums'] },

  sectionRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginTop: space.lg, marginBottom: space.sm },
  sectionText: { color: colors.textMuted },
  countBadge: { minWidth: 22, height: 22, borderRadius: 11, backgroundColor: colors.greenSoft, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 6 },
  countText: { color: dk('#065F46', '#6EE7B7'), fontWeight: '600', fontSize: 12 },

  // shift card
  shift: {
    backgroundColor: colors.surface, borderRadius: radius.lg, borderWidth: 1, borderColor: dk('#D6DBE6', '#2A3548'),
    padding: space.lg, marginBottom: space.md, ...shadow,
  },
  shiftClosed: { backgroundColor: dk('#EEF2FA', '#1A2333') },
  shiftTop: { flexDirection: 'row', alignItems: 'flex-start' },
  shiftName: { fontSize: 17, fontWeight: '600', color: colors.text, textTransform: 'uppercase' },
  shiftNameClosed: { color: dk('#374151', '#CBD5E1') },
  dateRow: { flexDirection: 'row', alignItems: 'center', gap: 5, marginTop: 4 },
  shiftDate: { color: colors.coral, fontWeight: '600', fontSize: 13 },
  openPill: { flexDirection: 'row', alignItems: 'center', gap: 5, backgroundColor: colors.greenSoft, borderRadius: radius.pill, paddingHorizontal: 10, paddingVertical: 3 },
  openDot: { width: 7, height: 7, borderRadius: 4, backgroundColor: dk('#065F46', '#6EE7B7') },
  openText: { color: dk('#065F46', '#6EE7B7'), fontWeight: '600', fontSize: 12 },
  timeBox: { flexDirection: 'row', alignItems: 'center', gap: 4, marginTop: 6, backgroundColor: dk('#EEF2FF', '#1E2A44'), borderRadius: radius.md, paddingHorizontal: 8, paddingVertical: 4 },
  enterBtn: { flexDirection: 'row', alignItems: 'center', gap: 4, backgroundColor: colors.navy, borderRadius: radius.pill, paddingHorizontal: 12, paddingVertical: 5 },
  enterText: { color: colors.white, fontSize: 12, fontWeight: '600' },
  amountInline: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  bottomRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: space.sm, marginTop: space.sm },
  countdown: { fontVariant: ['tabular-nums'], fontSize: 17, fontWeight: '600', color: colors.accent, letterSpacing: 0.5 },
  closedPill: { backgroundColor: dk('#E5E7EB', '#2A3342'), borderRadius: radius.pill, paddingHorizontal: 10, paddingVertical: 3, maxWidth: 160 },
  closedText: { color: dk('#374151', '#CBD5E1'), fontSize: 12, fontWeight: '500' },

  divider: { height: 1, backgroundColor: colors.divider, marginVertical: space.md },
  amountRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  amountLabel: { color: colors.text, fontSize: 14, fontWeight: '500' },
  amountValue: { color: colors.text, fontSize: 17, fontWeight: '600', fontVariant: ['tabular-nums'] },
  pills: { flex: 1, flexDirection: 'row', flexWrap: 'wrap', gap: space.sm },
  pill: { borderRadius: radius.pill, paddingHorizontal: 10, paddingVertical: 4 },
  pillPending: { backgroundColor: colors.amberSoft },
  pillPendingText: { color: dk('#92400E', '#FCD34D'), fontWeight: '600', fontSize: 12 },
  pillAccepted: { backgroundColor: colors.greenSoft },
  pillAcceptedText: { color: dk('#065F46', '#6EE7B7'), fontWeight: '600', fontSize: 12 },

  locked: { backgroundColor: colors.redSoft, marginTop: space.sm },
  lockedText: { color: dk('#991B1B', '#FCA5A5'), fontWeight: '500' },
  error: { color: colors.red, marginTop: space.sm },
}));
