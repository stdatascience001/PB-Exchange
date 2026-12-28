import crypto from 'crypto';
import { sql as pgSql } from '@pb/database';
import { AppError, NotFoundError } from '../../common/errors.js';
import { ShiftService } from '../shifts/shift.service.js';
import { ensureChatTables } from './chat.db.js';
import { publishChatEvent } from './chat.events.js';
import { saveVoice, discardVoice, signedVoiceUrl, VOICE_BODY, saveImage, signedImageUrl, IMAGE_BODY } from './chat-media.js';
import type { ChatUser } from './chat-auth.middleware.js';

// The ledger's side of the chat app: open shifts, numbers sent for a shift (a PENDING batch that
// an Admin later accepts into a slip), its own history, and its chat with the admins.

// Entry window for chat users = the shift's timing for this role (Edit Shift → Time tab).
// CHAT_TIMING_ROLE can name another role.
const TIMING_ROLE = (process.env.CHAT_TIMING_ROLE || 'DATA ENTRY OPERATOR').toUpperCase();
export const MAX_ENTRIES_PER_BATCH = 200;
export const MAX_AMOUNT_PER_ENTRY = 1_000_000;

export type ChatEntryType = 'DARA' | 'HARUF_ANDAR' | 'HARUF_BAHAR';

export interface ChatShift {
  id: number;
  name: string;
  businessDate: string;
  openTime: string | null;
  closeTime: string | null;
  closeAt: string | null;
  timeRemainingSeconds: number;
  isOpen: boolean;
  reason: string | null;
  // This party's own entries in the shift for its date (Home screen): pending / accepted amounts
  myPending?: number;
  myAccepted?: number;
  myCount?: number;
}

type ShiftRow = {
  id: number; name: string; open_date: string; is_next_day: boolean; status: string;
  declared_number: string | null; is_active: boolean;
  open_time: string | null; close_time: string | null; cfg_active: boolean | null;
};

function toChatShift(s: ShiftRow, now = new Date()): ChatShift {
  const currentTime = now.toTimeString().slice(0, 8);
  let isOpen = true;
  let reason: string | null = null;
  let closeAt: Date | null = null;
  if (!s.is_active) { isOpen = false; reason = 'Shift is disabled'; }
  else if (s.status !== 'OPEN' || s.declared_number) { isOpen = false; reason = 'Result declared'; }
  else if (!s.open_time || !s.close_time || !s.cfg_active) { isOpen = false; reason = 'No entry timing set for this shift'; }
  else {
    closeAt = ShiftService.getCycleCloseAt(s.open_date, s.open_time, s.close_time, s.is_next_day);
    // Same window rule as ShiftService.assertShiftOpenForRole
    if (currentTime < s.open_time || currentTime > s.close_time || now > closeAt) {
      isOpen = false;
      reason = now > closeAt || currentTime > s.close_time ? 'Entry time is over' : `Opens at ${s.open_time.slice(0, 5)}`;
    }
  }
  if (!closeAt && s.open_time && s.close_time) {
    closeAt = ShiftService.getCycleCloseAt(s.open_date, s.open_time, s.close_time, s.is_next_day);
  }
  return {
    id: s.id,
    name: s.name,
    businessDate: s.open_date,
    openTime: s.open_time,
    closeTime: s.close_time,
    closeAt: closeAt ? closeAt.toISOString() : null,
    timeRemainingSeconds: isOpen && closeAt ? Math.max(0, Math.floor((closeAt.getTime() - now.getTime()) / 1000)) : 0,
    isOpen,
    reason,
  };
}

async function shiftRows(shiftId?: number): Promise<ShiftRow[]> {
  return pgSql<ShiftRow[]>`
    SELECT s.id, s.name, s.open_date, s.is_next_day, s.status, s.declared_number, s.is_active,
           c.open_time, c.close_time, c.is_active AS cfg_active
    FROM shifts s
    LEFT JOIN roles r ON UPPER(r.name) = ${TIMING_ROLE}
    LEFT JOIN shift_role_config c ON c.shift_id = s.id AND c.role_id = r.id
    WHERE ${shiftId ? pgSql`s.id = ${shiftId}` : pgSql`s.is_active = TRUE`}
    ORDER BY s.sort_order ASC, s.created_at DESC`;
}

// now: the time to judge the entry window at (default: this moment; WhatsApp entries pass the
// message's own time, so a message sent in time but saved a little later is not refused)
export async function getChatShift(shiftId: number, now?: Date): Promise<ChatShift> {
  const [row] = await shiftRows(shiftId);
  if (!row) throw new NotFoundError('Shift not found');
  return toChatShift(row, now);
}

// The number as the slip stores it: Dara 00..99 ("100" = 00), Andar / Bahar one digit 0..9
export function normalizeChatEntry(raw: { entryType?: string; numberValue?: unknown; amount?: unknown }) {
  const entryType = String(raw.entryType || 'DARA').toUpperCase() as ChatEntryType;
  if (!['DARA', 'HARUF_ANDAR', 'HARUF_BAHAR'].includes(entryType)) throw new AppError('Invalid entry type', 400);
  const num = String(raw.numberValue ?? '').trim();
  let numberValue: string;
  if (entryType === 'DARA') {
    if (!/^\d{1,3}$/.test(num)) throw new AppError(`Invalid number "${num}" (Dara: 00 to 99)`, 400);
    const n = parseInt(num, 10);
    if (n > 100) throw new AppError(`Invalid number "${num}" (Dara: 00 to 99)`, 400);
    numberValue = n === 100 ? '00' : String(n).padStart(2, '0');
  } else {
    if (!/^\d$/.test(num)) throw new AppError(`Invalid number "${num}" (Andar / Bahar: 0 to 9)`, 400);
    numberValue = num;
  }
  const amount = Number(raw.amount);
  if (!Number.isFinite(amount) || amount <= 0 || Math.round(amount * 100) !== amount * 100) {
    throw new AppError(`Invalid amount for ${numberValue}`, 400);
  }
  if (amount > MAX_AMOUNT_PER_ENTRY) throw new AppError(`Amount for ${numberValue} is too large`, 400);
  return { entryType, numberValue, amount };
}

// Chat message posted with a new entry, e.g.
//   New Entry · PUNJAB DAY (18-12-2026)
//   04 = 56
//   A3 = 10
//   Total: ₹234 (3 numbers)
// Kept under the 2000-character message limit (a long list ends with "… +N more").
export function entrySummaryMessage(
  shiftName: string, businessDate: string,
  entries: Array<{ entryType: ChatEntryType; numberValue: string; amount: number }>,
  total: number, note: string | null,
): string {
  const fmt = (n: number) => n.toLocaleString('en-IN', { maximumFractionDigits: 2 });
  const label = (e: { entryType: ChatEntryType; numberValue: string }) =>
    e.entryType === 'HARUF_ANDAR' ? `A${e.numberValue}` : e.entryType === 'HARUF_BAHAR' ? `B${e.numberValue}` : e.numberValue;
  const date = businessDate.split('-').reverse().join('-');
  const head = `New Entry · ${shiftName} (${date})`;
  const tail = [`Total: ₹${fmt(total)} (${entries.length} number${entries.length === 1 ? '' : 's'})`];
  if (note) tail.push(`Note: ${note}`);
  const lines = entries.map(e => `${label(e)} = ${fmt(e.amount)}`);
  const room = 1900 - head.length - tail.join('\n').length;
  let body = '';
  let shown = 0;
  for (const l of lines) {
    if (body.length + l.length + 1 > room) break;
    body += `${l}\n`;
    shown++;
  }
  if (shown < lines.length) body += `… +${lines.length - shown} more\n`;
  return `${head}\n${body}${tail.join('\n')}`;
}

// The app's two conversations (one chat_messages table): declared-result messages are the
// ADMIN ones named "Result" (chat-notify.ts); everything else is the chat with the admins.
export type ChatThread = 'admin' | 'result';
export const parseThread = (v: unknown): ChatThread | undefined => (v === 'admin' || v === 'result' ? v : undefined);
function threadCond(thread?: ChatThread) {
  if (thread === 'result') return pgSql`AND sender = 'ADMIN' AND sender_name = 'Result'`;
  if (thread === 'admin') return pgSql`AND NOT (sender = 'ADMIN' AND sender_name = 'Result')`;
  return pgSql``;
}

export type BatchDto = {
  id: number;
  batchUid: string;
  ledgerId: number;
  partyName?: string;
  userName?: string;
  shiftId: number;
  shiftName: string;
  businessDate: string;
  totalAmount: number;
  entryCount: number;
  status: string;
  note: string | null;
  rejectReason: string | null;
  lastError?: string | null;
  transactionId: number | null;
  slipNumber?: string | null;
  actionBy: string | null;
  actionAt: string | null;
  createdAt: string;
  editCount: number;
  editedAt: string | null;
  entries: Array<{ entryType: string; numberValue: string; amount: number }>;
};

// Batches with their entries (one query for the entries)
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function loadBatches(where: any, limit = 200): Promise<BatchDto[]> {
  const rows = await pgSql<any[]>`
    SELECT b.*, s.name AS shift_name, l.party_name, l.user_name, t.slip_number
    FROM chat_entry_batches b
    JOIN shifts s ON s.id = b.shift_id
    JOIN ledgers l ON l.id = b.ledger_id
    LEFT JOIN transactions t ON t.id = b.transaction_id
    WHERE ${where}
    ORDER BY b.created_at DESC, b.id DESC
    LIMIT ${limit}`;
  if (rows.length === 0) return [];
  const entries = await pgSql<Array<{ batch_id: number; entry_type: string; number_value: string; amount: string }>>`
    SELECT batch_id, entry_type, number_value, amount FROM chat_entries
    WHERE batch_id IN ${pgSql(rows.map(r => r.id))} ORDER BY id`;
  const byBatch = new Map<number, BatchDto['entries']>();
  for (const e of entries) {
    const list = byBatch.get(e.batch_id) || [];
    list.push({ entryType: e.entry_type, numberValue: e.number_value, amount: parseFloat(e.amount) });
    byBatch.set(e.batch_id, list);
  }
  return rows.map(r => ({
    id: r.id,
    batchUid: r.batch_uid,
    ledgerId: r.ledger_id,
    partyName: r.party_name,
    userName: r.user_name,
    shiftId: r.shift_id,
    shiftName: r.shift_name,
    businessDate: r.business_date,
    totalAmount: parseFloat(r.total_amount),
    entryCount: r.entry_count,
    status: r.status,
    note: r.note,
    rejectReason: r.reject_reason,
    lastError: r.last_error,
    transactionId: r.transaction_id,
    slipNumber: r.slip_number ?? null,
    actionBy: r.action_by,
    actionAt: r.action_at ? new Date(r.action_at).toISOString() : null,
    createdAt: new Date(r.created_at).toISOString(),
    editCount: r.edit_count || 0,
    editedAt: r.edited_at ? new Date(r.edited_at).toISOString() : null,
    entries: byBatch.get(r.id) || [],
  }));
}

// ---- chat messages: edit / delete ---------------------------------------------------------
export const DELETED_TEXT = 'This message was deleted';
// New-entry summaries (submitEntries) are the record of an entry: changed only through
// My Entries → Edit / Cancel, never as a chat message
const ENTRY_MESSAGE_PREFIX = 'New Entry · ';

// Result messages sent before the amount was taken out ("Your Amount: ₹2,143"): the app gets
// them without that line (the stored text is not changed)
const hideResultAmount = (r: any, body: string) =>
  (isResultRow(r) ? body.split('\n').filter(l => !l.startsWith('Your Amount:')).join('\n') : body);

function toMessage(r: any, viewer: 'USER' | 'ADMIN') {
  const deleted = !!r.deleted_at;
  return {
    id: r.id,
    sender: r.sender as 'USER' | 'ADMIN',
    senderName: r.sender_name,
    // the app never gets a deleted message's text; the admin does
    body: deleted && viewer === 'USER' ? '' : viewer === 'USER' ? hideResultAmount(r, r.body) : r.body,
    createdAt: new Date(r.created_at).toISOString(),
    readAt: r.read_at ? new Date(r.read_at).toISOString() : null,
    editedAt: r.edited_at ? new Date(r.edited_at).toISOString() : null,
    deletedAt: deleted ? new Date(r.deleted_at).toISOString() : null,
    // ADMIN only: the text before the first edit
    ...(viewer === 'ADMIN' && r.original_body != null ? { originalBody: r.original_body as string } : {}),
    // Voice message: a signed link to play it (none for the app once the user deleted it)
    kind: (r.kind === 'voice' || r.kind === 'image' ? r.kind : 'text') as 'text' | 'voice' | 'image',
    voice: r.kind === 'voice' && !(deleted && viewer === 'USER')
      ? { url: signedVoiceUrl(r.id, viewer), durationMs: Number(r.duration_ms) || 0 }
      : null,
    // Photo message: a signed link to the picture and its size (none for the app once deleted)
    image: r.kind === 'image' && !(deleted && viewer === 'USER')
      ? { url: signedImageUrl(r.id, viewer), width: Number(r.media_width) || null, height: Number(r.media_height) || null }
      : null,
    // Reply: a short copy of the message this one answers (reply_* columns, see withReplies)
    replyTo: r.reply_to_id && r.reply_sender ? {
      id: r.reply_to_id as number,
      sender: r.reply_sender as 'USER' | 'ADMIN',
      senderName: r.reply_sender_name as string,
      body: r.reply_deleted_at && viewer === 'USER' ? '' : String(r.reply_body ?? '').slice(0, 300),
      deleted: !!r.reply_deleted_at,
    } : null,
  };
}

// Adds the replied-to message (reply_sender, reply_sender_name, reply_body, reply_deleted_at) to
// rows that have a reply_to_id — only from the same ledger's conversation
async function withReplies(ledgerId: number, rows: any[]): Promise<any[]> {
  const ids = [...new Set(rows.map(r => r.reply_to_id).filter((x): x is number => Number.isInteger(x) && x > 0))];
  if (ids.length === 0) return rows;
  const parents = await pgSql<any[]>`
    SELECT id, sender, sender_name, body, deleted_at FROM chat_messages
    WHERE ledger_id = ${ledgerId} AND id = ANY(${pgSql.array(ids)}::int[])`;
  const byId = new Map(parents.map(p => [p.id, p]));
  return rows.map(r => {
    const p = r.reply_to_id ? byId.get(r.reply_to_id) : undefined;
    return p ? { ...r, reply_sender: p.sender, reply_sender_name: p.sender_name, reply_body: p.body, reply_deleted_at: p.deleted_at } : r;
  });
}

const isResultRow = (r: { sender: string; sender_name: string }) => r.sender === 'ADMIN' && r.sender_name === 'Result';

// A reply has to answer a message of the same conversation (Admin chat), not deleted
async function validReplyTarget(ledgerId: number, replyToId: unknown): Promise<number | null> {
  if (replyToId === undefined || replyToId === null || replyToId === '') return null;
  const id = Number(replyToId);
  if (!Number.isInteger(id) || id <= 0) throw new AppError('Invalid reply message', 400, 'VALIDATION_ERROR');
  const [p] = await pgSql<any[]>`SELECT id, sender, sender_name, deleted_at FROM chat_messages WHERE id = ${id} AND ledger_id = ${ledgerId}`;
  if (!p) throw new NotFoundError('The message you replied to was not found');
  if (isResultRow(p)) throw new AppError('Results cannot be replied to', 400, 'REPLY_RESULT');
  if (p.deleted_at) throw new AppError('The message you replied to was deleted', 409, 'MESSAGE_DELETED');
  return id;
}

// The user's own plain message, not deleted and not yet read by an admin — else a clear refusal
async function ownEditableMessage(ledgerId: number, messageId: number) {
  if (!Number.isInteger(messageId) || messageId <= 0) throw new NotFoundError('Message not found');
  const [m] = await pgSql<any[]>`
    SELECT id, sender, sender_name, body, created_at, read_at, edited_at, deleted_at, original_body, reply_to_id, kind, duration_ms, media_width, media_height
    FROM chat_messages WHERE id = ${messageId} AND ledger_id = ${ledgerId}`;
  if (!m || m.sender !== 'USER') throw new NotFoundError('Message not found');
  if (m.deleted_at) throw new AppError('This message is already deleted', 409, 'MESSAGE_DELETED');
  if (m.read_at) throw new AppError('The admin has already read this message, so it can no longer be changed', 409, 'MESSAGE_READ');
  if (String(m.body).startsWith(ENTRY_MESSAGE_PREFIX)) {
    throw new AppError('An entry message cannot be changed here. Please use My Entries → Edit / Cancel.', 400, 'ENTRY_MESSAGE');
  }
  return m;
}

// An admin message of the Admin chat (not a Result message) that an admin may change
async function adminChangeableMessage(ledgerId: number, messageId: number) {
  if (!Number.isInteger(messageId) || messageId <= 0) throw new NotFoundError('Message not found');
  const [m] = await pgSql<any[]>`
    SELECT id, sender, sender_name, body, created_at, read_at, edited_at, deleted_at, original_body, reply_to_id, kind, duration_ms, media_width, media_height
    FROM chat_messages WHERE id = ${messageId} AND ledger_id = ${ledgerId}`;
  if (!m || m.sender !== 'ADMIN') throw new NotFoundError('Message not found');
  if (isResultRow(m)) throw new AppError('A Result message cannot be changed', 400, 'RESULT_MESSAGE');
  if (m.deleted_at) throw new AppError('This message is already deleted', 409, 'MESSAGE_DELETED');
  return m;
}

export class ChatService {
  static async listShifts(ledgerId?: number): Promise<ChatShift[]> {
    await ensureChatTables();
    const now = new Date();
    const list = (await shiftRows()).map(r => toChatShift(r, now));
    if (!ledgerId || list.length === 0) return list;
    // The party's own amounts per shift, for each shift's current date (rejected / cancelled not counted)
    const sums = await pgSql<Array<{ shift_id: number; business_date: string; pending: string; accepted: string; cnt: number }>>`
      SELECT shift_id, business_date::text AS business_date,
             COALESCE(SUM(total_amount) FILTER (WHERE status IN ('PENDING', 'PROCESSING')), 0) AS pending,
             COALESCE(SUM(total_amount) FILTER (WHERE status = 'ACCEPTED'), 0) AS accepted,
             COUNT(*) FILTER (WHERE status IN ('PENDING', 'PROCESSING', 'ACCEPTED'))::int AS cnt
      FROM chat_entry_batches
      WHERE ledger_id = ${ledgerId} AND shift_id IN ${pgSql(list.map(s => s.id))}
      GROUP BY shift_id, business_date`;
    return list.map(s => {
      const m = sums.find(x => x.shift_id === s.id && x.business_date === s.businessDate);
      return { ...s, myPending: Number(m?.pending) || 0, myAccepted: Number(m?.accepted) || 0, myCount: m?.cnt || 0 };
    });
  }

  // Numbers sent from the app → one PENDING batch. clientRef (a UUID made by the app per
  // submit) makes a resend of the same submit return the first one instead of a second batch.
  static async submitEntries(user: ChatUser, body: { shiftId?: unknown; entries?: unknown; clientRef?: unknown; note?: unknown }) {
    await ensureChatTables();
    if (user.isLocked) throw new AppError('Your account is locked. Please contact the administrator.', 400, 'ACCOUNT_LOCKED');

    const shiftId = Number(body.shiftId);
    if (!Number.isInteger(shiftId) || shiftId <= 0) throw new AppError('Please select a shift', 400);
    const rawEntries = Array.isArray(body.entries) ? body.entries : [];
    if (rawEntries.length === 0) throw new AppError('Please add at least one number', 400);
    if (rawEntries.length > MAX_ENTRIES_PER_BATCH) throw new AppError(`At most ${MAX_ENTRIES_PER_BATCH} numbers in one submit`, 400);
    const entries = rawEntries.map(e => normalizeChatEntry(e as any));

    const clientRef = typeof body.clientRef === 'string' && /^[A-Za-z0-9-]{8,64}$/.test(body.clientRef) ? body.clientRef : null;
    const batchUid = clientRef ? `L${user.ledgerId}-${clientRef}` : `L${user.ledgerId}-${crypto.randomUUID()}`;
    if (clientRef) {
      const existing = await loadBatches(pgSql`b.batch_uid = ${batchUid}`, 1);
      if (existing[0]) return existing[0];
    }

    const shift = await getChatShift(shiftId);
    if (!shift.isOpen) throw new AppError(`${shift.name}: ${shift.reason || 'entry is closed'}`, 400, 'SHIFT_CLOSED');

    // Same party limit the slip will be checked against, told now rather than at Accept
    const total = Math.round(entries.reduce((s, e) => s + e.amount, 0) * 100) / 100;
    const [limitRow] = await pgSql<Array<{ bet_limit: string }>>`SELECT bet_limit FROM ledgers WHERE id = ${user.ledgerId}`;
    const limit = parseFloat(limitRow?.bet_limit || '0');
    if (limit > 0 && total > limit) {
      throw new AppError(`Total amount ₹${total} exceeds your limit of ₹${limit}`, 400, 'LIMIT_EXCEEDED');
    }

    const note = typeof body.note === 'string' ? body.note.trim().slice(0, 255) || null : null;
    const batchId = await pgSql.begin(async (tx) => {
      const [b] = await tx<Array<{ id: number }>>`
        INSERT INTO chat_entry_batches (batch_uid, ledger_id, shift_id, business_date, total_amount, entry_count, note)
        VALUES (${batchUid}, ${user.ledgerId}, ${shiftId}, ${shift.businessDate}, ${total}, ${entries.length}, ${note})
        ON CONFLICT (batch_uid) DO NOTHING
        RETURNING id`;
      if (!b) return null;
      await tx`
        INSERT INTO chat_entries ${tx(entries.map(e => ({
          batch_id: b.id, entry_type: e.entryType, number_value: e.numberValue, amount: e.amount,
        })))}`;
      return b.id;
    });

    const [saved] = await loadBatches(batchId ? pgSql`b.id = ${batchId}` : pgSql`b.batch_uid = ${batchUid}`, 1);
    if (batchId) {
      publishChatEvent({ type: 'entry', ledgerId: user.ledgerId, batchId, status: 'PENDING' });
      // The entry also goes into the chat (from the user): shift, each number = amount, total.
      // Only for a new batch (a resend of the same submit doesn't post it twice), and a failure
      // here never undoes the entry itself.
      try {
        await ChatService.sendMessage(user.ledgerId, 'USER', user.partyName,
          entrySummaryMessage(shift.name, shift.businessDate, entries, total, note));
      } catch (err) {
        console.error('[chat] entry summary message failed:', err);
      }
    }
    return saved;
  }

  static async myEntries(user: ChatUser, q: { date?: unknown; status?: unknown }) {
    await ensureChatTables();
    const date = typeof q.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(q.date) ? q.date : null;
    const status = typeof q.status === 'string' && ['PENDING', 'ACCEPTED', 'REJECTED'].includes(q.status.toUpperCase())
      ? q.status.toUpperCase() : null;
    return loadBatches(pgSql`b.ledger_id = ${user.ledgerId}
      ${date ? pgSql`AND b.business_date = ${date}` : pgSql``}
      ${status ? pgSql`AND b.status = ${status}` : pgSql``}`, 300);
  }

  // A PENDING batch can still be changed by its sender: its numbers (and note) are replaced, in the
  // same shift. The row is locked first, so an Admin's Accept running at the same moment either
  // waits and then takes the new numbers, or has already claimed it (PROCESSING) and the edit is
  // refused — a slip is never made from half-changed numbers.
  static async updateEntry(user: ChatUser, batchId: number, body: { entries?: unknown; note?: unknown }) {
    await ensureChatTables();
    if (user.isLocked) throw new AppError('Your account is locked. Please contact the administrator.', 400, 'ACCOUNT_LOCKED');
    const rawEntries = Array.isArray(body.entries) ? body.entries : [];
    if (rawEntries.length === 0) throw new AppError('Please add at least one number', 400);
    if (rawEntries.length > MAX_ENTRIES_PER_BATCH) throw new AppError(`At most ${MAX_ENTRIES_PER_BATCH} numbers in one submit`, 400);
    const entries = rawEntries.map(e => normalizeChatEntry(e as any));
    const total = Math.round(entries.reduce((s, e) => s + e.amount, 0) * 100) / 100;
    const note = typeof body.note === 'string' ? body.note.trim().slice(0, 255) || null : null;

    const [current] = await pgSql<Array<{ shift_id: number; business_date: string; status: string; batch_uid: string }>>`
      SELECT shift_id, business_date, status, batch_uid FROM chat_entry_batches WHERE id = ${batchId} AND ledger_id = ${user.ledgerId}`;
    if (!current) throw new NotFoundError('Entry not found');
    if (current.status !== 'PENDING') throw new AppError(`This entry is already ${current.status.toLowerCase()} and cannot be edited`, 400, 'NOT_PENDING');

    const shift = await getChatShift(current.shift_id);
    if (!shift.isOpen) throw new AppError(`${shift.name}: ${shift.reason || 'entry is closed'}`, 400, 'SHIFT_CLOSED');
    if (shift.businessDate !== current.business_date) throw new AppError(`${shift.name} has moved to another date; this entry cannot be edited`, 400, 'SHIFT_CLOSED');

    const [limitRow] = await pgSql<Array<{ bet_limit: string }>>`SELECT bet_limit FROM ledgers WHERE id = ${user.ledgerId}`;
    const limit = parseFloat(limitRow?.bet_limit || '0');
    if (limit > 0 && total > limit) {
      throw new AppError(`Total amount ₹${total} exceeds your limit of ₹${limit}`, 400, 'LIMIT_EXCEEDED');
    }

    await pgSql.begin(async (tx) => {
      const [locked] = await tx<Array<{ status: string }>>`
        SELECT status FROM chat_entry_batches WHERE id = ${batchId} AND ledger_id = ${user.ledgerId} FOR UPDATE`;
      if (!locked || locked.status !== 'PENDING') {
        throw new AppError(`This entry is already ${(locked?.status || 'gone').toLowerCase()} and cannot be edited`, 400, 'NOT_PENDING');
      }
      // A slip left behind by an earlier Accept that stopped half way would be linked as it is
      const [made] = await tx`SELECT 1 FROM transactions WHERE idempotency_key = ${'chat-' + current.batch_uid} AND status <> 'VOIDED' LIMIT 1`;
      if (made) throw new AppError('This entry is being accepted and cannot be edited', 400, 'NOT_PENDING');
      await tx`DELETE FROM chat_entries WHERE batch_id = ${batchId}`;
      await tx`
        INSERT INTO chat_entries ${tx(entries.map(e => ({
          batch_id: batchId, entry_type: e.entryType, number_value: e.numberValue, amount: e.amount,
        })))}`;
      await tx`
        UPDATE chat_entry_batches
        SET total_amount = ${total}, entry_count = ${entries.length}, note = ${note}, last_error = NULL,
            edit_count = edit_count + 1, edited_at = NOW(), updated_at = NOW()
        WHERE id = ${batchId}`;
    });

    publishChatEvent({ type: 'entry', ledgerId: user.ledgerId, batchId, status: 'PENDING' });
    const [b] = await loadBatches(pgSql`b.id = ${batchId}`, 1);
    return b;
  }

  // A PENDING batch can still be taken back by its sender
  static async cancelEntry(user: ChatUser, batchId: number) {
    await ensureChatTables();
    const rows = await pgSql`
      UPDATE chat_entry_batches SET status = 'CANCELLED', action_by = ${user.partyName}, action_at = NOW(), updated_at = NOW()
      WHERE id = ${batchId} AND ledger_id = ${user.ledgerId} AND status = 'PENDING'
      RETURNING id`;
    if (rows.length === 0) throw new AppError('Only a pending entry can be cancelled', 400);
    publishChatEvent({ type: 'entry', ledgerId: user.ledgerId, batchId, status: 'CANCELLED' });
    const [b] = await loadBatches(pgSql`b.id = ${batchId}`, 1);
    return b;
  }

  // ---- chat with the admins ---------------------------------------------------------------

  // thread (app only): "admin" = the chat with the admins, "result" = the declared-result messages
  // (chat-notify.ts, sent as ADMIN "Result"). Left out = every message, as before.
  // viewer: 'USER' (the app) never gets a deleted message's text or the text before an edit;
  // 'ADMIN' (CRM Chat Users) gets both, so it can see what was changed / deleted.
  static async messages(ledgerId: number, beforeId?: number, limit = 50, thread?: ChatThread, viewer: 'USER' | 'ADMIN' = 'USER') {
    await ensureChatTables();
    const rows = await pgSql<any[]>`
      SELECT id, sender, sender_name, body, created_at, read_at, edited_at, deleted_at, original_body, reply_to_id, kind, duration_ms, media_width, media_height FROM chat_messages
      WHERE ledger_id = ${ledgerId} ${beforeId ? pgSql`AND id < ${beforeId}` : pgSql``} ${threadCond(thread)}
      ORDER BY id DESC LIMIT ${Math.min(Math.max(limit, 1), 200)}`;
    return (await withReplies(ledgerId, rows)).reverse().map(r => toMessage(r, viewer));
  }

  // ---- the user's edit / delete of its own message (only until an admin has read it) ----------

  static async editMessage(ledgerId: number, messageId: number, body: unknown) {
    await ensureChatTables();
    const text = typeof body === 'string' ? body.trim() : '';
    if (!text) throw new AppError('Message is empty', 400);
    if (text.length > 2000) throw new AppError('Message is too long (2000 characters at most)', 400);
    const current = await ownEditableMessage(ledgerId, messageId);
    if (current.kind === 'voice') throw new AppError('A voice message cannot be edited', 400, 'VOICE_MESSAGE');
    if (current.kind === 'image') throw new AppError('A photo cannot be edited', 400, 'IMAGE_MESSAGE');
    if (current.body === text) return toMessage((await withReplies(ledgerId, [current]))[0], 'USER');
    // one atomic update: refused if the admin read it in the meantime
    const [row] = await pgSql<any[]>`
      UPDATE chat_messages
      SET body = ${text}, edited_at = NOW(), original_body = COALESCE(original_body, body)
      WHERE id = ${messageId} AND ledger_id = ${ledgerId} AND sender = 'USER'
        AND read_at IS NULL AND deleted_at IS NULL AND kind NOT IN ('voice', 'image')
      RETURNING id, sender, sender_name, body, created_at, read_at, edited_at, deleted_at, original_body, reply_to_id, kind, duration_ms, media_width, media_height`;
    if (!row) throw new AppError('The admin has already read this message, so it can no longer be edited', 409, 'MESSAGE_READ');
    publishChatEvent({ type: 'message', ledgerId, messageId, sender: 'USER' });
    return toMessage((await withReplies(ledgerId, [row]))[0], 'USER');
  }

  static async deleteMessage(ledgerId: number, messageId: number) {
    await ensureChatTables();
    await ownEditableMessage(ledgerId, messageId);
    const [row] = await pgSql<any[]>`
      UPDATE chat_messages SET deleted_at = NOW()
      WHERE id = ${messageId} AND ledger_id = ${ledgerId} AND sender = 'USER'
        AND read_at IS NULL AND deleted_at IS NULL
      RETURNING id, sender, sender_name, body, created_at, read_at, edited_at, deleted_at, original_body, reply_to_id, kind, duration_ms, media_width, media_height`;
    if (!row) throw new AppError('The admin has already read this message, so it can no longer be deleted', 409, 'MESSAGE_READ');
    publishChatEvent({ type: 'message', ledgerId, messageId, sender: 'USER' });
    return toMessage((await withReplies(ledgerId, [row]))[0], 'USER');
  }

  // ---- an admin's edit / delete of an Admin chat message (staff app / CRM) -------------------
  // Edit: a text message, until the user has read it (as for the user's own messages).
  // Delete: any time; the app then shows "This message was deleted" (and no longer gets the text,
  // photo or voice), the admin pages still see it with a DELETED badge. Result messages: never.

  static async adminEditMessage(ledgerId: number, messageId: number, body: unknown) {
    await ensureChatTables();
    const text = typeof body === 'string' ? body.trim() : '';
    if (!text) throw new AppError('Message is empty', 400);
    if (text.length > 2000) throw new AppError('Message is too long (2000 characters at most)', 400);
    const current = await adminChangeableMessage(ledgerId, messageId);
    if (current.kind === 'voice') throw new AppError('A voice message cannot be edited', 400, 'VOICE_MESSAGE');
    if (current.kind === 'image') throw new AppError('A photo cannot be edited', 400, 'IMAGE_MESSAGE');
    if (current.read_at) throw new AppError('The user has already read this message, so it can no longer be edited', 409, 'MESSAGE_READ');
    if (current.body === text) return toMessage((await withReplies(ledgerId, [current]))[0], 'ADMIN');
    const [row] = await pgSql<any[]>`
      UPDATE chat_messages
      SET body = ${text}, edited_at = NOW(), original_body = COALESCE(original_body, body)
      WHERE id = ${messageId} AND ledger_id = ${ledgerId} AND sender = 'ADMIN' AND sender_name <> 'Result'
        AND read_at IS NULL AND deleted_at IS NULL AND kind NOT IN ('voice', 'image')
      RETURNING id, sender, sender_name, body, created_at, read_at, edited_at, deleted_at, original_body, reply_to_id, kind, duration_ms, media_width, media_height`;
    if (!row) throw new AppError('The user has already read this message, so it can no longer be edited', 409, 'MESSAGE_READ');
    publishChatEvent({ type: 'message', ledgerId, messageId, sender: 'ADMIN', change: 'edit' });
    return toMessage((await withReplies(ledgerId, [row]))[0], 'ADMIN');
  }

  static async adminDeleteMessage(ledgerId: number, messageId: number) {
    await ensureChatTables();
    await adminChangeableMessage(ledgerId, messageId);
    const [row] = await pgSql<any[]>`
      UPDATE chat_messages SET deleted_at = NOW()
      WHERE id = ${messageId} AND ledger_id = ${ledgerId} AND sender = 'ADMIN' AND sender_name <> 'Result' AND deleted_at IS NULL
      RETURNING id, sender, sender_name, body, created_at, read_at, edited_at, deleted_at, original_body, reply_to_id, kind, duration_ms, media_width, media_height`;
    if (!row) throw new AppError('This message is already deleted', 409, 'MESSAGE_DELETED');
    publishChatEvent({ type: 'message', ledgerId, messageId, sender: 'ADMIN', change: 'delete' });
    return toMessage((await withReplies(ledgerId, [row]))[0], 'ADMIN');
  }

  // replyToId (optional): the message this one answers, from the same Admin chat
  static async sendMessage(ledgerId: number, sender: 'USER' | 'ADMIN', senderName: string, body: unknown, replyToId?: unknown) {
    await ensureChatTables();
    const text = typeof body === 'string' ? body.trim() : '';
    if (!text) throw new AppError('Message is empty', 400);
    if (text.length > 2000) throw new AppError('Message is too long (2000 characters at most)', 400);
    const replyTo = await validReplyTarget(ledgerId, replyToId);
    const [row] = await pgSql<any[]>`
      INSERT INTO chat_messages (ledger_id, sender, sender_name, body, reply_to_id)
      VALUES (${ledgerId}, ${sender}, ${senderName.slice(0, 100)}, ${text}, ${replyTo})
      RETURNING id, sender, sender_name, body, created_at, read_at, reply_to_id, kind, duration_ms, media_width, media_height`;
    publishChatEvent({ type: 'message', ledgerId, messageId: row.id, sender });
    const [full] = await withReplies(ledgerId, [row]);
    return {
      id: row.id,
      sender: row.sender as 'USER' | 'ADMIN',
      senderName: row.sender_name,
      body: row.body,
      createdAt: new Date(row.created_at).toISOString(),
      readAt: null,
      editedAt: null,
      deletedAt: null,
      replyTo: toMessage(full, sender).replyTo,
      kind: 'text' as const,
      voice: null,
      image: null,
    };
  }

  // Voice message: audio = the recording as base64, durationMs = its length (2 minutes at most).
  // The file is saved first; if the message can't be stored the file is removed again.
  static async sendVoice(
    ledgerId: number, sender: 'USER' | 'ADMIN', senderName: string,
    audio: unknown, durationMs: unknown, replyToId?: unknown,
  ) {
    await ensureChatTables();
    const replyTo = await validReplyTarget(ledgerId, replyToId);
    const saved = await saveVoice(ledgerId, audio, durationMs);
    let row: any;
    try {
      [row] = await pgSql<any[]>`
        INSERT INTO chat_messages (ledger_id, sender, sender_name, body, reply_to_id, kind, media_path, media_mime, media_size, duration_ms)
        VALUES (${ledgerId}, ${sender}, ${senderName.slice(0, 100)}, ${VOICE_BODY}, ${replyTo}, 'voice',
                ${saved.mediaPath}, ${saved.mime}, ${saved.size}, ${saved.durationMs})
        RETURNING id, sender, sender_name, body, created_at, read_at, edited_at, deleted_at, original_body, reply_to_id, kind, duration_ms, media_width, media_height`;
    } catch (err) {
      await discardVoice(saved.mediaPath);
      throw err;
    }
    publishChatEvent({ type: 'message', ledgerId, messageId: row.id, sender });
    return toMessage((await withReplies(ledgerId, [row]))[0], sender);
  }

  // Photo message: image = the picture as base64 (JPG / PNG / GIF / WEBP, 1.4 MB at most).
  // The file is saved first; if the message can't be stored the file is removed again.
  static async sendImage(
    ledgerId: number, sender: 'USER' | 'ADMIN', senderName: string, image: unknown, replyToId?: unknown,
  ) {
    await ensureChatTables();
    const replyTo = await validReplyTarget(ledgerId, replyToId);
    const saved = await saveImage(ledgerId, image);
    let row: any;
    try {
      [row] = await pgSql<any[]>`
        INSERT INTO chat_messages (ledger_id, sender, sender_name, body, reply_to_id, kind, media_path, media_mime, media_size, media_width, media_height)
        VALUES (${ledgerId}, ${sender}, ${senderName.slice(0, 100)}, ${IMAGE_BODY}, ${replyTo}, 'image',
                ${saved.mediaPath}, ${saved.mime}, ${saved.size}, ${saved.width}, ${saved.height})
        RETURNING id, sender, sender_name, body, created_at, read_at, edited_at, deleted_at, original_body, reply_to_id, kind, duration_ms, media_width, media_height`;
    } catch (err) {
      await discardVoice(saved.mediaPath);
      throw err;
    }
    publishChatEvent({ type: 'message', ledgerId, messageId: row.id, sender });
    return toMessage((await withReplies(ledgerId, [row]))[0], sender);
  }

  // Marks the other side's messages as read (thread: only that conversation's, app only)
  static async markRead(ledgerId: number, reader: 'USER' | 'ADMIN', thread?: ChatThread) {
    const other = reader === 'USER' ? 'ADMIN' : 'USER';
    await pgSql`UPDATE chat_messages SET read_at = NOW() WHERE ledger_id = ${ledgerId} AND sender = ${other} AND read_at IS NULL ${threadCond(thread)}`;
    return { success: true };
  }

  // The app's chat list: the Admin chat and the Result chat, each with its last message and
  // unread count; Result also lists the latest results ("PUNJAB DAY: 45") for its preview line.
  static async threads(ledgerId: number) {
    await ensureChatTables();
    const out = await Promise.all((['admin', 'result'] as const).map(async (thread) => {
      const [last] = await pgSql<any[]>`
        SELECT sender, sender_name, body, created_at, read_at, deleted_at FROM chat_messages
        WHERE ledger_id = ${ledgerId} ${threadCond(thread)} ORDER BY id DESC LIMIT 1`;
      const [u] = await pgSql<Array<{ n: number }>>`
        SELECT COUNT(*)::int AS n FROM chat_messages
        WHERE ledger_id = ${ledgerId} AND sender = 'ADMIN' AND read_at IS NULL ${threadCond(thread)}`;
      const [admin] = thread === 'admin' ? await pgSql<any[]>`
        SELECT sender_name FROM chat_messages
        WHERE ledger_id = ${ledgerId} AND sender = 'ADMIN' ${threadCond(thread)} ORDER BY id DESC LIMIT 1` : [];
      let results: Array<{ shift: string; number: string }> = [];
      if (thread === 'result') {
        const recent = await pgSql<Array<{ body: string }>>`
          SELECT body FROM chat_messages WHERE ledger_id = ${ledgerId} ${threadCond(thread)} ORDER BY id DESC LIMIT 6`;
        results = recent.map(r => {
          const lines = r.body.split('\n');
          const shift = (lines[0] || '').replace(/\s*Result$/, '');
          const num = lines.find(l => l.startsWith('Result:'))?.slice(7).trim() || '';
          return { shift, number: num };
        }).filter(r => r.shift && r.number);
      }
      return {
        thread,
        name: thread === 'admin' ? (admin?.sender_name || 'Admin') : 'Result',
        unread: u?.n || 0,
        last: last ? {
          sender: last.sender as 'USER' | 'ADMIN',
          body: last.deleted_at ? DELETED_TEXT : hideResultAmount(last, last.body as string),
          createdAt: new Date(last.created_at).toISOString(),
          readAt: last.read_at ? new Date(last.read_at).toISOString() : null,
        } : null,
        results,
      };
    }));
    return out;
  }

  static async unreadCount(ledgerId: number) {
    await ensureChatTables();
    const [r] = await pgSql<Array<{ n: number }>>`
      SELECT COUNT(*)::int AS n FROM chat_messages WHERE ledger_id = ${ledgerId} AND sender = 'ADMIN' AND read_at IS NULL`;
    return { unread: r?.n || 0 };
  }
}
