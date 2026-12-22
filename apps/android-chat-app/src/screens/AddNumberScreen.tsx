import { Ionicons } from '@expo/vector-icons';
import { useFocusEffect, useNavigation, useRoute, RouteProp } from '@react-navigation/native';
import type { BottomTabNavigationProp } from '@react-navigation/bottom-tabs';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Alert, KeyboardAvoidingView, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { apiRequest, errorMessage } from '../api/client';
import type { ChatBatch, ChatShift, EntryType } from '../api/types';
import { showDialog } from '../components/AppDialog';
import { Empty, Header } from '../components/ui';
import { SafeAreaView } from 'react-native-safe-area-context';
import type { TabParamList } from '../navigation/types';
import { useAuth } from '../store/auth';
import { colors, font, radius, shadow, space, themedStyles, dk } from '../theme';
import { entryLabel, fmtAmount, fmtDate, makeClientRef, parseTypedNumber } from '../utils/format';

// Add Number: pick an open shift, add numbers with amounts, send. The admin accepts the whole
// list into one slip (or rejects it with a reason) — see My Entries.
const TYPES: Array<{ key: EntryType; label: string; hint: string }> = [
  { key: 'DARA', label: 'Dara', hint: '1 - 100' },
  { key: 'HARUF_ANDAR', label: 'Andar', hint: '0 - 9' },
  { key: 'HARUF_BAHAR', label: 'Bahar', hint: '0 - 9' },
];

interface Row { entryType: EntryType; numberValue: string; amount: number }

export function AddNumberScreen() {
  const navigation = useNavigation<BottomTabNavigationProp<TabParamList>>();
  const route = useRoute<RouteProp<TabParamList, 'AddNumber'>>();
  const user = useAuth((s) => s.user);
  const [shifts, setShifts] = useState<ChatShift[]>([]);
  const [shiftId, setShiftId] = useState<number | null>(null);
  const [type, setType] = useState<EntryType>('DARA');
  const [num, setNum] = useState('');
  const [amt, setAmt] = useState('');
  const [rows, setRows] = useState<Row[]>([]);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // same reference for every retry of one submit (no double entry after a network drop)
  const clientRef = useRef(makeClientRef());
  const amtRef = useRef<TextInput>(null);
  const numRef = useRef<TextInput>(null);
  // Edit mode: a PENDING entry opened from My Entries → Edit. Its shift stays fixed; Send
  // replaces its numbers (PUT) instead of sending a new entry.
  const [editing, setEditing] = useState<ChatBatch | null>(null);
  const editBatch = route.params?.editBatch;

  useEffect(() => {
    if (!editBatch) return;
    setEditing(editBatch);
    setShiftId(editBatch.shiftId);
    setRows(editBatch.entries.map((e) => ({ entryType: e.entryType, numberValue: e.numberValue, amount: e.amount })));
    setNote(editBatch.note || '');
    setNum('');
    setAmt('');
    setError(null);
  }, [editBatch]);

  const stopEditing = useCallback(() => {
    setEditing(null);
    setRows([]);
    setNote('');
    setError(null);
    navigation.setParams({ editBatch: undefined });
  }, [navigation]);

  const load = useCallback(async () => {
    try {
      const res = await apiRequest<ChatShift[]>('/chat/shifts');
      const open = (res.data || []).filter((s) => s.isOpen);
      setShifts(open);
      setShiftId((cur) => {
        const wanted = editBatch?.shiftId ?? route.params?.shiftId ?? cur;
        return open.some((s) => s.id === wanted) ? wanted! : open[0]?.id ?? null;
      });
    } catch (err) {
      setError(errorMessage(err));
    }
  }, [route.params?.shiftId, editBatch?.shiftId]);

  useFocusEffect(useCallback(() => { void load(); }, [load]));

  const total = useMemo(() => rows.reduce((s, r) => s + r.amount, 0), [rows]);
  const shift = shifts.find((s) => s.id === shiftId) || null;

  const addRow = () => {
    setError(null);
    const n = num.trim();
    const a = Number(amt);
    // Dara tab: the website's NUMBER rule (1-100, Bahar 000-999, Andar 0000-9999).
    // Andar / Bahar tabs: one digit 0-9 (or its 4 / 3 digit form).
    let parsed: { entryType: EntryType; numberValue: string } | null = null;
    if (type === 'DARA') parsed = parseTypedNumber(n);
    else if (/^\d$/.test(n)) parsed = { entryType: type, numberValue: n };
    else {
      const p = parseTypedNumber(n);
      if (p && p.entryType === type) parsed = p;
    }
    if (!parsed) {
      setError(type === 'DARA' ? 'Please enter a valid Number! (Dara 1-100, Bahar 000-999, Andar 0000-9999)' : 'Andar / Bahar number: 0 to 9');
      numRef.current?.focus();
      return;
    }
    if (!Number.isFinite(a) || a <= 0) { setError('Please enter a valid Amount!'); amtRef.current?.focus(); return; }
    const { entryType, numberValue } = parsed;
    setRows((prev) => {
      // same number again: amounts are added together
      const i = prev.findIndex((r) => r.entryType === entryType && r.numberValue === numberValue);
      if (i >= 0) {
        const copy = [...prev];
        copy[i] = { ...copy[i], amount: copy[i].amount + a };
        return copy;
      }
      return [...prev, { entryType, numberValue, amount: a }];
    });
    setNum('');
    setAmt('');
    numRef.current?.focus();
  };

  const submit = () => {
    if (!shift) { setError('Please select an open shift'); return; }
    if (rows.length === 0) { setError('Please add at least one number'); return; }
    // the app's own Yes / No popup (same on the phone and the web build)
    showDialog({
      icon: editing ? 'create-outline' : 'paper-plane-outline',
      title: editing ? 'Update entry?' : 'Send entry?',
      message: editing ? 'Your pending entry will be updated.' : 'This entry will be sent to the admin.',
      details: [
        { label: 'Shift', value: `${shift.name} · ${fmtDate(shift.businessDate)}` },
        { label: 'Numbers', value: String(rows.length) },
        { label: 'Total', value: `₹${fmtAmount(total)}` },
      ],
      buttons: [
        { text: 'No', style: 'cancel' },
        { text: 'Yes', onPress: () => { void send(); } },
      ],
    });
  };

  const send = async () => {
    if (!shift) return;
    setBusy(true);
    setError(null);
    try {
      if (editing) {
        // Edit: the same entry gets the new numbers (refused once the admin has acted on it)
        await apiRequest<ChatBatch>(`/chat/entries/${editing.id}`, {
          method: 'PUT',
          body: { entries: rows, note: note.trim() || undefined },
        });
        stopEditing();
        Alert.alert('Updated', 'Your entry has been updated.');
        navigation.navigate('MyEntries');
        return;
      }
      await apiRequest<ChatBatch>('/chat/entries', {
        method: 'POST',
        body: { shiftId: shift.id, entries: rows, clientRef: clientRef.current, note: note.trim() || undefined },
      });
      clientRef.current = makeClientRef();
      setRows([]);
      setNote('');
      Alert.alert('Sent', 'Your entry has been sent to the admin.');
      navigation.navigate('MyEntries');
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  if (user?.isLocked) {
    return (
      <View style={styles.root}>
        <Header title="Add Number" />
        <Empty text="Your account is locked. Please contact the admin." />
      </View>
    );
  }

  return (
    <KeyboardAvoidingView style={styles.root} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      {/* Top card: title, shift · date, and the running total of the list */}
      <SafeAreaView edges={['top']} style={styles.heroWrap}>
        <View style={styles.hero}>
          <View style={{ flex: 1 }}>
            <Text style={styles.heroTitle} numberOfLines={1}>{editing ? 'Edit Entry' : 'Add Number'}</Text>
            <View style={styles.heroSubRow}>
              <Ionicons name="calendar-outline" size={12} color="#C7D2FE" />
              <Text style={styles.heroSub} numberOfLines={1}>{shift ? `${shift.name} · ${fmtDate(shift.businessDate)}` : 'No open shift'}</Text>
            </View>
          </View>
          <View style={styles.totalBox}>
            <Text style={styles.totalLabel}>TOTAL ({rows.length})</Text>
            <Text style={styles.totalValue}>₹{fmtAmount(total)}</Text>
          </View>
        </View>
      </SafeAreaView>
      <ScrollView contentContainerStyle={{ padding: space.lg, paddingTop: space.md, paddingBottom: 120 }} keyboardShouldPersistTaps="handled">
        {editing && (
          <View style={styles.editBar}>
            <Text style={styles.editText}>Editing your pending entry · {editing.shiftName}</Text>
            <Pressable onPress={stopEditing}><Text style={styles.editCancel}>Cancel Edit</Text></Pressable>
          </View>
        )}
        <Text style={[font.label, { marginBottom: space.sm }]}>Shift</Text>
        {shifts.length === 0 ? <Empty text="No shift is open right now." /> : (
          <View style={styles.chips}>
            {/* Edit: the entry stays in its own shift */}
            {shifts.filter((s) => !editing || s.id === editing.shiftId).map((s) => (
              <Pressable key={s.id} onPress={() => setShiftId(s.id)} style={[styles.chip, s.id === shiftId && styles.chipOn]}>
                {s.id === shiftId && <View style={styles.chipDot} />}
                <Text style={[styles.chipText, s.id === shiftId && styles.chipTextOn]}>{s.name}</Text>
              </Pressable>
            ))}
          </View>
        )}

        <View style={[styles.card, { marginTop: space.md, padding: space.md }]}>
          <View style={styles.types}>
            {TYPES.map((t) => (
              <Pressable key={t.key} onPress={() => { setType(t.key); setNum(''); }} style={[styles.type, type === t.key && styles.typeOn]}>
                <Text style={[styles.typeText, type === t.key && styles.typeTextOn]}>{t.label}</Text>
                <Text style={[styles.typeHint, type === t.key && styles.typeTextOn]}>{t.hint}</Text>
              </Pressable>
            ))}
          </View>
          <View style={styles.addRow}>
            <TextInput ref={numRef} value={num} onChangeText={(v) => setNum(v.replace(/\D/g, ''))} placeholder="Number"
              keyboardType="number-pad" maxLength={type === 'DARA' ? 4 : type === 'HARUF_ANDAR' ? 4 : 3} style={[styles.input, styles.flexInput, { flex: 1 }]}
              returnKeyType="next" onSubmitEditing={() => amtRef.current?.focus()} placeholderTextColor={colors.textFaint} />
            <TextInput ref={amtRef} value={amt} onChangeText={(v) => setAmt(v.replace(/[^\d.]/g, ''))} placeholder="Amount"
              keyboardType="decimal-pad" maxLength={9} style={[styles.input, styles.flexInput, { flex: 1.3 }]}
              returnKeyType="done" onSubmitEditing={addRow} placeholderTextColor={colors.textFaint} />
            <Pressable onPress={addRow} accessibilityLabel="Add number" style={({ pressed }) => [styles.plus, pressed && { opacity: 0.85 }]}>
              <Ionicons name="add" size={26} color={colors.white} />
            </Pressable>
          </View>
          {!!error && <Text style={styles.error}>{error}</Text>}
          {type === 'DARA' && (
            <View style={styles.help}>
              <Text style={styles.helpText}>1. Dara Number: 1 to 100</Text>
              <Text style={styles.helpText}>2. Bahar Akhar Number: 000 to 999</Text>
              <Text style={styles.helpText}>3. Andar Akhar Number: 0000 to 9999</Text>
            </View>
          )}
        </View>

        <View style={[styles.card, styles.listCard]}>
          <View style={styles.listHead}>
            <Text style={[styles.cell, styles.headText]}>Number</Text>
            <Text style={[styles.cell, styles.headText, { textAlign: 'right' }]}>Amount</Text>
            <View style={{ width: 40 }} />
          </View>
          {rows.length === 0 ? (
            <View style={styles.noRowsBox}>
              <Ionicons name="list-outline" size={26} color={colors.textMuted} />
              <Text style={styles.noRows}>No numbers added yet.</Text>
            </View>
          ) : rows.map((r, i) => (
            <View key={`${r.entryType}-${r.numberValue}`} style={styles.listRow}>
              <Text style={[styles.cell, styles.num]}>{entryLabel(r)}</Text>
              <Text style={[styles.cell, { textAlign: 'right', fontWeight: '500' }]}>{fmtAmount(r.amount)}</Text>
              <Pressable onPress={() => setRows((p) => p.filter((_, k) => k !== i))} style={styles.del}>
                <Text style={{ color: colors.red, fontWeight: '600' }}>✕</Text>
              </Pressable>
            </View>
          ))}
          <View style={styles.totalRow}>
            <Text style={[styles.cell, { color: colors.white, fontWeight: '600' }]}>Total ({rows.length})</Text>
            <Text style={[styles.cell, { color: colors.white, fontWeight: '600', textAlign: 'right' }]}>₹{fmtAmount(total)}</Text>
            <View style={{ width: 40 }} />
          </View>
        </View>

        <View style={styles.noteBox}>
          <Ionicons name="create-outline" size={17} color={colors.textMuted} />
          <TextInput value={note} onChangeText={setNote} placeholder="Note for admin (optional)" maxLength={255}
            style={[styles.noteInput, styles.flexInput, { flex: 1 }]} placeholderTextColor={colors.textFaint} />
        </View>
        <Pressable
          onPress={submit}
          disabled={busy || !shift || rows.length === 0}
          style={({ pressed }) => [styles.send, { opacity: !shift || rows.length === 0 ? 0.5 : pressed ? 0.85 : 1 }]}
        >
          {busy ? <ActivityIndicator color={colors.white} /> : (
            <>
              <Ionicons name={editing ? 'checkmark-circle-outline' : 'send-outline'} size={18} color={colors.white} />
              <Text style={styles.sendText}>{`${editing ? 'UPDATE' : 'SEND'} · ₹${fmtAmount(total)}`}</Text>
            </>
          )}
        </Pressable>
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

const styles = themedStyles(() => StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.canvas },

  // top card (same look as Home / My Entries)
  heroWrap: { backgroundColor: colors.canvas, paddingHorizontal: space.md, paddingTop: space.sm },
  hero: {
    flexDirection: 'row', alignItems: 'center', backgroundColor: colors.navy, borderRadius: 24,
    paddingVertical: space.lg, paddingLeft: space.xl, paddingRight: space.md, ...shadow,
  },
  heroTitle: { color: colors.white, fontSize: 22, fontWeight: '600', letterSpacing: 0.3 },
  heroSubRow: { flexDirection: 'row', alignItems: 'center', gap: 5, marginTop: 4 },
  heroSub: { color: '#E0E7FF', fontSize: 12, fontWeight: '500', textTransform: 'uppercase', flexShrink: 1 },
  totalBox: { backgroundColor: 'rgba(255,255,255,0.08)', borderRadius: radius.lg, paddingVertical: space.sm, paddingHorizontal: space.md, alignItems: 'flex-end' },
  totalLabel: { color: '#C7D2FE', fontSize: 10, fontWeight: '600', letterSpacing: 0.6 },
  totalValue: { color: colors.white, fontSize: 18, fontWeight: '600', marginTop: 2, fontVariant: ['tabular-nums'] },

  card: { backgroundColor: colors.surface, borderRadius: radius.lg, borderWidth: 1, borderColor: dk('#D6DBE6', '#2A3548'), ...shadow },
  listCard: { marginTop: space.lg, overflow: 'hidden' },
  editBar: { flexDirection: 'row', alignItems: 'center', backgroundColor: dk('#FEF3C7', '#3A2E10'), borderWidth: 1, borderColor: dk('#FCD34D', '#7C5E10'), borderRadius: radius.sm, padding: space.md, marginBottom: space.md },
  editText: { flex: 1, color: dk('#92400E', '#FCD34D'), fontWeight: '600', fontSize: 13 },
  editCancel: { color: colors.red, fontWeight: '600', marginLeft: space.sm },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm },
  chip: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: space.lg, paddingVertical: space.sm, borderRadius: radius.pill, backgroundColor: colors.surface, borderWidth: 1, borderColor: dk('#D6DBE6', '#2A3548') },
  chipDot: { width: 7, height: 7, borderRadius: 4, backgroundColor: '#34D399' },
  chipOn: { backgroundColor: colors.navy, borderColor: colors.navy },
  chipText: { fontWeight: '600', color: colors.text, fontSize: 13 },
  chipTextOn: { color: colors.white },
  types: { flexDirection: 'row', gap: space.sm, marginBottom: space.md },
  type: { flex: 1, alignItems: 'center', paddingVertical: space.sm, borderRadius: 10, borderWidth: 1, borderColor: dk('#D6DBE6', '#2A3548'), backgroundColor: dk('#EEF2FF', '#1A2333') },
  typeOn: { backgroundColor: colors.navy, borderColor: colors.navy },
  typeText: { fontWeight: '600', color: colors.text },
  typeHint: { fontSize: 11, color: colors.textMuted, marginTop: 2, fontFamily: Platform.OS === 'ios' ? 'Menlo' : 'monospace', letterSpacing: 0.5 },
  typeTextOn: { color: colors.white },
  addRow: { flexDirection: 'row', gap: space.sm, alignItems: 'center' },
  input: {
    height: 48, borderWidth: 1, borderColor: dk('#D6DBE6', '#2A3548'), borderRadius: 10, paddingHorizontal: space.md,
    backgroundColor: colors.surface, fontSize: 17, color: colors.text,
  },
  // inputs sharing a row: start from 0 width so they shrink to fit (a web <input> otherwise keeps
  // its ~20-character default width and pushes the row off the screen)
  flexInput: { flexBasis: 0, minWidth: 0, width: 0 },
  plus: { width: 48, height: 48, borderRadius: radius.md, backgroundColor: dk('#047857', '#059669'), alignItems: 'center', justifyContent: 'center', ...shadow },
  plusText: { color: colors.white, fontSize: 26, fontWeight: '600', marginTop: -2 },
  error: { color: colors.red, marginTop: space.sm },
  help: { marginTop: space.md, padding: space.md, borderRadius: 10, backgroundColor: dk('#EEF2FF', '#1A2333'), borderWidth: 1, borderColor: dk('#E0E7FF', '#2A3548'), gap: 3 },
  helpText: { fontSize: 12, color: dk('#374151', '#CBD5E1') },
  listHead: { flexDirection: 'row', backgroundColor: colors.navy, paddingHorizontal: space.lg, paddingVertical: space.md },
  headText: { color: colors.white, fontWeight: '600', fontSize: 12, textTransform: 'uppercase' },
  listRow: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: space.lg, paddingVertical: 10, borderBottomWidth: 1, borderBottomColor: colors.divider },
  cell: { flex: 1, fontSize: 15, color: colors.text },
  num: { fontWeight: '600', fontSize: 17, fontVariant: ['tabular-nums'] },
  del: { width: 40, alignItems: 'flex-end' },
  noRowsBox: { alignItems: 'center', gap: 6, paddingVertical: space.xl },
  noRows: { textAlign: 'center', color: colors.textMuted, fontSize: 13 },
  totalRow: { flexDirection: 'row', backgroundColor: colors.navy, paddingHorizontal: space.lg, paddingVertical: space.md },
  noteBox: {
    flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: space.lg, height: 46, borderRadius: radius.pill,
    borderWidth: 1, borderColor: dk('#D6DBE6', '#2A3548'), backgroundColor: colors.surface, paddingHorizontal: space.lg,
  },
  noteInput: { height: 44, fontSize: 14, color: colors.text },
  send: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, height: 50, borderRadius: radius.pill,
    backgroundColor: dk('#047857', '#059669'), marginTop: space.md, ...shadow,
  },
  sendText: { color: colors.white, fontSize: 16, fontWeight: '600', letterSpacing: 0.5 },
}));
