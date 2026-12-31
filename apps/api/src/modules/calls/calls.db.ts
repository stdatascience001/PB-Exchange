import { sql as pgSql } from '@pb/database';

// Staff app → Chat → Call: user-to-user audio / video calls between the staff (Developer, Super
// Admin, Admin), and group calls (up to 4 people). One row per call; the live state of a call
// (ringing / in call, who is busy) is kept in Redis by calls-ws.ts, these tables are the history.
//
// call_logs.status (the call as a whole): RINGING → ANSWERED → ENDED, or RINGING → REJECTED (callee
// declined) / MISSED (no answer in time) / CANCELLED (caller hung up first) / BUSY (callee already
// in a call) / UNAVAILABLE (callee not online). caller_id = who started it, callee_id = the first
// person called. missed_seen: the callee has opened the call history since.
//
// call_participants: everyone who was in or invited to the call (the caller and the first callee
// too). status RINGING → JOINED → LEFT, or RINGING → DECLINED / MISSED / CANCELLED (the call ended
// while ringing). invited_by = who added this person.
export const CALLS_DDL = `
  CREATE TABLE IF NOT EXISTS call_logs (
    id SERIAL PRIMARY KEY,
    caller_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    callee_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    media VARCHAR(10) NOT NULL,
    status VARCHAR(20) NOT NULL DEFAULT 'RINGING',
    end_reason VARCHAR(40),
    created_at TIMESTAMP NOT NULL DEFAULT NOW(),
    answered_at TIMESTAMP,
    ended_at TIMESTAMP,
    duration_sec INTEGER,
    missed_seen BOOLEAN NOT NULL DEFAULT FALSE
  );
  CREATE INDEX IF NOT EXISTS call_logs_caller_idx ON call_logs (caller_id, id DESC);
  CREATE INDEX IF NOT EXISTS call_logs_callee_idx ON call_logs (callee_id, id DESC);
  ALTER TABLE call_logs ADD COLUMN IF NOT EXISTS is_group BOOLEAN NOT NULL DEFAULT FALSE;

  CREATE TABLE IF NOT EXISTS call_participants (
    call_id INTEGER NOT NULL REFERENCES call_logs(id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    invited_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    status VARCHAR(20) NOT NULL,
    created_at TIMESTAMP NOT NULL DEFAULT NOW(),
    joined_at TIMESTAMP,
    left_at TIMESTAMP,
    missed_seen BOOLEAN NOT NULL DEFAULT FALSE,
    PRIMARY KEY (call_id, user_id)
  );
  CREATE INDEX IF NOT EXISTS call_participants_user_idx ON call_participants (user_id, call_id DESC);
`;

let ready: Promise<void> | null = null;
export function ensureCallTables(): Promise<void> {
  if (!ready) {
    // Already there (the usual case): nothing to run
    ready = pgSql<Array<{ n: number }>>`
      SELECT (CASE WHEN to_regclass('public.call_logs') IS NOT NULL THEN 1 ELSE 0 END
            + CASE WHEN to_regclass('public.call_participants') IS NOT NULL THEN 1 ELSE 0 END
            + (SELECT COUNT(*)::int FROM information_schema.columns
               WHERE table_name = 'call_logs' AND column_name = 'is_group')) AS n`
      .then(([r]) => (r?.n === 3 ? undefined : pgSql.unsafe(CALLS_DDL).then(() => undefined)))
      .catch((err) => {
        ready = null;
        throw err;
      });
  }
  return ready;
}
