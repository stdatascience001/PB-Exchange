import { sql as pgSql } from '@pb/database';
import { ensureChatTables } from '../chat/chat.db.js';
import { getChatShift, normalizeChatEntry, MAX_ENTRIES_PER_BATCH, type ChatEntryType } from '../chat/chat.service.js';
import { publishChatEvent } from '../chat/chat.events.js';
import { LedgerService } from '../ledgers/ledger.service.js';
import { numbersWord, replyText } from './whatsapp.templates.js';

// Shift entries sent as WhatsApp group messages (WhatsApp Groups → "Shift entries").
//
// A party writes in the group:
//     DELHI BAZAAR
//     2=10        → Dara 02, ₹10
//     444=20      → Bahar 4, ₹20   (three of a digit)
//     5555=30     → Andar 5, ₹30   (four of a digit; A5 / B5 also work)
// and the message becomes one PENDING entry for Admin approval: the same entry the chat app makes
// (chat_entry_batches + chat_entries), shown on Admin Reports → Chat Numbers, where Accept makes the
// slip through the normal slip rules. Every message is its own entry (two messages = two entries,
// never merged); one message can never make two (batch_uid 'WA-M<wa_messages id>' is unique).
//
// Checked before the entry is made, each with a reply in the group that says what is wrong:
//   - the sender's phone number is one party's mobile (Ledger), not locked / deactive
//     (a number on several parties: the party whose name is the sender's WhatsApp name)
//   - the shift is named (its name, or the start of it: "delhi" → DELHI BAZAAR) and is open by the
//     chat app's entry timing (Data Entry Operator's, CHAT_TIMING_ROLE), at the message's own time
//   - each number line is valid, and the total is within the party's limit
// Duplicates: a message is handled once (its WhatsApp id); and a message with exactly the same
// numbers and amounts as the party's pending / accepted WhatsApp entry for the shift and day is
// marked DUPLICATE (no new entry, "already received" reply). Other amounts make a new entry.
// Replies: ⏳ pending when the entry is made, ✅ when an admin accepts it, ❌ with the reason when
// rejected (notifyWhatsAppEntry, called by Chat Numbers' Accept / Reject).

const ENTRY_REF = (messageRowId: number) => `WA-M${messageRowId}`;
const REPLY_BY = 'Shift entry';
const EXAMPLE = 'Example:\nDELHI BAZAAR\n2=10\n444=20\n5555=30';

const fmt = (n: number) => n.toLocaleString('en-IN', { maximumFractionDigits: 2 });

// "2=10", "44 - 160", "A5:30", "₹" / "rs" allowed around the amount
const NUMBER_LINE = /^([AaBb]?\d{1,4}|\d[AaBb])\s*(?:[=:\-/,*xX]|\s)\s*(\d+(?:\.\d{1,2})?)$/;
const cleanLine = (l: string) => l.replace(/₹|\brs\.?/gi, ' ').replace(/\s+/g, ' ').trim();

// Many numbers on one line, as parties also send them:
//   "04=35#05=30#06=30#"            (# between, a # at the end allowed)
//   "16(5)19(95)20(95)"             (number(amount), nothing between)
//   "01(115), 02(330), 03(185)"     (number(amount), comma between)
// Each piece is number=amount, number:amount or number(amount); # , ; or spaces between.
const MULTI_PIECE = /(\d[AaBb]|[AaBb]?\d{1,4})\s*(?:=|:|\()\s*(\d+(?:\.\d{1,2})?)\s*\)?/y;
const MULTI_SEP = /[\s#,;]*/y;
// "Total: 24850", "total 1220", "TOTAL = 500" (a line of its own, or at the end of a number line)
const TOTAL_LINE = /^total\b\s*[:=\-]?\s*(\d+(?:\.\d{1,2})?)$/i;
const TOTAL_TAIL = /\s*\btotal\b\s*[:=\-]?\s*(\d+(?:\.\d{1,2})?)$/i;

type Piece = { token: string; amount: string; raw: string };

// A line of several pieces → the pieces; { bad } = it starts like numbers but a piece can't be read
function splitMulti(line: string): { pieces: Piece[] } | { bad: string } | null {
  const pieces: Piece[] = [];
  let pos = 0;
  for (;;) {
    MULTI_SEP.lastIndex = pos;
    MULTI_SEP.exec(line);
    pos = MULTI_SEP.lastIndex;
    if (pos >= line.length) break;
    MULTI_PIECE.lastIndex = pos;
    const hit = MULTI_PIECE.exec(line);
    if (!hit) {
      if (!pieces.length) return null; // not a number line (e.g. the shift name, a chat text)
      const rest = line.slice(pos);
      return { bad: rest.split(/[\s#,;]/)[0].slice(0, 20) || rest.slice(0, 20) };
    }
    pieces.push({ token: hit[1], amount: hit[2], raw: hit[0].trim() });
    pos = MULTI_PIECE.lastIndex;
  }
  return pieces.length ? { pieces } : null;
}

const shortLine = (l: string) => (l.length > 80 ? `${l.slice(0, 80)}…` : l);

export type Entry = { entryType: ChatEntryType; numberValue: string; amount: number };

// The number as the party writes it → the slip's entry (same meaning as the CRM's slip screen)
function toEntry(token: string, amount: number): Entry {
  let entryType: ChatEntryType = 'DARA';
  let numberValue = token;
  // "A5" / "B3", or the digit first: "5A" / "3B" (as some parties write it, e.g. 0B(375) = B0)
  const letterFirst = token.match(/^([AaBb])(\d)$/);
  const digitFirst = token.match(/^(\d)([AaBb])$/);
  const haruf = letterFirst ? { letter: letterFirst[1], digit: letterFirst[2] }
    : digitFirst ? { letter: digitFirst[2], digit: digitFirst[1] } : null;
  if (haruf) {
    entryType = haruf.letter.toUpperCase() === 'A' ? 'HARUF_ANDAR' : 'HARUF_BAHAR';
    numberValue = haruf.digit;
  } else if (/^(\d)\1{3}$/.test(token)) {
    entryType = 'HARUF_ANDAR';
    numberValue = token[0];
  } else if (/^(\d)\1{2}$/.test(token)) {
    entryType = 'HARUF_BAHAR';
    numberValue = token[0];
  }
  // throws the same message the chat app shows ("Invalid number ...", "Invalid amount ...")
  return normalizeChatEntry({ entryType, numberValue, amount });
}

const norm = (s: string) => s.toUpperCase().replace(/\bSHIFT\b/g, '').replace(/[^A-Z0-9]/g, '');

export type Outcome =
  | { kind: 'ignore' }
  | { kind: 'error'; reason: string }
  | { kind: 'entry'; batchId: number; shiftName: string; total: number; count: number }
  | { kind: 'duplicate'; batchId: number; status: string; sentAt: string;
      ledgerId: number; shiftId: number; businessDate: string; entries: Entry[]; total: number }
  | { kind: 'unregistered'; reason: string; phone: string; entries: Entry[]; total: number;
      shift: { id: number; name: string; businessDate: string; isOpen: boolean; reason: string | null } };

// The numbers of an entry as one text, order not counted (2=10 / 4=60 is the same as 4=60 / 2=10)
const fingerprint = (list: Array<{ entryType: string; numberValue: string; amount: number | string }>) =>
  list.map(e => `${e.entryType}:${e.numberValue}:${Number(e.amount).toFixed(2)}`).sort().join('|');

// Entries still standing (a rejected / cancelled one may be sent again)
const LIVE_STATUSES = ['PENDING', 'PROCESSING', 'ACCEPTED'];

export type IncomingEntryMessage = {
  messageRowId: number;
  chatJid: string;
  waMessageId: string | null;
  body: string;
  preview: string;
  senderJid: string | null;
  senderName: string | null;
  at: string; // ISO time of the message
};

// The "waiting for approval" reply (text editable: WhatsApp Groups → Settings → Auto Reply)
export const PENDING_TEXT = (shiftName: string, total: number, count: number) =>
  replyText('pending', { shift: shiftName, total: fmt(total), count, numbers: numbersWord(count) });

async function reply(m: Pick<IncomingEntryMessage, 'chatJid' | 'waMessageId' | 'preview'>, text: string) {
  if (!text) return; // this reply is switched off on Settings → Auto Reply
  await pgSql`
    INSERT INTO wa_messages (group_jid, from_me, kind, body, quoted_wa_id, quoted_body, status, auto_reply, sent_by_name)
    VALUES (${m.chatJid}, TRUE, 'text', ${text}, ${m.waMessageId}, ${m.preview}, 'QUEUED', TRUE, ${REPLY_BY})`;
}

export type ParsedEntryText =
  | { kind: 'ignore' }
  | { kind: 'error'; reason: string }
  | { kind: 'parsed'; shift: { id: number; name: string }; entries: Entry[] };

// The message's text → its shift and numbers (no database: the active shifts are given)
export function parseEntryText(body: string, shifts: Array<{ id: number; name: string }>): ParsedEntryText {
  const lines = body.split(/\r?\n/).map(cleanLine).filter(Boolean);
  if (!lines.length) return { kind: 'ignore' };
  const numberLines: Piece[] = [];
  const textLines: string[] = [];
  const badPieces: string[] = []; // a number line with a piece that can't be read (e.g. "0B(375)")
  let statedTotal: number | null = null; // "Total: 24850" written by the party: checked below
  for (const raw of lines) {
    let l = raw;
    const totalOnly = l.match(TOTAL_LINE);
    if (totalOnly) { statedTotal = Number(totalOnly[1]); continue; }
    const hit = l.match(NUMBER_LINE);
    if (hit) { numberLines.push({ token: hit[1], amount: hit[2], raw: l }); continue; }
    // "85(10)96(70)98(185) total 1220": the total at the end of a number line
    const tail = l.match(TOTAL_TAIL);
    if (tail && tail.index && tail.index > 0) {
      const before = l.slice(0, tail.index).trim();
      if (splitMulti(before) || NUMBER_LINE.test(before)) { statedTotal = Number(tail[1]); l = before; }
    }
    const one = l.match(NUMBER_LINE);
    if (one) { numberLines.push({ token: one[1], amount: one[2], raw: l }); continue; }
    const multi = splitMulti(l);
    if (multi && 'pieces' in multi) numberLines.push(...multi.pieces);
    else if (multi && 'bad' in multi) badPieces.push(multi.bad);
    else textLines.push(l);
  }

  // The shift: the first text line, by its name or the start of it ("delhi" → DELHI BAZAAR)
  const shiftLine = textLines[0] ?? '';
  const key = norm(shiftLine);
  let matches = key ? shifts.filter(s => norm(s.name) === key) : [];
  if (!matches.length && key.length >= 3) matches = shifts.filter(s => norm(s.name).startsWith(key));

  // An ordinary chat message (no numbers, no shift name): not an entry
  if (!numberLines.length && !matches.length) return { kind: 'ignore' };

  if (!shiftLine) return { kind: 'error', reason: `Please write the shift name on the first line.\n${EXAMPLE}` };
  if (!matches.length) {
    const names = shifts.map(s => s.name).join(', ');
    return { kind: 'error', reason: `Shift "${shiftLine}" not found.${names ? ` Shifts: ${names}` : ''}` };
  }
  if (matches.length > 1) {
    return { kind: 'error', reason: `"${shiftLine}" matches more than one shift (${matches.map(s => s.name).join(', ')}). Please write the full shift name.` };
  }
  const shift = matches[0];
  if (textLines.length > 1) {
    return { kind: 'error', reason: `Line not understood: "${shortLine(textLines[1])}". Write one number per line as number=amount.\n${EXAMPLE}` };
  }
  if (badPieces.length) {
    return { kind: 'error', reason: `${shift.name}: "${badPieces[0]}" is not a valid number. Write number=amount or number(amount), e.g. 04=35 or 04(35). Entry not added.` };
  }
  if (!numberLines.length) return { kind: 'error', reason: `${shift.name}: no numbers found.\n${EXAMPLE}` };
  if (numberLines.length > MAX_ENTRIES_PER_BATCH) {
    return { kind: 'error', reason: `${shift.name}: at most ${MAX_ENTRIES_PER_BATCH} numbers in one message.` };
  }

  const entries: Entry[] = [];
  for (const n of numberLines) {
    try {
      entries.push(toEntry(n.token, Number(n.amount)));
    } catch (err: any) {
      return { kind: 'error', reason: `${shift.name}: line "${shortLine(n.raw)}": ${err?.message || 'invalid'}` };
    }
  }
  // The party wrote a total: the numbers must add up to it (a typo in a number or the total)
  if (statedTotal !== null) {
    const sum = Math.round(entries.reduce((t, e) => t + e.amount, 0) * 100) / 100;
    if (Math.abs(sum - statedTotal) > 0.001) {
      return { kind: 'error', reason: `${shift.name}: total written ₹${fmt(statedTotal)}, but the ${entries.length} numbers add up to ₹${fmt(sum)}. Please check and send again. Entry not added.` };
    }
  }
  return { kind: 'parsed', shift, entries };
}

export type PartyRow = { id: number; party_name: string; real_name: string | null; is_locked: boolean };
export type EntryShift = { id: number; name: string; businessDate: string };

export const NOT_REGISTERED_TEXT = (phone: string) =>
  `Your number (+${phone}) is not registered in the CRM, so the entry was not added. Please contact the admin.`;

// Locked / deactive party: the reason (null = fine)
export async function partyProblem(party: PartyRow): Promise<string | null> {
  if (party.is_locked) return `${party.party_name}: account is locked. Entry not added.`;
  if (!(await LedgerService.isAccountActive(party.id))) return `${party.party_name}: account is deactive. Entry not added.`;
  return null;
}

// The party's limit, then the entry itself (PENDING), unless it is a duplicate of the party's
// entry already sent. Used for a new message, and for a waiting message of a WhatsApp → New Users
// number once an admin links it to its party (whatsapp.newusers.ts).
export async function finishEntry(party: PartyRow, shift: EntryShift, entries: Entry[], messageRowId: number): Promise<Outcome> {
  const total = Math.round(entries.reduce((s, e) => s + e.amount, 0) * 100) / 100;
  const [limitRow] = await pgSql<Array<{ bet_limit: string }>>`SELECT bet_limit FROM ledgers WHERE id = ${party.id}`;
  const limit = parseFloat(limitRow?.bet_limit || '0');
  if (limit > 0 && total > limit) {
    return { kind: 'error', reason: `${shift.name}: total ₹${fmt(total)} is more than your limit of ₹${fmt(limit)}. Entry not added.` };
  }

  const batchUid = ENTRY_REF(messageRowId);
  const mine = fingerprint(entries);
  const made = await pgSql.begin(async (tx: any) => {
    // one party + shift at a time, so two identical messages arriving together can't both pass
    await tx`SELECT pg_advisory_xact_lock(hashtext(${`wa-entry:${party.id}:${shift.id}`}))`;

    // Duplicate: the same party already sent exactly these numbers and amounts for this shift and
    // day (a WhatsApp entry still pending / accepted). Different amounts = a new entry.
    const same = await tx`
      SELECT id, status, created_at FROM chat_entry_batches
      WHERE ledger_id = ${party.id} AND shift_id = ${shift.id} AND business_date = ${shift.businessDate}
        AND batch_uid LIKE 'WA-%' AND status IN ${tx(LIVE_STATUSES)}
        AND entry_count = ${entries.length} AND total_amount = ${total}
      ORDER BY id`;
    if (same.length) {
      const rows = await tx`
        SELECT batch_id, entry_type, number_value, amount FROM chat_entries
        WHERE batch_id IN ${tx(same.map((b: any) => b.id))}`;
      for (const b of same) {
        const list = rows.filter((r: any) => r.batch_id === b.id)
          .map((r: any) => ({ entryType: r.entry_type, numberValue: r.number_value, amount: r.amount }));
        if (fingerprint(list) === mine) return { duplicateOf: b };
      }
    }

    const [b] = await tx`
      INSERT INTO chat_entry_batches (batch_uid, ledger_id, shift_id, business_date, total_amount, entry_count)
      VALUES (${batchUid}, ${party.id}, ${shift.id}, ${shift.businessDate}, ${total}, ${entries.length})
      ON CONFLICT (batch_uid) DO NOTHING
      RETURNING id`;
    if (!b) return null;
    await tx`
      INSERT INTO chat_entries ${tx(entries.map(e => ({
        batch_id: b.id, entry_type: e.entryType, number_value: e.numberValue, amount: e.amount,
      })))}`;
    return { batchId: b.id as number };
  });
  if (made?.duplicateOf) {
    const d = made.duplicateOf;
    const sentAt = new Date(d.created_at).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', hour12: true });
    return { kind: 'duplicate', batchId: d.id, status: d.status, sentAt,
      ledgerId: party.id, shiftId: shift.id, businessDate: shift.businessDate, entries, total };
  }
  const batchId = made?.batchId as number | undefined;
  if (!batchId) return { kind: 'ignore' }; // already made for this message (same WhatsApp message id)
  publishChatEvent({ type: 'entry', ledgerId: party.id, batchId, status: 'PENDING' });
  return { kind: 'entry', batchId, shiftName: shift.name, total, count: entries.length };
}

async function evaluate(m: IncomingEntryMessage): Promise<Outcome> {
  const shifts = await pgSql<Array<{ id: number; name: string }>>`SELECT id, name FROM shifts WHERE is_active = TRUE`;
  const parsed = parseEntryText(m.body, shifts);
  if (parsed.kind !== 'parsed') return parsed;
  const { shift: shiftRow, entries } = parsed;

  // The party: by the sender's phone number (Ledger → Mobile)
  const phone = m.senderJid?.endsWith('@s.whatsapp.net') ? m.senderJid.split('@')[0].split(':')[0] : '';
  if (phone.length < 10) {
    return { kind: 'error', reason: 'Your phone number could not be read from WhatsApp, so the entry was not added. Please contact the admin.' };
  }
  const last10 = phone.slice(-10);

  // The entry window: the chat app's (Data Entry Operator's) timing, at the time the message was sent
  const sentAt = new Date(m.at);
  const shift = await getChatShift(shiftRow.id, Number.isNaN(sentAt.getTime()) ? undefined : sentAt);

  // A number an admin linked to its party on WhatsApp → New Users comes first
  const [linked] = await pgSql<Array<{ ledger_id: number }>>`
    SELECT ledger_id FROM wa_new_users WHERE phone10 = ${last10} AND status = 'LINKED' AND ledger_id IS NOT NULL`;
  let parties: PartyRow[] = linked
    ? await pgSql<PartyRow[]>`SELECT id, party_name, real_name, is_locked FROM ledgers WHERE id = ${linked.ledger_id} AND deleted_at IS NULL`
    : await pgSql<PartyRow[]>`
        SELECT id, party_name, real_name, is_locked FROM ledgers
        WHERE deleted_at IS NULL AND right(regexp_replace(COALESCE(mobile, ''), '\\D', '', 'g'), 10) = ${last10}`;
  if (linked && !parties.length) {
    return { kind: 'error', reason: 'The party this number is linked to was not found in the CRM. Entry not added. Please contact the admin.' };
  }
  if (parties.length > 1 && m.senderName) {
    // a number saved on several parties: the one named like the sender's WhatsApp name
    const name = m.senderName.trim().toUpperCase();
    parties = parties.filter(p => p.party_name.trim().toUpperCase() === name || (p.real_name || '').trim().toUpperCase() === name);
  }
  if (!parties.length) {
    // kept on WhatsApp → New Users until an admin links the number to its party
    const total = Math.round(entries.reduce((sum, e) => sum + e.amount, 0) * 100) / 100;
    return { kind: 'unregistered', reason: NOT_REGISTERED_TEXT(phone), phone, shift, entries, total };
  }
  if (parties.length > 1) {
    return { kind: 'error', reason: `Your number (+${phone}) is saved on more than one party, so the entry was not added. Please contact the admin.` };
  }
  const party = parties[0];
  const problem = await partyProblem(party);
  if (problem) return { kind: 'error', reason: problem };

  if (!shift.isOpen) {
    const why = shift.reason === 'Entry time is over' ? 'time is over. Your entry cannot be added to this shift.' : `${shift.reason || 'entry is closed'}. Entry not added.`;
    return { kind: 'error', reason: `${shift.name} ${why}` };
  }
  return finishEntry(party, { id: shift.id, name: shift.name, businessDate: shift.businessDate }, entries, m.messageRowId);
}

export type ReplyTarget = Pick<IncomingEntryMessage, 'messageRowId' | 'chatJid' | 'waMessageId' | 'preview'>;

// The result of a message, saved on it, with its reply in the group
export async function applyOutcome(m: ReplyTarget, out: Outcome, sender?: { jid: string | null; name: string | null }) {
  if (out.kind === 'ignore') return;
  if (out.kind === 'duplicate') {
    const note = `Same numbers and amounts as the entry sent at ${out.sentAt} (${out.status.toLowerCase()}). No new entry made.`;
    await pgSql`UPDATE wa_messages SET entry_status = 'DUPLICATE', entry_note = ${note} WHERE id = ${m.messageRowId}`;
    // its own record for WhatsApp → Duplicate Entries (one per message: a resent message adds none)
    const inserted = await pgSql`
      INSERT INTO wa_duplicate_entries (message_id, ledger_id, shift_id, business_date, original_batch_id, entries, total_amount, entry_count)
      VALUES (${m.messageRowId}, ${out.ledgerId}, ${out.shiftId}, ${out.businessDate}, ${out.batchId},
              ${JSON.stringify(out.entries)}::jsonb, ${out.total}, ${out.entries.length})
      ON CONFLICT (message_id) DO NOTHING RETURNING id`;
    if (inserted.length) await reply(m, await replyText('duplicate', {}));
    return;
  }
  if (out.kind === 'unregistered') {
    // WhatsApp → New Users: one row per number (a number that writes again is the same user), one
    // waiting entry per message (a resent message adds none)
    const inserted = await pgSql.begin(async (tx: any) => {
      const [u] = await tx`
        INSERT INTO wa_new_users (phone, phone10, sender_jid, whatsapp_name, last_group_jid)
        VALUES (${out.phone}, ${out.phone.slice(-10)}, ${sender?.jid ?? null}, ${sender?.name ?? null}, ${m.chatJid})
        ON CONFLICT (phone10) DO UPDATE SET
          whatsapp_name = COALESCE(EXCLUDED.whatsapp_name, wa_new_users.whatsapp_name),
          last_group_jid = EXCLUDED.last_group_jid, last_seen_at = NOW()
        RETURNING id`;
      const [e] = await tx`
        INSERT INTO wa_unregistered_entries (message_id, new_user_id, shift_id, business_date, entries, total_amount,
                                             entry_count, open_at_message, closed_reason)
        VALUES (${m.messageRowId}, ${u.id}, ${out.shift.id}, ${out.shift.businessDate}, ${JSON.stringify(out.entries)}::jsonb,
                ${out.total}, ${out.entries.length}, ${out.shift.isOpen}, ${out.shift.isOpen ? null : out.shift.reason})
        ON CONFLICT (message_id) DO NOTHING RETURNING id`;
      if (e) await tx`UPDATE wa_new_users SET message_count = message_count + 1 WHERE id = ${u.id}`;
      return !!e;
    });
    await pgSql`UPDATE wa_messages SET entry_status = 'UNREGISTERED', entry_note = ${out.reason} WHERE id = ${m.messageRowId}`;
    if (inserted) await reply(m, await replyText('notRegistered', { phone: out.phone, shift: out.shift.name, total: fmt(out.total) }));
    return;
  }
  if (out.kind === 'error') {
    await pgSql`UPDATE wa_messages SET entry_status = 'ERROR', entry_note = ${out.reason} WHERE id = ${m.messageRowId}`;
    await reply(m, await replyText('error', { reason: out.reason }));
    return;
  }
  await pgSql`UPDATE wa_messages SET entry_status = 'PENDING', entry_batch_id = ${out.batchId}, entry_note = NULL WHERE id = ${m.messageRowId}`;
  await reply(m, await PENDING_TEXT(out.shiftName, out.total, out.count));
}

// A new group message from someone else (whatsapp.client.ts → onMessages). true: it was a shift
// entry (made, or refused with a reply), so the general auto reply is not sent for it as well.
export async function handleEntryMessage(m: IncomingEntryMessage): Promise<boolean> {
  const [cfg] = await pgSql<Array<{ on: boolean; enabled: boolean }>>`
    SELECT s.entries_enabled AS on, COALESCE(g.enabled, TRUE) AS enabled
    FROM wa_state s LEFT JOIN wa_groups g ON g.jid = ${m.chatJid} WHERE s.id = 1`;
  if (!cfg?.on || !cfg.enabled || !m.body.trim()) return false;
  await ensureChatTables();

  let out: Outcome;
  try {
    out = await evaluate(m);
  } catch (err: any) {
    console.warn(`[WhatsApp] shift entry failed: ${err?.message || err}`);
    out = { kind: 'error', reason: 'The entry could not be added because of a problem in the CRM. Please send it again or contact the admin.' };
  }
  if (out.kind === 'ignore') return false;
  await applyOutcome(m, out, { jid: m.senderJid, name: m.senderName });
  return true;
}

// Chat Numbers → Accept / Reject of an entry that came from WhatsApp: the reply in the group,
// quoting the party's message. Best effort: never stops the Accept / Reject itself.
export async function notifyWhatsAppEntry(batchId: number): Promise<void> {
  try {
    const [r] = await pgSql<any[]>`
      SELECT m.group_jid, m.wa_message_id, m.body, m.kind, b.status, b.total_amount, b.reject_reason,
             s.name AS shift_name, t.slip_number
      FROM wa_messages m
      JOIN chat_entry_batches b ON b.id = m.entry_batch_id
      JOIN shifts s ON s.id = b.shift_id
      LEFT JOIN transactions t ON t.id = b.transaction_id
      WHERE m.entry_batch_id = ${batchId} AND NOT m.from_me
      LIMIT 1`;
    if (!r) return;
    const total = fmt(parseFloat(r.total_amount));
    let text: string | null = null;
    if (r.status === 'ACCEPTED') text = await replyText('accepted', { shift: r.shift_name, total, slip: r.slip_number || null });
    else if (r.status === 'REJECTED') text = await replyText('rejected', { shift: r.shift_name, total, reason: r.reject_reason || null });
    if (!text) return;
    await pgSql`
      INSERT INTO wa_messages (group_jid, from_me, kind, body, quoted_wa_id, quoted_body, status, auto_reply, sent_by_name)
      VALUES (${r.group_jid}, TRUE, 'text', ${text}, ${r.wa_message_id}, ${String(r.body || '').slice(0, 200)}, 'QUEUED', TRUE, ${REPLY_BY})`;
  } catch (err: any) {
    console.warn(`[WhatsApp] entry reply failed: ${err?.message || err}`);
  }
}

export const isWhatsAppEntry = (batchUid: string | null | undefined) => !!batchUid && batchUid.startsWith('WA-');
