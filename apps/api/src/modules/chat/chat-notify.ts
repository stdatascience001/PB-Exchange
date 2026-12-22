import { sql as pgSql } from '@pb/database';
import { ensureChatTables } from './chat.db.js';
import { publishChatEvent, pushToLedger } from './chat.events.js';

// Result declared → a chat message ONLY to the chat-app users who played in that shift, e.g.
//   PUNJAB DAY Result
//   Date: 21-12-2026
//   Your Amount: ₹2,002
//   Result: 03
// "Played" = the user's own slips the declare itself counted: the shift's non-voided slips, and
// for a past date only that day's (same rule as DeclarationService.declareResult). Users with no
// slip in the shift get nothing. chat_result_notices (unique per user + shift + date + result)
// makes sure a user never gets the same result twice. Best effort: it runs after the declare is
// saved and a failure here never touches the declare itself.
export async function notifyResultDeclared(
  shiftId: number, shiftName: string, cycleDate: string, winningNumber: string, isLiveCycle: boolean,
) {
  try {
    await ensureChatTables();
    const date = cycleDate.split('-').reverse().join('-');
    const fmt = (n: number) => Math.abs(n).toLocaleString('en-IN', { maximumFractionDigits: 2 });

    const sent: Array<{ id: number; ledger_id: number }> = await pgSql.begin(async (tx) => {
      // Chat users with a slip in this shift (and date), with their total, claimed in one go:
      // a user already sent this result is skipped by ON CONFLICT
      const claimed = await tx<Array<{ ledger_id: number; amount: string }>>`
        INSERT INTO chat_result_notices (ledger_id, shift_id, cycle_date, winning_number, amount)
        SELECT t.party_id, ${shiftId}, ${cycleDate}, ${winningNumber}, SUM(t.total_amount)
        FROM transactions t
        JOIN ledgers l ON l.id = t.party_id
        WHERE t.shift_id = ${shiftId} AND t.status <> 'VOIDED'
          ${isLiveCycle ? tx`` : tx`AND t.created_at::date = ${cycleDate}::date`}
          AND l.deleted_at IS NULL AND l.chat_enabled = TRUE AND l.chat_password_hash IS NOT NULL
        GROUP BY t.party_id
        ON CONFLICT (ledger_id, shift_id, cycle_date, winning_number) DO NOTHING
        RETURNING ledger_id, amount`;
      if (claimed.length === 0) return [] as Array<{ id: number; ledger_id: number }>;

      const msgs = claimed.map(c => ({
        ledger_id: c.ledger_id,
        sender: 'ADMIN',
        sender_name: 'Result',
        body: `${shiftName} Result\nDate: ${date}\nYour Amount: ₹${fmt(parseFloat(c.amount))}\nResult: ${winningNumber}`,
      }));
      const inserted = await tx<Array<{ id: number; ledger_id: number }>>`
        INSERT INTO chat_messages ${tx(msgs)}
        RETURNING id, ledger_id`;

      // Which message each notice sent (for tracking)
      await tx`
        UPDATE chat_result_notices n SET message_id = v.mid
        FROM (SELECT UNNEST(${tx.array(inserted.map(r => r.ledger_id))}::int[]) AS lid,
                     UNNEST(${tx.array(inserted.map(r => r.id))}::int[]) AS mid) v
        WHERE n.ledger_id = v.lid AND n.shift_id = ${shiftId} AND n.cycle_date = ${cycleDate}
          AND n.winning_number = ${winningNumber}`;
      return [...inserted];
    });

    for (const r of sent) publishChatEvent({ type: 'message', ledgerId: r.ledger_id, messageId: r.id, sender: 'ADMIN', thread: 'result' });
    console.log(`[Chat] Result message: ${shiftName} ${date} ${winningNumber} → ${sent.length} user(s) who played`);

    // Phone notifications, a few at a time so a long list doesn't flood the push service
    const title = `${shiftName} Result: ${winningNumber}`;
    for (let i = 0; i < sent.length; i += 10) {
      await Promise.all(sent.slice(i, i + 10).map(r =>
        pushToLedger(r.ledger_id, title, `Date: ${date}`, { messageId: r.id, type: 'result' }, 'result')));
    }
  } catch (err) {
    console.error('[Chat] Result message failed:', err);
  }
}
