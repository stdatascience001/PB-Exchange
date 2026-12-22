import { useEffect, useRef } from 'react';
import { AppState } from 'react-native';
import EventSource from 'react-native-sse';
import { refreshSession } from '../api/client';
import { API_URL } from '../config';
import { useAuth } from '../store/auth';

// Live updates: the API's /chat/stream (Redis pub/sub behind it) tells the app when one of its
// entries was accepted / rejected or a message came in. Screens also refresh on their own timers,
// so a dropped stream only makes updates a little slower.

export type ChatEventMsg =
  | { type: 'entry'; batchId: number; status: string }
  | { type: 'message'; messageId: number; sender: 'USER' | 'ADMIN'; thread?: 'admin' | 'result' };

type Listener = (ev: ChatEventMsg) => void;
const listeners = new Set<Listener>();

export function useChatEvent(fn: Listener) {
  const ref = useRef(fn);
  ref.current = fn;
  useEffect(() => {
    const l: Listener = (ev) => ref.current(ev);
    listeners.add(l);
    return () => { listeners.delete(l); };
  }, []);
}

// Mounted once (signed in): keeps the stream open while the app is in the foreground
export function useChatStream() {
  const accessToken = useAuth((s) => s.accessToken);

  useEffect(() => {
    if (!accessToken) return;
    let es: EventSource<'chat' | 'ready'> | null = null;
    let retry: ReturnType<typeof setTimeout> | null = null;
    let closed = false;

    const open = () => {
      if (closed || es) return;
      es = new EventSource<'chat' | 'ready'>(`${API_URL}/chat/stream`, {
        headers: { Authorization: `Bearer ${useAuth.getState().accessToken}` },
        pollingInterval: 0,
      });
      es.addEventListener('chat', (e) => {
        try {
          const ev = JSON.parse((e as any).data || '{}');
          listeners.forEach((l) => l(ev));
        } catch { /* ignore */ }
      });
      es.addEventListener('error', (e: any) => {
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
    };

    open();
    const sub = AppState.addEventListener('change', (s) => {
      if (s === 'active') open();
      else close();
    });
    return () => {
      closed = true;
      sub.remove();
      close();
    };
  }, [accessToken]);
}
