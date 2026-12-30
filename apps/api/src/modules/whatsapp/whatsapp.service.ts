import { z } from 'zod';
import type { UserSession } from '@pb/types';
import { sql as pgSql } from '@pb/database';
import { AppError, NotFoundError } from '../../common/errors.js';
import { ensureWhatsAppTables } from './whatsapp.db.js';
import { ensureChatTables } from '../chat/chat.db.js';
import { previewOf, whatsappEnabled } from './whatsapp.client.js';
import { DEFAULT_REPLY_TEMPLATES, MAX_TEMPLATE_LENGTH, REPLY_TEMPLATE_KEYS, clearReplyTemplateCache, getReplyOff, getReplyTemplates, type ReplyTemplateKey } from './whatsapp.templates.js';

// Transactions → WhatsApp Groups: what the page reads and asks for. The page never talks to the
// WhatsApp connection itself (whatsapp.client.ts): it reads the tables, and a request (connect,
// logout, a reply) is a row the connection's process picks up within a second.

// a group, or a person (phone-number address, or WhatsApp's privacy id @lid)
const CHAT_JID = /^([0-9]+(-[0-9]+)?@g\.us|[0-9]+@s\.whatsapp\.net|[0-9]+@lid)$/;
const MAX_TEXT = 4000;

export function assertGroupJid(jid: string): string {
  if (!CHAT_JID.test(jid)) throw new AppError('Invalid chat', 400, 'INVALID_GROUP');
  return jid;
}

// The chat to use for a jid from the page: a 1-on-1 chat kept under a privacy id (…@lid) may have
// been merged into the person's number chat since the page loaded the list (whatsapp.client.ts →
// mergeLidChats), and then its number chat is used
async function chatJid(jid: string): Promise<string> {
  assertGroupJid(jid);
  if (!jid.endsWith('@lid')) return jid;
  const [g] = await pgSql`SELECT 1 FROM wa_groups WHERE jid = ${jid}`;
  if (g) return jid;
  const [m] = await pgSql<Array<{ pn: string }>>`
    SELECT value::json #>> '{}' AS pn FROM wa_auth
    WHERE id = ${`lid-mapping-${jid.split('@')[0].split(':')[0]}_reverse`} AND json_typeof(value::json) = 'string'`;
  return m?.pn && /^[0-9]+$/.test(m.pn) ? `${m.pn}@s.whatsapp.net` : jid;
}

async function ready() {
  if (!whatsappEnabled()) {
    throw new AppError('WhatsApp is turned off on the server (WHATSAPP_ENABLED=true is not set).', 400, 'WHATSAPP_DISABLED');
  }
  await ensureWhatsAppTables();
}

export type WaMessageDto = {
  id: number;
  senderName: string;
  senderPhone: string;
  fromMe: boolean;
  kind: string;
  body: string;
  quotedWaId: string | null;
  quotedBody: string | null;
  status: string;
  error: string | null;
  autoReply: boolean;
  sentByName: string | null;
  createdAt: string;
  // A shift entry made from this message (whatsapp.entries.ts): PENDING / PROCESSING / ACCEPTED /
  // REJECTED / CANCELLED (the entry's live status), or ERROR (no entry was made; entryNote says why)
  entryStatus: string | null;
  entryNote: string | null;
  entrySlip: string | null;
};

const toMessage = (r: any): WaMessageDto => ({
  id: r.id,
  senderName: r.sender_name || (r.from_me ? 'Me' : 'Unknown'),
  senderPhone: r.sender_jid ? String(r.sender_jid).split('@')[0].split(':')[0] : '',
  fromMe: r.from_me,
  kind: r.kind,
  body: r.body,
  quotedWaId: r.quoted_wa_id,
  quotedBody: r.quoted_body,
  status: r.status,
  error: r.error,
  autoReply: r.auto_reply,
  sentByName: r.sent_by_name,
  createdAt: new Date(r.created_at).toISOString(),
  entryStatus: r.entry_live_status || r.entry_status || null,
  entryNote: r.entry_live_status === 'REJECTED' ? (r.entry_reject_reason || null) : (r.entry_note || null),
  entrySlip: r.entry_slip || null,
});

const settingsSchema = z.object({
  autoReplyEnabled: z.boolean().optional(),
  autoReplyText: z.string().trim().min(1, 'Auto reply text is empty').max(500).optional(),
  personalEnabled: z.boolean().optional(),
  entriesEnabled: z.boolean().optional(),
  // the CRM's own group replies; an empty text goes back to the default
  replyTemplates: z.record(z.string(), z.string().max(MAX_TEMPLATE_LENGTH, `A reply is longer than ${MAX_TEMPLATE_LENGTH} characters`)).optional(),
  // switch a reply on / off: { pending: false } = "Entry received" is not sent
  replyEnabled: z.record(z.string(), z.boolean()).optional(),
});

const sendSchema = z.object({
  text: z.string().trim().min(1, 'Message is empty').max(MAX_TEXT, `Message is longer than ${MAX_TEXT} characters`),
  quotedId: z.number().int().positive().optional().nullable(),
});

export const WhatsAppService = {
  async status() {
    if (!whatsappEnabled()) {
      return { enabled: false, status: 'DISABLED', qr: null, phone: null, displayName: null, lastError: null,
        autoReplyEnabled: false, autoReplyText: '', personalEnabled: false, entriesEnabled: false, workerAlive: false,
        replyTemplates: { ...DEFAULT_REPLY_TEMPLATES }, replyTemplateDefaults: DEFAULT_REPLY_TEMPLATES, replyOff: [] as string[] };
    }
    await ensureWhatsAppTables();
    // A logout the connection's process has not finished in 60 s (that process stuck, or
    // WhatsApp unreachable): done here, so the page does not show "Logging out…" for ever
    await pgSql`DELETE FROM wa_auth WHERE EXISTS (
                  SELECT 1 FROM wa_state WHERE id = 1 AND logout_requested AND updated_at < NOW() - INTERVAL '60 seconds')`;
    await pgSql`UPDATE wa_state SET status = 'IDLE', qr = NULL, phone = NULL, display_name = NULL,
                  connect_requested = FALSE, logout_requested = FALSE, updated_at = NOW()
                WHERE id = 1 AND logout_requested AND updated_at < NOW() - INTERVAL '60 seconds'`;
    const [s] = await pgSql<any[]>`
      SELECT status, qr, phone, display_name, last_error, auto_reply_enabled, auto_reply_text, personal_enabled, entries_enabled,
             connect_requested, logout_requested, (lease_until IS NOT NULL AND lease_until > NOW()) AS worker_alive
      FROM wa_state WHERE id = 1`;
    return {
      enabled: true,
      status: s?.status ?? 'IDLE',
      qr: s?.status === 'QR' ? s.qr : null,
      phone: s?.phone ?? null,
      displayName: s?.display_name ?? null,
      lastError: s?.last_error ?? null,
      autoReplyEnabled: !!s?.auto_reply_enabled,
      autoReplyText: s?.auto_reply_text ?? '',
      // 1-on-1 chats are saved and shown (off: groups only)
      personalEnabled: !!s?.personal_enabled,
      // group messages like "DELHI BAZAAR / 2=10" become pending shift entries (whatsapp.entries.ts)
      entriesEnabled: !!s?.entries_enabled,
      // the CRM's own replies in the groups (edited ones, else the defaults) and the defaults
      replyTemplates: await getReplyTemplates(),
      replyTemplateDefaults: DEFAULT_REPLY_TEMPLATES,
      // the replies switched off (not sent)
      replyOff: await getReplyOff() as string[],
      connectRequested: !!s?.connect_requested,
      logoutRequested: !!s?.logout_requested,
      // the API process holding the connection is running (renewed its lease in the last 30 s)
      workerAlive: !!s?.worker_alive,
    };
  },

  async connect() {
    await ready();
    await pgSql`
      UPDATE wa_state SET connect_requested = TRUE, last_error = NULL,
        status = CASE WHEN status = 'IDLE' THEN 'CONNECTING' ELSE status END, updated_at = NOW()
      WHERE id = 1`;
    return this.status();
  },

  async logout() {
    await ready();
    const [s] = await pgSql<Array<{ alive: boolean }>>`
      SELECT (lease_until IS NOT NULL AND lease_until > NOW()) AS alive FROM wa_state WHERE id = 1`;
    if (s?.alive) {
      await pgSql`UPDATE wa_state SET logout_requested = TRUE, updated_at = NOW() WHERE id = 1`;
    } else {
      // no process holds the connection: forget the saved login here
      await pgSql`DELETE FROM wa_auth`;
      await pgSql`UPDATE wa_state SET status = 'IDLE', qr = NULL, phone = NULL, display_name = NULL,
                    connect_requested = FALSE, logout_requested = FALSE, updated_at = NOW() WHERE id = 1`;
    }
    return this.status();
  },

  async saveSettings(body: unknown) {
    await ready();
    const p = settingsSchema.safeParse(body ?? {});
    if (!p.success) throw new AppError(p.error.issues[0]?.message || 'Invalid settings', 400, 'VALIDATION_ERROR');
    const fields: Record<string, unknown> = {};
    if (p.data.autoReplyEnabled !== undefined) fields.auto_reply_enabled = p.data.autoReplyEnabled;
    if (p.data.autoReplyText !== undefined) fields.auto_reply_text = p.data.autoReplyText;
    if (p.data.personalEnabled !== undefined) fields.personal_enabled = p.data.personalEnabled;
    if (p.data.entriesEnabled !== undefined) fields.entries_enabled = p.data.entriesEnabled;
    if (p.data.replyTemplates) {
      const [cur] = await pgSql<Array<{ t: any }>>`SELECT reply_templates AS t FROM wa_state WHERE id = 1`;
      const next: Record<string, any> = { ...(cur?.t && typeof cur.t === 'object' ? cur.t : {}) };
      for (const [k, v] of Object.entries(p.data.replyTemplates)) {
        if (!(REPLY_TEMPLATE_KEYS as readonly string[]).includes(k)) continue;
        const text = v.trim();
        if (!text || text === DEFAULT_REPLY_TEMPLATES[k as ReplyTemplateKey]) delete next[k];
        else next[k] = text;
      }
      await pgSql`UPDATE wa_state SET reply_templates = ${JSON.stringify(next)}::jsonb, updated_at = NOW() WHERE id = 1`;
      clearReplyTemplateCache();
    }
    if (p.data.replyEnabled) {
      const [cur] = await pgSql<Array<{ t: any }>>`SELECT reply_templates AS t FROM wa_state WHERE id = 1`;
      const next: Record<string, any> = { ...(cur?.t && typeof cur.t === 'object' ? cur.t : {}) };
      const off = new Set<string>(Array.isArray(next._off) ? next._off : []);
      for (const [k, on] of Object.entries(p.data.replyEnabled)) {
        if (!(REPLY_TEMPLATE_KEYS as readonly string[]).includes(k)) continue;
        if (on) off.delete(k); else off.add(k);
      }
      if (off.size) next._off = [...off]; else delete next._off;
      await pgSql`UPDATE wa_state SET reply_templates = ${JSON.stringify(next)}::jsonb, updated_at = NOW() WHERE id = 1`;
      clearReplyTemplateCache();
    }
    if (Object.keys(fields).length) {
      await pgSql`UPDATE wa_state SET ${pgSql(fields as Record<string, any>)}, updated_at = NOW() WHERE id = 1`;
    }
    return this.status();
  },

  async groups(includeHidden: boolean) {
    await ready();
    const rows = await pgSql<any[]>`
      SELECT jid, subject, participants, enabled, left_group, is_group, avatar_url, last_message_at, last_message_preview, unread_count
      FROM wa_groups
      WHERE ${includeHidden ? pgSql`TRUE` : pgSql`enabled = TRUE`}
        -- 1-on-1 chats only while that setting is on (their messages stay saved when it is off)
        AND (is_group OR (SELECT personal_enabled FROM wa_state WHERE id = 1))
      ORDER BY left_group ASC, last_message_at DESC NULLS LAST, subject ASC`;
    return rows.map((r) => ({
      jid: r.jid,
      subject: r.subject || r.jid.split('@')[0],
      isGroup: r.is_group,
      avatarUrl: r.avatar_url || null,
      participants: r.participants,
      enabled: r.enabled,
      leftGroup: r.left_group,
      lastMessageAt: r.last_message_at ? new Date(r.last_message_at).toISOString() : null,
      lastMessagePreview: r.last_message_preview,
      unread: r.unread_count,
    }));
  },

  async setGroupEnabled(jid: string, enabled: boolean) {
    await ready();
    jid = await chatJid(jid);
    const rows = await pgSql`UPDATE wa_groups SET enabled = ${enabled}, updated_at = NOW() WHERE jid = ${assertGroupJid(jid)} RETURNING jid`;
    if (!rows.length) throw new NotFoundError('Chat not found');
    return { jid, enabled };
  },

  // The latest 100 messages (oldest first); beforeId loads the 100 before that message
  async messages(jid: string, beforeId?: number) {
    await ready();
    jid = await chatJid(jid);
    await ensureChatTables();
    const rows = await pgSql<any[]>`
      SELECT m.*, b.status AS entry_live_status, b.reject_reason AS entry_reject_reason, t.slip_number AS entry_slip
      FROM (
        SELECT id, sender_jid, sender_name, from_me, kind, body, quoted_wa_id, quoted_body, status, error,
               auto_reply, sent_by_name, created_at, entry_batch_id, entry_status, entry_note
        FROM wa_messages
        WHERE group_jid = ${jid} ${beforeId ? pgSql`AND id < ${beforeId}` : pgSql``}
        ORDER BY id DESC LIMIT 100
      ) m
      LEFT JOIN chat_entry_batches b ON b.id = m.entry_batch_id
      LEFT JOIN transactions t ON t.id = b.transaction_id
      ORDER BY m.id ASC`;
    return rows.map(toMessage);
  },

  async markRead(jid: string) {
    await ready();
    jid = await chatJid(jid);
    await pgSql`UPDATE wa_groups SET unread_count = 0 WHERE jid = ${assertGroupJid(jid)}`;
    return { ok: true };
  },

  // A reply from the CRM: saved as QUEUED, sent by the connection within a few seconds
  async send(jid: string, user: UserSession, body: unknown) {
    await ready();
    jid = await chatJid(jid);
    const p = sendSchema.safeParse(body ?? {});
    if (!p.success) throw new AppError(p.error.issues[0]?.message || 'Invalid message', 400, 'VALIDATION_ERROR');

    const [g] = await pgSql<Array<{ left_group: boolean; is_group: boolean }>>`SELECT left_group, is_group FROM wa_groups WHERE jid = ${jid}`;
    if (!g) throw new NotFoundError('Chat not found');
    if (g.is_group && g.left_group) throw new AppError('The linked number is no longer in this group', 400, 'NOT_IN_GROUP');

    let quotedWaId: string | null = null;
    let quotedBody: string | null = null;
    if (p.data.quotedId) {
      const [q] = await pgSql<Array<{ wa_message_id: string | null; kind: string; body: string }>>`
        SELECT wa_message_id, kind, body FROM wa_messages WHERE id = ${p.data.quotedId} AND group_jid = ${jid}`;
      if (!q) throw new NotFoundError('The message you are replying to was not found');
      if (q.wa_message_id) {
        quotedWaId = q.wa_message_id;
        quotedBody = previewOf(q.kind, q.body);
      }
    }

    const [row] = await pgSql<any[]>`
      INSERT INTO wa_messages (group_jid, from_me, kind, body, quoted_wa_id, quoted_body, status, sent_by_user_id, sent_by_name)
      VALUES (${jid}, TRUE, 'text', ${p.data.text}, ${quotedWaId}, ${quotedBody}, 'QUEUED', ${user.userId}, ${user.username})
      RETURNING id, sender_jid, sender_name, from_me, kind, body, quoted_wa_id, quoted_body, status, error,
                auto_reply, sent_by_name, created_at`;
    return toMessage(row);
  },

  // Send a FAILED reply again
  async retry(messageId: number) {
    await ready();
    const rows = await pgSql`
      UPDATE wa_messages SET status = 'QUEUED', error = NULL, wa_message_id = NULL
      WHERE id = ${messageId} AND from_me = TRUE AND status = 'FAILED' RETURNING id`;
    if (!rows.length) throw new NotFoundError('No failed message to send again');
    return { ok: true };
  },
};
