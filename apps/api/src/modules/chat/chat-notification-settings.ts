import { sql as pgSql } from '@pb/database';
import { AppError } from '../../common/errors.js';
import { ensureChatTables } from './chat.db.js';

// Notification settings of a chat user (ledger), set in the app (Profile → Notifications).
// No row = every default below (all on, sound on, preview on, nothing muted, no DND), so users who
// never open the screen keep getting notifications exactly as before.
export interface NotificationSettings {
  enabled: boolean;       // master switch: no notifications at all when off
  mobilePush: boolean;    // push to the phone
  desktop: boolean;       // browser notification on the web build (shown by the app itself)
  messages: boolean;      // new message from Admin
  entries: boolean;       // entry accepted / rejected
  results: boolean;       // result declared
  sound: boolean;         // sound with the notification
  preview: boolean;       // show the message text in the notification
  muteAdmin: boolean;     // mute the Admin chat
  muteResult: boolean;    // mute the Result chat
  dndEnabled: boolean;    // Do Not Disturb between dndFrom and dndTo (India time)
  dndFrom: string;        // HH:MM
  dndTo: string;          // HH:MM
}

export type NotificationKind = 'message' | 'entry' | 'result';

export const DEFAULT_NOTIFICATION_SETTINGS: NotificationSettings = {
  enabled: true, mobilePush: true, desktop: false,
  messages: true, entries: true, results: true,
  sound: true, preview: true,
  muteAdmin: false, muteResult: false,
  dndEnabled: false, dndFrom: '23:00', dndTo: '08:00',
};

const BOOL_KEYS = ['enabled', 'mobilePush', 'desktop', 'messages', 'entries', 'results', 'sound', 'preview', 'muteAdmin', 'muteResult', 'dndEnabled'] as const;
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

type Row = {
  enabled: boolean; mobile_push: boolean; desktop: boolean; messages: boolean; entries: boolean; results: boolean;
  sound: boolean; preview: boolean; mute_admin: boolean; mute_result: boolean;
  dnd_enabled: boolean; dnd_from: string; dnd_to: string;
};

const fromRow = (r: Row): NotificationSettings => ({
  enabled: r.enabled, mobilePush: r.mobile_push, desktop: r.desktop,
  messages: r.messages, entries: r.entries, results: r.results,
  sound: r.sound, preview: r.preview,
  muteAdmin: r.mute_admin, muteResult: r.mute_result,
  dndEnabled: r.dnd_enabled, dndFrom: r.dnd_from, dndTo: r.dnd_to,
});

export async function getNotificationSettings(ledgerId: number): Promise<NotificationSettings> {
  await ensureChatTables();
  const [r] = await pgSql<Row[]>`
    SELECT enabled, mobile_push, desktop, messages, entries, results, sound, preview,
           mute_admin, mute_result, dnd_enabled, dnd_from, dnd_to
    FROM chat_notification_settings WHERE ledger_id = ${ledgerId}`;
  return r ? fromRow(r) : { ...DEFAULT_NOTIFICATION_SETTINGS };
}

// Saves only the fields sent (the rest stay as they were)
export async function saveNotificationSettings(ledgerId: number, body: Record<string, unknown>): Promise<NotificationSettings> {
  const next = { ...(await getNotificationSettings(ledgerId)) };
  for (const k of BOOL_KEYS) {
    if (body[k] === undefined) continue;
    if (typeof body[k] !== 'boolean') throw new AppError(`${k} must be true or false`, 400, 'VALIDATION_ERROR');
    next[k] = body[k] as boolean;
  }
  for (const k of ['dndFrom', 'dndTo'] as const) {
    if (body[k] === undefined) continue;
    if (typeof body[k] !== 'string' || !TIME_RE.test(body[k] as string)) {
      throw new AppError('Time must be HH:MM (00:00 – 23:59)', 400, 'VALIDATION_ERROR');
    }
    next[k] = body[k] as string;
  }
  await pgSql`
    INSERT INTO chat_notification_settings
      (ledger_id, enabled, mobile_push, desktop, messages, entries, results, sound, preview,
       mute_admin, mute_result, dnd_enabled, dnd_from, dnd_to, updated_at)
    VALUES (${ledgerId}, ${next.enabled}, ${next.mobilePush}, ${next.desktop}, ${next.messages}, ${next.entries},
            ${next.results}, ${next.sound}, ${next.preview}, ${next.muteAdmin}, ${next.muteResult},
            ${next.dndEnabled}, ${next.dndFrom}, ${next.dndTo}, NOW())
    ON CONFLICT (ledger_id) DO UPDATE SET
      enabled = EXCLUDED.enabled, mobile_push = EXCLUDED.mobile_push, desktop = EXCLUDED.desktop,
      messages = EXCLUDED.messages, entries = EXCLUDED.entries, results = EXCLUDED.results,
      sound = EXCLUDED.sound, preview = EXCLUDED.preview,
      mute_admin = EXCLUDED.mute_admin, mute_result = EXCLUDED.mute_result,
      dnd_enabled = EXCLUDED.dnd_enabled, dnd_from = EXCLUDED.dnd_from, dnd_to = EXCLUDED.dnd_to,
      updated_at = NOW()`;
  return next;
}

// Minutes since midnight, India time (whatever the server's own timezone is)
function indiaMinutesNow(now = new Date()): number {
  const parts = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit', hour12: false })
    .formatToParts(now);
  const h = Number(parts.find(p => p.type === 'hour')?.value) % 24;
  const m = Number(parts.find(p => p.type === 'minute')?.value);
  return h * 60 + m;
}
const toMinutes = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));

// DND window, may cross midnight (23:00 → 08:00). Same from and to = the whole day.
export function inDnd(s: NotificationSettings, now = new Date()): boolean {
  if (!s.dndEnabled) return false;
  const cur = indiaMinutesNow(now);
  const from = toMinutes(s.dndFrom);
  const to = toMinutes(s.dndTo);
  if (from === to) return true;
  return from < to ? cur >= from && cur < to : cur >= from || cur < to;
}

// Should this kind of notification reach the user at all (any channel)?
export function wantsNotification(s: NotificationSettings, kind: NotificationKind): boolean {
  if (!s.enabled) return false;
  if (kind === 'message') return s.messages && !s.muteAdmin;
  if (kind === 'entry') return s.entries;
  return s.results && !s.muteResult;
}

// Text shown instead of the real one when Preview is off
export const HIDDEN_PREVIEW: Record<NotificationKind, string> = {
  message: 'You have a new message',
  entry: 'Your entry status has changed',
  result: 'A result has been declared',
};
