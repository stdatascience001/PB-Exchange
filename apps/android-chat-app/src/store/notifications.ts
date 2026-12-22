import { Platform } from 'react-native';
import { create } from 'zustand';
import { apiRequest } from '../api/client';
import type { NotificationSettings } from '../api/types';

// Notification settings (Profile → Notifications). Kept on the server: it decides the phone push
// with them. The app uses them too, for the sound of a push that arrives while the app is open and
// for the browser (desktop) notification on the web build.

export type NotificationKind = 'message' | 'entry' | 'result';

export const DEFAULT_SETTINGS: NotificationSettings = {
  enabled: true, mobilePush: true, desktop: false,
  messages: true, entries: true, results: true,
  sound: true, preview: true,
  muteAdmin: false, muteResult: false,
  dndEnabled: false, dndFrom: '23:00', dndTo: '08:00',
};

interface NotifState {
  settings: NotificationSettings;
  loaded: boolean;
  load: () => Promise<void>;
  // saves the changed fields; the screen shows the change at once and goes back if saving fails
  save: (patch: Partial<NotificationSettings>) => Promise<void>;
}

export const useNotificationSettings = create<NotifState>((set, get) => ({
  settings: { ...DEFAULT_SETTINGS },
  loaded: false,

  load: async () => {
    try {
      const res = await apiRequest<NotificationSettings>('/chat/notification-settings');
      if (res.data) set({ settings: { ...DEFAULT_SETTINGS, ...res.data }, loaded: true });
    } catch { /* keeps the last known settings */ }
  },

  save: async (patch) => {
    const before = get().settings;
    set({ settings: { ...before, ...patch } });
    try {
      const res = await apiRequest<NotificationSettings>('/chat/notification-settings', { method: 'PUT', body: patch });
      if (res.data) set({ settings: { ...DEFAULT_SETTINGS, ...res.data }, loaded: true });
    } catch (err) {
      set({ settings: before });
      throw err;
    }
  },
}));

// ---- same rules as the server (chat-notification-settings.ts) --------------------------------
function indiaMinutesNow(): number {
  try {
    const parts = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit', hour12: false })
      .formatToParts(new Date());
    const h = Number(parts.find((p) => p.type === 'hour')?.value) % 24;
    const m = Number(parts.find((p) => p.type === 'minute')?.value);
    if (Number.isFinite(h) && Number.isFinite(m)) return h * 60 + m;
  } catch { /* no Intl time zones on this device */ }
  // India is UTC+5:30 all year
  const d = new Date();
  return (d.getUTCHours() * 60 + d.getUTCMinutes() + 330) % 1440;
}
const toMinutes = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));

export function inDnd(s: NotificationSettings): boolean {
  if (!s.dndEnabled) return false;
  const cur = indiaMinutesNow();
  const from = toMinutes(s.dndFrom);
  const to = toMinutes(s.dndTo);
  if (from === to) return true;
  return from < to ? cur >= from && cur < to : cur >= from || cur < to;
}

export function wantsNotification(s: NotificationSettings, kind: NotificationKind): boolean {
  if (!s.enabled) return false;
  if (kind === 'message') return s.messages && !s.muteAdmin;
  if (kind === 'entry') return s.entries;
  return s.results && !s.muteResult;
}

// ---- Desktop (browser) notifications, web build only -----------------------------------------
const WebNotification: any = Platform.OS === 'web' ? (globalThis as any).Notification : undefined;

export const desktopSupported = () => !!WebNotification;
export const desktopPermission = (): 'granted' | 'denied' | 'default' | 'unsupported' =>
  WebNotification ? WebNotification.permission : 'unsupported';

export async function requestDesktopPermission(): Promise<boolean> {
  if (!WebNotification) return false;
  if (WebNotification.permission === 'granted') return true;
  try {
    return (await WebNotification.requestPermission()) === 'granted';
  } catch {
    return false;
  }
}

// Shown while the app's tab is open in the browser but not in front (the stream brings the event)
export function showDesktopNotification(kind: NotificationKind, title: string, body: string) {
  if (!WebNotification || WebNotification.permission !== 'granted') return;
  const s = useNotificationSettings.getState().settings;
  if (!s.desktop || !wantsNotification(s, kind) || inDnd(s)) return;
  if (typeof document !== 'undefined' && !document.hidden) return;
  try {
    const n = new WebNotification(title, { body, silent: !s.sound, tag: `pbchat-${kind}` });
    n.onclick = () => { try { window.focus(); n.close(); } catch { /* ignore */ } };
  } catch { /* browser refused */ }
}
