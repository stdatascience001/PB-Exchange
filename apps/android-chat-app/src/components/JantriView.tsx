import { Ionicons } from '@expo/vector-icons';
import React, { useMemo } from 'react';
import { Modal, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import type { ChatBatch } from '../api/types';
import { colors, space, themedStyles, dk } from '../theme';
import { fmtAmount, fmtDate } from '../utils/format';

// Jantri view of one entry (opened from My Entries → View): numbers 1-100 in rows of 5
// (number | amount), then Andar (A1-A0) and Bahar (B1-B0) haruf, and the totals.
export function JantriView({ batch, onClose }: { batch: ChatBatch | null; onClose: () => void }) {
  const { nums, andar, bahar } = useMemo(() => {
    const nums = new Map<number, number>();
    const andar = new Map<string, number>();
    const bahar = new Map<string, number>();
    for (const e of batch?.entries || []) {
      const v = (e.numberValue || '').trim();
      if (e.entryType === 'HARUF_ANDAR' || e.entryType === 'HARUF_BAHAR') {
        const d = v.slice(-1);
        const m = e.entryType === 'HARUF_ANDAR' ? andar : bahar;
        m.set(d, (m.get(d) || 0) + e.amount);
      } else {
        const n = v === '00' || v === '100' ? 100 : parseInt(v, 10);
        if (n >= 1 && n <= 100) nums.set(n, (nums.get(n) || 0) + e.amount);
      }
    }
    return { nums, andar, bahar };
  }, [batch]);

  if (!batch) return null;

  const sum = (m: Map<unknown, number>) => [...m.values()].reduce((s, x) => s + x, 0);
  const numsTotal = sum(nums);
  const andarTotal = sum(andar);
  const baharTotal = sum(bahar);

  const cell = (key: string, label: string, amt: number | undefined) => (
    <View key={key} style={styles.cell}>
      <Text style={styles.cellNum}>{label}</Text>
      <Text style={[styles.cellAmt, !amt && styles.cellEmpty]}>{amt ? fmtAmount(amt) : '-'}</Text>
    </View>
  );

  const rows: React.ReactNode[] = [];
  for (let r = 0; r < 20; r++) {
    rows.push(
      <View key={`n${r}`} style={styles.row}>
        {Array.from({ length: 5 }, (_, c) => {
          const n = r * 5 + c + 1;
          return cell(`n${n}`, n === 100 ? '00' : String(n), nums.get(n));
        })}
      </View>,
    );
  }
  const harufRows = (prefix: 'A' | 'B', m: Map<string, number>) =>
    [0, 1].map((half) => (
      <View key={`${prefix}${half}`} style={styles.row}>
        {Array.from({ length: 5 }, (_, c) => {
          const d = String((half * 5 + c + 1) % 10);
          return cell(`${prefix}${d}`, `${prefix}${d}`, m.get(d));
        })}
      </View>
    ));

  return (
    <Modal visible animationType="slide" onRequestClose={onClose}>
      <SafeAreaView edges={['top', 'bottom']} style={styles.root}>
        <View style={styles.header}>
          <Pressable onPress={onClose} hitSlop={10} style={{ padding: 2 }}>
            <Ionicons name="arrow-back" size={22} color={colors.white} />
          </Pressable>
          <View style={{ flex: 1, marginLeft: space.md }}>
            <Text style={styles.title} numberOfLines={1}>{batch.shiftName} JANTRI</Text>
            <Text style={styles.sub}>{fmtDate(batch.businessDate)} · {batch.status}</Text>
          </View>
          <View style={styles.totalBox}>
            <Text style={styles.totalLabel}>TOTAL</Text>
            <Text style={styles.totalValue}>₹{fmtAmount(batch.totalAmount)}</Text>
          </View>
        </View>

        <ScrollView contentContainerStyle={styles.body}>
          <View style={styles.grid}>{rows}</View>
          <View style={styles.sumRow}>
            <Text style={styles.sumLabel}>Numbers Total</Text>
            <Text style={styles.sumValue}>₹{fmtAmount(numsTotal)}</Text>
          </View>

          <Text style={styles.section}>ANDAR</Text>
          <View style={styles.grid}>{harufRows('A', andar)}</View>
          <Text style={styles.section}>BAHAR</Text>
          <View style={styles.grid}>{harufRows('B', bahar)}</View>
          <View style={styles.sumRow}>
            <Text style={styles.sumLabel}>Andar ₹{fmtAmount(andarTotal)} · Bahar ₹{fmtAmount(baharTotal)}</Text>
          </View>

          <View style={[styles.sumRow, styles.grandRow]}>
            <Text style={styles.grandLabel}>Grand Total</Text>
            <Text style={styles.grandValue}>₹{fmtAmount(numsTotal + andarTotal + baharTotal)}</Text>
          </View>
        </ScrollView>
      </SafeAreaView>
    </Modal>
  );
}

const styles = themedStyles(() => StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.navy },
  header: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: space.lg, paddingVertical: space.md },
  title: { color: colors.white, fontSize: 17, fontWeight: '600', textTransform: 'uppercase' },
  sub: { color: '#C7D2FE', fontSize: 12, fontWeight: '500', marginTop: 2 },
  totalBox: { backgroundColor: 'rgba(255,255,255,0.08)', borderRadius: 12, paddingVertical: 6, paddingHorizontal: space.md, alignItems: 'flex-end' },
  totalLabel: { color: '#C7D2FE', fontSize: 10, fontWeight: '600', letterSpacing: 0.6 },
  totalValue: { color: colors.white, fontSize: 16, fontWeight: '600', fontVariant: ['tabular-nums'] },

  body: { backgroundColor: colors.canvas, padding: space.sm, paddingBottom: space.xxl, flexGrow: 1 },
  grid: { borderWidth: 1, borderColor: dk('#CBD2DE', '#2E3A50'), backgroundColor: colors.surface },
  row: { flexDirection: 'row' },
  cell: {
    flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
    borderWidth: 0.5, borderColor: dk('#CBD2DE', '#2E3A50'), paddingHorizontal: 4, paddingVertical: 7,
  },
  cellNum: { fontSize: 10, color: colors.textMuted, fontWeight: '500' },
  cellAmt: { fontSize: 13, color: colors.coral, fontWeight: '600', fontVariant: ['tabular-nums'] },
  cellEmpty: { color: colors.textFaint, fontWeight: '400' },

  section: { marginTop: space.md, marginBottom: 4, fontSize: 12, fontWeight: '600', color: colors.textMuted, letterSpacing: 0.5 },
  sumRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingVertical: space.sm, paddingHorizontal: 4 },
  sumLabel: { color: colors.text, fontSize: 13, fontWeight: '500' },
  sumValue: { color: colors.text, fontSize: 14, fontWeight: '600', fontVariant: ['tabular-nums'] },
  grandRow: { backgroundColor: colors.navy, borderRadius: 10, paddingHorizontal: space.md, marginTop: space.sm },
  grandLabel: { color: colors.white, fontSize: 14, fontWeight: '600' },
  grandValue: { color: colors.white, fontSize: 16, fontWeight: '600', fontVariant: ['tabular-nums'] },
}));
