import { Ionicons } from '@expo/vector-icons';
import { useNavigation } from '@react-navigation/native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import React from 'react';
import { Alert, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import type { RootStackParamList } from '../navigation/types';
import { useAuth } from '../store/auth';
import { colors, shadow, space } from '../theme';

// Profile: the party, its User Name and account state, Change Password and Logout
export function ProfileScreen() {
  const navigation = useNavigation<NativeStackNavigationProp<RootStackParamList>>();
  const user = useAuth((s) => s.user);
  const logout = useAuth((s) => s.logout);
  const locked = !!user?.isLocked;

  const statusPill = (
    <View style={[styles.pill, locked ? styles.pillLocked : styles.pillActive]}>
      <View style={[styles.pillDot, { backgroundColor: locked ? '#991B1B' : '#065F46' }]} />
      <Text style={[styles.pillText, { color: locked ? '#991B1B' : '#065F46' }]}>{locked ? 'LOCKED' : 'ACTIVE'}</Text>
    </View>
  );

  const row = (icon: keyof typeof Ionicons.glyphMap, label: string, value: React.ReactNode, right?: React.ReactNode, last = false) => (
    <View style={[styles.row, !last && styles.rowLine]}>
      <Ionicons name={icon} size={18} color={colors.navy} style={styles.rowIcon} />
      <View style={{ flex: 1 }}>
        <Text style={styles.rowLabel}>{label}</Text>
        {typeof value === 'string' ? <Text style={styles.rowValue}>{value}</Text> : value}
      </View>
      {right}
    </View>
  );

  return (
    <View style={styles.root}>
      <SafeAreaView edges={['top']} style={styles.headWrap}>
        <View style={styles.head}>
          <View style={{ flex: 1 }}>
            <Text style={styles.headTitle}>Profile</Text>
            <Text style={styles.headSub}>Account & Security</Text>
          </View>
          {statusPill}
        </View>
      </SafeAreaView>

      <ScrollView contentContainerStyle={{ padding: space.md, paddingTop: space.lg }}>
        <View style={styles.card}>
          <View style={[styles.row, styles.rowLine]}>
            <View style={styles.avatar}><Ionicons name="person" size={20} color={colors.white} /></View>
            <View style={{ flex: 1 }}>
              <Text style={styles.name} numberOfLines={1}>{user?.partyName || '-'}</Text>
              <Text style={styles.id}>ID: {user?.userName || '-'}</Text>
            </View>
          </View>
          {row('storefront-outline', 'PARTY', user?.partyName || '-')}
          {row('id-card-outline', 'USER NAME', user?.userName || '-')}
          {row('shield-checkmark-outline', 'ACCOUNT',
            <Text style={[styles.rowValue, { color: locked ? colors.red : '#047857' }]}>{locked ? 'LOCKED' : 'ACTIVE'}</Text>,
            statusPill, true)}
        </View>

        <Pressable
          onPress={() => navigation.navigate('ChangePassword')}
          style={({ pressed }) => [styles.btn, { backgroundColor: colors.navy }, pressed && { opacity: 0.85 }]}
        >
          <Ionicons name="key-outline" size={17} color={colors.white} />
          <Text style={styles.btnText}>CHANGE PASSWORD</Text>
        </Pressable>
        <Pressable
          onPress={() => Alert.alert('Logout?', '', [
            { text: 'Cancel', style: 'cancel' },
            { text: 'Logout', style: 'destructive', onPress: () => logout(null, true) },
          ])}
          style={({ pressed }) => [styles.btn, { backgroundColor: '#C81E1E', marginTop: space.md }, pressed && { opacity: 0.85 }]}
        >
          <Ionicons name="log-out-outline" size={18} color={colors.white} />
          <Text style={styles.btnText}>LOGOUT</Text>
        </Pressable>
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: '#EEF2FB' },

  headWrap: { backgroundColor: '#EEF2FB', paddingHorizontal: space.md, paddingTop: space.sm },
  head: {
    flexDirection: 'row', alignItems: 'center', backgroundColor: colors.navy, borderRadius: 30,
    paddingVertical: space.lg, paddingLeft: space.xl, paddingRight: space.lg, ...shadow,
  },
  headTitle: { color: colors.white, fontSize: 24, fontWeight: '800' },
  headSub: { color: '#E0E7FF', fontSize: 12, fontWeight: '600', marginTop: 2 },

  pill: { flexDirection: 'row', alignItems: 'center', gap: 5, borderRadius: 999, paddingHorizontal: 10, paddingVertical: 3 },
  pillActive: { backgroundColor: colors.greenSoft },
  pillLocked: { backgroundColor: colors.redSoft },
  pillDot: { width: 7, height: 7, borderRadius: 4 },
  pillText: { fontWeight: '800', fontSize: 12 },

  card: { backgroundColor: colors.surface, borderRadius: 16, borderWidth: 1, borderColor: '#D6DBE6', paddingHorizontal: space.lg, ...shadow },
  row: { flexDirection: 'row', alignItems: 'center', paddingVertical: space.md },
  rowLine: { borderBottomWidth: 1, borderBottomColor: colors.divider },
  rowIcon: { width: 26 },
  rowLabel: { fontSize: 11, fontWeight: '700', color: colors.textMuted, letterSpacing: 0.4 },
  rowValue: { fontSize: 17, fontWeight: '800', color: colors.text, marginTop: 2 },
  avatar: { width: 42, height: 42, borderRadius: 21, backgroundColor: colors.navy, alignItems: 'center', justifyContent: 'center', marginRight: space.md },
  name: { fontSize: 18, fontWeight: '800', color: colors.text },
  id: { fontSize: 12, color: colors.textMuted, marginTop: 2, fontFamily: 'monospace', fontWeight: '600' },

  btn: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, height: 48, borderRadius: 24,
    marginTop: space.lg, ...shadow,
  },
  btnText: { color: colors.white, fontWeight: '800', fontSize: 14, letterSpacing: 0.4 },
});
