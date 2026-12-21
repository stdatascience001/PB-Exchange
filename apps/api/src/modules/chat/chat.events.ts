import { sql as pgSql } from '@pb/database';
import { redisPublisher } from '../../config/redisPubSub.js';

// Live updates for the chat app. Every change publishes a small event on one Redis channel; each
// API process forwards it to its own open streams (GET /chat/stream). With Redis down nothing
// breaks: the app and the admin page refresh on their own timers as well.
export const CHAT_EVENTS_CHANNEL = 'chat:events';

export type ChatEvent =
  | { type: 'entry'; ledgerId: number; batchId: number; status: string }
  | { type: 'message'; ledgerId: number; messageId: number; sender: 'USER' | 'ADMIN' };

export function publishChatEvent(event: ChatEvent) {
  redisPublisher.publish(CHAT_EVENTS_CHANNEL, JSON.stringify({ ...event, at: Date.now() })).catch((err) => {
    console.warn('[Chat] Redis publish warning:', err?.message || err);
  });
}

// Push notification to the ledger's phone (Expo push service), best effort: a failure never
// stops the action that caused it. CHAT_PUSH_DISABLED=true turns it off.
export async function pushToLedger(ledgerId: number, title: string, body: string, data: Record<string, unknown> = {}) {
  if (process.env.CHAT_PUSH_DISABLED === 'true') return;
  try {
    const rows = await pgSql<Array<{ push_token: string }>>`
      SELECT push_token FROM chat_sessions
      WHERE ledger_id = ${ledgerId} AND revoked_at IS NULL AND push_token IS NOT NULL AND expires_at > NOW()`;
    const tokens = rows.map(r => r.push_token).filter(t => /^ExponentPushToken\[.+\]$|^ExpoPushToken\[.+\]$/.test(t));
    if (tokens.length === 0) return;
    const res = await fetch('https://exp.host/--/api/v2/push/send', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify(tokens.map(to => ({ to, title, body, data, sound: 'default', priority: 'high' }))),
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) console.warn('[Chat] Push send warning:', res.status);
  } catch (err: any) {
    console.warn('[Chat] Push send warning:', err?.message || err);
  }
}
