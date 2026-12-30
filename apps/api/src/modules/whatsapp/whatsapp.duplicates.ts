import type { UserSession } from '@pb/types';
import { sql as pgSql } from '@pb/database';
import { AppError, NotFoundError } from '../../common/errors.js';
import { ensureChatTables } from '../chat/chat.db.js';
import { publishChatEvent } from '../chat/chat.events.js';
import { ensureWhatsAppTables } from './whatsapp.db.js';
import { PENDING_TEXT } from './whatsapp.entries.js';

// WhatsApp → Duplicate Entries (Super Admin / Developer / Admin): the group messages that had the
// same numbers and amounts as the party's entry already sent for the shift and day
// (whatsapp.entries.ts). No entry is made for them; here an admin compares each with the original
// and either confirms it as a duplicate, or sends it for approval as a new entry (it then waits on
// Admin Reports → Chat Numbers like any WhatsApp entry: Accept / Reject, with the group reply).

type EntryJson = { entryType: string; numberValue: string; amount: number };
const STATUSES = ['DUPLICATE', 'CONFIRMED', 'CONVERTED'];

const iso = (v: unknown) => (v ? new Date(v as string).toISOString() : null);
const phoneOf = (jid: string | null) => (jid ? String(jid).split('@')[0].split(':')[0] : '');

async function ready() {
  await ensureWhatsAppTables();
  await ensureChatTables();
}

export const WhatsAppDuplicates = {
  async list(q: Record<string, unknown>) {
    await ready();
    const date = typeof q.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(q.date) ? q.date : null;
    const status = typeof q.status === 'string' && STATUSES.includes(q.status.toUpperCase()) ? q.status.toUpperCase() : null;
    const search = typeof q.search === 'string' ? q.search.trim().slice(0, 60) : '';
    const where = pgSql`TRUE
      ${date ? pgSql`AND d.business_date = ${date}` : pgSql``}
      ${status ? pgSql`AND d.status = ${status}` : pgSql``}
      ${search ? pgSql`AND (l.party_name ILIKE ${'%' + search + '%'} OR m.sender_name ILIKE ${'%' + search + '%'}
                           OR m.sender_jid ILIKE ${'%' + search + '%'})` : pgSql``}`;

    const rows = await pgSql<any[]>`
      SELECT d.*, l.party_name, s.name AS shift_name,
             m.sender_name, m.sender_jid, m.body, m.created_at AS received_at, g.subject AS group_name,
             ob.status AS orig_status, ob.total_amount AS orig_total, ob.created_at AS orig_created_at,
             ot.slip_number AS orig_slip, om.body AS orig_body, om.created_at AS orig_received_at,
             cb.status AS conv_status, ct.slip_number AS conv_slip
      FROM wa_duplicate_entries d
      JOIN wa_messages m ON m.id = d.message_id
      LEFT JOIN wa_groups g ON g.jid = m.group_jid
      JOIN ledgers l ON l.id = d.ledger_id
      JOIN shifts s ON s.id = d.shift_id
      LEFT JOIN chat_entry_batches ob ON ob.id = d.original_batch_id
      LEFT JOIN transactions ot ON ot.id = ob.transaction_id
      LEFT JOIN LATERAL (
        SELECT body, created_at FROM wa_messages
        WHERE entry_batch_id = d.original_batch_id AND NOT from_me ORDER BY id LIMIT 1
      ) om ON TRUE
      LEFT JOIN chat_entry_batches cb ON cb.id = d.converted_batch_id
      LEFT JOIN transactions ct ON ct.id = cb.transaction_id
      WHERE ${where}
      ORDER BY d.id DESC
      LIMIT 500`;

    // the original entry's numbers, for the comparison
    const origIds = [...new Set(rows.map(r => r.original_batch_id))];
    const origEntries = origIds.length
      ? await pgSql<any[]>`SELECT batch_id, entry_type, number_value, amount FROM chat_entries WHERE batch_id IN ${pgSql(origIds)} ORDER BY id`
      : [];
    const byBatch = new Map<number, EntryJson[]>();
    for (const e of origEntries) {
      const list = byBatch.get(e.batch_id) || [];
      list.push({ entryType: e.entry_type, numberValue: e.number_value, amount: parseFloat(e.amount) });
      byBatch.set(e.batch_id, list);
    }

    const [sum] = await pgSql<any[]>`
      SELECT COUNT(*) FILTER (WHERE d.status = 'DUPLICATE')::int AS new_count,
             COUNT(*) FILTER (WHERE d.status = 'CONFIRMED')::int AS confirmed,
             COUNT(*) FILTER (WHERE d.status = 'CONVERTED')::int AS converted
      FROM wa_duplicate_entries d
      JOIN wa_messages m ON m.id = d.message_id
      JOIN ledgers l ON l.id = d.ledger_id
      WHERE ${where}`;

    return {
      rows: rows.map(r => ({
        id: r.id,
        status: r.status,
        partyName: r.party_name,
        senderName: r.sender_name || '',
        phone: phoneOf(r.sender_jid),
        groupName: r.group_name || '',
        message: r.body || '',
        receivedAt: iso(r.received_at),
        shiftName: r.shift_name,
        businessDate: r.business_date,
        totalAmount: parseFloat(r.total_amount),
        entries: (Array.isArray(r.entries) ? r.entries : []) as EntryJson[],
        original: {
          batchId: r.original_batch_id,
          status: r.orig_status || null,
          totalAmount: r.orig_total != null ? parseFloat(r.orig_total) : null,
          slipNumber: r.orig_slip || null,
          message: r.orig_body || null,
          receivedAt: iso(r.orig_received_at || r.orig_created_at),
          entries: byBatch.get(r.original_batch_id) || [],
        },
        convertedBatchId: r.converted_batch_id,
        convertedStatus: r.conv_status || null,
        convertedSlip: r.conv_slip || null,
        reviewedBy: r.reviewed_by,
        reviewedAt: iso(r.reviewed_at),
        reviewNote: r.review_note,
        createdAt: iso(r.created_at),
      })),
      summary: { new: sum?.new_count || 0, confirmed: sum?.confirmed || 0, converted: sum?.converted || 0 },
    };
  },

  // The admin checked it: it is a duplicate (no entry is ever made for it)
  async confirm(id: number, user: UserSession, note: unknown) {
    await ready();
    const text = typeof note === 'string' ? note.trim().slice(0, 255) || null : null;
    const by = user.username || `USER-${user.userId}`;
    const [row] = await pgSql`
      UPDATE wa_duplicate_entries SET status = 'CONFIRMED', reviewed_by = ${by}, reviewed_at = NOW(), review_note = ${text}
      WHERE id = ${id} AND status = 'DUPLICATE' RETURNING id`;
    if (!row) await this.assertOpen(id);
    return { id, status: 'CONFIRMED' };
  },

  // Not a duplicate after all (the party meant to send it twice): a new entry PENDING approval,
  // like any WhatsApp entry (Chat Numbers → Accept makes the slip, with the normal rules)
  async convert(id: number, user: UserSession, note: unknown) {
    await ready();
    const text = typeof note === 'string' ? note.trim().slice(0, 255) || null : null;
    const by = user.username || `USER-${user.userId}`;
    const made = await pgSql.begin(async (tx: any) => {
      const [d] = await tx`SELECT * FROM wa_duplicate_entries WHERE id = ${id} FOR UPDATE`;
      if (!d) throw new NotFoundError('Duplicate entry not found');
      if (d.status !== 'DUPLICATE') throw new AppError(`This entry is already ${String(d.status).toLowerCase()}`, 409, 'ALREADY_DONE');
      const entries: EntryJson[] = Array.isArray(d.entries) ? d.entries : [];
      if (!entries.length) throw new AppError('This message has no numbers', 400);

      const [b] = await tx`
        INSERT INTO chat_entry_batches (batch_uid, ledger_id, shift_id, business_date, total_amount, entry_count, note)
        VALUES (${`WA-D${d.id}`}, ${d.ledger_id}, ${d.shift_id}, ${d.business_date}, ${d.total_amount}, ${entries.length},
                ${`Sent from WhatsApp Duplicate Entries by ${by}`})
        RETURNING id`;
      await tx`
        INSERT INTO chat_entries ${tx(entries.map(e => ({
          batch_id: b.id, entry_type: e.entryType, number_value: e.numberValue, amount: e.amount,
        })))}`;
      await tx`
        UPDATE wa_duplicate_entries SET status = 'CONVERTED', converted_batch_id = ${b.id},
          reviewed_by = ${by}, reviewed_at = NOW(), review_note = ${text}
        WHERE id = ${id}`;
      // the message now stands for this entry: its badge follows it, and Accept / Reject reply to it
      await tx`UPDATE wa_messages SET entry_status = 'PENDING', entry_batch_id = ${b.id}, entry_note = NULL WHERE id = ${d.message_id}`;
      const [m] = await tx`
        SELECT m.group_jid, m.wa_message_id, m.body, s.name AS shift_name
        FROM wa_messages m JOIN shifts s ON s.id = ${d.shift_id} WHERE m.id = ${d.message_id}`;
      // (no reply when "Entry received" is switched off on Settings → Auto Reply)
      const pendingText = m ? await PENDING_TEXT(m.shift_name, parseFloat(d.total_amount), entries.length) : '';
      if (m && pendingText) {
        await tx`
          INSERT INTO wa_messages (group_jid, from_me, kind, body, quoted_wa_id, quoted_body, status, auto_reply, sent_by_name)
          VALUES (${m.group_jid}, TRUE, 'text', ${pendingText},
                  ${m.wa_message_id}, ${String(m.body || '').slice(0, 200)}, 'QUEUED', TRUE, 'Shift entry')`;
      }
      return { batchId: b.id as number, ledgerId: d.ledger_id as number };
    });
    publishChatEvent({ type: 'entry', ledgerId: made.ledgerId, batchId: made.batchId, status: 'PENDING' });
    return { id, status: 'CONVERTED', batchId: made.batchId };
  },

  async assertOpen(id: number) {
    const [d] = await pgSql<Array<{ status: string }>>`SELECT status FROM wa_duplicate_entries WHERE id = ${id}`;
    if (!d) throw new NotFoundError('Duplicate entry not found');
    throw new AppError(`This entry is already ${d.status.toLowerCase()}`, 409, 'ALREADY_DONE');
  },
};
