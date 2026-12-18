import { db, auditLogs, ledgers, sql as pgSql } from '@pb/database';
import { eq } from 'drizzle-orm';
import { UserSession } from '@pb/types';
import { AppError, ForbiddenError, NotFoundError } from '../../common/errors.js';

// Daily Report → "-" column (live): each party's row of a shift + day is marked Verify (amber)
// until someone checks it and clicks it, then Verified (green); the page's ALL / UN-VERIFIED /
// VERIFIED filter lists either kind. One row per (shift, report day, party) in
// daily_report_verifications, created on first use like vapsi_lines. The report's own figures
// are not touched — this only records who checked which party, and when.
//   - Verify:   DEVELOPER / SUPER ADMIN / ADMIN (the roles that verify a shift).
//   - Un-verify (click a green Verified): DEVELOPER / SUPER ADMIN only, to undo a mistake.
//   - Everyone who can open the Daily Report sees each row's status.
// Each verify / un-verify is written to audit_logs (PARTY_VERIFY / PARTY_UNVERIFY).

const VERIFY_ROLES = ['DEVELOPER', 'SUPER ADMIN', 'ADMIN'];
const UNVERIFY_ROLES = ['DEVELOPER', 'SUPER ADMIN'];

export interface PartyVerification {
  partyId: number;
  verifiedBy: string;
  verifiedAt: string;
}

export class DailyReportVerifyService {
  private static tableReady: Promise<void> | null = null;
  private static ensureTable(): Promise<void> {
    if (!this.tableReady) {
      this.tableReady = pgSql.unsafe(`
        CREATE TABLE IF NOT EXISTS daily_report_verifications (
          id SERIAL PRIMARY KEY,
          shift_id INTEGER NOT NULL,
          report_date DATE NOT NULL,
          party_id INTEGER NOT NULL,
          verified_by_id INTEGER,
          verified_by VARCHAR(100),
          verified_at TIMESTAMP NOT NULL DEFAULT NOW(),
          UNIQUE (shift_id, report_date, party_id)
        );
      `).then(() => undefined).catch((err) => {
        DailyReportVerifyService.tableReady = null;
        throw err;
      });
    }
    return this.tableReady;
  }

  private static parseKey(shiftId: unknown, date: unknown) {
    const sid = Number(shiftId);
    const d = String(date || '');
    if (!Number.isInteger(sid) || sid <= 0) throw new AppError('Please select a valid shift', 400);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) throw new AppError('Please select a valid date', 400);
    return { sid, d };
  }

  static canVerify(user: UserSession) { return VERIFY_ROLES.includes(user.roleName); }
  static canUnverify(user: UserSession) { return UNVERIFY_ROLES.includes(user.roleName); }

  // The verified parties of a shift + day, and what the signed-in user may do with them
  static async list(shiftId: unknown, date: unknown, user: UserSession) {
    const { sid, d } = this.parseKey(shiftId, date);
    await this.ensureTable();
    const rows = await pgSql<Array<{ party_id: number; verified_by: string | null; verified_at: Date }>>`
      SELECT party_id, verified_by, verified_at FROM daily_report_verifications
      WHERE shift_id = ${sid} AND report_date = ${d}::date
    `;
    const verified: PartyVerification[] = rows.map(r => ({
      partyId: Number(r.party_id),
      verifiedBy: r.verified_by || '',
      verifiedAt: new Date(r.verified_at).toISOString(),
    }));
    return { verified, canVerify: this.canVerify(user), canUnverify: this.canUnverify(user) };
  }

  static async verify(input: { shiftId: unknown; date: unknown; partyId: unknown }, user: UserSession) {
    if (!this.canVerify(user)) throw new ForbiddenError('Only Super Admin or Admin can verify a party');
    const { sid, d } = this.parseKey(input.shiftId, input.date);
    const partyId = Number(input.partyId);
    if (!Number.isInteger(partyId) || partyId <= 0) throw new AppError('Please select a valid party', 400);
    const [party] = await db.select({ id: ledgers.id, partyName: ledgers.partyName }).from(ledgers).where(eq(ledgers.id, partyId));
    if (!party) throw new NotFoundError('Party / Ledger not found');

    await this.ensureTable();
    const by = user.username || 'SYSTEM';
    // Verifying an already-verified party keeps the first check (who / when)
    const inserted = await pgSql`
      INSERT INTO daily_report_verifications (shift_id, report_date, party_id, verified_by_id, verified_by)
      VALUES (${sid}, ${d}::date, ${partyId}, ${user.userId}, ${by})
      ON CONFLICT (shift_id, report_date, party_id) DO NOTHING
      RETURNING id
    `;
    if (inserted.length > 0) {
      await db.insert(auditLogs).values({
        actorId: user.userId,
        action: 'PARTY_VERIFY',
        entityType: 'DAILY_REPORT',
        entityId: `${sid}:${d}:${partyId}`.slice(0, 50),
        afterData: { shiftId: sid, date: d, partyId, partyName: party.partyName, verifiedBy: by },
      });
    }
    return { partyId, verified: true };
  }

  static async unverify(input: { shiftId: unknown; date: unknown; partyId: unknown }, user: UserSession) {
    if (!this.canUnverify(user)) throw new ForbiddenError('Only Super Admin can remove a verification');
    const { sid, d } = this.parseKey(input.shiftId, input.date);
    const partyId = Number(input.partyId);
    if (!Number.isInteger(partyId) || partyId <= 0) throw new AppError('Please select a valid party', 400);

    await this.ensureTable();
    const removed = await pgSql<Array<{ verified_by: string | null; verified_at: Date }>>`
      DELETE FROM daily_report_verifications
      WHERE shift_id = ${sid} AND report_date = ${d}::date AND party_id = ${partyId}
      RETURNING verified_by, verified_at
    `;
    if (removed.length > 0) {
      await db.insert(auditLogs).values({
        actorId: user.userId,
        action: 'PARTY_UNVERIFY',
        entityType: 'DAILY_REPORT',
        entityId: `${sid}:${d}:${partyId}`.slice(0, 50),
        beforeData: { shiftId: sid, date: d, partyId, verifiedBy: removed[0].verified_by, verifiedAt: removed[0].verified_at },
      });
    }
    return { partyId, verified: false };
  }
}
