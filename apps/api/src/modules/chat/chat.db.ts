import { sql as pgSql } from '@pb/database';

// Chat app (apps/android-chat-app) tables. The app's users are the LEDGERS (parties): they sign
// in with the ledger's User Name + password, send numbers for an open shift, and an Admin
// accepts each one into a normal slip (TransactionService.createTransaction).
//
// Created on first use (same DDL as packages/database/src/migrate.ts), so a database that has
// not re-run migrations still works. Nothing here changes an existing table's columns or data:
// ledgers only gains three new chat_* columns.
export const CHAT_DDL = `
  -- Chat login of a ledger. The ledger's own password column (Ledger Update → Password) is left
  -- as it is; the chat app keeps its own hash, made from that password on the first login.
  ALTER TABLE ledgers ADD COLUMN IF NOT EXISTS chat_password_hash VARCHAR(255);
  ALTER TABLE ledgers ADD COLUMN IF NOT EXISTS chat_enabled BOOLEAN NOT NULL DEFAULT TRUE;
  ALTER TABLE ledgers ADD COLUMN IF NOT EXISTS chat_must_change_password BOOLEAN NOT NULL DEFAULT FALSE;

  CREATE TABLE IF NOT EXISTS chat_sessions (
    id SERIAL PRIMARY KEY,
    sid VARCHAR(64) NOT NULL UNIQUE,
    ledger_id INTEGER NOT NULL,
    refresh_hash VARCHAR(128) NOT NULL,
    device VARCHAR(150),
    ip_address VARCHAR(45),
    push_token VARCHAR(255),
    created_at TIMESTAMP NOT NULL DEFAULT NOW(),
    last_seen_at TIMESTAMP NOT NULL DEFAULT NOW(),
    expires_at TIMESTAMP NOT NULL,
    revoked_at TIMESTAMP,
    revoke_reason VARCHAR(30)
  );
  CREATE INDEX IF NOT EXISTS chat_sessions_ledger_idx ON chat_sessions(ledger_id, revoked_at);

  -- One submit from the app = one batch (a future slip); its numbers are chat_entries
  CREATE TABLE IF NOT EXISTS chat_entry_batches (
    id SERIAL PRIMARY KEY,
    batch_uid VARCHAR(64) NOT NULL UNIQUE,
    ledger_id INTEGER NOT NULL,
    shift_id INTEGER NOT NULL,
    business_date VARCHAR(10) NOT NULL,
    total_amount NUMERIC(12, 2) NOT NULL DEFAULT 0,
    entry_count INTEGER NOT NULL DEFAULT 0,
    status VARCHAR(12) NOT NULL DEFAULT 'PENDING',
    note VARCHAR(255),
    reject_reason VARCHAR(255),
    last_error VARCHAR(255),
    transaction_id INTEGER,
    action_by VARCHAR(100),
    action_at TIMESTAMP,
    created_at TIMESTAMP NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMP NOT NULL DEFAULT NOW()
  );
  CREATE INDEX IF NOT EXISTS chat_entry_batches_date_idx ON chat_entry_batches(business_date, shift_id, status);
  CREATE INDEX IF NOT EXISTS chat_entry_batches_ledger_idx ON chat_entry_batches(ledger_id, created_at);
  -- The sender edited the numbers while the entry was still PENDING
  ALTER TABLE chat_entry_batches ADD COLUMN IF NOT EXISTS edit_count INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE chat_entry_batches ADD COLUMN IF NOT EXISTS edited_at TIMESTAMP;

  CREATE TABLE IF NOT EXISTS chat_entries (
    id SERIAL PRIMARY KEY,
    batch_id INTEGER NOT NULL REFERENCES chat_entry_batches(id) ON DELETE CASCADE,
    entry_type VARCHAR(20) NOT NULL,
    number_value VARCHAR(10) NOT NULL,
    amount NUMERIC(12, 2) NOT NULL
  );
  CREATE INDEX IF NOT EXISTS chat_entries_batch_idx ON chat_entries(batch_id);

  -- User <-> Admin chat, one conversation per ledger
  CREATE TABLE IF NOT EXISTS chat_messages (
    id SERIAL PRIMARY KEY,
    ledger_id INTEGER NOT NULL,
    sender VARCHAR(10) NOT NULL,
    sender_name VARCHAR(100) NOT NULL,
    body TEXT NOT NULL,
    created_at TIMESTAMP NOT NULL DEFAULT NOW(),
    read_at TIMESTAMP
  );
  CREATE INDEX IF NOT EXISTS chat_messages_ledger_idx ON chat_messages(ledger_id, created_at);
  -- The user may edit / delete its own message until an admin has read it. Nothing is removed:
  -- deleted_at marks it deleted (the app shows "This message was deleted", the admin still sees
  -- the text), original_body keeps the text from before the first edit.
  ALTER TABLE chat_messages ADD COLUMN IF NOT EXISTS edited_at TIMESTAMP;
  ALTER TABLE chat_messages ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMP;
  ALTER TABLE chat_messages ADD COLUMN IF NOT EXISTS original_body TEXT;

  -- Result message sent after a declare: one row per user, shift, date and result number, so the
  -- same result is never sent to a user twice (a corrected result after UnDeclare is a new row)
  CREATE TABLE IF NOT EXISTS chat_result_notices (
    id SERIAL PRIMARY KEY,
    ledger_id INTEGER NOT NULL,
    shift_id INTEGER NOT NULL,
    cycle_date VARCHAR(10) NOT NULL,
    winning_number VARCHAR(4) NOT NULL,
    amount NUMERIC(14, 2) NOT NULL DEFAULT 0,
    message_id INTEGER,
    created_at TIMESTAMP NOT NULL DEFAULT NOW(),
    UNIQUE (ledger_id, shift_id, cycle_date, winning_number)
  );
`;

let ready: Promise<void> | null = null;
export function ensureChatTables(): Promise<void> {
  if (!ready) {
    // Already there (the usual case): nothing to run, so no "already exists" notices
    ready = pgSql<Array<{ n: number }>>`
      SELECT (CASE WHEN to_regclass('public.chat_messages') IS NOT NULL THEN 1 ELSE 0 END
            + CASE WHEN to_regclass('public.chat_result_notices') IS NOT NULL THEN 1 ELSE 0 END
            + (SELECT COUNT(*)::int FROM information_schema.columns
               WHERE (table_name = 'ledgers' AND column_name IN ('chat_password_hash', 'chat_enabled', 'chat_must_change_password'))
                  OR (table_name = 'chat_entry_batches' AND column_name = 'edit_count')
                  OR (table_name = 'chat_messages' AND column_name IN ('edited_at', 'deleted_at', 'original_body')))) AS n`
      .then(([r]) => (r?.n === 9 ? undefined : pgSql.unsafe(CHAT_DDL).then(() => undefined)))
      .catch((err) => {
        ready = null;
        throw err;
      });
  }
  return ready;
}
