import crypto from 'crypto';
import jwt from 'jsonwebtoken';
import { sql as pgSql } from '@pb/database';
import { env } from '../../config/env.js';
import { AppError, UnauthorizedError } from '../../common/errors.js';
import { hashPassword, verifyPassword, needsRehash, isStrongPassword, WEAK_PASSWORD_MESSAGE } from '../auth/auth.service.js';
import { assertUsernameNotLocked, registerUsernameFailure, clearUsernameFailures } from '../auth/login-guard.js';
import { ensureChatTables } from './chat.db.js';

// Chat app login — the user is a LEDGER (party), not a staff account.
//
// Security rules:
// - The chat token is signed with its OWN secret (CHAT_JWT_SECRET, or one derived from
//   JWT_SECRET), so it can never pass the staff authenticate() and open a CRM API; the staff
//   token likewise never passes authenticateChatUser().
// - Access token: short (CHAT_ACCESS_TTL). Refresh token: random, only its SHA-256 is stored,
//   replaced on every refresh, CHAT_REFRESH_DAYS long.
// - One device at a time: a new login closes the ledger's other sessions (code SESSION_REPLACED).
// - Wrong passwords: 10 in a row lock that User Name for 15 minutes (login-guard). The IP itself
//   is not blocked — phones share carrier IPs, and an IP block would also shut the CRM for that
//   address.
export const CHAT_ACCESS_TTL = '12h';
const CHAT_REFRESH_DAYS = 30;
// Ledger Update's default password — a ledger still on it must set its own on first login
const DEFAULT_LEDGER_PASSWORD = '123456';

export const CHAT_JWT_SECRET = process.env.CHAT_JWT_SECRET
  || crypto.createHmac('sha256', env.JWT_SECRET).update('pb-chat-app-v1').digest('hex');

export interface ChatTokenPayload {
  typ: 'chat';
  lid: number; // ledger id
  sid: string; // chat session id
}

export interface ChatLedgerProfile {
  ledgerId: number;
  partyName: string;
  userName: string;
  isLocked: boolean;
  mustChangePassword: boolean;
}

type LedgerRow = {
  id: number;
  party_name: string;
  user_name: string | null;
  password: string;
  is_locked: boolean;
  is_hidden: boolean;
  deleted_at: Date | null;
  chat_password_hash: string | null;
  chat_enabled: boolean;
  chat_must_change_password: boolean;
};

const sha256 = (s: string) => crypto.createHash('sha256').update(s).digest('hex');

function issueAccessToken(ledgerId: number, sid: string): string {
  const payload: ChatTokenPayload = { typ: 'chat', lid: ledgerId, sid };
  return jwt.sign(payload, CHAT_JWT_SECRET, { expiresIn: CHAT_ACCESS_TTL, algorithm: 'HS256' });
}

function profileOf(l: LedgerRow): ChatLedgerProfile {
  return {
    ledgerId: l.id,
    partyName: l.party_name,
    userName: l.user_name || '',
    isLocked: !!l.is_locked,
    mustChangePassword: !!l.chat_must_change_password,
  };
}

async function findLedgerByUserName(userName: string): Promise<LedgerRow | undefined> {
  const rows = await pgSql<LedgerRow[]>`
    SELECT id, party_name, user_name, password, is_locked, is_hidden, deleted_at,
           chat_password_hash, chat_enabled, chat_must_change_password
    FROM ledgers
    WHERE LOWER(TRIM(user_name)) = LOWER(${userName}) AND deleted_at IS NULL
    ORDER BY id LIMIT 1`;
  return rows[0];
}

export async function loadLedgerForChat(ledgerId: number): Promise<LedgerRow | undefined> {
  const rows = await pgSql<LedgerRow[]>`
    SELECT id, party_name, user_name, password, is_locked, is_hidden, deleted_at,
           chat_password_hash, chat_enabled, chat_must_change_password
    FROM ledgers WHERE id = ${ledgerId}`;
  return rows[0];
}

// Who may use the chat app at all (checked at login and on every request)
export function chatAccessError(l: LedgerRow | undefined): AppError | null {
  if (!l || l.deleted_at) return new AppError('Account not found. Please contact the administrator.', 401, 'SESSION_EXPIRED');
  if (l.is_hidden) return new AppError('Your account is inactive. Please contact the administrator.', 401, 'SESSION_EXPIRED');
  if (!l.chat_enabled) return new AppError('Chat app is disabled for your account. Please contact the administrator.', 401, 'CHAT_DISABLED');
  return null;
}

async function createSession(ledgerId: number, ip: string | undefined, device: string | undefined) {
  // One device at a time: this login closes the ledger's other open sessions
  await pgSql`
    UPDATE chat_sessions SET revoked_at = NOW(), revoke_reason = 'REPLACED'
    WHERE ledger_id = ${ledgerId} AND revoked_at IS NULL`;
  const sid = crypto.randomUUID();
  const refreshToken = crypto.randomBytes(48).toString('base64url');
  await pgSql`
    INSERT INTO chat_sessions (sid, ledger_id, refresh_hash, device, ip_address, expires_at)
    VALUES (${sid}, ${ledgerId}, ${sha256(refreshToken)}, ${(device || '').slice(0, 150) || null}, ${ip || null},
            NOW() + make_interval(days => ${CHAT_REFRESH_DAYS}))`;
  return { sid, refreshToken };
}

export class ChatAuthService {
  static async login(userName: string, password: string, ip?: string, device?: string) {
    await ensureChatTables();
    const cleanUser = (userName || '').trim();
    const cleanPass = (password || '').trim();
    if (!cleanUser || !cleanPass) throw new AppError('User Name and Password are required', 400);

    assertUsernameNotLocked(`chat:${cleanUser}`);
    const ledger = await findLedgerByUserName(cleanUser);

    // The chat hash once set, else the ledger's own password (Ledger Update → Password)
    const stored = ledger ? (ledger.chat_password_hash || ledger.password || '') : '';
    const ok = !!ledger && (await verifyPassword(cleanPass, stored));
    if (!ok) {
      registerUsernameFailure(`chat:${cleanUser}`);
      throw new UnauthorizedError('Invalid User Name or Password');
    }
    const blocked = chatAccessError(ledger);
    if (blocked) throw blocked;
    clearUsernameFailures(`chat:${cleanUser}`);

    // First login (no chat hash yet) or an old hash form: keep a strong hash from now on. A
    // ledger still on the default password has to choose its own before using the app.
    const firstLogin = !ledger!.chat_password_hash;
    if (firstLogin || needsRehash(stored)) {
      const mustChange = firstLogin ? cleanPass === DEFAULT_LEDGER_PASSWORD || !isStrongPassword(cleanPass) : ledger!.chat_must_change_password;
      await pgSql`
        UPDATE ledgers SET chat_password_hash = ${await hashPassword(cleanPass)},
                           chat_must_change_password = ${mustChange}
        WHERE id = ${ledger!.id}`;
      ledger!.chat_must_change_password = mustChange;
    }

    const { sid, refreshToken } = await createSession(ledger!.id, ip, device);
    return {
      user: profileOf(ledger!),
      accessToken: issueAccessToken(ledger!.id, sid),
      refreshToken,
      expiresIn: CHAT_ACCESS_TTL,
    };
  }

  // New access token for a still-open session; the refresh token is replaced each time
  static async refresh(refreshToken: string) {
    await ensureChatTables();
    if (!refreshToken) throw new UnauthorizedError('Missing refresh token');
    const rows = await pgSql<Array<{ id: number; sid: string; ledger_id: number; expires_at: Date; revoked_at: Date | null; revoke_reason: string | null }>>`
      SELECT id, sid, ledger_id, expires_at, revoked_at, revoke_reason FROM chat_sessions
      WHERE refresh_hash = ${sha256(refreshToken)}`;
    const s = rows[0];
    if (!s) throw new AppError('Your login session has expired. Please log in again.', 401, 'SESSION_EXPIRED');
    if (s.revoked_at) {
      throw s.revoke_reason === 'REPLACED'
        ? new AppError('You have logged in on another device.', 401, 'SESSION_REPLACED')
        : new AppError('Your login session has expired. Please log in again.', 401, 'SESSION_EXPIRED');
    }
    if (new Date(s.expires_at) < new Date()) {
      throw new AppError('Your login session has expired. Please log in again.', 401, 'SESSION_EXPIRED');
    }
    const ledger = await loadLedgerForChat(s.ledger_id);
    const blocked = chatAccessError(ledger);
    if (blocked) throw blocked;

    const next = crypto.randomBytes(48).toString('base64url');
    await pgSql`
      UPDATE chat_sessions SET refresh_hash = ${sha256(next)}, last_seen_at = NOW(),
                               expires_at = NOW() + make_interval(days => ${CHAT_REFRESH_DAYS})
      WHERE id = ${s.id}`;
    return {
      user: profileOf(ledger!),
      accessToken: issueAccessToken(s.ledger_id, s.sid),
      refreshToken: next,
      expiresIn: CHAT_ACCESS_TTL,
    };
  }

  static async logout(sid: string) {
    await pgSql`UPDATE chat_sessions SET revoked_at = NOW(), revoke_reason = 'LOGOUT' WHERE sid = ${sid} AND revoked_at IS NULL`;
    return { success: true };
  }

  static async me(ledgerId: number): Promise<ChatLedgerProfile> {
    const ledger = await loadLedgerForChat(ledgerId);
    const blocked = chatAccessError(ledger);
    if (blocked) throw blocked;
    return profileOf(ledger!);
  }

  // Changes the chat password only (the CRM's Ledger Update password is not touched)
  static async changePassword(ledgerId: number, currentPassword: string, newPassword: string) {
    const ledger = await loadLedgerForChat(ledgerId);
    const blocked = chatAccessError(ledger);
    if (blocked) throw blocked;
    if (!currentPassword) throw new AppError('Current password is required', 400);
    const next = (newPassword || '').trim();
    if (!isStrongPassword(next)) throw new AppError(`New ${WEAK_PASSWORD_MESSAGE.toLowerCase()}`, 400);
    if (next === DEFAULT_LEDGER_PASSWORD) throw new AppError('Please choose a password other than the default one', 400);
    const stored = ledger!.chat_password_hash || ledger!.password || '';
    if (!(await verifyPassword(currentPassword.trim(), stored))) {
      throw new AppError('Current password is incorrect', 400);
    }
    if (await verifyPassword(next, stored)) throw new AppError('New password must be different from the current one', 400);
    await pgSql`
      UPDATE ledgers SET chat_password_hash = ${await hashPassword(next)}, chat_must_change_password = FALSE
      WHERE id = ${ledgerId}`;
    return { success: true };
  }

  static async savePushToken(sid: string, pushToken: string | null) {
    const token = pushToken ? String(pushToken).slice(0, 255) : null;
    await pgSql`UPDATE chat_sessions SET push_token = ${token} WHERE sid = ${sid}`;
    return { success: true };
  }
}
