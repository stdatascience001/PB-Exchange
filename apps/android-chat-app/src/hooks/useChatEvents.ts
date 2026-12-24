import { useEffect, useRef } from 'react';
import { AppState, Platform } from 'react-native';
import EventSource from 'react-native-sse';
import { create } from 'zustand';
import { refreshSession } from '../api/client';
import { API_URL, LIVE_POLL_MS } from '../config';
import { useAuth } from '../store/auth';

// Live updates: the API's /chat/stream (Redis pub/sub behind it) tells the app when one of its
// entries was accepted / rejected or a message came in. Screens also refresh on their own timers,
// so a dropped stream only makes updates a little slower.

export type ChatEventMsg =
  | { type: 'entry'; batchId: number; status: string }
  // change: an existing message was edited / deleted (not a new one)
  | { type: 'message'; messageId: number; sender: 'USER' | 'ADMIN'; thread?: 'admin' | 'result'; change?: 'edit' | 'delete' }
  // an admin is typing a message in the Admin chat
  | { type: 'typing'; sender: 'USER' | 'ADMIN' }
  // inside the app only: a conversation was marked as read (the Chat tab badge updates)
  | { type: 'read' }
  // an admin deleted this user's Admin chat
  | { type: 'cleared' };

type Listener = (ev: ChatEventMsg) => void;
const listeners = new Set<Listener>();

// Is the live stream connected right now? (screens then refresh on the slow LIVE_POLL_MS timer)
export const useStreamLive = create<{ live: boolean }>(() => ({ live: false }));
const setLive = (live: boolean) => { if (useStreamLive.getState().live !== live) useStreamLive.setState({ live }); };

// A refresh timer for a screen: runs every `ms` while the live stream is down, but only once per
// LIVE_POLL_MS while it is connected (the stream brings changes right away). Returns the stop
// function. The stream going up / down never fires an extra refresh by itself.
export function startPoll(load: () => unknown, ms: number): () => void {
  let last = Date.now();
  const t = setInterval(() => {
    const now = Date.now();
    if (useStreamLive.getState().live && now - last < LIVE_POLL_MS) return;
    last = now;
    void load();
  }, ms);
  return () => clearInterval(t);
}

// An event from inside the app (not from the server), e.g. { type: 'read' }
export function emitChatEvent(ev: ChatEventMsg) {
  listeners.forEach((l) => l(ev));
}

export function useChatEvent(fn: Listener) {
  const ref = useRef(fn);
  ref.current = fn;
  useEffect(() => {
    const l: Listener = (ev) => ref.current(ev);
    listeners.add(l);
    return () => { listeners.delete(l); };
  }, []);
}

// The server sends "ping" every 25 s; nothing for this long = the stream is dead (closed by the
// server / network without an error), so it is opened again
const STREAM_SILENT_MS = 70_000;

// Mounted once (signed in): keeps the stream open while the app is in the foreground
export function useChatStream() {
  const accessToken = useAuth((s) => s.accessToken);

  useEffect(() => {
    if (!accessToken) return;
    let es: EventSource<'chat' | 'ready' | 'ping'> | null = null;
    let retry: ReturnType<typeof setTimeout> | null = null;
    let closed = false;
    let lastSeen = Date.now();
    const seen = () => { lastSeen = Date.now(); setLive(true); };

    const open = () => {
      if (closed || es) return;
      lastSeen = Date.now();
      es = new EventSource<'chat' | 'ready' | 'ping'>(`${API_URL}/chat/stream`, {
        headers: { Authorization: `Bearer ${useAuth.getState().accessToken}` },
        pollingInterval: 0,
      });
      es.addEventListener('open', seen);
      es.addEventListener('ready', seen);
      es.addEventListener('ping', seen);
      es.addEventListener('chat', (e) => {
        seen();
        try {
          const ev = JSON.parse((e as any).data || '{}');
          listeners.forEach((l) => l(ev));
        } catch { /* ignore */ }
      });
      es.addEventListener('error', (e: any) => {
        setLive(false);
        es?.close();
        es = null;
        if (closed) return;
        // an expired access token: get a new one, then reconnect
        if (e?.xhrStatus === 401) void refreshSession();
        retry = setTimeout(open, 5000);
      });
    };
    const close = () => {
      if (retry) clearTimeout(retry);
      retry = null;
      es?.removeAllEventListeners();
      es?.close();
      es = null;
      setLive(false);
    };

    // a stream that went quiet (ended without an error): drop it and open a new one
    const watchdog = setInterval(() => {
      if (closed || !es || Date.now() - lastSeen < STREAM_SILENT_MS) return;
      close();
      open();
    }, 15_000);

    open();
    // Phone: the stream is closed while the app is in the background (push notifications cover
    // that time). Web: it stays open while the tab is hidden / behind another window — the desktop
    // notifications need it then, and closing it made a new stream at every window switch.
    const sub = AppState.addEventListener('change', (s) => {
      if (s === 'active') open();
      else if (Platform.OS !== 'web') close();
    });
    return () => {
      closed = true;
      clearInterval(watchdog);
      sub.remove();
      close();
    };
  }, [accessToken]);
}
