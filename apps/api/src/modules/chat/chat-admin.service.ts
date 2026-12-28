import { sql as pgSql } from '@pb/database';
import { UserSession } from '@pb/types';
import { AppError, NotFoundError } from '../../common/errors.js';
import { redis } from '../../config/redis.js';
import { TransactionService } from '../transactions/transaction.service.js';
import { ensureChatTables } from './chat.db.js';
import { discardMedia } from './chat-media.js';
import { loadBatches, ChatService } from './chat.service.js';
import { publishChatEvent, pushToLedger } from './chat.events.js';
import { onlineKey } from './chat-auth.middleware.js';
import { forgetChatSession } from './chat-auth.middleware.js';
import { isWhatsAppEntry, notifyWhatsAppEntry } from '../whatsapp/whatsapp.entries.js';

// Super Admin / Admin side of the chat app (web: Admin Reports → Chat Numbers / Chat Users).
//
// Accept turns a PENDING batch into a normal slip through TransactionService.createTransaction,
// signed in as the admin who accepts it — so every existing rule applies unchanged: shift
// cut-off for the admin's role, "result already declared", party Locked / deactive, party limit.
// The batch is claimed first (PENDING -> PROCESSING in one UPDATE) so two admins / a double click
// can't make two slips; the slip's idempotency key is the batch's, and a slip already made under
// that key is linked instead of made again.
const STALE_PROCESSING_MS = 2 * 60 * 1000;

const slipKey = (batchUid: string) => `chat-${batchUid}`;

async function actorName(user: UserSession): Promise<string> {
  return user.username || `USER-${user.userId}`;
}

export class ChatAdminService {
  static async listEntries(q: Record<string, unknown>) {
    await ensureChatTables();
    const date = typeof q.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(q.date) ? q.date : null;
    const shiftId = Number(q.shiftId) > 0 ? Number(q.shiftId) : null;
    const status = typeof q.status === 'string' && ['PENDING', 'ACCEPTED', 'REJECTED', 'CANCELLED', 'PROCESSING'].includes(q.status.toUpperCase())
      ? q.status.toUpperCase() : null;
    const search = typeof q.search === 'string' ? q.search.trim().slice(0, 60) : '';
    const where = pgSql`TRUE
      ${date ? pgSql`AND b.business_date = ${date}` : pgSql``}
      ${shiftId ? pgSql`AND b.shift_id = ${shiftId}` : pgSql``}
      ${status ? pgSql`AND b.status = ${status}` : pgSql``}
      ${search ? pgSql`AND (l.party_name ILIKE ${'%' + search + '%'} OR l.user_name ILIKE ${'%' + search + '%'})` : pgSql``}`;
    const rows: Array<Awaited<ReturnType<typeof loadBatches>>[number] & { whatsapp?: unknown }> = await loadBatches(where, 500);
    // Entries sent as WhatsApp group messages: who sent it, from which group, and the message
    const waIds = rows.filter(r => isWhatsAppEntry(r.batchUid)).map(r => r.id);
    if (waIds.length) {
      try {
        const wa = await pgSql<any[]>`
          SELECT m.entry_batch_id, m.sender_name, m.sender_jid, m.body, g.subject AS group_name
          FROM wa_messages m LEFT JOIN wa_groups g ON g.jid = m.group_jid
          WHERE m.entry_batch_id IN ${pgSql(waIds)} AND NOT m.from_me`;
        const byBatch = new Map(wa.map(w => [w.entry_batch_id, w]));
        for (const r of rows) {
          const w = byBatch.get(r.id);
          if (w) {
            r.whatsapp = {
              senderName: w.sender_name || '',
              phone: w.sender_jid ? String(w.sender_jid).split('@')[0].split(':')[0] : '',
              groupName: w.group_name || '',
              message: w.body || '',
            };
          }
        }
      } catch { /* WhatsApp tables not there: the rows show without it */ }
    }

    const [sum] = await pgSql<any[]>`
      SELECT
        COUNT(*) FILTER (WHERE b.status = 'PENDING')::int AS pending,
        COUNT(*) FILTER (WHERE b.status = 'ACCEPTED')::int AS accepted,
        COUNT(*) FILTER (WHERE b.status = 'REJECTED')::int AS rejected,
        COALESCE(SUM(b.total_amount) FILTER (WHERE b.status = 'PENDING'), 0) AS pending_amount,
        COALESCE(SUM(b.total_amount) FILTER (WHERE b.status = 'ACCEPTED'), 0) AS accepted_amount
      FROM chat_entry_batches b JOIN ledgers l ON l.id = b.ledger_id
      WHERE ${where}`;
    return {
      rows,
      summary: {
        pending: sum?.pending || 0,
        accepted: sum?.accepted || 0,
        rejected: sum?.rejected || 0,
        pendingAmount: parseFloat(sum?.pending_amount || '0'),
        acceptedAmount: parseFloat(sum?.accepted_amount || '0'),
      },
    };
  }

  // Count for the menu badge / new-entry sound (cheap, polled)
  static async pendingCount() {
    await ensureChatTables();
    const [r] = await pgSql<Array<{ n: number; last_id: number | null; unread: number }>>`
      SELECT (SELECT COUNT(*)::int FROM chat_entry_batches WHERE status = 'PENDING') AS n,
             (SELECT MAX(id) FROM chat_entry_batches) AS last_id,
             (SELECT COUNT(*)::int FROM chat_messages WHERE sender = 'USER' AND read_at IS NULL) AS unread`;
    return { pending: r?.n || 0, lastBatchId: r?.last_id || 0, unreadMessages: r?.unread || 0 };
  }

  static async accept(batchId: number, user: UserSession) {
    await ensureChatTables();
    const [claimed] = await pgSql<any[]>`
      UPDATE chat_entry_batches SET status = 'PROCESSING', last_error = NULL, updated_at = NOW()
      WHERE id = ${batchId}
        AND (status = 'PENDING' OR (status = 'PROCESSING' AND updated_at < NOW() - make_interval(secs => ${STALE_PROCESSING_MS / 1000})))
      RETURNING *`;
    if (!claimed) {
      const [b] = await pgSql<Array<{ status: string }>>`SELECT status FROM chat_entry_batches WHERE id = ${batchId}`;
      if (!b) throw new NotFoundError('Entry not found');
      throw new AppError(`This entry is already ${b.status.toLowerCase()}`, 409, 'ALREADY_DONE');
    }

    const by = await actorName(user);
    const giveBack = async (message: string) => {
      await pgSql`
        UPDATE chat_entry_batches SET status = 'PENDING', last_error = ${message.slice(0, 255)}, updated_at = NOW()
        WHERE id = ${batchId} AND status = 'PROCESSING'`;
    };

    try {
      // A slip already made for this batch (an earlier Accept that stopped half way)
      const [made] = await pgSql<Array<{ id: number }>>`
        SELECT id FROM transactions WHERE idempotency_key = ${slipKey(claimed.batch_uid)} AND status <> 'VOIDED' LIMIT 1`;
      let transactionId = made?.id;

      if (!transactionId) {
        // The slip goes into the shift's current cycle — refused once the shift has moved on to
        // another date than the one the user sent the numbers for
        const [shift] = await pgSql<Array<{ open_date: string; name: string }>>`
          SELECT open_date, name FROM shifts WHERE id = ${claimed.shift_id}`;
        if (!shift) throw new AppError('Shift not found', 404);
        if (shift.open_date !== claimed.business_date) {
          throw new AppError(`${shift.name} is now on ${shift.open_date}; this entry was for ${claimed.business_date}. Please reject it.`, 400, 'SHIFT_DATE_CHANGED');
        }
        const entries = await pgSql<Array<{ entry_type: string; number_value: string; amount: string }>>`
          SELECT entry_type, number_value, amount FROM chat_entries WHERE batch_id = ${batchId} ORDER BY id`;
        if (entries.length === 0) throw new AppError('This entry has no numbers', 400);

        const result: any = await TransactionService.createTransaction({
          shiftId: claimed.shift_id,
          partyId: claimed.ledger_id,
          idempotencyKey: slipKey(claimed.batch_uid),
          entries: entries.map(e => ({
            entryType: e.entry_type as any,
            numberValue: e.number_value,
            amount: parseFloat(e.amount),
          })),
        }, user);
        transactionId = result?.id;
        if (!transactionId) throw new AppError('Slip could not be created', 500);
      }

      await pgSql`
        UPDATE chat_entry_batches
        SET status = 'ACCEPTED', transaction_id = ${transactionId}, action_by = ${by}, action_at = NOW(),
            last_error = NULL, updated_at = NOW()
        WHERE id = ${batchId}`;
    } catch (err: any) {
      await giveBack(err?.message || 'Accept failed');
      throw err;
    }

    publishChatEvent({ type: 'entry', ledgerId: claimed.ledger_id, batchId, status: 'ACCEPTED' });
    // sent as a WhatsApp group message: "✅ accepted" in the group
    if (isWhatsAppEntry(claimed.batch_uid)) void notifyWhatsAppEntry(batchId);
    void pushToLedger(claimed.ledger_id, 'Entry accepted', `Your entry of ₹${parseFloat(claimed.total_amount)} has been accepted.`, { batchId, status: 'ACCEPTED' }, 'entry');
    const [b] = await loadBatches(pgSql`b.id = ${batchId}`, 1);
    return b;
  }

  static async reject(batchId: number, user: UserSession, reason: unknown) {
    await ensureChatTables();
    const text = typeof reason === 'string' ? reason.trim().slice(0, 255) : '';
    if (!text) throw new AppError('Please give a reason', 400);
    const by = await actorName(user);
    const [row] = await pgSql<any[]>`
      UPDATE chat_entry_batches
      SET status = 'REJECTED', reject_reason = ${text}, action_by = ${by}, action_at = NOW(), updated_at = NOW()
      WHERE id = ${batchId} AND status = 'PENDING'
      RETURNING ledger_id, total_amount, batch_uid`;
    if (!row) {
      const [b] = await pgSql<Array<{ status: string }>>`SELECT status FROM chat_entry_batches WHERE id = ${batchId}`;
      if (!b) throw new NotFoundError('Entry not found');
      throw new AppError(`This entry is already ${b.status.toLowerCase()}`, 409, 'ALREADY_DONE');
    }
    publishChatEvent({ type: 'entry', ledgerId: row.ledger_id, batchId, status: 'REJECTED' });
    // sent as a WhatsApp group message: "❌ rejected" with the reason in the group
    if (isWhatsAppEntry(row.batch_uid)) void notifyWhatsAppEntry(batchId);
    void pushToLedger(row.ledger_id, 'Entry rejected', `Your entry of ₹${parseFloat(row.total_amount)} was rejected: ${text}`, { batchId, status: 'REJECTED' }, 'entry');
    const [b] = await loadBatches(pgSql`b.id = ${batchId}`, 1);
    return b;
  }

  // ---- chat users (ledgers) ---------------------------------------------------------------

  static async listUsers(q: Record<string, unknown>) {
    await ensureChatTables();
    const search = typeof q.search === 'string' ? q.search.trim().slice(0, 60) : '';
    const onlyActive = q.onlyActive === 'true';
    const rows = await pgSql<any[]>`
      SELECT l.id, l.party_name, l.user_name, l.is_locked, l.chat_enabled, l.chat_must_change_password,
             (l.chat_password_hash IS NOT NULL) AS has_logged_in,
             s.last_seen_at, s.device, s.created_at AS session_at,
             (SELECT COUNT(*)::int FROM chat_messages m WHERE m.ledger_id = l.id AND m.sender = 'USER' AND m.read_at IS NULL) AS unread,
             (SELECT MAX(m.created_at) FROM chat_messages m WHERE m.ledger_id = l.id) AS last_message_at,
             (SELECT COUNT(*)::int FROM chat_entry_batches b WHERE b.ledger_id = l.id AND b.status = 'PENDING') AS pending,
             lm.sender AS lm_sender, lm.body AS lm_body, lm.kind AS lm_kind, lm.deleted_at AS lm_deleted_at, lm.created_at AS lm_created_at
      FROM ledgers l
      -- the last message of the Admin chat (not the automatic Result messages), for the list preview
      LEFT JOIN LATERAL (
        SELECT m.sender, m.body, m.kind, m.deleted_at, m.created_at FROM chat_messages m
        WHERE m.ledger_id = l.id AND NOT (m.sender = 'ADMIN' AND m.sender_name = 'Result')
        ORDER BY m.id DESC LIMIT 1
      ) lm ON TRUE
      LEFT JOIN LATERAL (
        SELECT last_seen_at, device, created_at FROM chat_sessions cs
        WHERE cs.ledger_id = l.id AND cs.revoked_at IS NULL AND cs.expires_at > NOW()
        ORDER BY cs.last_seen_at DESC LIMIT 1
      ) s ON TRUE
      WHERE l.deleted_at IS NULL AND l.user_name IS NOT NULL AND TRIM(l.user_name) <> ''
        ${search ? pgSql`AND (l.party_name ILIKE ${'%' + search + '%'} OR l.user_name ILIKE ${'%' + search + '%'})` : pgSql``}
        ${onlyActive ? pgSql`AND (l.chat_password_hash IS NOT NULL OR EXISTS (SELECT 1 FROM chat_messages m WHERE m.ledger_id = l.id))` : pgSql``}
      ORDER BY last_message_at DESC NULLS LAST, s.last_seen_at DESC NULLS LAST, l.party_name ASC
      LIMIT 500`;

    // Online = the app called the API within the last 90 s (Redis); without Redis, the session's
    // last seen (written once a minute) is used.
    let online = new Set<number>();
    try {
      if (rows.length) {
        const vals = await redis.mget(...rows.map(r => onlineKey(r.id)));
        online = new Set(rows.filter((_, i) => vals[i]).map(r => r.id));
      }
    } catch {
      online = new Set(rows.filter(r => r.last_seen_at && Date.now() - new Date(r.last_seen_at).getTime() < 2 * 60 * 1000).map(r => r.id));
    }

    return rows.map(r => ({
      ledgerId: r.id,
      partyName: r.party_name,
      userName: r.user_name,
      isLocked: r.is_locked,
      chatEnabled: r.chat_enabled,
      mustChangePassword: r.chat_must_change_password,
      hasLoggedIn: r.has_logged_in,
      isOnline: online.has(r.id),
      lastSeenAt: r.last_seen_at ? new Date(r.last_seen_at).toISOString() : null,
      device: r.device,
      unread: r.unread,
      pending: r.pending,
      lastMessageAt: r.last_message_at ? new Date(r.last_message_at).toISOString() : null,
      // Admin chat's last message (staff app chat list): text cut short, kind for voice / photo
      lastMessage: r.lm_sender ? {
        sender: r.lm_sender as 'USER' | 'ADMIN',
        body: r.lm_deleted_at ? 'This message was deleted' : String(r.lm_body ?? '').slice(0, 120),
        kind: (r.lm_kind === 'voice' || r.lm_kind === 'image' ? r.lm_kind : 'text') as 'text' | 'voice' | 'image',
        deleted: !!r.lm_deleted_at,
        createdAt: new Date(r.lm_created_at).toISOString(),
      } : null,
    }));
  }

  static async setChatEnabled(ledgerId: number, enabled: boolean) {
    await ensureChatTables();
    const rows = await pgSql`UPDATE ledgers SET chat_enabled = ${enabled} WHERE id = ${ledgerId} AND deleted_at IS NULL RETURNING id`;
    if (rows.length === 0) throw new NotFoundError('Ledger not found');
    if (!enabled) await this.logoutAll(ledgerId);
    return { ledgerId, chatEnabled: enabled };
  }

  // Next chat login goes back to the ledger's own password (Ledger Update → Password)
  static async resetPassword(ledgerId: number) {
    await ensureChatTables();
    const rows = await pgSql`
      UPDATE ledgers SET chat_password_hash = NULL, chat_must_change_password = FALSE
      WHERE id = ${ledgerId} AND deleted_at IS NULL RETURNING id`;
    if (rows.length === 0) throw new NotFoundError('Ledger not found');
    await this.logoutAll(ledgerId);
    return { ledgerId, reset: true };
  }

  static async logoutAll(ledgerId: number) {
    const rows = await pgSql<Array<{ sid: string }>>`
      UPDATE chat_sessions SET revoked_at = NOW(), revoke_reason = 'ADMIN'
      WHERE ledger_id = ${ledgerId} AND revoked_at IS NULL RETURNING sid`;
    for (const r of rows) forgetChatSession(r.sid);
    return { ledgerId, loggedOut: rows.length };
  }

  // Delete chat (staff app → user detail): removes every message of the user's Admin chat, for
  // the user's app as well, with its voice / photo files. The automatic Result messages stay.
  // Entries (chat_entry_batches) are not messages and are not touched.
  static async clearChat(ledgerId: number, user: UserSession) {
    await ensureChatTables();
    const [l] = await pgSql`SELECT id FROM ledgers WHERE id = ${ledgerId}`;
    if (!l) throw new NotFoundError('Ledger not found');
    const rows = await pgSql<Array<{ media_path: string | null }>>`
      DELETE FROM chat_messages
      WHERE ledger_id = ${ledgerId} AND NOT (sender = 'ADMIN' AND sender_name = 'Result')
      RETURNING media_path`;
    await Promise.all(rows.filter(r => r.media_path).map(r => discardMedia(r.media_path!)));
    publishChatEvent({ type: 'cleared', ledgerId });
    console.info(`[Chat] ${await actorName(user)} deleted the chat of ledger ${ledgerId} (${rows.length} messages)`);
    return { ledgerId, deleted: rows.length };
  }

  static async messages(ledgerId: number, beforeId?: number) {
    const [l] = await pgSql`SELECT id FROM ledgers WHERE id = ${ledgerId}`;
    if (!l) throw new NotFoundError('Ledger not found');
    // ADMIN view: an edited message also has its first text, a deleted one keeps its text
    const list = await ChatService.messages(ledgerId, beforeId, 100, undefined, 'ADMIN');
    await ChatService.markRead(ledgerId, 'ADMIN');
    return list;
  }

  static async sendMessage(ledgerId: number, user: UserSession, body: unknown, replyToId?: unknown) {
    const [l] = await pgSql`SELECT id FROM ledgers WHERE id = ${ledgerId} AND deleted_at IS NULL`;
    if (!l) throw new NotFoundError('Ledger not found');
    const msg = await ChatService.sendMessage(ledgerId, 'ADMIN', await actorName(user), body, replyToId);
    void pushToLedger(ledgerId, 'New message', msg.body.slice(0, 120), { messageId: msg.id }, 'message');
    return msg;
  }

  static async editMessage(ledgerId: number, messageId: number, body: unknown) {
    return ChatService.adminEditMessage(ledgerId, messageId, body);
  }

  static async deleteMessage(ledgerId: number, messageId: number) {
    return ChatService.adminDeleteMessage(ledgerId, messageId);
  }

  // "typing…" in the user's app while an admin types a message
  static async typing(ledgerId: number) {
    publishChatEvent({ type: 'typing', ledgerId, sender: 'ADMIN' });
    return { ok: true };
  }

  // Voice message from the admin page (recorded in the browser)
  static async sendVoice(ledgerId: number, user: UserSession, audio: unknown, durationMs: unknown, replyToId?: unknown) {
    const [l] = await pgSql`SELECT id FROM ledgers WHERE id = ${ledgerId} AND deleted_at IS NULL`;
    if (!l) throw new NotFoundError('Ledger not found');
    const msg = await ChatService.sendVoice(ledgerId, 'ADMIN', await actorName(user), audio, durationMs, replyToId);
    void pushToLedger(ledgerId, 'New message', msg.body, { messageId: msg.id }, 'message');
    return msg;
  }

  // Photo from the admin page (picked from the computer, shrunk in the browser)
  static async sendImage(ledgerId: number, user: UserSession, image: unknown, replyToId?: unknown) {
    const [l] = await pgSql`SELECT id FROM ledgers WHERE id = ${ledgerId} AND deleted_at IS NULL`;
    if (!l) throw new NotFoundError('Ledger not found');
    const msg = await ChatService.sendImage(ledgerId, 'ADMIN', await actorName(user), image, replyToId);
    void pushToLedger(ledgerId, 'New message', msg.body, { messageId: msg.id }, 'message');
    return msg;
  }
}
