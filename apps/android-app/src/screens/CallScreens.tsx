import { MaterialIcons } from '@expo/vector-icons';
import { useFocusEffect } from '@react-navigation/native';
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator, FlatList, Modal, Pressable, RefreshControl, StyleSheet, Text, TextInput, View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { apiRequest } from '../api/client';
import { AudioSink, VideoView, canSwitchCamera, canUseSpeaker } from '../calls/rtc';
import {
  MAX_CALL_PEOPLE, acceptCall, addToCall, flipCamera, hangUp, rejectCall, startCall, toggleCamera, toggleMute, toggleSpeaker,
  useCalls, type CallLog, type CallMedia, type CallMember, type CallPeer, type CallUser,
} from '../store/calls';
import { colors, radius } from '../theme';
import { tap } from '../utils/haptics';

// Chat → Call tab: the staff to call (Online / On a call / Offline, audio 📞 and video 🎥 buttons),
// the call history (incoming / outgoing / missed) and the Notices that were on this tab before.
// CallOverlay (mounted once in the tabs) is the full-screen calling / incoming / in-call screen;
// with 3–4 people it shows a grid of everyone (video or initials + status) and an Add button.

const TONES = [
  { bg: '#FFEDD5', fg: '#C2410C' }, { bg: '#DBEAFE', fg: '#1D4ED8' }, { bg: '#FCE7F3', fg: '#BE185D' },
  { bg: '#DCFCE7', fg: '#15803D' }, { bg: '#EDE9FE', fg: '#6D28D9' }, { bg: '#E0F2FE', fg: '#0369A1' },
];
const initials = (name: string) => {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  const s = parts.length > 1 ? parts[0][0] + parts[1][0] : name.replace(/[^A-Za-z0-9]/g, '').slice(0, 2);
  return (s || '?').toUpperCase();
};
const tone = (id: number) => TONES[Math.abs(id) % TONES.length];
const roleLabel = (r: string) => (r === 'SUPER ADMIN' ? 'Super Admin' : r === 'DEVELOPER' ? 'Developer' : r === 'ADMIN' ? 'Admin' : r);
const fmtDur = (sec: number) => `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}`;
const fmtWhen = (iso: string) => {
  const d = new Date(iso);
  const time = d.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', hour12: true });
  const today = new Date();
  const y = new Date(today); y.setDate(today.getDate() - 1);
  if (d.toDateString() === today.toDateString()) return time;
  if (d.toDateString() === y.toDateString()) return `Yesterday ${time}`;
  return `${String(d.getDate()).padStart(2, '0')}-${String(d.getMonth() + 1).padStart(2, '0')}-${d.getFullYear()} ${time}`;
};

// ─── Call tab ────────────────────────────────────────────────────────────────────────────────────
export function CallsView({ notices }: { notices: React.ReactNode }) {
  const [view, setView] = useState<'users' | 'history' | 'notices'>('users');
  const missed = useCalls((s) => s.missed);
  const live = useCalls((s) => s.live);
  return (
    <View style={{ flex: 1, backgroundColor: colors.surface }}>
      <View style={styles.chips}>
        {(['users', 'history', 'notices'] as const).map((v) => (
          <Pressable key={v} onPress={() => { tap(); setView(v); }} style={[styles.chip, view === v && styles.chipOn]}>
            <Text style={[styles.chipText, view === v && styles.chipTextOn]}>
              {v === 'users' ? 'Contacts' : v === 'history' ? 'History' : 'Notices'}
            </Text>
            {v === 'history' && missed > 0 && (
              <View style={styles.chipBadge}><Text style={styles.chipBadgeText}>{missed > 99 ? '99+' : missed}</Text></View>
            )}
          </Pressable>
        ))}
        <View style={{ flex: 1 }} />
        <View style={[styles.livePill, live && styles.livePillOn]}>
          <View style={[styles.liveDot, live && styles.liveDotOn]} />
          <Text style={[styles.livePillText, live && styles.livePillTextOn]}>{live ? 'LIVE' : 'Connecting'}</Text>
        </View>
      </View>
      {view === 'users' ? <CallUsers /> : view === 'history' ? <CallHistory /> : <View style={{ flex: 1 }}>{notices}</View>}
    </View>
  );
}

function CallUsers() {
  const users = useCalls((s) => s.users);
  const loaded = useCalls((s) => s.usersLoaded);
  const error = useCalls((s) => s.usersError);
  const presence = useCalls((s) => s.presence);
  const [query, setQuery] = useState('');
  const [refreshing, setRefreshing] = useState(false);
  const [notice, setNotice] = useState('');

  const rows = useMemo(() => {
    const q = query.trim().toLowerCase();
    return users
      .map((u) => ({ ...u, ...(presence[u.id] || {}) }))
      .filter((u) => !q || u.username.toLowerCase().includes(q) || roleLabel(u.role).toLowerCase().includes(q))
      .sort((a, b) => Number(b.online) - Number(a.online) || a.username.localeCompare(b.username));
  }, [users, presence, query]);

  useEffect(() => {
    if (!notice) return;
    const t = setTimeout(() => setNotice(''), 3000);
    return () => clearTimeout(t);
  }, [notice]);

  const onRefresh = async () => { setRefreshing(true); await useCalls.getState().loadUsers(); setRefreshing(false); };

  const call = async (u: CallUser, media: CallMedia) => {
    tap();
    if (!u.online) { setNotice(`${u.username} is offline`); return; }
    if (u.busy) { setNotice(`${u.username} is on another call`); return; }
    const err = await startCall({ id: u.id, username: u.username, role: u.role }, media);
    if (err) setNotice(err);
  };

  if (!loaded) return <View style={styles.center}><ActivityIndicator color={colors.navy} /></View>;

  return (
    <View style={{ flex: 1 }}>
      <View style={styles.searchRow}>
        <View style={styles.search}>
          <MaterialIcons name="search" size={20} color={colors.textMuted} />
          <TextInput value={query} onChangeText={setQuery} placeholder="Search" placeholderTextColor={colors.textFaint} style={styles.searchInput} />
          {!!query && <Pressable onPress={() => setQuery('')} hitSlop={8}><MaterialIcons name="close" size={18} color={colors.textMuted} /></Pressable>}
        </View>
      </View>
      {!!notice && <Text style={styles.notice}>{notice}</Text>}
      {!!error && <Text style={styles.error}>{error}</Text>}
      <FlatList
        data={rows}
        keyExtractor={(u) => String(u.id)}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} />}
        contentContainerStyle={{ paddingBottom: 24 }}
        ListEmptyComponent={<Text style={styles.empty}>{query ? 'No one matches.' : 'No one to call yet.'}</Text>}
        renderItem={({ item: u }) => {
          const t = tone(u.id);
          const can = u.online && !u.busy;
          return (
            <View style={styles.row}>
              <View>
                <View style={[styles.avatar, { backgroundColor: t.bg }]}><Text style={[styles.avatarText, { color: t.fg }]}>{initials(u.username)}</Text></View>
                <View style={[styles.dot, u.online && styles.dotOn, u.busy && styles.dotBusy]} />
              </View>
              <View style={styles.rowBody}>
                <Text style={styles.name} numberOfLines={1}>{u.username}</Text>
                <View style={styles.subRow}>
                  <Text style={styles.roleTag}>{roleLabel(u.role)}</Text>
                  <Text style={[styles.state, u.online && styles.stateOn, u.busy && styles.stateBusy]} numberOfLines={1}>
                    {u.busy ? 'On a call' : u.online ? 'Online' : 'Offline'}
                  </Text>
                </View>
              </View>
              <Pressable onPress={() => call(u, 'audio')} style={[styles.callBtn, !can && styles.callBtnOff]} hitSlop={6} accessibilityLabel={`Audio call ${u.username}`}>
                <MaterialIcons name="call" size={20} color={can ? colors.green : colors.textFaint} />
              </Pressable>
              <Pressable onPress={() => call(u, 'video')} style={[styles.callBtn, !can && styles.callBtnOff]} hitSlop={6} accessibilityLabel={`Video call ${u.username}`}>
                <MaterialIcons name="videocam" size={21} color={can ? '#2563EB' : colors.textFaint} />
              </Pressable>
            </View>
          );
        }}
      />
    </View>
  );
}

function CallHistory() {
  const [calls, setCalls] = useState<CallLog[] | null>(null);
  const [error, setError] = useState('');
  const [filter, setFilter] = useState<'all' | 'missed' | 'in' | 'out'>('all');
  const [refreshing, setRefreshing] = useState(false);
  const [notice, setNotice] = useState('');
  const tick = useCalls((s) => s.historyTick);

  const load = useCallback(async () => {
    try {
      const res = await apiRequest<{ calls: CallLog[]; missedUnseen: number }>('/calls/history?limit=150');
      setCalls(res.data?.calls ?? []);
      setError('');
      if ((res.data?.missedUnseen ?? 0) > 0) {
        await apiRequest('/calls/history/seen', { method: 'POST' }).catch(() => undefined);
      }
      useCalls.setState({ missed: 0 });
    } catch (e: any) {
      setError(e?.message || 'Could not load call history');
      setCalls((p) => p ?? []);
    }
  }, []);

  useFocusEffect(useCallback(() => { void load(); }, [load]));
  useEffect(() => { void load(); }, [tick, load]);
  useEffect(() => {
    if (!notice) return;
    const t = setTimeout(() => setNotice(''), 3000);
    return () => clearTimeout(t);
  }, [notice]);

  const rows = (calls ?? []).filter((c) =>
    filter === 'all' || (filter === 'missed' ? c.missed : filter === 'in' ? c.direction === 'INCOMING' : c.direction === 'OUTGOING'));

  const callBack = async (peer: CallPeer, media: CallMedia) => {
    tap();
    const p = useCalls.getState().presence[peer.id];
    if (p && !p.online) { setNotice(`${peer.username} is offline`); return; }
    if (p?.busy) { setNotice(`${peer.username} is on another call`); return; }
    const err = await startCall(peer, media);
    if (err) setNotice(err);
  };

  if (calls === null) return <View style={styles.center}><ActivityIndicator color={colors.navy} /></View>;

  return (
    <View style={{ flex: 1 }}>
      <View style={styles.subChips}>
        {(['all', 'missed', 'in', 'out'] as const).map((f) => (
          <Pressable key={f} onPress={() => { tap(); setFilter(f); }} style={[styles.subChip, filter === f && styles.subChipOn]}>
            <Text style={[styles.subChipText, filter === f && styles.subChipTextOn]}>
              {f === 'all' ? 'All' : f === 'missed' ? 'Missed' : f === 'in' ? 'Incoming' : 'Outgoing'}
            </Text>
          </Pressable>
        ))}
      </View>
      {!!notice && <Text style={styles.notice}>{notice}</Text>}
      {!!error && <Text style={styles.error}>{error}</Text>}
      <FlatList
        data={rows}
        keyExtractor={(c) => String(c.id)}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={async () => { setRefreshing(true); await load(); setRefreshing(false); }} />}
        contentContainerStyle={{ paddingBottom: 24 }}
        ListEmptyComponent={<Text style={styles.empty}>No calls yet.</Text>}
        renderItem={({ item: c }) => {
          const t = tone(c.peer.id);
          const icon = c.missed ? 'call-missed' : c.direction === 'OUTGOING' ? 'call-made' : 'call-received';
          const iconColor = c.missed || (c.direction === 'OUTGOING' && c.status !== 'ENDED') ? '#DC2626' : colors.green;
          const what = c.status === 'ENDED' && c.durationSec != null
            ? fmtDur(c.durationSec)
            : c.missed ? 'Missed'
              : c.status === 'REJECTED' ? 'Declined'
                : c.status === 'BUSY' ? 'Busy'
                  : c.status === 'UNAVAILABLE' ? 'Offline'
                    : c.status === 'MISSED' || c.status === 'CANCELLED' ? 'No answer'
                      : c.status === 'ENDED' ? 'Ended' : c.status === 'FAILED' ? 'Failed' : 'Calling';
          return (
            <Pressable onPress={() => callBack(c.peer, c.media)} style={({ pressed }) => [styles.row, pressed && { backgroundColor: '#F5F7FB' }]}>
              <View style={[styles.avatar, { backgroundColor: t.bg }]}><Text style={[styles.avatarText, { color: t.fg }]}>{initials(c.peer.username)}</Text></View>
              <View style={styles.rowBody}>
                <Text style={[styles.name, c.missed && { color: '#DC2626' }]} numberOfLines={1}>
                  {c.isGroup && c.participants?.length ? c.participants.map((p) => p.username).join(', ') : c.peer.username}
                </Text>
                <View style={styles.subRow}>
                  <MaterialIcons name={icon} size={15} color={iconColor} />
                  <MaterialIcons name={c.isGroup ? 'groups' : c.media === 'video' ? 'videocam' : 'call'} size={15} color={colors.textMuted} />
                  <Text style={styles.state} numberOfLines={1}>
                    {c.isGroup ? 'Group · ' : ''}{c.direction === 'OUTGOING' ? 'Outgoing' : 'Incoming'} · {what}
                  </Text>
                </View>
              </View>
              <View style={{ alignItems: 'flex-end', gap: 6 }}>
                <Text style={styles.time}>{fmtWhen(c.createdAt)}</Text>
                <MaterialIcons name={c.media === 'video' ? 'videocam' : 'call'} size={20} color={c.media === 'video' ? '#2563EB' : colors.green} />
              </View>
            </Pressable>
          );
        }}
      />
    </View>
  );
}

// ─── full-screen call (outgoing / incoming / in call) ───────────────────────────────────────────
function Timer({ since }: { since: number }) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  return <Text style={ov.status}>{fmtDur(Math.max(0, Math.floor((now - since) / 1000)))}</Text>;
}

function RoundBtn({ icon, label, onPress, on, danger, big }: {
  icon: keyof typeof MaterialIcons.glyphMap; label: string; onPress: () => void; on?: boolean; danger?: boolean; big?: boolean;
}) {
  return (
    <View style={ov.btnWrap}>
      <Pressable
        onPress={() => { tap(); onPress(); }}
        style={[ov.btn, big && ov.btnBig, on && ov.btnOn, danger && ov.btnDanger]}
        accessibilityLabel={label}
      >
        <MaterialIcons name={icon} size={big ? 32 : 26} color={on ? colors.navy : colors.white} />
      </Pressable>
      <Text style={ov.btnLabel}>{label}</Text>
    </View>
  );
}

// One person's tile in a group call: their video, or their initials with the call status
function Tile({ name, id, stream, video, label, mirror, muted }: {
  name: string; id: number; stream: any; video: boolean; label: string; mirror?: boolean; muted?: boolean;
}) {
  const t = tone(id);
  return (
    <View style={ov.tile}>
      {video && stream ? (
        <VideoView stream={stream} mirror={mirror} style={StyleSheet.absoluteFill} />
      ) : (
        <View style={[ov.tileAvatar, { backgroundColor: t.bg }]}>
          <Text style={[ov.tileAvatarText, { color: t.fg }]}>{initials(name)}</Text>
        </View>
      )}
      <View style={ov.tileBar}>
        <Text style={ov.tileName} numberOfLines={1}>{name}</Text>
        {muted && <MaterialIcons name="mic-off" size={14} color="#FCA5A5" />}
      </View>
      {!!label && <Text style={ov.tileLabel}>{label}</Text>}
    </View>
  );
}

// Add someone to the call: the online staff who are not in it (busy / offline greyed)
function AddPeople({ onClose }: { onClose: () => void }) {
  const call = useCalls((s) => s.call);
  const users = useCalls((s) => s.users);
  const presence = useCalls((s) => s.presence);
  const [msg, setMsg] = useState('');
  const insets = useSafeAreaInsets();
  useEffect(() => { void useCalls.getState().loadUsers(); }, []);
  if (!call) return null;
  const inCall = new Set(Object.keys(call.members).map(Number));
  const room = MAX_CALL_PEOPLE - 1 - inCall.size;
  const list = users
    .filter((u) => !inCall.has(u.id))
    .map((u) => ({ ...u, ...(presence[u.id] || {}) }))
    .sort((a, b) => Number(b.online && !b.busy) - Number(a.online && !a.busy) || a.username.localeCompare(b.username));
  const add = (u: CallUser) => {
    tap();
    if (!u.online) { setMsg(`${u.username} is offline`); return; }
    if (u.busy) { setMsg(`${u.username} is on another call`); return; }
    const err = addToCall(u);
    if (err) { setMsg(err); return; }
    onClose();
  };
  return (
    <Modal visible transparent animationType="slide" onRequestClose={onClose}>
      <Pressable style={ov.sheetBack} onPress={onClose} />
      <View style={[ov.sheet, { paddingBottom: insets.bottom + 12 }]}>
        <View style={ov.sheetHead}>
          <Text style={ov.sheetTitle}>Add people</Text>
          <Pressable onPress={onClose} hitSlop={10}><MaterialIcons name="close" size={22} color={colors.textMuted} /></Pressable>
        </View>
        <Text style={ov.sheetHint}>
          {room > 0 ? `You can add ${room} more ${room === 1 ? 'person' : 'people'} (up to ${MAX_CALL_PEOPLE} in a call)` : `The call is full (${MAX_CALL_PEOPLE} people)`}
        </Text>
        {!!msg && <Text style={styles.notice}>{msg}</Text>}
        <FlatList
          data={room > 0 ? list : []}
          keyExtractor={(u) => String(u.id)}
          style={{ maxHeight: 380 }}
          ListEmptyComponent={room > 0 ? <Text style={styles.empty}>No one else to add.</Text> : null}
          renderItem={({ item: u }) => {
            const t = tone(u.id);
            const can = u.online && !u.busy;
            return (
              <Pressable onPress={() => add(u)} style={({ pressed }) => [styles.row, !can && { opacity: 0.5 }, pressed && { backgroundColor: '#F5F7FB' }]}>
                <View>
                  <View style={[styles.avatar, { backgroundColor: t.bg }]}><Text style={[styles.avatarText, { color: t.fg }]}>{initials(u.username)}</Text></View>
                  <View style={[styles.dot, u.online && styles.dotOn, u.busy && styles.dotBusy]} />
                </View>
                <View style={styles.rowBody}>
                  <Text style={styles.name} numberOfLines={1}>{u.username}</Text>
                  <View style={styles.subRow}>
                    <Text style={styles.roleTag}>{roleLabel(u.role)}</Text>
                    <Text style={[styles.state, u.online && styles.stateOn, u.busy && styles.stateBusy]}>
                      {u.busy ? 'On a call' : u.online ? 'Online' : 'Offline'}
                    </Text>
                  </View>
                </View>
                <MaterialIcons name="person-add" size={22} color={can ? colors.green : colors.textFaint} />
              </Pressable>
            );
          }}
        />
      </View>
    </Modal>
  );
}

const memberLabel = (m: CallMember) =>
  m.state === 'RINGING' ? 'Ringing…' : m.link === 'lost' ? 'Connection lost' : m.link !== 'connected' ? 'Connecting…' : m.camOff ? 'Camera off' : '';

export function CallOverlay() {
  const call = useCalls((s) => s.call);
  const insets = useSafeAreaInsets();
  const [adding, setAdding] = useState(false);
  useEffect(() => { if (!call || call.phase === 'ended') setAdding(false); }, [call?.phase, call]);
  if (!call) return null;
  const video = call.media === 'video';
  const others = Object.values(call.members);
  const joinedOthers = others.filter((m) => m.state === 'JOINED');
  const active = call.phase === 'outgoing' || call.phase === 'connecting' || call.phase === 'connected';
  // grid once a third person is in (or ringing); two people: the 1-to-1 screen
  const grid = active && call.phase !== 'outgoing' && others.length > 1;
  const one = others[0];
  const showRemote = !grid && video && !!one?.stream && !one.camOff && call.phase !== 'ended';
  const showLocal = video && !!call.localStream && !call.camOff && call.phase !== 'ended';
  const localBig = !grid && showLocal && !showRemote && (call.phase === 'outgoing' || call.phase === 'connecting');
  const canAdd = (call.phase === 'connected' || call.phase === 'connecting')
    && others.length + 1 < MAX_CALL_PEOPLE && joinedOthers.length > 0;
  const headName = call.isGroup && call.phase === 'incoming'
    ? call.peer.username
    : grid ? `Group call · ${joinedOthers.length + 1} people` : (one?.username || call.peer.username);
  const groupWith = call.isGroup && call.phase === 'incoming' && others.length > 1
    ? `with ${others.filter((m) => m.id !== call.peer.id).map((m) => m.username).join(', ')}` : '';
  const t = tone(call.peer.id);

  return (
    <Modal visible animationType="fade" onRequestClose={() => undefined} statusBarTranslucent>
      <View style={ov.root}>
        {showRemote && <VideoView stream={one.stream} style={StyleSheet.absoluteFill} />}
        {localBig && <VideoView stream={call.localStream} mirror style={[StyleSheet.absoluteFill, { opacity: 0.55 }]} />}
        {joinedOthers.map((m) => (m.stream ? <AudioSink key={`a${m.id}`} stream={m.stream} /> : null))}

        {grid ? (
          <>
            <View style={[ov.gridHead, { paddingTop: insets.top + 12 }]}>
              <Text style={ov.gridTitle} numberOfLines={1}>{headName}</Text>
              {call.phase === 'connected' && call.connectedAt && !call.statusText
                ? <Timer since={call.connectedAt} />
                : <Text style={ov.status}>{call.statusText}</Text>}
            </View>
            <View style={ov.grid}>
              {others.map((m, i) => (
                <View key={m.id} style={[ov.cell, (others.length + 1) % 2 === 1 && i === 0 && ov.cellWide]}>
                  <Tile id={m.id} name={m.username} stream={m.stream} video={video && !m.camOff && m.state === 'JOINED'} label={memberLabel(m)} />
                </View>
              ))}
              <View style={ov.cell}>
                <Tile id={-1} name="You" stream={call.localStream} video={showLocal} mirror label={call.camOff ? 'Camera off' : ''} muted={call.muted} />
              </View>
            </View>
          </>
        ) : (
          <View style={[ov.top, { paddingTop: insets.top + 28 }]}>
            {!showRemote && (
              <View style={[ov.avatar, { backgroundColor: t.bg }]}>
                {call.isGroup && call.phase === 'incoming'
                  ? <MaterialIcons name="groups" size={56} color={t.fg} />
                  : <Text style={[ov.avatarText, { color: t.fg }]}>{initials(one?.username || call.peer.username)}</Text>}
              </View>
            )}
            <Text style={ov.name} numberOfLines={1}>{headName}</Text>
            <Text style={ov.role}>
              {call.isGroup && call.phase === 'incoming' ? 'is inviting you to a group call' : `${roleLabel(one?.role || call.peer.role)} · ${video ? 'Video call' : 'Audio call'}`}
            </Text>
            {!!groupWith && <Text style={ov.hint}>{groupWith}</Text>}
            {call.phase === 'connected' && call.connectedAt && !call.statusText
              ? <Timer since={call.connectedAt} />
              : <Text style={[ov.status, call.phase === 'ended' && ov.statusEnded]}>{call.statusText}</Text>}
            {video && one?.camOff && call.phase === 'connected' && <Text style={ov.hint}>Camera is off</Text>}
          </View>
        )}

        {/* my camera (small), 1-to-1 */}
        {!grid && showLocal && !localBig && (
          <View style={[ov.self, { top: insets.top + 16 }]}>
            <VideoView stream={call.localStream} mirror style={StyleSheet.absoluteFill} />
          </View>
        )}

        {!!call.notice && <Text style={[ov.notice, { top: insets.top + (grid ? 70 : 250) }]}>{call.notice}</Text>}

        {/* buttons */}
        <View style={[ov.bottom, { paddingBottom: insets.bottom + 28 }]}>
          {call.phase === 'incoming' && (
            <View style={ov.answerRow}>
              <RoundBtn icon="call-end" label="Decline" danger big onPress={rejectCall} />
              <RoundBtn icon={video ? 'videocam' : 'call'} label={call.isGroup ? 'Join' : 'Accept'} big onPress={() => { void acceptCall(); }} />
            </View>
          )}
          {active && (
            <>
              <View style={ov.ctrlRow}>
                <RoundBtn icon={call.muted ? 'mic-off' : 'mic'} label={call.muted ? 'Unmute' : 'Mute'} on={call.muted} onPress={toggleMute} />
                {video && (
                  <RoundBtn icon={call.camOff ? 'videocam-off' : 'videocam'} label={call.camOff ? 'Camera on' : 'Camera off'} on={call.camOff} onPress={toggleCamera} />
                )}
                {video && canSwitchCamera && <RoundBtn icon="flip-camera-android" label="Flip" onPress={flipCamera} />}
                {canUseSpeaker && (
                  <RoundBtn icon={call.speaker ? 'volume-up' : 'hearing'} label={call.speaker ? 'Speaker' : 'Earpiece'} on={call.speaker} onPress={toggleSpeaker} />
                )}
                {canAdd && <RoundBtn icon="person-add" label="Add" onPress={() => setAdding(true)} />}
              </View>
              <RoundBtn
                icon="call-end"
                label={call.phase === 'outgoing' ? 'Cancel' : call.isGroup && joinedOthers.length > 1 ? 'Leave' : 'End'}
                danger big onPress={() => hangUp()}
              />
            </>
          )}
        </View>
        {adding && <AddPeople onClose={() => setAdding(false)} />}
      </View>
    </Modal>
  );
}

const ov = StyleSheet.create({
  root: { flex: 1, backgroundColor: '#0B1730' },
  top: { alignItems: 'center', paddingHorizontal: 24 },
  avatar: { width: 112, height: 112, borderRadius: 56, alignItems: 'center', justifyContent: 'center', marginBottom: 18 },
  avatarText: { fontSize: 40, fontWeight: '700' },
  name: { color: colors.white, fontSize: 26, fontWeight: '700', textShadowColor: 'rgba(0,0,0,0.5)', textShadowRadius: 6 },
  role: { color: '#BFD0F0', fontSize: 14, marginTop: 4, textShadowColor: 'rgba(0,0,0,0.5)', textShadowRadius: 6 },
  status: { color: '#E2E8F0', fontSize: 16, marginTop: 12, fontVariant: ['tabular-nums'], textShadowColor: 'rgba(0,0,0,0.5)', textShadowRadius: 6 },
  statusEnded: { color: '#FCA5A5', fontWeight: '600' },
  hint: { color: '#BFD0F0', fontSize: 13, marginTop: 6 },
  self: {
    position: 'absolute', right: 16, width: 108, height: 152, borderRadius: 14, overflow: 'hidden',
    borderWidth: 2, borderColor: 'rgba(255,255,255,0.6)', backgroundColor: '#000',
  },
  notice: {
    position: 'absolute', alignSelf: 'center', backgroundColor: 'rgba(15,23,42,0.85)', color: colors.white, fontSize: 13,
    fontWeight: '600', paddingHorizontal: 14, paddingVertical: 7, borderRadius: 999, overflow: 'hidden',
  },
  // group grid
  gridHead: { alignItems: 'center', paddingHorizontal: 16, paddingBottom: 8 },
  gridTitle: { color: colors.white, fontSize: 18, fontWeight: '700' },
  grid: { flex: 1, flexDirection: 'row', flexWrap: 'wrap', paddingHorizontal: 6, paddingBottom: 190 },
  cell: { width: '50%', height: '50%', padding: 4 },
  cellWide: { width: '100%' },
  tile: { flex: 1, borderRadius: 16, overflow: 'hidden', backgroundColor: '#1E2A44', alignItems: 'center', justifyContent: 'center' },
  tileAvatar: { width: 72, height: 72, borderRadius: 36, alignItems: 'center', justifyContent: 'center' },
  tileAvatarText: { fontSize: 26, fontWeight: '700' },
  tileBar: {
    position: 'absolute', left: 8, bottom: 8, right: 8, flexDirection: 'row', alignItems: 'center', gap: 4,
  },
  tileName: { color: colors.white, fontSize: 13, fontWeight: '700', textShadowColor: 'rgba(0,0,0,0.7)', textShadowRadius: 4, flexShrink: 1 },
  tileLabel: { position: 'absolute', top: 8, alignSelf: 'center', color: '#E2E8F0', fontSize: 12, backgroundColor: 'rgba(0,0,0,0.45)', paddingHorizontal: 8, paddingVertical: 2, borderRadius: 999, overflow: 'hidden' },
  // controls
  bottom: { position: 'absolute', left: 0, right: 0, bottom: 0, alignItems: 'center', gap: 18 },
  answerRow: { flexDirection: 'row', justifyContent: 'space-around', alignSelf: 'stretch', paddingHorizontal: 40 },
  ctrlRow: { flexDirection: 'row', justifyContent: 'center', gap: 14, flexWrap: 'wrap', paddingHorizontal: 12 },
  btnWrap: { alignItems: 'center', gap: 6 },
  btn: { width: 56, height: 56, borderRadius: 28, backgroundColor: 'rgba(255,255,255,0.16)', alignItems: 'center', justifyContent: 'center' },
  btnBig: { width: 68, height: 68, borderRadius: 34, backgroundColor: '#16A34A' },
  btnOn: { backgroundColor: colors.white },
  btnDanger: { backgroundColor: '#DC2626' },
  btnLabel: { color: '#E2E8F0', fontSize: 12 },
  // add people sheet
  sheetBack: { flex: 1, backgroundColor: 'rgba(0,0,0,0.45)' },
  sheet: { backgroundColor: colors.surface, borderTopLeftRadius: 20, borderTopRightRadius: 20, paddingTop: 14 },
  sheetHead: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 18 },
  sheetTitle: { fontSize: 18, fontWeight: '700', color: colors.text },
  sheetHint: { fontSize: 13, color: colors.textMuted, paddingHorizontal: 18, marginTop: 4, marginBottom: 6 },
});

const styles = StyleSheet.create({
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 24 },
  chips: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 14, paddingTop: 12, paddingBottom: 4 },
  chip: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 14, paddingVertical: 6, borderRadius: radius.pill, backgroundColor: colors.surface, borderWidth: 1, borderColor: '#D6DBE6' },
  chipOn: { backgroundColor: colors.navy, borderColor: colors.navy },
  chipText: { fontSize: 13, fontWeight: '600', color: colors.textMuted },
  chipTextOn: { color: colors.white },
  chipBadge: { minWidth: 18, height: 18, borderRadius: 9, backgroundColor: '#DC2626', alignItems: 'center', justifyContent: 'center', paddingHorizontal: 4 },
  chipBadgeText: { color: colors.white, fontSize: 10, fontWeight: '700' },
  livePill: { flexDirection: 'row', alignItems: 'center', gap: 5, paddingHorizontal: 10, paddingVertical: 4, borderRadius: radius.pill, backgroundColor: '#EEF0F4' },
  livePillOn: { backgroundColor: '#D1FAE5' },
  liveDot: { width: 7, height: 7, borderRadius: 4, backgroundColor: colors.textFaint },
  liveDotOn: { backgroundColor: colors.green },
  livePillText: { fontSize: 11, fontWeight: '700', color: colors.textMuted },
  livePillTextOn: { color: '#047857' },
  subChips: { flexDirection: 'row', gap: 6, paddingHorizontal: 14, paddingVertical: 8 },
  subChip: { paddingHorizontal: 12, paddingVertical: 4, borderRadius: radius.pill, backgroundColor: '#F1F3F6' },
  subChipOn: { backgroundColor: '#DBEAFE' },
  subChipText: { fontSize: 12, fontWeight: '600', color: colors.textMuted },
  subChipTextOn: { color: '#1D4ED8' },
  searchRow: { paddingHorizontal: 14, paddingTop: 8 },
  search: { flexDirection: 'row', alignItems: 'center', gap: 8, backgroundColor: '#F1F3F6', borderRadius: 14, paddingHorizontal: 14, height: 44 },
  searchInput: { flex: 1, fontSize: 15, color: colors.text, paddingVertical: 0 },
  notice: { marginHorizontal: 14, marginTop: 8, paddingHorizontal: 12, paddingVertical: 8, borderRadius: radius.md, backgroundColor: '#FEF3C7', color: '#92400E', fontSize: 13, fontWeight: '600', overflow: 'hidden' },
  error: { color: colors.crimson, paddingHorizontal: 14, paddingTop: 8 },
  empty: { textAlign: 'center', color: colors.textMuted, marginTop: 48, fontSize: 15, paddingHorizontal: 24 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 16, paddingVertical: 10, backgroundColor: colors.surface, borderBottomWidth: 1, borderBottomColor: '#F0F2F5' },
  avatar: { width: 48, height: 48, borderRadius: 24, alignItems: 'center', justifyContent: 'center' },
  avatarText: { fontSize: 16, fontWeight: '600' },
  dot: { position: 'absolute', right: 0, bottom: 0, width: 13, height: 13, borderRadius: 7, backgroundColor: '#C4C9D2', borderWidth: 2, borderColor: colors.surface },
  dotOn: { backgroundColor: '#10B981' },
  dotBusy: { backgroundColor: '#F59E0B' },
  rowBody: { flex: 1, minWidth: 0 },
  name: { fontSize: 16, fontWeight: '600', color: colors.text },
  subRow: { flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 3 },
  roleTag: { fontSize: 10, fontWeight: '700', color: '#1D4ED8', backgroundColor: '#DBEAFE', borderRadius: radius.pill, paddingHorizontal: 7, paddingVertical: 1, overflow: 'hidden' },
  state: { fontSize: 13, color: colors.textMuted, flexShrink: 1 },
  stateOn: { color: colors.green, fontWeight: '600' },
  stateBusy: { color: '#D97706', fontWeight: '600' },
  time: { fontSize: 12, color: colors.textMuted },
  callBtn: { width: 40, height: 40, borderRadius: 20, backgroundColor: '#F1F5F9', alignItems: 'center', justifyContent: 'center' },
  callBtnOff: { opacity: 0.5 },
});

