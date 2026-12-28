import { z } from 'zod';
import type { UserSession } from '@pb/types';
import { sql as pgSql } from '@pb/database';
import { AppError } from '../../common/errors.js';
import { ensureWhatsAppTables } from './whatsapp.db.js';
import { previewOf } from './whatsapp.client.js';

// WhatsApp Groups → Settings → Delete Data (Super Admin / Developer / Admin): deletes the CRM's
// saved copy of WhatsApp chats — all of it, one month or one day (India time), all chats, groups
// only or 1-on-1 only. Nothing changes on WhatsApp or on the phone.
//
// Always kept: a message a shift entry was made from (or refused / duplicate / not registered, so
// WhatsApp Transaction, Duplicate Entries and New Users keep their record), the CRM's shift-entry
// replies, and replies still waiting to be sent. By day / month: a chat left with no messages is
// removed — except a group the linked number is still in (it stays, empty; new messages fill it).
// All data: every chat (groups and 1-on-1, as chosen) leaves the list. The linked number's groups
// come back at the next login (or with their next message); entry messages kept stay in the
// database for the entry pages (they show again in a group that comes back).

const TZ = 'Asia/Kolkata';

const scopeSchema = z.object({
  scope: z.enum(['all', 'month', 'day']),
  month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Choose a month').optional(),
  day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Choose a day').optional(),
  chats: z.enum(['all', 'groups', 'personal']).default('all'),
});
type Scope = z.infer<typeof scopeSchema>;

function parseScope(input: unknown): Scope {
  const p = scopeSchema.safeParse(input ?? {});
  if (!p.success) throw new AppError(p.error.issues[0]?.message || 'Invalid choice', 400, 'VALIDATION_ERROR');
  if (p.data.scope === 'month' && !p.data.month) throw new AppError('Choose a month', 400, 'VALIDATION_ERROR');
  if (p.data.scope === 'day' && !p.data.day) throw new AppError('Choose a day', 400, 'VALIDATION_ERROR');
  return p.data;
}

// The messages that would be deleted (the WHERE part, on wa_messages m joined to wa_groups g)
function deletable(s: Scope) {
  const when = s.scope === 'month'
    ? pgSql`to_char(m.created_at AT TIME ZONE ${TZ}, 'YYYY-MM') = ${s.month!}`
    : s.scope === 'day'
      ? pgSql`(m.created_at AT TIME ZONE ${TZ})::date = ${s.day!}::date`
      : pgSql`TRUE`;
  const which = s.chats === 'groups' ? pgSql`g.is_group` : s.chats === 'personal' ? pgSql`NOT g.is_group` : pgSql`TRUE`;
  return pgSql`
    ${when} AND ${which}
    AND m.entry_status IS NULL AND m.entry_batch_id IS NULL
    AND NOT EXISTS (SELECT 1 FROM wa_duplicate_entries d WHERE d.message_id = m.id)
    AND NOT EXISTS (SELECT 1 FROM wa_unregistered_entries u WHERE u.message_id = m.id)
    AND NOT (m.from_me AND m.sent_by_name = 'Shift entry')
    AND m.status NOT IN ('QUEUED', 'SENDING')`;
}

export const WhatsAppData = {
  // What a delete would remove (shown before the admin confirms)
  async preview(input: unknown) {
    await ensureWhatsAppTables();
    const s = parseScope(input);
    const [r] = await pgSql<Array<{ messages: number; chats: number }>>`
      SELECT COUNT(*)::int AS messages, COUNT(DISTINCT m.group_jid)::int AS chats
      FROM wa_messages m JOIN wa_groups g ON g.jid = m.group_jid
      WHERE ${deletable(s)}`;
    const when = s.scope === 'month'
      ? pgSql`to_char(m.created_at AT TIME ZONE ${TZ}, 'YYYY-MM') = ${s.month!}`
      : s.scope === 'day' ? pgSql`(m.created_at AT TIME ZONE ${TZ})::date = ${s.day!}::date` : pgSql`TRUE`;
    const which = s.chats === 'groups' ? pgSql`g.is_group` : s.chats === 'personal' ? pgSql`NOT g.is_group` : pgSql`TRUE`;
    const [k] = await pgSql<Array<{ n: number }>>`
      SELECT COUNT(*)::int AS n FROM wa_messages m JOIN wa_groups g ON g.jid = m.group_jid
      WHERE ${when} AND ${which}`;
    let chats = r?.chats ?? 0;
    if (s.scope === 'all') {
      // all data: every chat of the chosen kind leaves the list
      const [c] = await pgSql<Array<{ n: number }>>`SELECT COUNT(*)::int AS n FROM wa_groups g WHERE ${which}`;
      chats = c?.n ?? 0;
    }
    return { messages: r?.messages ?? 0, chats, kept: Math.max(0, (k?.n ?? 0) - (r?.messages ?? 0)) };
  },

  async remove(input: unknown, user: UserSession) {
    await ensureWhatsAppTables();
    const s = parseScope(input);
    const result = await pgSql.begin(async (tx: any) => {
      const gone = await tx<Array<{ group_jid: string }>>`
        DELETE FROM wa_messages m USING wa_groups g
        WHERE g.jid = m.group_jid AND ${deletable(s)}
        RETURNING m.group_jid`;
      const jids = [...new Set(gone.map((r: { group_jid: string }) => r.group_jid))];
      let chatsRemoved = 0;
      if (s.scope === 'all') {
        // all data: every chat of the chosen kind leaves the list (groups and 1-on-1)
        const which = s.chats === 'groups' ? tx`g.is_group` : s.chats === 'personal' ? tx`NOT g.is_group` : tx`TRUE`;
        const removed = await tx`DELETE FROM wa_groups g WHERE ${which} RETURNING g.jid`;
        return { messagesDeleted: gone.length, chatsTouched: jids.length, chatsRemoved: removed.length };
      }
      if (jids.length) {
        // emptied chats go, except groups the linked number is still in
        const removed = await tx`
          DELETE FROM wa_groups g
          WHERE g.jid IN ${tx(jids)}
            AND NOT EXISTS (SELECT 1 FROM wa_messages m WHERE m.group_jid = g.jid)
            AND (NOT g.is_group OR g.left_group)
          RETURNING g.jid`;
        chatsRemoved = removed.length;
        // the rest: list time / preview / unread from what is left
        const left = await tx<Array<{ jid: string; kind: string | null; body: string | null; created_at: string | null }>>`
          SELECT g.jid, last.kind, last.body, last.created_at
          FROM wa_groups g
          LEFT JOIN LATERAL (
            SELECT kind, body, created_at FROM wa_messages m WHERE m.group_jid = g.jid ORDER BY m.created_at DESC, m.id DESC LIMIT 1
          ) last ON TRUE
          WHERE g.jid IN ${tx(jids)}`;
        for (const c of left) {
          await tx`
            UPDATE wa_groups SET
              last_message_at = ${c.created_at ? new Date(c.created_at).toISOString() : null}::timestamptz,
              last_message_preview = ${c.kind ? previewOf(c.kind, c.body || '').slice(0, 255) : null},
              unread_count = LEAST(unread_count, (SELECT COUNT(*)::int FROM wa_messages m WHERE m.group_jid = ${c.jid} AND NOT m.from_me)),
              updated_at = NOW()
            WHERE jid = ${c.jid}`;
        }
      }
      return { messagesDeleted: gone.length, chatsTouched: jids.length, chatsRemoved };
    });
    const what = s.scope === 'all' ? 'all dates' : s.scope === 'month' ? `month ${s.month}` : `day ${s.day}`;
    console.log(`[WhatsApp] data deleted by ${user.username}: ${what}, ${s.chats} chats — `
      + `${result.messagesDeleted} messages, ${result.chatsRemoved} chats removed`);
    return result;
  },
};
