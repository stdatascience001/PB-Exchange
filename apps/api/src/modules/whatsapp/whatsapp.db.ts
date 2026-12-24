import { sql as pgSql } from '@pb/database';

// WhatsApp group inbox tables (Admin Reports → WhatsApp Groups). A WhatsApp number is linked to
// the CRM by QR code (WhatsApp → Linked devices), through Baileys (whatsapp.client.ts).
//
// Created on first use (same DDL as packages/database/src/migrate.ts), like the chat tables.
// Times are TIMESTAMPTZ (one exact instant), so no time-zone conversion is needed on read.
export const WHATSAPP_DDL = `
  -- One row (id = 1): the linked number's state, shared by every API process. Only the process
  -- holding the lease (owner / lease_until) runs the WhatsApp connection.
  CREATE TABLE IF NOT EXISTS wa_state (
    id INTEGER PRIMARY KEY,
    status VARCHAR(20) NOT NULL DEFAULT 'IDLE',
    qr TEXT,
    phone VARCHAR(30),
    display_name VARCHAR(150),
    last_error TEXT,
    owner VARCHAR(120),
    lease_until TIMESTAMPTZ,
    connect_requested BOOLEAN NOT NULL DEFAULT FALSE,
    logout_requested BOOLEAN NOT NULL DEFAULT FALSE,
    auto_reply_enabled BOOLEAN NOT NULL DEFAULT FALSE,
    auto_reply_text VARCHAR(500) NOT NULL DEFAULT '✅ Received',
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  );
  INSERT INTO wa_state (id) VALUES (1) ON CONFLICT (id) DO NOTHING;

  -- The linked device's login keys (Baileys auth state). Deleting the rows = logged out.
  CREATE TABLE IF NOT EXISTS wa_auth (
    id VARCHAR(255) PRIMARY KEY,
    value TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS wa_groups (
    jid VARCHAR(100) PRIMARY KEY,
    subject VARCHAR(255) NOT NULL DEFAULT '',
    participants INTEGER NOT NULL DEFAULT 0,
    -- off: the group is hidden from the inbox and gets no automatic reply
    enabled BOOLEAN NOT NULL DEFAULT TRUE,
    -- the number is no longer a member (left / removed)
    left_group BOOLEAN NOT NULL DEFAULT FALSE,
    last_message_at TIMESTAMPTZ,
    last_message_preview VARCHAR(200),
    unread_count INTEGER NOT NULL DEFAULT 0,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  );

  -- Group messages, received and sent. A reply written in the CRM is first saved as QUEUED and
  -- sent by the connection's owner process (one at a time, a little apart).
  CREATE TABLE IF NOT EXISTS wa_messages (
    id SERIAL PRIMARY KEY,
    wa_message_id VARCHAR(128),
    group_jid VARCHAR(100) NOT NULL,
    sender_jid VARCHAR(100),
    sender_name VARCHAR(150),
    from_me BOOLEAN NOT NULL DEFAULT FALSE,
    kind VARCHAR(20) NOT NULL DEFAULT 'text',
    body TEXT NOT NULL DEFAULT '',
    quoted_wa_id VARCHAR(128),
    quoted_body TEXT,
    -- RECEIVED, QUEUED, SENDING, SENT, FAILED
    status VARCHAR(10) NOT NULL DEFAULT 'RECEIVED',
    error TEXT,
    auto_reply BOOLEAN NOT NULL DEFAULT FALSE,
    sent_by_user_id INTEGER,
    sent_by_name VARCHAR(150),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  );
  CREATE UNIQUE INDEX IF NOT EXISTS wa_messages_wa_id_uq ON wa_messages(group_jid, wa_message_id) WHERE wa_message_id IS NOT NULL;
  CREATE INDEX IF NOT EXISTS wa_messages_group_idx ON wa_messages(group_jid, id);
  CREATE INDEX IF NOT EXISTS wa_messages_queue_idx ON wa_messages(status, id) WHERE status IN ('QUEUED', 'SENDING');

  -- 1-on-1 chats (a person, not a group) are kept in wa_groups too; only while personal_enabled is on
  ALTER TABLE wa_groups ADD COLUMN IF NOT EXISTS is_group BOOLEAN NOT NULL DEFAULT TRUE;
  ALTER TABLE wa_state ADD COLUMN IF NOT EXISTS personal_enabled BOOLEAN NOT NULL DEFAULT FALSE;

  -- Profile photo (WhatsApp's link to the small picture; NULL = none / hidden), asked again daily
  ALTER TABLE wa_groups ADD COLUMN IF NOT EXISTS avatar_url TEXT;
  ALTER TABLE wa_groups ADD COLUMN IF NOT EXISTS avatar_checked_at TIMESTAMPTZ;
`;

let ready: Promise<void> | null = null;
export function ensureWhatsAppTables(): Promise<void> {
  if (!ready) {
    ready = pgSql<Array<{ n: number }>>`
      SELECT (CASE WHEN to_regclass('public.wa_state') IS NOT NULL THEN 1 ELSE 0 END
            + CASE WHEN to_regclass('public.wa_auth') IS NOT NULL THEN 1 ELSE 0 END
            + CASE WHEN to_regclass('public.wa_groups') IS NOT NULL THEN 1 ELSE 0 END
            + CASE WHEN to_regclass('public.wa_messages') IS NOT NULL THEN 1 ELSE 0 END
            + (SELECT COUNT(*)::int FROM information_schema.columns
               WHERE (table_name = 'wa_groups' AND column_name IN ('is_group', 'avatar_url', 'avatar_checked_at'))
                  OR (table_name = 'wa_state' AND column_name = 'personal_enabled'))) AS n`
      .then(([r]) => (r?.n === 8 ? undefined : pgSql.unsafe(WHATSAPP_DDL).then(() => undefined)))
      .catch((err) => {
        ready = null;
        throw err;
      });
  }
  return ready;
}
