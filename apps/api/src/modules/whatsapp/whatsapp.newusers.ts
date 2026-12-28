import type { UserSession } from '@pb/types';
import { sql as pgSql } from '@pb/database';
import { AppError, NotFoundError } from '../../common/errors.js';
import { ensureChatTables } from '../chat/chat.db.js';
import { ensureWhatsAppTables } from './whatsapp.db.js';
import { applyOutcome, finishEntry, partyProblem, type Entry, type PartyRow } from './whatsapp.entries.js';

// WhatsApp → New Users (Super Admin / Developer / Admin): numbers that sent a shift entry in a group
// but are no party's mobile (whatsapp.entries.ts keeps them, with each entry message, and replies
// "Your number … is not registered in the CRM …").
//
// The admin checks the number, then:
//   - Link to party: the number belongs to this party (a party that is new is first made on
//     Master → Ledger, as always). From then on the number is that party's for WhatsApp entries.
//   - Check again: after the mobile was saved on the party's Ledger, links it when exactly one
//     party has the number.
//   - Ignore: not a party (the messages stay, no entry is made).
// Linking makes the number's waiting messages into entries, through the same steps as a new message
// (locked / deactive, limit, duplicate, PENDING on Admin Reports → Chat Numbers for Accept /
// Reject) with the group reply for each. The shift timing is the one when the message was sent; a
// shift that has since moved to another date or declared its result can't take it any more.

const STATUSES = ['NEW', 'LINKED', 'IGNORED'];
const iso = (v: unknown) => (v ? new Date(v as string).toISOString() : null);
const actor = (user: UserSession) => user.username || `USER-${user.userId}`;

async function ready() {
  await ensureWhatsAppTables();
  await ensureChatTables();
}

// The number's waiting messages → entries (one at a time, oldest first)
async function processWaiting(newUserId: number, party: PartyRow) {
  const waiting = await pgSql<any[]>`
    SELECT u.*, m.group_jid, m.wa_message_id, m.body, s.name AS shift_name, s.open_date, s.status AS shift_status,
           s.declared_number, s.is_active
    FROM wa_unregistered_entries u
    JOIN wa_messages m ON m.id = u.message_id
    JOIN shifts s ON s.id = u.shift_id
    WHERE u.new_user_id = ${newUserId} AND u.status = 'WAITING'
    ORDER BY u.id`;
  const counts = { added: 0, duplicate: 0, failed: 0 };
  const problem = await partyProblem(party);

  for (const w of waiting) {
    const target = { messageRowId: w.message_id, chatJid: w.group_jid, waMessageId: w.wa_message_id, preview: String(w.body || '').slice(0, 200) };
    let reason: string | null = problem;
    if (!reason && !w.open_at_message) {
      reason = w.closed_reason === 'Entry time is over' || !w.closed_reason
        ? `${w.shift_name} time was over when the message was sent. Your entry cannot be added to this shift.`
        : `${w.shift_name}: ${w.closed_reason} (when the message was sent). Entry not added.`;
    }
    if (!reason && (!w.is_active || w.open_date !== w.business_date || w.shift_status !== 'OPEN' || w.declared_number)) {
      reason = w.open_date !== w.business_date
        ? `${w.shift_name} is now on ${w.open_date}; this entry was for ${w.business_date}. Entry not added.`
        : `${w.shift_name}: entry is closed (result declared or shift disabled). Entry not added.`;
    }

    let out;
    try {
      out = reason
        ? { kind: 'error' as const, reason }
        : await finishEntry(party, { id: w.shift_id, name: w.shift_name, businessDate: w.business_date },
          (Array.isArray(w.entries) ? w.entries : []) as Entry[], w.message_id);
    } catch (err: any) {
      out = { kind: 'error' as const, reason: `The entry could not be added: ${err?.message || 'CRM error'}` };
    }
    await applyOutcome(target, out);

    const status = out.kind === 'entry' ? 'ADDED' : out.kind === 'duplicate' ? 'DUPLICATE' : out.kind === 'error' ? 'FAILED' : 'ADDED';
    if (status === 'ADDED') counts.added++; else if (status === 'DUPLICATE') counts.duplicate++; else counts.failed++;
    await pgSql`
      UPDATE wa_unregistered_entries SET status = ${status}, processed_at = NOW(),
        batch_id = ${out.kind === 'entry' ? out.batchId : null},
        error = ${out.kind === 'error' ? out.reason.slice(0, 255) : null}
      WHERE id = ${w.id}`;
  }
  return counts;
}

async function linkTo(id: number, ledgerId: number, by: string, note: string | null) {
  const [party] = await pgSql<PartyRow[]>`
    SELECT id, party_name, real_name, is_locked FROM ledgers WHERE id = ${ledgerId} AND deleted_at IS NULL`;
  if (!party) throw new NotFoundError('Party not found');
  const [u] = await pgSql`
    UPDATE wa_new_users SET status = 'LINKED', ledger_id = ${party.id}, resolved_by = ${by}, resolved_at = NOW(),
      note = COALESCE(${note}, note)
    WHERE id = ${id} AND status <> 'LINKED' RETURNING id`;
  if (!u) {
    const [x] = await pgSql<Array<{ status: string }>>`SELECT status FROM wa_new_users WHERE id = ${id}`;
    if (!x) throw new NotFoundError('User not found');
    throw new AppError('This number is already linked to a party', 409, 'ALREADY_DONE');
  }
  const counts = await processWaiting(id, party);
  return { id, status: 'LINKED', partyName: party.party_name, ...counts };
}

export const WhatsAppNewUsers = {
  async list(q: Record<string, unknown>) {
    await ready();
    const status = typeof q.status === 'string' && STATUSES.includes(q.status.toUpperCase()) ? q.status.toUpperCase() : null;
    const search = typeof q.search === 'string' ? q.search.trim().slice(0, 60) : '';
    const where = pgSql`TRUE
      ${status ? pgSql`AND n.status = ${status}` : pgSql``}
      ${search ? pgSql`AND (n.phone ILIKE ${'%' + search + '%'} OR n.whatsapp_name ILIKE ${'%' + search + '%'})` : pgSql``}`;
    const users = await pgSql<any[]>`
      SELECT n.*, l.party_name, g.subject AS group_name
      FROM wa_new_users n
      LEFT JOIN ledgers l ON l.id = n.ledger_id
      LEFT JOIN wa_groups g ON g.jid = n.last_group_jid
      WHERE ${where}
      ORDER BY (n.status = 'NEW') DESC, n.last_seen_at DESC
      LIMIT 300`;
    const ids = users.map(u => u.id);
    const msgs = ids.length ? await pgSql<any[]>`
      SELECT u.id, u.new_user_id, u.status, u.error, u.batch_id, u.total_amount, u.entries, u.business_date,
             u.open_at_message, m.body, m.created_at AS received_at, s.name AS shift_name, b.status AS batch_status
      FROM wa_unregistered_entries u
      JOIN wa_messages m ON m.id = u.message_id
      JOIN shifts s ON s.id = u.shift_id
      LEFT JOIN chat_entry_batches b ON b.id = u.batch_id
      WHERE u.new_user_id IN ${pgSql(ids)}
      ORDER BY u.id DESC` : [];
    const byUser = new Map<number, any[]>();
    for (const r of msgs) {
      const list = byUser.get(r.new_user_id) || [];
      list.push({
        id: r.id,
        status: r.status,
        entryStatus: r.batch_status || null,
        error: r.error,
        batchId: r.batch_id,
        message: r.body || '',
        receivedAt: iso(r.received_at),
        shiftName: r.shift_name,
        businessDate: r.business_date,
        openAtMessage: r.open_at_message,
        totalAmount: parseFloat(r.total_amount),
        entries: Array.isArray(r.entries) ? r.entries : [],
      });
      byUser.set(r.new_user_id, list);
    }
    const [sum] = await pgSql<any[]>`
      SELECT COUNT(*) FILTER (WHERE status = 'NEW')::int AS new_count,
             COUNT(*) FILTER (WHERE status = 'LINKED')::int AS linked,
             COUNT(*) FILTER (WHERE status = 'IGNORED')::int AS ignored
      FROM wa_new_users`;
    return {
      rows: users.map(u => ({
        id: u.id,
        status: u.status,
        phone: u.phone,
        whatsappName: u.whatsapp_name || '',
        groupName: u.group_name || '',
        messageCount: u.message_count,
        firstSeenAt: iso(u.first_seen_at),
        lastSeenAt: iso(u.last_seen_at),
        ledgerId: u.ledger_id,
        partyName: u.party_name || null,
        resolvedBy: u.resolved_by,
        resolvedAt: iso(u.resolved_at),
        note: u.note,
        messages: byUser.get(u.id) || [],
      })),
      summary: { new: sum?.new_count || 0, linked: sum?.linked || 0, ignored: sum?.ignored || 0 },
    };
  },

  // Parties to link a number to (by name, username or mobile)
  async parties(q: Record<string, unknown>) {
    await ready();
    const search = typeof q.search === 'string' ? q.search.trim().slice(0, 60) : '';
    if (search.length < 2) return [];
    const digits = search.replace(/\D/g, '');
    const rows = await pgSql<any[]>`
      SELECT id, party_name, user_name, mobile, is_locked FROM ledgers
      WHERE deleted_at IS NULL AND (party_name ILIKE ${'%' + search + '%'} OR user_name ILIKE ${'%' + search + '%'}
        ${digits.length >= 4 ? pgSql`OR regexp_replace(COALESCE(mobile, ''), '\\D', '', 'g') LIKE ${'%' + digits + '%'}` : pgSql``})
      ORDER BY party_name LIMIT 20`;
    return rows.map(r => ({ id: r.id, partyName: r.party_name, userName: r.user_name || '', mobile: r.mobile || '', isLocked: !!r.is_locked }));
  },

  async link(id: number, user: UserSession, body: { ledgerId?: unknown; note?: unknown }) {
    await ready();
    const ledgerId = Number(body?.ledgerId);
    if (!Number.isInteger(ledgerId) || ledgerId <= 0) throw new AppError('Please choose a party', 400);
    const note = typeof body?.note === 'string' ? body.note.trim().slice(0, 255) || null : null;
    return linkTo(id, ledgerId, actor(user), note);
  },

  // The mobile was saved on the party's Ledger: link when exactly one party has it
  async recheck(id: number, user: UserSession) {
    await ready();
    const [u] = await pgSql<Array<{ phone10: string; status: string; whatsapp_name: string | null }>>`
      SELECT phone10, status, whatsapp_name FROM wa_new_users WHERE id = ${id}`;
    if (!u) throw new NotFoundError('User not found');
    if (u.status === 'LINKED') throw new AppError('This number is already linked to a party', 409, 'ALREADY_DONE');
    type P = { id: number; party_name: string; real_name: string | null };
    let parties: P[] = await pgSql<P[]>`
      SELECT id, party_name, real_name FROM ledgers
      WHERE deleted_at IS NULL AND right(regexp_replace(COALESCE(mobile, ''), '\\D', '', 'g'), 10) = ${u.phone10}`;
    if (parties.length > 1 && u.whatsapp_name) {
      const name = u.whatsapp_name.trim().toUpperCase();
      const named = parties.filter(p => p.party_name.trim().toUpperCase() === name || (p.real_name || '').trim().toUpperCase() === name);
      if (named.length === 1) parties = named;
    }
    if (!parties.length) {
      throw new AppError('No party has this mobile yet. Save it on the party in Master → Ledger, or use Link to party.', 400, 'NOT_FOUND_IN_LEDGER');
    }
    if (parties.length > 1) {
      throw new AppError(`This mobile is on ${parties.length} parties (${parties.slice(0, 5).map(p => p.party_name).join(', ')}). Use Link to party to choose one.`, 400, 'MANY_PARTIES');
    }
    return linkTo(id, parties[0].id, actor(user), 'Matched by Ledger mobile');
  },

  async ignore(id: number, user: UserSession, body: { note?: unknown }) {
    await ready();
    const note = typeof body?.note === 'string' ? body.note.trim().slice(0, 255) || null : null;
    const [u] = await pgSql`
      UPDATE wa_new_users SET status = 'IGNORED', resolved_by = ${actor(user)}, resolved_at = NOW(), note = COALESCE(${note}, note)
      WHERE id = ${id} AND status = 'NEW' RETURNING id`;
    if (!u) {
      const [x] = await pgSql<Array<{ status: string }>>`SELECT status FROM wa_new_users WHERE id = ${id}`;
      if (!x) throw new NotFoundError('User not found');
      throw new AppError(`This number is already ${x.status.toLowerCase()}`, 409, 'ALREADY_DONE');
    }
    await pgSql`UPDATE wa_unregistered_entries SET status = 'IGNORED', processed_at = NOW() WHERE new_user_id = ${id} AND status = 'WAITING'`;
    return { id, status: 'IGNORED' };
  },

  // An ignored number back to NEW (its new messages wait again; ignored ones stay ignored)
  async restore(id: number) {
    await ready();
    const [u] = await pgSql`UPDATE wa_new_users SET status = 'NEW', resolved_by = NULL, resolved_at = NULL WHERE id = ${id} AND status = 'IGNORED' RETURNING id`;
    if (!u) throw new AppError('Only an ignored number can be restored', 409, 'ALREADY_DONE');
    return { id, status: 'NEW' };
  },
};
