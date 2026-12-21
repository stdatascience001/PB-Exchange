import { Request, Response, NextFunction } from 'express';
import jwt from 'jsonwebtoken';
import { sql as pgSql } from '@pb/database';
import { AppError, UnauthorizedError } from '../../common/errors.js';
import { redis } from '../../config/redis.js';
import { CHAT_JWT_SECRET, ChatTokenPayload, loadLedgerForChat, chatAccessError } from './chat-auth.service.js';
import { ensureChatTables } from './chat.db.js';

export interface ChatUser {
  ledgerId: number;
  sid: string;
  partyName: string;
  userName: string;
  isLocked: boolean;
  mustChangePassword: boolean;
}

declare global {
  namespace Express {
    interface Request {
      chatUser?: ChatUser;
    }
  }
}

// A user is "online" while the app has called the API within this many seconds
export const CHAT_ONLINE_SECONDS = 90;
export const onlineKey = (ledgerId: number) => `chat:online:${ledgerId}`;

// sid -> session state, so most requests don't hit the database (a revoke made in another API
// process is seen within SESSION_TTL_MS)
const SESSION_TTL_MS = 5000;
const sessionCache = new Map<string, { ok: boolean; reason: string | null; at: number }>();
const lastSeenWrite = new Map<string, number>();

async function sessionState(sid: string) {
  const hit = sessionCache.get(sid);
  if (hit && Date.now() - hit.at < SESSION_TTL_MS) return hit;
  const rows = await pgSql<Array<{ revoked_at: Date | null; revoke_reason: string | null; expires_at: Date }>>`
    SELECT revoked_at, revoke_reason, expires_at FROM chat_sessions WHERE sid = ${sid}`;
  const s = rows[0];
  const state = {
    ok: !!s && !s.revoked_at && new Date(s.expires_at) > new Date(),
    reason: s?.revoke_reason ?? null,
    at: Date.now(),
  };
  if (sessionCache.size > 50000) sessionCache.clear();
  sessionCache.set(sid, state);
  return state;
}

export function forgetChatSession(sid: string) {
  sessionCache.delete(sid);
}

function readToken(req: Request, allowQuery: boolean): string | undefined {
  const h = req.headers.authorization;
  if (h && h.startsWith('Bearer ')) return h.slice(7);
  if (allowQuery && typeof req.query.token === 'string') return req.query.token;
  return undefined;
}

async function accept(req: Request, token: string | undefined): Promise<AppError | null> {
  if (!token) return new UnauthorizedError('Missing or malformed Authorization header');
  let decoded: ChatTokenPayload;
  try {
    decoded = jwt.verify(token, CHAT_JWT_SECRET, { algorithms: ['HS256'] }) as ChatTokenPayload;
  } catch (err) {
    if (err instanceof jwt.TokenExpiredError) return new AppError('Session expired', 401, 'TOKEN_EXPIRED');
    return new UnauthorizedError('Invalid token');
  }
  if (decoded.typ !== 'chat' || !decoded.lid || !decoded.sid) return new UnauthorizedError('Invalid token');

  await ensureChatTables();
  const s = await sessionState(decoded.sid);
  if (!s.ok) {
    return s.reason === 'REPLACED'
      ? new AppError('You have logged in on another device.', 401, 'SESSION_REPLACED')
      : new AppError('Your login session has expired. Please log in again.', 401, 'SESSION_EXPIRED');
  }
  const ledger = await loadLedgerForChat(decoded.lid);
  const blocked = chatAccessError(ledger);
  if (blocked) return blocked;

  req.chatUser = {
    ledgerId: ledger!.id,
    sid: decoded.sid,
    partyName: ledger!.party_name,
    userName: ledger!.user_name || '',
    isLocked: !!ledger!.is_locked,
    mustChangePassword: !!ledger!.chat_must_change_password,
  };

  // Online status (Redis, short expiry) and the session's last seen (database, once a minute)
  redis.set(onlineKey(ledger!.id), String(Date.now()), 'EX', CHAT_ONLINE_SECONDS).catch(() => undefined);
  const last = lastSeenWrite.get(decoded.sid) || 0;
  if (Date.now() - last > 60000) {
    lastSeenWrite.set(decoded.sid, Date.now());
    if (lastSeenWrite.size > 50000) lastSeenWrite.clear();
    pgSql`UPDATE chat_sessions SET last_seen_at = NOW() WHERE sid = ${decoded.sid}`.catch(() => undefined);
  }
  return null;
}

// Chat app requests (Authorization: Bearer <chat access token>)
export async function authenticateChatUser(req: Request, _res: Response, next: NextFunction) {
  try {
    const error = await accept(req, readToken(req, false));
    next(error || undefined);
  } catch (err) {
    next(err);
  }
}

// Same, also taking ?token= (the live stream)
export async function authenticateChatStream(req: Request, _res: Response, next: NextFunction) {
  try {
    const error = await accept(req, readToken(req, true));
    next(error || undefined);
  } catch (err) {
    next(err);
  }
}

// Everything except changing the password is closed until a default password is replaced
export function requirePasswordChanged(req: Request, _res: Response, next: NextFunction) {
  if (req.chatUser?.mustChangePassword) {
    return next(new AppError('Please change your password first.', 403, 'PASSWORD_CHANGE_REQUIRED'));
  }
  next();
}
