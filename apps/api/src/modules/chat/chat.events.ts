import { sql as pgSql } from '@pb/database';
import { redisPublisher } from '../../config/redisPubSub.js';
import { getNotificationSettings, inDnd, wantsNotification, HIDDEN_PREVIEW, NotificationKind } from './chat-notification-settings.js';

// Live updates for the chat app. Every change publishes a small event on one Redis channel; each
// API process forwards it to its own open streams (GET /chat/stream). With Redis down nothing
// breaks: the app and the admin page refresh on their own timers as well.
export const CHAT_EVENTS_CHANNEL = 'chat:events';

export type ChatEvent =
  | { type: 'entry'; ledgerId: number; batchId: number; status: string }
  // thread: 'result' for a result message (the app's desktop notification tells them apart)
  // change: an existing message was edited / deleted (no "new message" notification for it)
  | { type: 'message'; ledgerId: number; messageId: number; sender: 'USER' | 'ADMIN'; thread?: 'admin' | 'result'; change?: 'edit' | 'delete' }
  // the user is typing in the Admin chat (shown as "typing…" on the CRM's Chat Users page)
  | { type: 'typing'; ledgerId: number; sender: 'USER' | 'ADMIN' }
  // an admin deleted the user's Admin chat (the app and admin pages reload the conversation)
  | { type: 'cleared'; ledgerId: number };

export function publishChatEvent(event: ChatEvent) {
  redisPublisher.publish(CHAT_EVENTS_CHANNEL, JSON.stringify({ ...event, at: Date.now() })).catch((err) => {
    console.warn('[Chat] Redis publish warning:', err?.message || err);
  });
}

// Push notification to the ledger's phone (Expo push service), best effort: a failure never
// stops the action that caused it. CHAT_PUSH_DISABLED=true turns it off.
// The user's own Notification settings (Profile → Notifications) decide per kind: all off, mobile
// push off, that kind off, chat muted or Do Not Disturb time = no push; Sound off = silent push;
// Preview off = a plain text in place of the message.
export async function pushToLedger(
  ledgerId: number, title: string, body: string, data: Record<string, unknown> = {}, kind: NotificationKind = 'message',
) {
  if (process.env.CHAT_PUSH_DISABLED === 'true') return;
  try {
    const prefs = await getNotificationSettings(ledgerId);
    if (!prefs.mobilePush || !wantsNotification(prefs, kind) || inDnd(prefs)) return;
    if (!prefs.preview) body = HIDDEN_PREVIEW[kind];
    const rows = await pgSql<Array<{ push_token: string }>>`
      SELECT push_token FROM chat_sessions
      WHERE ledger_id = ${ledgerId} AND revoked_at IS NULL AND push_token IS NOT NULL AND expires_at > NOW()`;
    const tokens = rows.map(r => r.push_token).filter(t => /^ExponentPushToken\[.+\]$|^ExpoPushToken\[.+\]$/.test(t));
    if (tokens.length === 0) return;
    const res = await fetch('https://exp.host/--/api/v2/push/send', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      // channelId 'silent' is the app's no-sound Android channel (push.ts)
      body: JSON.stringify(tokens.map(to => ({
        to, title, body, data: { ...data, kind }, priority: 'high',
        sound: prefs.sound ? 'default' : null,
        channelId: prefs.sound ? 'default' : 'silent',
      }))),
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) console.warn('[Chat] Push send warning:', res.status);
  } catch (err: any) {
    console.warn('[Chat] Push send warning:', err?.message || err);
  }
}
