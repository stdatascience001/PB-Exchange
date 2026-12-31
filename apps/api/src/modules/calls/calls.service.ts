import crypto from 'crypto';
import type { UserSession } from '@pb/types';
import { sql as pgSql } from '@pb/database';
import { env } from '../../config/env.js';
import { redis } from '../../config/redis.js';
import { ensureCallTables } from './calls.db.js';
import { CALL_ROLES, busyUserIds, canCall, onlineUserIds } from './calls.state.js';

// The calls API (GET / POST /calls/...) — the staff token, session and role are checked by the
// routes; the live part (ringing, answering, the WebRTC offer / answer) is calls-ws.ts.

const TICKET_TTL_S = 30;
const TICKET_RE = /^[A-Za-z0-9_-]{32}$/;
const memTickets = new Map<string, { v: string; exp: number }>();

export type TicketUser = { userId: number; username: string; role: string };

// A missed call for the callee (shown red in the history, counted on the Call tab)
const MISSED = ['MISSED', 'CANCELLED', 'UNAVAILABLE', 'BUSY'];

export const CallsService = {
  // One-time ticket (30 s) to open the calls WebSocket — the login token is never put in a URL
  async issueTicket(user: UserSession) {
    const ticket = crypto.randomBytes(24).toString('base64url');
    const v = JSON.stringify({ userId: user.userId, username: user.username, role: user.roleName });
    try {
      await redis.set(`call-ws:${ticket}`, v, 'EX', TICKET_TTL_S);
    } catch {
      memTickets.set(ticket, { v, exp: Date.now() + TICKET_TTL_S * 1000 });
    }
    return { ticket, expiresIn: TICKET_TTL_S };
  },

  async useTicket(ticket: string | null): Promise<TicketUser | null> {
    if (!ticket || !TICKET_RE.test(ticket)) return null;
    let raw: string | null = null;
    const m = memTickets.get(ticket);
    if (m) {
      memTickets.delete(ticket);
      raw = m.exp > Date.now() ? m.v : null;
    } else {
      try {
        const key = `call-ws:${ticket}`;
        const res = await redis.multi().get(key).del(key).exec();
        raw = (res?.[0]?.[1] as string | null) ?? null;
      } catch {
        raw = null;
      }
    }
    if (!raw) return null;
    try {
      const t = JSON.parse(raw) as TicketUser;
      return Number.isInteger(t.userId) && (CALL_ROLES as string[]).includes(t.role) ? t : null;
    } catch {
      return null;
    }
  },

  // The staff this user may call, with Online / Busy
  async users(user: UserSession) {
    const rows = await pgSql<Array<{ id: number; username: string; role: string; last_login_at: Date | null }>>`
      SELECT u.id, u.username, r.name AS role, u.last_login_at
      FROM users u JOIN roles r ON r.id = u.role_id
      WHERE u.is_active = TRUE AND u.id <> ${user.userId} AND r.name IN ${pgSql(CALL_ROLES)}
      ORDER BY u.username`;
    const list = rows.filter((r) => canCall(user.roleName, r.role));
    const online = await onlineUserIds();
    const busy = await busyUserIds(list.map((r) => r.id));
    return list.map((r) => ({
      id: r.id,
      username: r.username,
      role: r.role,
      online: online.has(r.id),
      busy: busy.has(r.id),
      lastLoginAt: r.last_login_at ? new Date(r.last_login_at).toISOString() : null,
    }));
  },

  // The user's calls, newest first (made and received)
  async history(user: UserSession, query: Record<string, unknown>) {
    await ensureCallTables();
    // A call left RINGING / ANSWERED by an API process that stopped: closed here
    await pgSql`UPDATE call_logs SET status = 'MISSED', end_reason = 'stale', ended_at = NOW()
                WHERE status = 'RINGING' AND created_at < NOW() - INTERVAL '3 minutes'`;
    await pgSql`UPDATE call_logs SET status = 'ENDED', end_reason = 'stale', ended_at = NOW(),
                  duration_sec = GREATEST(0, EXTRACT(EPOCH FROM (NOW() - answered_at))::int)
                WHERE status = 'ANSWERED' AND answered_at < NOW() - INTERVAL '8 hours'`;
    await pgSql`UPDATE call_participants p SET status = CASE WHEN p.status = 'JOINED' THEN 'LEFT' ELSE 'MISSED' END,
                  left_at = COALESCE(p.left_at, c.ended_at, NOW())
                FROM call_logs c
                WHERE c.id = p.call_id AND p.status IN ('RINGING', 'JOINED') AND c.status NOT IN ('RINGING', 'ANSWERED')`;
    const me = user.userId;
    const limit = Math.min(Math.max(Number(query.limit) || 100, 1), 300);
    // Every call this user made, received or was added to. A group call shows the other people;
    // the time is this user's own time in the call.
    const rows = await pgSql<any[]>`
      SELECT c.id, c.caller_id, c.callee_id, c.media, c.status, c.end_reason, c.created_at, c.answered_at,
             c.duration_sec, c.is_group,
             uc.username AS caller_name, rc.name AS caller_role, ue.username AS callee_name, re.name AS callee_role,
             p.status AS my_status, p.joined_at AS my_joined, p.invited_by,
             ui.username AS inviter_name, ri.name AS inviter_role,
             CASE WHEN p.joined_at IS NOT NULL AND c.answered_at IS NOT NULL THEN
               GREATEST(0, EXTRACT(EPOCH FROM (COALESCE(p.left_at, c.ended_at, NOW()) - GREATEST(p.joined_at, c.answered_at)))::int)
             END AS my_dur,
             (SELECT COALESCE(json_agg(json_build_object('id', u2.id, 'username', u2.username) ORDER BY p2.created_at), '[]'::json)
                FROM call_participants p2 JOIN users u2 ON u2.id = p2.user_id
               WHERE p2.call_id = c.id AND p2.user_id <> ${me}
                 AND (p2.joined_at IS NOT NULL OR p2.user_id IN (c.caller_id, c.callee_id))) AS others
      FROM call_logs c
      LEFT JOIN call_participants p ON p.call_id = c.id AND p.user_id = ${me}
      JOIN users uc ON uc.id = c.caller_id LEFT JOIN roles rc ON rc.id = uc.role_id
      JOIN users ue ON ue.id = c.callee_id LEFT JOIN roles re ON re.id = ue.role_id
      LEFT JOIN users ui ON ui.id = p.invited_by LEFT JOIN roles ri ON ri.id = ui.role_id
      WHERE c.caller_id = ${me} OR c.callee_id = ${me} OR p.user_id IS NOT NULL
      ORDER BY c.id DESC LIMIT ${limit}`;
    const calls = rows.map((r) => {
      const outgoing = r.caller_id === me;
      const added = !outgoing && r.callee_id !== me; // added to a group call by someone
      const wasIn = r.my_joined && r.answered_at;
      let status: string = r.status;
      if (wasIn) status = r.status === 'ANSWERED' ? 'ANSWERED' : 'ENDED';
      else if (added && r.my_status) status = r.my_status === 'DECLINED' ? 'REJECTED' : r.my_status;
      return {
        id: r.id,
        direction: outgoing ? 'OUTGOING' : 'INCOMING',
        peer: outgoing
          ? { id: r.callee_id, username: r.callee_name, role: r.callee_role }
          : added && r.invited_by
            ? { id: r.invited_by, username: r.inviter_name, role: r.inviter_role }
            : { id: r.caller_id, username: r.caller_name, role: r.caller_role },
        media: r.media,
        status,
        endReason: r.end_reason,
        missed: !outgoing && MISSED.includes(status),
        isGroup: !!r.is_group,
        participants: (r.others || []) as Array<{ id: number; username: string }>,
        createdAt: new Date(r.created_at).toISOString(),
        answeredAt: r.answered_at ? new Date(r.answered_at).toISOString() : null,
        durationSec: wasIn ? (r.my_dur ?? r.duration_sec) : r.duration_sec,
      };
    });
    return { calls, missedUnseen: await this.missedCount(me) };
  },

  // Missed calls not seen yet: a call to this user that was not answered, or a group call this
  // user was added to and didn't join (declining is not "missed")
  async missedCount(userId: number): Promise<number> {
    await ensureCallTables();
    const [r] = await pgSql<Array<{ n: number }>>`
      SELECT COUNT(*)::int AS n
      FROM call_logs c LEFT JOIN call_participants p ON p.call_id = c.id AND p.user_id = ${userId}
      WHERE c.caller_id <> ${userId}
        AND ((c.callee_id = ${userId} AND c.status IN ${pgSql(MISSED)} AND c.missed_seen = FALSE)
          OR (c.callee_id <> ${userId} AND p.user_id IS NOT NULL AND p.joined_at IS NULL
              AND p.status IN ('MISSED', 'CANCELLED') AND p.missed_seen = FALSE))`;
    return r?.n ?? 0;
  },

  // The user opened the call history: missed calls are no longer "new"
  async markSeen(user: UserSession) {
    await ensureCallTables();
    await pgSql`UPDATE call_logs SET missed_seen = TRUE
                WHERE callee_id = ${user.userId} AND missed_seen = FALSE AND status IN ${pgSql(MISSED)}`;
    await pgSql`UPDATE call_participants SET missed_seen = TRUE
                WHERE user_id = ${user.userId} AND missed_seen = FALSE AND status IN ('MISSED', 'CANCELLED')`;
    return { missedUnseen: 0 };
  },

  // STUN / TURN servers for the phone's WebRTC connection. TURN (coturn with use-auth-secret):
  // a username + password that work for 2 hours only, made from TURN_SECRET (never sent itself).
  iceServers(user: UserSession) {
    const servers: Array<{ urls: string[]; username?: string; credential?: string }> = [];
    if (env.STUN_URLS.length) servers.push({ urls: env.STUN_URLS });
    if (env.TURN_SECRET && env.TURN_URLS.length) {
      const ttl = 2 * 60 * 60;
      const username = `${Math.floor(Date.now() / 1000) + ttl}:${user.userId}`;
      const credential = crypto.createHmac('sha1', env.TURN_SECRET).update(username).digest('base64');
      servers.push({ urls: env.TURN_URLS, username, credential });
    }
    return { iceServers: servers, turn: !!(env.TURN_SECRET && env.TURN_URLS.length) };
  },
};
