import { useEffect, useRef } from 'react';
import { AppState, Platform } from 'react-native';
import { create } from 'zustand';
import { apiRequest } from '../api/client';
import type { AdminChatUser } from '../api/types';
import { CHAT_LIVE_POLL_MS, CHAT_POLL_MS, WS_URL } from '../config';
import { success } from '../utils/haptics';

// Admin chat with the chat-app users (the same /chat-admin API and live WebSocket as the CRM's
// Chat Users page). Only DEVELOPER / SUPER ADMIN / ADMIN — the API refuses every other role.

const norm = (role?: string | null) => String(role || '').toUpperCase().replace(/_/g, ' ').trim();
export const isChatAdmin = (role?: string | null) => ['DEVELOPER', 'SUPER ADMIN', 'ADMIN'].includes(norm(role));

// Live events from the API: a user's new / edited / deleted message, an entry, "typing"
export type AdminChatEvent = { type: 'message' | 'entry' | 'typing'; ledgerId: number; messageId?: number; sender?: 'USER' | 'ADMIN' };
type Listener = (ev: AdminChatEvent) => void;
const listeners = new Set<Listener>();

export function useAdminChatEvent(fn: Listener) {
  const ref = useRef(fn);
  ref.current = fn;
  useEffect(() => {
    const l: Listener = (ev) => ref.current(ev);
    listeners.add(l);
    return () => { listeners.delete(l); };
  }, []);
}

interface AdminChatState {
  users: AdminChatUser[];
  loaded: boolean;
  error: string | null;
  live: boolean;
  // users typing right now: ledgerId → shown until (ms)
  typing: Record<number, number>;
  loadUsers: () => Promise<void>;
}

export const useAdminChat = create<AdminChatState>((set, get) => ({
  users: [],
  loaded: false,
  error: null,
  live: false,
  typing: {},
  loadUsers: async () => {
    try {
      const res = await apiRequest<AdminChatUser[]>('/chat-admin/users?onlyActive=true');
      const wasLoaded = get().loaded;
      const before = totalUnread(get().users);
      const users = res.data || [];
      set({ users, loaded: true, error: null });
      // a new unread message from a user (not the first load): a short vibration
      if (wasLoaded && totalUnread(users) > before) success();
    } catch (err: any) {
      set({ loaded: true, error: err?.message || 'Failed to load chats' });
    }
  },
}));

export const totalUnread = (users: AdminChatUser[]) => users.reduce((n, u) => n + (u.unread || 0), 0);

// Several events close together (e.g. 5 quick messages) → one list refresh
let refreshTimer: ReturnType<typeof setTimeout> | null = null;
export function refreshAdminChatSoon(ms = 300) {
  if (refreshTimer) clearTimeout(refreshTimer);
  refreshTimer = setTimeout(() => { refreshTimer = null; void useAdminChat.getState().loadUsers(); }, ms);
}

const typingTimers = new Map<number, ReturnType<typeof setTimeout>>();
function setTyping(ledgerId: number, on: boolean) {
  const old = typingTimers.get(ledgerId);
  if (old) clearTimeout(old);
  typingTimers.delete(ledgerId);
  const t = { ...useAdminChat.getState().typing };
  if (on) t[ledgerId] = Date.now() + 5000; else delete t[ledgerId];
  useAdminChat.setState({ typing: t });
  // the user's app repeats the signal every ~3 s while typing: no signal for 5 s = stopped
  if (on) typingTimers.set(ledgerId, setTimeout(() => setTyping(ledgerId, false), 5000));
}

// Mounted once in the tabs (signed in as an admin role): the chat list, the live connection
// (one-time ticket → WebSocket), and a slow refresh as a backup
export function useAdminChatConnection(enabled: boolean) {
  useEffect(() => {
    if (!enabled) return;
    let ws: WebSocket | null = null;
    let closed = false;
    let tries = 0;
    let retry: ReturnType<typeof setTimeout> | null = null;
    const setLive = (live: boolean) => { if (useAdminChat.getState().live !== live) useAdminChat.setState({ live }); };

    const again = () => {
      if (closed || retry) return;
      tries += 1;
      retry = setTimeout(() => { retry = null; void connect(); }, Math.min(30000, 2000 * tries));
    };
    const connect = async () => {
      if (closed || ws || typeof WebSocket === 'undefined') return;
      try {
        const res = await apiRequest<{ ticket: string }>('/chat-admin/ws-ticket', { method: 'POST' });
        if (closed || !res.data?.ticket) { again(); return; }
        const sock = new WebSocket(`${WS_URL}/chat-admin/ws?ticket=${encodeURIComponent(res.data.ticket)}`);
        ws = sock;
        sock.onopen = () => { tries = 0; setLive(true); };
        sock.onmessage = (e) => {
          let ev: any;
          try { ev = JSON.parse(String(e.data)); } catch { return; }
          if (!Number.isInteger(ev?.ledgerId)) return;
          if (ev.type === 'typing') {
            if (ev.sender === 'USER') setTyping(ev.ledgerId, true);
            return;
          }
          if (ev.type !== 'message' && ev.type !== 'entry') return;
          if (ev.type === 'message' && ev.sender === 'USER') setTyping(ev.ledgerId, false);
          listeners.forEach((l) => l(ev));
          refreshAdminChatSoon();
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
    const disconnect = () => {
      if (retry) clearTimeout(retry);
      retry = null;
      if (ws) { ws.onclose = null; ws.close(); ws = null; }
      setLive(false);
    };

    void useAdminChat.getState().loadUsers();
    void connect();

    // backup refresh: every 15 s while not live, once a minute while live
    let last = Date.now();
    const poll = setInterval(() => {
      const now = Date.now();
      if (useAdminChat.getState().live && now - last < CHAT_LIVE_POLL_MS) return;
      last = now;
      void useAdminChat.getState().loadUsers();
    }, CHAT_POLL_MS);

    // phone: closed in the background, opened again (and refreshed) on return; web: stays open
    const sub = AppState.addEventListener('change', (s) => {
      if (s === 'active') { void connect(); refreshAdminChatSoon(0); } else if (Platform.OS !== 'web') disconnect();
    });

    return () => {
      closed = true;
      clearInterval(poll);
      sub.remove();
      disconnect();
      useAdminChat.setState({ users: [], loaded: false, error: null, typing: {} });
    };
  }, [enabled]);
}
