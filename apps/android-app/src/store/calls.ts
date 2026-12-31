import { useEffect } from 'react';
import { AppState } from 'react-native';
import { create } from 'zustand';
import { apiRequest } from '../api/client';
import { WS_URL } from '../config';
import { callAudio, canSwitchCamera, createPeerConnection, getLocalStream, switchCamera } from '../calls/rtc';

// Chat → Call: audio / video calls between Developer / Super Admin / Admin — 1-to-1 and group
// (up to 4 people; anyone in the call can add someone, everyone hangs up only for themselves).
//   • The calls WebSocket (/calls/ws) is open while signed in: Online / Busy of the others, the
//     ringing, accept / reject / add / leave, and the WebRTC offer / answer / ICE candidates.
//   • Every two people in a call have their own WebRTC connection (phone to phone, through the
//     TURN server when they can't): when someone joins, the ones already in the call send them an
//     offer.
// The API checks who may call whom (role) and keeps the history (call_logs / call_participants).

export const MAX_CALL_PEOPLE = 4;

export type CallPeer = { id: number; username: string; role: string };
export type CallUser = CallPeer & { online: boolean; busy: boolean; lastLoginAt: string | null };
export type CallMedia = 'audio' | 'video';
export type CallPhase = 'outgoing' | 'incoming' | 'connecting' | 'connected' | 'ended';
export type CallLog = {
  id: number;
  direction: 'OUTGOING' | 'INCOMING';
  peer: CallPeer;
  media: CallMedia;
  status: string;
  endReason: string | null;
  missed: boolean;
  isGroup?: boolean;
  participants?: Array<{ id: number; username: string }>;
  createdAt: string;
  answeredAt: string | null;
  durationSec: number | null;
};

// Someone else in the call: RINGING (invited) or JOINED; link = their WebRTC connection to me
export type CallMember = CallPeer & {
  state: 'RINGING' | 'JOINED';
  stream: any;
  camOff: boolean;
  link: 'waiting' | 'connecting' | 'connected' | 'lost';
};

export type ActiveCall = {
  reqId: string;
  callId: number | null;
  direction: 'out' | 'in';
  peer: CallPeer; // 1-to-1: the other person; group: who called / added me
  media: CallMedia;
  phase: CallPhase;
  statusText: string;
  connectedAt: number | null;
  isGroup: boolean;
  members: Record<number, CallMember>;
  notice: string; // "X joined", "X declined"… for a few seconds
  muted: boolean;
  camOff: boolean;
  speaker: boolean;
  localStream: any;
};

interface CallsState {
  live: boolean;
  users: CallUser[];
  usersLoaded: boolean;
  usersError: string | null;
  presence: Record<number, { online: boolean; busy: boolean }>;
  missed: number;
  historyTick: number; // bumped when a call ends (the history reloads)
  call: ActiveCall | null;
  loadUsers: () => Promise<void>;
  loadMissed: () => Promise<void>;
}

export const useCalls = create<CallsState>((set) => ({
  live: false,
  users: [],
  usersLoaded: false,
  usersError: null,
  presence: {},
  missed: 0,
  historyTick: 0,
  call: null,
  loadUsers: async () => {
    try {
      const res = await apiRequest<CallUser[]>('/calls/users');
      const users = res.data || [];
      const presence: CallsState['presence'] = {};
      for (const u of users) presence[u.id] = { online: u.online, busy: u.busy };
      set({ users, presence, usersLoaded: true, usersError: null });
    } catch (err: any) {
      set({ usersLoaded: true, usersError: err?.message || 'Failed to load users' });
    }
  },
  loadMissed: async () => {
    try {
      const res = await apiRequest<{ missedUnseen: number }>('/calls/missed-count');
      set({ missed: res.data?.missedUnseen ?? 0 });
    } catch { /* keep the old count */ }
  },
}));

// ─── engine (one call at a time on this phone) ───────────────────────────────────────────────────
const DEVICE = `d${Math.random().toString(36).slice(2, 10)}${Date.now().toString(36)}`;
type Link = { pc: any; pending: any[]; remoteSet: boolean; drop: ReturnType<typeof setTimeout> | null };
let ws: WebSocket | null = null;
const links = new Map<number, Link>();
let iceP: Promise<unknown[]> | null = null;
let pendingEnd = false;
let clearTimer: ReturnType<typeof setTimeout> | null = null;
let noticeTimer: ReturnType<typeof setTimeout> | null = null;

const cur = () => useCalls.getState().call;
const patch = (p: Partial<ActiveCall>) => {
  const c = cur();
  if (c) useCalls.setState({ call: { ...c, ...p } });
};
const setMember = (id: number, p: Partial<CallMember>) => {
  const c = cur();
  if (!c || !c.members[id]) return;
  useCalls.setState({ call: { ...c, members: { ...c.members, [id]: { ...c.members[id], ...p } } } });
};
const joinedCount = (c: ActiveCall) => Object.values(c.members).filter((m) => m.state === 'JOINED').length;
function showNotice(text: string) {
  patch({ notice: text });
  if (noticeTimer) clearTimeout(noticeTimer);
  noticeTimer = setTimeout(() => { noticeTimer = null; patch({ notice: '' }); }, 3500);
}
const wsSend = (m: Record<string, unknown>) => {
  if (ws && ws.readyState === 1) { ws.send(JSON.stringify(m)); return true; }
  return false;
};
export const callsLive = () => !!ws && ws.readyState === 1;
const newMember = (p: CallPeer, state: 'RINGING' | 'JOINED'): CallMember =>
  ({ id: p.id, username: p.username, role: p.role, state, stream: null, camOff: false, link: 'waiting' });

function closeLink(userId: number) {
  const l = links.get(userId);
  if (!l) return;
  if (l.drop) clearTimeout(l.drop);
  try { l.pc.close(); } catch { /* closed */ }
  links.delete(userId);
}

function releaseMedia() {
  for (const id of [...links.keys()]) closeLink(id);
  iceP = null;
  if (noticeTimer) { clearTimeout(noticeTimer); noticeTimer = null; }
  const c = cur();
  try { c?.localStream?.getTracks?.().forEach((t: any) => t.stop()); } catch { /* stopped */ }
  callAudio.ringStop();
  callAudio.stop();
}

// Show the end text for a moment, then close the call screen
function finishCall(text: string, keepMs = 1800) {
  releaseMedia();
  pendingEnd = false;
  const c = cur();
  if (!c) return;
  const members: Record<number, CallMember> = {};
  for (const [k, m] of Object.entries(c.members)) members[Number(k)] = { ...m, stream: null };
  useCalls.setState((s) => ({
    call: { ...c, phase: 'ended', statusText: text, localStream: null, members, notice: '' },
    historyTick: s.historyTick + 1,
  }));
  if (clearTimer) clearTimeout(clearTimer);
  clearTimer = setTimeout(() => {
    clearTimer = null;
    if (cur()?.phase === 'ended') useCalls.setState({ call: null });
  }, keepMs);
  void useCalls.getState().loadMissed();
}

const fmtDur = (sec: number) => `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}`;

function endText(status: string, reason: string, direction: 'out' | 'in', durationSec?: number | null): string {
  if (status === 'ENDED') return `Call ended${durationSec != null ? ` · ${fmtDur(durationSec)}` : ''}`;
  if (status === 'REJECTED') return 'Call declined';
  if (status === 'BUSY') return 'User is busy on another call';
  if (status === 'UNAVAILABLE') return 'User is offline';
  if (status === 'MISSED') return direction === 'out' ? 'No answer' : 'Missed call';
  if (status === 'CANCELLED') return direction === 'out' ? 'Call cancelled' : 'Missed call';
  if (status === 'GONE') return 'This call has ended';
  if (reason === 'disconnected') return 'Call disconnected';
  return 'Call ended';
}

function iceServers(): Promise<unknown[]> {
  if (!iceP) {
    iceP = apiRequest<{ iceServers: unknown[] }>('/calls/ice')
      .then((res) => (res.data?.iceServers?.length ? res.data.iceServers : [{ urls: ['stun:stun.l.google.com:19302'] }]))
      .catch(() => [{ urls: ['stun:stun.l.google.com:19302'] }]);
  }
  return iceP;
}

// After a member's connection changes: the call is "connected" once anyone is connected
function updatePhase() {
  const c = cur();
  if (!c || c.phase === 'ended' || c.phase === 'incoming' || c.phase === 'outgoing') return;
  const anyUp = Object.values(c.members).some((m) => m.link === 'connected');
  if (anyUp && c.phase !== 'connected') patch({ phase: 'connected', statusText: '', connectedAt: c.connectedAt ?? Date.now() });
}

// The WebRTC connection to one person in the call
async function ensureLink(callId: number, userId: number): Promise<Link | null> {
  const existing = links.get(userId);
  if (existing) return existing;
  const c = cur();
  if (!c?.localStream) return null;
  const servers = await iceServers();
  const again = links.get(userId);
  if (again) return again; // made while waiting
  if (cur()?.callId !== callId) return null;
  const pc = createPeerConnection(servers);
  const link: Link = { pc, pending: [], remoteSet: false, drop: null };
  links.set(userId, link);
  c.localStream.getTracks().forEach((t: any) => pc.addTrack(t, c.localStream));
  setMember(userId, { link: 'connecting' });
  pc.addEventListener('icecandidate', (e: any) => {
    if (e.candidate) wsSend({ type: 'signal', callId, to: userId, data: { candidate: e.candidate.toJSON ? e.candidate.toJSON() : e.candidate } });
  });
  pc.addEventListener('track', (e: any) => {
    const stream = e.streams?.[0];
    if (stream) setMember(userId, { stream });
  });
  const onState = () => {
    if (links.get(userId)?.pc !== pc) return;
    const s = pc.connectionState || pc.iceConnectionState;
    if (s === 'connected' || s === 'completed') {
      if (link.drop) { clearTimeout(link.drop); link.drop = null; }
      setMember(userId, { link: 'connected' });
      updatePhase();
    } else if (s === 'disconnected' || s === 'failed') {
      if (s === 'disconnected') {
        setMember(userId, { link: 'connecting' });
        if (link.drop) return;
        link.drop = setTimeout(() => { link.drop = null; lostLink(userId); }, 15000);
      } else {
        lostLink(userId);
      }
    }
  };
  pc.addEventListener('connectionstatechange', onState);
  pc.addEventListener('iceconnectionstatechange', onState);
  return link;
}

// A connection that could not be (re)made: 1-to-1 → the call ends; group → that person's tile
// shows "Connection lost" (the others go on)
function lostLink(userId: number) {
  const c = cur();
  if (!c || c.phase === 'ended') return;
  closeLink(userId);
  if (!c.isGroup && joinedCount(c) <= 1) { hangUp(c.phase === 'connected' ? 'Call disconnected' : 'Could not connect the call'); return; }
  setMember(userId, { link: 'lost', stream: null });
}

async function offerTo(callId: number, userId: number) {
  try {
    const l = await ensureLink(callId, userId);
    if (!l) return;
    const offer = await l.pc.createOffer({});
    await l.pc.setLocalDescription(offer);
    wsSend({ type: 'signal', callId, to: userId, data: { sdp: { type: offer.type, sdp: offer.sdp } } });
  } catch {
    lostLink(userId);
  }
}

async function onSignal(callId: number, from: number, data: any) {
  const c = cur();
  if (!c || c.callId !== callId || !Number.isInteger(from)) return;
  try {
    if (typeof data?.cam === 'boolean') { setMember(from, { camOff: !data.cam }); return; }
    const l = data?.sdp?.type === 'offer' ? await ensureLink(callId, from) : links.get(from);
    if (!l) return;
    if (data?.sdp) {
      await l.pc.setRemoteDescription(data.sdp);
      l.remoteSet = true;
      const list = l.pending;
      l.pending = [];
      for (const cand of list) { try { await l.pc.addIceCandidate(cand); } catch { /* stale */ } }
      if (data.sdp.type === 'offer') {
        const answer = await l.pc.createAnswer();
        await l.pc.setLocalDescription(answer);
        wsSend({ type: 'signal', callId, to: from, data: { sdp: { type: answer.type, sdp: answer.sdp } } });
      }
    } else if (data?.candidate) {
      if (l.remoteSet) await l.pc.addIceCandidate(data.candidate);
      else l.pending.push(data.candidate);
    }
  } catch (err) {
    console.warn('[Calls] signal error', err);
  }
}

function onServer(m: any) {
  const st = useCalls.getState();
  const c = st.call;
  switch (m.type) {
    case 'presence': {
      if (!Number.isInteger(m.userId)) return;
      useCalls.setState({ presence: { ...st.presence, [m.userId]: { online: !!m.online, busy: !!m.busy } } });
      return;
    }
    case 'calling': {
      // hung up (or another call) before the server gave this call its id: end it there too
      if (!c || c.reqId !== m.reqId || c.phase === 'ended' || pendingEnd) {
        pendingEnd = false;
        wsSend({ type: 'end', callId: m.callId });
        return;
      }
      patch({ callId: m.callId, statusText: 'Ringing…' });
      return;
    }
    case 'incoming': {
      if (c && c.phase !== 'ended') return; // already in a call on this phone
      if (clearTimer) { clearTimeout(clearTimer); clearTimer = null; }
      const group = !!m.group;
      const members: Record<number, CallMember> = {};
      for (const p of (m.members || []) as CallPeer[]) members[p.id] = newMember(p, 'JOINED');
      if (!members[m.from.id]) members[m.from.id] = newMember(m.from, 'JOINED');
      useCalls.setState({
        call: {
          reqId: '', callId: m.callId, direction: 'in', peer: m.from, media: m.media === 'video' ? 'video' : 'audio',
          phase: 'incoming',
          statusText: group ? `Group ${m.media === 'video' ? 'video' : 'audio'} call` : m.media === 'video' ? 'Incoming video call' : 'Incoming audio call',
          connectedAt: null, isGroup: group, members, notice: '',
          muted: false, camOff: false, speaker: m.media === 'video', localStream: null,
        },
      });
      callAudio.ringStart();
      return;
    }
    case 'joined': {
      // I answered: the list of everyone in the call; the ones already in it send me offers
      if (!c || c.callId !== m.callId) return;
      const members: Record<number, CallMember> = {};
      for (const p of (m.members || []) as Array<CallPeer & { state: 'RINGING' | 'JOINED' }>) {
        members[p.id] = { ...(c.members[p.id] || newMember(p, p.state)), state: p.state === 'RINGING' ? 'RINGING' : 'JOINED' };
      }
      patch({ members, isGroup: !!m.group || Object.keys(members).length > 1 });
      return;
    }
    case 'member': {
      if (!c || c.callId !== m.callId || c.phase === 'ended' || c.phase === 'incoming') return;
      const p = m.member as CallPeer;
      if (m.state === 'RINGING') {
        useCalls.setState({ call: { ...c, isGroup: true, members: { ...c.members, [p.id]: newMember(p, 'RINGING') } } });
        showNotice(`Calling ${p.username}…`);
      } else if (m.state === 'JOINED') {
        const was = c.members[p.id];
        useCalls.setState({ call: { ...c, members: { ...c.members, [p.id]: { ...(was || newMember(p, 'JOINED')), state: 'JOINED' } } } });
        if (c.phase === 'outgoing') {
          callAudio.ringbackStop();
          patch({ phase: 'connecting', statusText: 'Connecting…' });
        } else if (c.isGroup) {
          showNotice(`${p.username} joined`);
        }
        void offerTo(m.callId, p.id);
      } else {
        // DECLINED / MISSED / LEFT: off the call screen
        closeLink(p.id);
        const members = { ...c.members };
        delete members[p.id];
        useCalls.setState({ call: { ...c, members } });
        showNotice(m.state === 'DECLINED' ? `${p.username} declined` : m.state === 'MISSED' ? `${p.username} didn't answer` : `${p.username} left the call`);
      }
      return;
    }
    case 'add-result': {
      if (c && c.callId === m.callId && !m.ok) showNotice(m.message || 'Could not add');
      return;
    }
    case 'signal': {
      void onSignal(m.callId, Number(m.from), m.data);
      return;
    }
    case 'ended': {
      if (!c) return;
      const mine = (m.callId && c.callId === m.callId) || (m.reqId && c.reqId === m.reqId);
      if (!mine || c.phase === 'ended') return;
      if (m.reason === 'answered-elsewhere') { releaseMedia(); useCalls.setState({ call: null }); return; }
      if (m.status === 'REJECTED' && c.phase === 'incoming') { releaseMedia(); useCalls.setState((s) => ({ call: null, historyTick: s.historyTick + 1 })); return; }
      finishCall(endText(m.status, m.reason, c.direction, m.durationSec));
      return;
    }
    case 'call-error': {
      if (c && ((m.reqId && c.reqId === m.reqId) || (m.callId && c.callId === m.callId))) finishCall(m.message || 'Call failed', 2500);
      return;
    }
    case 'resume': {
      // the server still has a call for this phone that the app no longer has: leave it
      if (!c || c.callId !== m.callId) wsSend({ type: 'end', callId: m.callId });
      return;
    }
    default:
  }
}

// ─── actions (call screens) ──────────────────────────────────────────────────────────────────────
export async function startCall(peer: CallPeer, media: CallMedia): Promise<string | null> {
  const c0 = cur();
  if (c0 && c0.phase !== 'ended') return 'You are already in a call';
  if (!callsLive()) return 'Not connected. Please wait a moment and try again.';
  if (clearTimer) { clearTimeout(clearTimer); clearTimer = null; }
  const reqId = `r${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  pendingEnd = false;
  iceP = null;
  useCalls.setState({
    call: {
      reqId, callId: null, direction: 'out', peer, media, phase: 'outgoing', statusText: 'Calling…',
      connectedAt: null, isGroup: false, members: { [peer.id]: newMember(peer, 'RINGING') }, notice: '',
      muted: false, camOff: false, speaker: media === 'video', localStream: null,
    },
  });
  let stream: any;
  try {
    stream = await getLocalStream(media === 'video');
  } catch {
    finishCall(media === 'video' ? 'Camera / microphone permission is needed' : 'Microphone permission is needed', 2500);
    return null;
  }
  const c = cur();
  if (!c || c.reqId !== reqId || c.phase === 'ended') { stream.getTracks().forEach((t: any) => t.stop()); return null; }
  patch({ localStream: stream });
  callAudio.start(media, true);
  void iceServers();
  if (!wsSend({ type: 'invite', to: peer.id, media, reqId })) finishCall('Not connected');
  return null;
}

export async function acceptCall() {
  const c = cur();
  if (!c || c.phase !== 'incoming' || !c.callId) return;
  callAudio.ringStop();
  patch({ phase: 'connecting', statusText: 'Connecting…' });
  iceP = null;
  let stream: any;
  try {
    stream = await getLocalStream(c.media === 'video');
  } catch {
    wsSend({ type: 'reject', callId: c.callId });
    finishCall(c.media === 'video' ? 'Camera / microphone permission is needed' : 'Microphone permission is needed', 2500);
    return;
  }
  patch({ localStream: stream });
  callAudio.start(c.media, false);
  await iceServers();
  wsSend({ type: 'accept', callId: c.callId });
}

export function rejectCall() {
  const c = cur();
  if (!c) return;
  if (c.callId) wsSend({ type: 'reject', callId: c.callId });
  releaseMedia();
  useCalls.setState((s) => ({ call: null, historyTick: s.historyTick + 1 }));
}

// Hang up — in a group call only for me (the others go on)
export function hangUp(text?: string) {
  const c = cur();
  if (!c || c.phase === 'ended') { if (c) useCalls.setState({ call: null }); return; }
  if (c.callId) wsSend({ type: 'end', callId: c.callId });
  const dur = c.connectedAt ? Math.round((Date.now() - c.connectedAt) / 1000) : null;
  const left = c.isGroup && joinedCount(c) > 1;
  finishCall(text || (dur != null ? `${left ? 'You left the call' : 'Call ended'} · ${fmtDur(dur)}` : 'Call cancelled'), 1200);
  // the server has not given the call an id yet: "calling" will end it (after finishCall's reset)
  if (!c.callId) pendingEnd = true;
}

// Add someone to the call (group call); the answer comes as add-result / member RINGING
export function addToCall(user: CallPeer): string | null {
  const c = cur();
  if (!c || !c.callId || (c.phase !== 'connected' && c.phase !== 'connecting')) return 'You can add people once the call is answered';
  if (c.members[user.id]) return `${user.username} is already in the call`;
  if (Object.keys(c.members).length + 1 >= MAX_CALL_PEOPLE) return `A call can have up to ${MAX_CALL_PEOPLE} people`;
  if (!wsSend({ type: 'add', callId: c.callId, to: user.id })) return 'Not connected';
  return null;
}

export function toggleMute() {
  const c = cur();
  if (!c?.localStream) return;
  const muted = !c.muted;
  c.localStream.getAudioTracks().forEach((t: any) => { t.enabled = !muted; });
  patch({ muted });
}

export function toggleCamera() {
  const c = cur();
  if (!c?.localStream || c.media !== 'video') return;
  const camOff = !c.camOff;
  c.localStream.getVideoTracks().forEach((t: any) => { t.enabled = !camOff; });
  patch({ camOff });
  if (c.callId) {
    for (const m of Object.values(c.members)) {
      if (m.state === 'JOINED') wsSend({ type: 'signal', callId: c.callId, to: m.id, data: { cam: !camOff } });
    }
  }
}

export function flipCamera() {
  const c = cur();
  if (canSwitchCamera && c?.localStream) switchCamera(c.localStream);
}

export function toggleSpeaker() {
  const c = cur();
  if (!c) return;
  callAudio.speaker(!c.speaker);
  patch({ speaker: !c.speaker });
}

// ─── connection (mounted once in the tabs) ──────────────────────────────────────────────────────
export function useCallConnection(enabled: boolean) {
  useEffect(() => {
    if (!enabled) return;
    let closed = false;
    let tries = 0;
    let retry: ReturnType<typeof setTimeout> | null = null;
    const setLive = (live: boolean) => { if (useCalls.getState().live !== live) useCalls.setState({ live }); };

    const again = () => {
      if (closed || retry) return;
      tries += 1;
      retry = setTimeout(() => { retry = null; void connect(); }, Math.min(20000, 1500 * tries));
    };
    const connect = async () => {
      if (closed || ws || typeof WebSocket === 'undefined') return;
      try {
        const res = await apiRequest<{ ticket: string }>('/calls/ws-ticket', { method: 'POST' });
        if (closed || !res.data?.ticket) { again(); return; }
        const sock = new WebSocket(`${WS_URL}/calls/ws?ticket=${encodeURIComponent(res.data.ticket)}&device=${DEVICE}`);
        ws = sock;
        sock.onopen = () => { tries = 0; setLive(true); void useCalls.getState().loadUsers(); };
        sock.onmessage = (e) => {
          let m: any;
          try { m = JSON.parse(String(e.data)); } catch { return; }
          if (m && typeof m.type === 'string') onServer(m);
        };
        sock.onclose = () => {
          if (ws === sock) ws = null;
          setLive(false);
          again();
        };
        sock.onerror = () => undefined;
      } catch {
        again();
      }
    };

    void useCalls.getState().loadUsers();
    void useCalls.getState().loadMissed();
    void connect();

    // Online / Busy of the others is kept current by the server's presence events; a slow reload
    // as a backup (and the missed count)
    const poll = setInterval(() => {
      void useCalls.getState().loadUsers();
      void useCalls.getState().loadMissed();
    }, 60000);

    // Back from the background: reconnect at once if the phone dropped the connection.
    // (The connection stays open in the background, so a call can still ring for a while.)
    const sub = AppState.addEventListener('change', (s) => {
      if (s === 'active') {
        if (retry) { clearTimeout(retry); retry = null; }
        void connect();
        void useCalls.getState().loadUsers();
      }
    });

    return () => {
      closed = true;
      clearInterval(poll);
      sub.remove();
      if (retry) clearTimeout(retry);
      const c = cur();
      if (c && c.phase !== 'ended') hangUp();
      releaseMedia();
      if (ws) { ws.onclose = null; ws.close(); ws = null; }
      useCalls.setState({ live: false, users: [], usersLoaded: false, presence: {}, missed: 0, call: null });
    };
  }, [enabled]);
}
