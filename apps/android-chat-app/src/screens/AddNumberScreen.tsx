import { useFocusEffect, useNavigation, useRoute, RouteProp } from '@react-navigation/native';
import type { BottomTabNavigationProp } from '@react-navigation/bottom-tabs';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Alert, KeyboardAvoidingView, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { apiRequest, errorMessage } from '../api/client';
import type { ChatBatch, ChatShift, EntryType } from '../api/types';
import { Button, Card, Empty, Header } from '../components/ui';
import type { TabParamList } from '../navigation/types';
import { useAuth } from '../store/auth';
import { colors, font, radius, space } from '../theme';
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
    Alert.alert(editing ? 'Update entry?' : 'Send entry?', `${shift.name} · ${fmtDate(shift.businessDate)}\n${rows.length} number(s) · Total ₹${fmtAmount(total)}`, [
      { text: 'Cancel', style: 'cancel' },
      { text: editing ? 'Update' : 'Send', onPress: send },
    ]);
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
      <Header title={editing ? 'Edit Entry' : 'Add Number'} subtitle={shift ? `${shift.name} · ${fmtDate(shift.businessDate)}` : 'No open shift'} />
      <ScrollView contentContainerStyle={{ padding: space.lg, paddingBottom: 120 }} keyboardShouldPersistTaps="handled">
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
                <Text style={[styles.chipText, s.id === shiftId && styles.chipTextOn]}>{s.name}</Text>
              </Pressable>
            ))}
          </View>
        )}

        <Card style={{ marginTop: space.lg }}>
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
            <Pressable onPress={addRow} style={styles.plus}><Text style={styles.plusText}>+</Text></Pressable>
          </View>
          {!!error && <Text style={styles.error}>{error}</Text>}
          {type === 'DARA' && (
            <View style={styles.help}>
              <Text style={styles.helpText}>1. Dara Number: 1 to 100</Text>
              <Text style={styles.helpText}>2. Bahar Akhar Number: 000 to 999</Text>
              <Text style={styles.helpText}>3. Andar Akhar Number: 0000 to 9999</Text>
            </View>
          )}
        </Card>

        <Card style={{ marginTop: space.lg, padding: 0 }}>
          <View style={styles.listHead}>
            <Text style={[styles.cell, styles.headText]}>Number</Text>
            <Text style={[styles.cell, styles.headText, { textAlign: 'right' }]}>Amount</Text>
            <View style={{ width: 40 }} />
          </View>
          {rows.length === 0 ? <Text style={styles.noRows}>No numbers added yet.</Text> : rows.map((r, i) => (
            <View key={`${r.entryType}-${r.numberValue}`} style={styles.listRow}>
              <Text style={[styles.cell, styles.num]}>{entryLabel(r)}</Text>
              <Text style={[styles.cell, { textAlign: 'right', fontWeight: '600' }]}>{fmtAmount(r.amount)}</Text>
              <Pressable onPress={() => setRows((p) => p.filter((_, k) => k !== i))} style={styles.del}>
                <Text style={{ color: colors.red, fontWeight: '800' }}>✕</Text>
              </Pressable>
            </View>
          ))}
          <View style={styles.totalRow}>
            <Text style={[styles.cell, { color: colors.white, fontWeight: '700' }]}>Total ({rows.length})</Text>
            <Text style={[styles.cell, { color: colors.white, fontWeight: '800', textAlign: 'right' }]}>₹{fmtAmount(total)}</Text>
            <View style={{ width: 40 }} />
          </View>
        </Card>

        <TextInput value={note} onChangeText={setNote} placeholder="Note for admin (optional)" maxLength={255}
          style={[styles.input, { marginTop: space.lg }]} placeholderTextColor={colors.textFaint} />
        <Button title={`${editing ? 'Update' : 'Send'} · ₹${fmtAmount(total)}`} onPress={submit} busy={busy} disabled={!shift || rows.length === 0}
          color={colors.green} style={{ marginTop: space.lg }} />
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.canvas },
  editBar: { flexDirection: 'row', alignItems: 'center', backgroundColor: '#FEF3C7', borderWidth: 1, borderColor: '#FCD34D', borderRadius: radius.sm, padding: space.md, marginBottom: space.md },
  editText: { flex: 1, color: '#92400E', fontWeight: '700', fontSize: 13 },
  editCancel: { color: colors.red, fontWeight: '800', marginLeft: space.sm },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm },
  chip: { paddingHorizontal: space.md, paddingVertical: space.sm, borderRadius: radius.pill, backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.border },
  chipOn: { backgroundColor: colors.navy, borderColor: colors.navy },
  chipText: { fontWeight: '700', color: colors.text, fontSize: 13 },
  chipTextOn: { color: colors.white },
  types: { flexDirection: 'row', gap: space.sm, marginBottom: space.md },
  type: { flex: 1, alignItems: 'center', paddingVertical: space.sm, borderRadius: radius.sm, borderWidth: 1, borderColor: colors.border },
  typeOn: { backgroundColor: colors.navy, borderColor: colors.navy },
  typeText: { fontWeight: '700', color: colors.text },
  typeHint: { fontSize: 10, color: colors.textMuted },
  typeTextOn: { color: colors.white },
  addRow: { flexDirection: 'row', gap: space.sm, alignItems: 'center' },
  input: {
    height: 48, borderWidth: 1, borderColor: colors.border, borderRadius: radius.sm, paddingHorizontal: space.md,
    backgroundColor: colors.surface, fontSize: 18, color: colors.text,
  },
  // inputs sharing a row: start from 0 width so they shrink to fit (a web <input> otherwise keeps
  // its ~20-character default width and pushes the row off the screen)
  flexInput: { flexBasis: 0, minWidth: 0, width: 0 },
  plus: { width: 48, height: 48, borderRadius: radius.sm, backgroundColor: colors.green, alignItems: 'center', justifyContent: 'center' },
  plusText: { color: colors.white, fontSize: 26, fontWeight: '700', marginTop: -2 },
  error: { color: colors.red, marginTop: space.sm },
  help: { marginTop: space.md, paddingTop: space.sm, borderTopWidth: 1, borderTopColor: colors.divider, gap: 2 },
  helpText: { fontSize: 12, color: colors.textMuted },
  listHead: { flexDirection: 'row', backgroundColor: colors.navy, paddingHorizontal: space.lg, paddingVertical: space.sm, borderTopLeftRadius: radius.md, borderTopRightRadius: radius.md },
  headText: { color: colors.white, fontWeight: '700', fontSize: 12, textTransform: 'uppercase' },
  listRow: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: space.lg, paddingVertical: 10, borderBottomWidth: 1, borderBottomColor: colors.divider },
  cell: { flex: 1, fontSize: 15, color: colors.text },
  num: { fontWeight: '800', fontSize: 17, fontVariant: ['tabular-nums'] },
  del: { width: 40, alignItems: 'flex-end' },
  noRows: { textAlign: 'center', color: colors.textFaint, padding: space.lg },
  totalRow: { flexDirection: 'row', backgroundColor: colors.navy, paddingHorizontal: space.lg, paddingVertical: space.md, borderBottomLeftRadius: radius.md, borderBottomRightRadius: radius.md },
});
