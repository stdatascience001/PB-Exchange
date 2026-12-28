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

  -- Shift entries from group messages (whatsapp.entries.ts): a message like "DELHI BAZAAR / 2=10"
  -- becomes a PENDING entry (chat_entry_batches, batch_uid 'WA-M<message id>') for Admin approval
  ALTER TABLE wa_state ADD COLUMN IF NOT EXISTS entries_enabled BOOLEAN NOT NULL DEFAULT TRUE;
  -- the CRM's own group replies, edited on WhatsApp Groups → Settings → Auto Reply (whatsapp.templates.ts)
  ALTER TABLE wa_state ADD COLUMN IF NOT EXISTS reply_templates JSONB NOT NULL DEFAULT '{}'::jsonb;
  ALTER TABLE wa_messages ADD COLUMN IF NOT EXISTS entry_batch_id INTEGER;
  -- PENDING (an entry was made; its live status is the batch's), ERROR (no entry; entry_note says why),
  -- DUPLICATE (same numbers and amounts as an entry already sent; no new entry) or UNREGISTERED
  -- (the number is not a party's: waiting on WhatsApp → New Users)
  ALTER TABLE wa_messages ADD COLUMN IF NOT EXISTS entry_status VARCHAR(12);
  ALTER TABLE wa_messages ADD COLUMN IF NOT EXISTS entry_note TEXT;
  CREATE INDEX IF NOT EXISTS wa_messages_entry_batch_idx ON wa_messages(entry_batch_id) WHERE entry_batch_id IS NOT NULL;

  -- WhatsApp → Duplicate Entries: a message with the same numbers and amounts as the party's entry
  -- already sent (same shift and day). One row per message (message_id is unique, so a resent
  -- message adds nothing); entries = its numbers as JSON. status: DUPLICATE (new) → CONFIRMED (an
  -- admin checked it) or CONVERTED (an admin sent it for approval as a new entry: converted_batch_id)
  CREATE TABLE IF NOT EXISTS wa_duplicate_entries (
    id SERIAL PRIMARY KEY,
    message_id INTEGER NOT NULL UNIQUE,
    ledger_id INTEGER NOT NULL,
    shift_id INTEGER NOT NULL,
    business_date VARCHAR(10) NOT NULL,
    original_batch_id INTEGER NOT NULL,
    entries JSONB NOT NULL DEFAULT '[]'::jsonb,
    total_amount NUMERIC(12, 2) NOT NULL DEFAULT 0,
    entry_count INTEGER NOT NULL DEFAULT 0,
    status VARCHAR(12) NOT NULL DEFAULT 'DUPLICATE',
    converted_batch_id INTEGER,
    reviewed_by VARCHAR(100),
    reviewed_at TIMESTAMPTZ,
    review_note VARCHAR(255),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  );
  CREATE INDEX IF NOT EXISTS wa_duplicate_entries_date_idx ON wa_duplicate_entries(business_date, status);

  -- WhatsApp → New Users: numbers that sent a shift entry but are not a party's mobile. One row per
  -- number (phone10 = its last 10 digits). status: NEW → LINKED (an admin linked it to its party:
  -- ledger_id; its waiting entries were then made) or IGNORED. A LINKED number is found before the
  -- Ledger mobiles for its next messages.
  CREATE TABLE IF NOT EXISTS wa_new_users (
    id SERIAL PRIMARY KEY,
    phone VARCHAR(20) NOT NULL,
    phone10 VARCHAR(10) NOT NULL UNIQUE,
    sender_jid VARCHAR(128),
    whatsapp_name VARCHAR(150),
    last_group_jid VARCHAR(128),
    message_count INTEGER NOT NULL DEFAULT 0,
    status VARCHAR(10) NOT NULL DEFAULT 'NEW',
    ledger_id INTEGER,
    resolved_by VARCHAR(100),
    resolved_at TIMESTAMPTZ,
    note VARCHAR(255),
    first_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    last_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  );
  -- Their entry messages, waiting for the number to be linked (one per message). status: WAITING →
  -- ADDED (batch_id: pending approval on Chat Numbers), DUPLICATE, FAILED (error) or IGNORED.
  -- open_at_message: the shift was open (Data Entry Operator timing) when the message was sent.
  CREATE TABLE IF NOT EXISTS wa_unregistered_entries (
    id SERIAL PRIMARY KEY,
    message_id INTEGER NOT NULL UNIQUE,
    new_user_id INTEGER NOT NULL,
    shift_id INTEGER NOT NULL,
    business_date VARCHAR(10) NOT NULL,
    entries JSONB NOT NULL DEFAULT '[]'::jsonb,
    total_amount NUMERIC(12, 2) NOT NULL DEFAULT 0,
    entry_count INTEGER NOT NULL DEFAULT 0,
    open_at_message BOOLEAN NOT NULL DEFAULT TRUE,
    closed_reason VARCHAR(255),
    status VARCHAR(10) NOT NULL DEFAULT 'WAITING',
    batch_id INTEGER,
    error VARCHAR(255),
    processed_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  );
  CREATE INDEX IF NOT EXISTS wa_unregistered_entries_user_idx ON wa_unregistered_entries(new_user_id, id);
`;

let ready: Promise<void> | null = null;
export function ensureWhatsAppTables(): Promise<void> {
  if (!ready) {
    ready = pgSql<Array<{ n: number }>>`
      SELECT (CASE WHEN to_regclass('public.wa_state') IS NOT NULL THEN 1 ELSE 0 END
            + CASE WHEN to_regclass('public.wa_auth') IS NOT NULL THEN 1 ELSE 0 END
            + CASE WHEN to_regclass('public.wa_groups') IS NOT NULL THEN 1 ELSE 0 END
            + CASE WHEN to_regclass('public.wa_messages') IS NOT NULL THEN 1 ELSE 0 END
            + CASE WHEN to_regclass('public.wa_duplicate_entries') IS NOT NULL THEN 1 ELSE 0 END
            + CASE WHEN to_regclass('public.wa_new_users') IS NOT NULL THEN 1 ELSE 0 END
            + CASE WHEN to_regclass('public.wa_unregistered_entries') IS NOT NULL THEN 1 ELSE 0 END
            + (SELECT COUNT(*)::int FROM information_schema.columns
               WHERE (table_name = 'wa_groups' AND column_name IN ('is_group', 'avatar_url', 'avatar_checked_at'))
                  OR (table_name = 'wa_state' AND column_name IN ('personal_enabled', 'entries_enabled', 'reply_templates'))
                  OR (table_name = 'wa_messages' AND column_name IN ('entry_batch_id', 'entry_status', 'entry_note')))) AS n`
      .then(([r]) => (r?.n === 16 ? undefined : pgSql.unsafe(WHATSAPP_DDL).then(() => undefined)))
      .catch((err) => {
        ready = null;
        throw err;
      });
  }
  return ready;
}
