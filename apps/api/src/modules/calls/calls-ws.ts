import type { IncomingMessage, Server } from 'http';
import type { Duplex } from 'stream';
import { WebSocketServer, WebSocket } from 'ws';
import { sql as pgSql } from '@pb/database';
import { env } from '../../config/env.js';
import { redisPublisher, redisSubscriber } from '../../config/redisPubSub.js';
import { ensureCallTables } from './calls.db.js';
import { CallsService } from './calls.service.js';
import {
  MAX_MEMBERS, RING_TTL_S, TALK_TTL_S, busyCallOf, canCall, clearBusy, deviceConnected, dropCall, getCall, markBusy,
  markDevice, onlineUserIds, refreshBusy, saveCall, setOffline, setOnline, unmarkDevice, withCallLock,
  type CallState, type Member,
} from './calls.state.js';

// Staff app → Call: the live part of audio / video calls (WebSocket) — 1-to-1 and group (up to 4).
//
//   1. The app asks POST /calls/ws-ticket (staff token, session and role checked like any route)
//      and opens  ws(s)://<api>/api/v1/calls/ws?ticket=...&device=<this phone's id>.
//   2. While connected the user is Online; in a call (ringing or talking) the user is Busy.
//   3. A call: invite → the callee's phones ring (incoming) → accept / reject, or no answer in 45 s
//      (missed), or the caller cancels. When someone joins, everyone already in the call sends
//      that person a WebRTC offer (member JOINED); offers / answers / ICE candidates go person to
//      person through here (signal, with "to" / "from"), then audio and video go phone to phone
//      (or through the TURN server) — never through this server.
//   4. Group: anyone in the call can add someone (add) while there are fewer than 4 people; that
//      person's phone rings; declining / no answer leaves the call as it was. Everyone hangs up
//      only for themselves (end = leave); the call ends when fewer than 2 people are left.
//   5. A phone whose connection drops in a call has 20 s to come back (same device id) before it
//      leaves the call.
// Every API process forwards messages for its own connections (Redis channel calls:events); the
// call's state and Busy live in Redis (calls.state.ts), the history in call_logs / call_participants.

const CHANNEL = 'calls:events';
const RING_MS = 45_000;
const GRACE_MS = 20_000;
const PING_MS = 25_000;
const MAX_LIFE_MS = 60 * 60 * 1000;
const DEVICE_RE = /^[A-Za-z0-9_-]{8,64}$/;
const MSG_LIMIT = 400; // messages a connection may send per 10 s (ICE candidates come in bursts)

type Conn = WebSocket & {
  alive: boolean;
  userId: number;
  username: string;
  role: string;
  device: string;
  calls: Set<number>;
  msgCount: number;
  msgWindow: number;
};
type Envelope = { to: number | 'all'; device?: string | null; exceptDevice?: string; m: Record<string, unknown> };

const conns = new Set<Conn>();
const byUser = new Map<number, Set<Conn>>();
const ringTimers = new Map<string, NodeJS.Timeout>(); // `${callId}:${userId}`
const graceTimers = new Map<string, NodeJS.Timeout>();

function deliverLocal(e: Envelope) {
  const out = JSON.stringify(e.m);
  const targets: Iterable<Conn> = e.to === 'all' ? conns : byUser.get(e.to) || [];
  for (const c of targets) {
    if (e.device && c.device !== e.device) continue;
    if (e.exceptDevice && c.device === e.exceptDevice) continue;
    if (c.readyState === WebSocket.OPEN) c.send(out);
  }
}
// To a user's phones in any API process (Redis); Redis down → this process's phones only
function send(e: Envelope) {
  redisPublisher.publish(CHANNEL, JSON.stringify(e)).catch(() => deliverLocal(e));
}
const reply = (c: Conn, m: Record<string, unknown>) => {
  if (c.readyState === WebSocket.OPEN) c.send(JSON.stringify(m));
};
// A member's phone: the one in the call once joined, every phone while ringing
const toMember = (m: Member, msg: Record<string, unknown>) =>
  send({ to: m.userId, device: m.state === 'JOINED' ? m.device : null, m: msg });
const joined = (st: CallState) => st.members.filter((m) => m.state === 'JOINED');
const pub = (m: Member) => ({ id: m.userId, username: m.name, role: m.role, state: m.state });

async function publishPresence(userId: number) {
  const online = (await onlineUserIds()).has(userId);
  const busy = (await busyCallOf(userId)) !== null;
  send({ to: 'all', m: { type: 'presence', userId, online, busy } });
}

function clearRing(callId: number, userId: number) {
  const k = `${callId}:${userId}`;
  const t = ringTimers.get(k);
  if (t) { clearTimeout(t); ringTimers.delete(k); }
}
function startRing(callId: number, userId: number) {
  clearRing(callId, userId);
  ringTimers.set(`${callId}:${userId}`, setTimeout(() => {
    ringTimers.delete(`${callId}:${userId}`);
    void withCallLock(callId, () => onDeclineLocked(userId, callId, 'MISSED', 'no-answer')).catch(() => undefined);
  }, RING_MS));
}

// Ends the whole call once (the database row decides who wins when two things end it at once).
// Called with the call's lock held.
async function finish(callId: number, allowed: string[], status: string, reason: string): Promise<boolean> {
  const rows = await pgSql<Array<{ caller_id: number; callee_id: number; duration_sec: number | null }>>`
    UPDATE call_logs SET status = ${status}, end_reason = ${reason}, ended_at = NOW(),
      duration_sec = CASE WHEN answered_at IS NOT NULL THEN GREATEST(0, EXTRACT(EPOCH FROM (NOW() - answered_at))::int) END
    WHERE id = ${callId} AND status IN ${pgSql(allowed)}
    RETURNING caller_id, callee_id, duration_sec`;
  if (!rows.length) return false;
  const row = rows[0];
  const ringingEnd = status === 'REJECTED' ? 'DECLINED' : status === 'MISSED' ? 'MISSED' : 'CANCELLED';
  await pgSql`
    UPDATE call_participants SET
      status = CASE WHEN status = 'JOINED' THEN 'LEFT' ELSE ${ringingEnd} END,
      left_at = COALESCE(left_at, NOW())
    WHERE call_id = ${callId} AND status IN ('JOINED', 'RINGING')`;
  const st = await getCall(callId);
  await dropCall(callId);
  const userIds = new Set<number>([row.caller_id, row.callee_id, ...(st?.members.map((m) => m.userId) ?? [])]);
  for (const uid of userIds) { clearRing(callId, uid); await clearBusy(uid, callId); }
  for (const c of conns) c.calls.delete(callId);
  const msg = { type: 'ended', callId, status, reason, durationSec: row.duration_sec };
  if (st) for (const m of st.members) toMember(m, msg);
  else for (const uid of userIds) send({ to: uid, m: msg });
  for (const uid of userIds) void publishPresence(uid);
  return true;
}

async function lookupUser(id: number) {
  const [u] = await pgSql<Array<{ id: number; username: string; role: string; is_active: boolean }>>`
    SELECT u.id, u.username, r.name AS role, u.is_active FROM users u JOIN roles r ON r.id = u.role_id WHERE u.id = ${id}`;
  return u && u.is_active ? u : null;
}

async function onInvite(c: Conn, msg: any) {
  const reqId = typeof msg.reqId === 'string' ? msg.reqId.slice(0, 40) : null;
  const to = Number(msg.to);
  const media = msg.media === 'video' ? 'video' : 'audio';
  const fail = (message: string) => reply(c, { type: 'call-error', reqId, message });
  if (!Number.isInteger(to) || to <= 0 || to === c.userId) return fail('Invalid user');

  await ensureCallTables();
  const u = await lookupUser(to);
  if (!u) return fail('This user is not available');
  if (!canCall(c.role, u.role)) return fail('You are not allowed to call this user');

  const [row] = await pgSql<Array<{ id: number }>>`
    INSERT INTO call_logs (caller_id, callee_id, media) VALUES (${c.userId}, ${u.id}, ${media}) RETURNING id`;
  const id = row.id;
  const peer = { id: u.id, username: u.username, role: u.role };
  const close = async (status: string, reason: string) => {
    await pgSql`UPDATE call_logs SET status = ${status}, end_reason = ${reason}, ended_at = NOW() WHERE id = ${id}`;
    reply(c, { type: 'ended', reqId, callId: id, status, reason, peer });
  };

  if (!(await markBusy(c.userId, id, RING_TTL_S))) {
    await pgSql`UPDATE call_logs SET status = 'FAILED', end_reason = 'caller-busy', ended_at = NOW() WHERE id = ${id}`;
    return fail('You are already in a call');
  }
  if (!(await onlineUserIds()).has(u.id)) {
    await clearBusy(c.userId, id);
    return close('UNAVAILABLE', 'offline');
  }
  if (!(await markBusy(u.id, id, RING_TTL_S))) {
    await clearBusy(c.userId, id);
    return close('BUSY', 'busy');
  }

  const now = Date.now();
  const st: CallState = {
    id, media, status: 'RINGING', hostId: c.userId, isGroup: false, createdAt: now, answeredAt: null,
    members: [
      { userId: c.userId, name: c.username, role: c.role, device: c.device, state: 'JOINED', invitedBy: null, joinedAt: now },
      { userId: u.id, name: u.username, role: u.role, device: null, state: 'RINGING', invitedBy: c.userId, joinedAt: null },
    ],
  };
  await saveCall(st);
  await pgSql`
    INSERT INTO call_participants (call_id, user_id, invited_by, status, joined_at)
    VALUES (${id}, ${c.userId}, NULL, 'JOINED', NOW()), (${id}, ${u.id}, ${c.userId}, 'RINGING', NULL)`;
  c.calls.add(id);
  reply(c, { type: 'calling', reqId, callId: id, peer, media });
  send({ to: u.id, m: { type: 'incoming', callId: id, media, group: false, from: { id: c.userId, username: c.username, role: c.role }, members: [pub(st.members[0])] } });
  startRing(id, u.id);
  void publishPresence(c.userId);
  void publishPresence(u.id);
}

// Someone in the call adds another person (group call)
async function onAdd(c: Conn, callId: number, msg: any) {
  const to = Number(msg.to);
  const result = (ok: boolean, message: string) => reply(c, { type: 'add-result', callId, to, ok, message });
  if (!Number.isInteger(to) || to <= 0) return result(false, 'Invalid user');
  await ensureCallTables();
  const u = await lookupUser(to);
  await withCallLock(callId, async () => {
    const st = await getCall(callId);
    const me = st?.members.find((m) => m.userId === c.userId && m.state === 'JOINED' && m.device === c.device);
    if (!st || !me) return result(false, 'You are not in this call');
    if (st.status !== 'ANSWERED') return result(false, 'You can add people once the call is answered');
    if (!u) return result(false, 'This user is not available');
    if (st.members.some((m) => m.userId === u.id)) return result(false, `${u.username} is already in the call`);
    if (st.members.length >= MAX_MEMBERS) return result(false, `A call can have up to ${MAX_MEMBERS} people`);
    if (!canCall(c.role, u.role)) return result(false, 'You are not allowed to call this user');
    if (!(await onlineUserIds()).has(u.id)) return result(false, `${u.username} is offline`);
    if (!(await markBusy(u.id, callId, RING_TTL_S))) return result(false, `${u.username} is on another call`);

    const added: Member = { userId: u.id, name: u.username, role: u.role, device: null, state: 'RINGING', invitedBy: c.userId, joinedAt: null };
    st.members.push(added);
    st.isGroup = true;
    await saveCall(st);
    await pgSql`UPDATE call_logs SET is_group = TRUE WHERE id = ${callId}`;
    await pgSql`
      INSERT INTO call_participants (call_id, user_id, invited_by, status)
      VALUES (${callId}, ${u.id}, ${c.userId}, 'RINGING')
      ON CONFLICT (call_id, user_id) DO UPDATE SET status = 'RINGING', invited_by = ${c.userId},
        created_at = NOW(), joined_at = NULL, left_at = NULL, missed_seen = FALSE`;
    send({
      to: u.id,
      m: {
        type: 'incoming', callId, media: st.media, group: true,
        from: { id: c.userId, username: c.username, role: c.role }, members: joined(st).map(pub),
      },
    });
    for (const m of joined(st)) toMember(m, { type: 'member', callId, member: pub(added), state: 'RINGING', by: c.userId });
    startRing(callId, u.id);
    result(true, `Calling ${u.username}…`);
    void publishPresence(u.id);
  });
}

async function onAccept(c: Conn, callId: number) {
  await withCallLock(callId, async () => {
    const st = await getCall(callId);
    const gone = () => reply(c, { type: 'ended', callId, status: 'GONE', reason: 'gone' });
    const me = st?.members.find((m) => m.userId === c.userId && m.state === 'RINGING');
    if (!st || !me) return gone();
    if (st.status === 'RINGING') {
      const rows = await pgSql`
        UPDATE call_logs SET status = 'ANSWERED', answered_at = NOW() WHERE id = ${callId} AND status = 'RINGING' RETURNING id`;
      if (!rows.length) return gone();
      st.status = 'ANSWERED';
      st.answeredAt = Date.now();
    }
    me.state = 'JOINED';
    me.device = c.device;
    me.joinedAt = Date.now();
    await saveCall(st);
    await pgSql`UPDATE call_participants SET status = 'JOINED', joined_at = NOW(), left_at = NULL
                WHERE call_id = ${callId} AND user_id = ${c.userId}`;
    for (const m of st.members) await refreshBusy(m.userId, callId, m.state === 'JOINED' ? TALK_TTL_S : RING_TTL_S);
    clearRing(callId, c.userId);
    c.calls.add(callId);
    // the newcomer gets the list; everyone already in the call sends them an offer
    reply(c, { type: 'joined', callId, media: st.media, group: st.isGroup, members: st.members.filter((m) => m.userId !== c.userId).map(pub) });
    for (const m of joined(st)) {
      if (m.userId !== c.userId) toMember(m, { type: 'member', callId, member: pub(me), state: 'JOINED' });
    }
    // the user's other phones / browser stop ringing
    send({ to: c.userId, exceptDevice: c.device, m: { type: 'ended', callId, status: 'ANSWERED', reason: 'answered-elsewhere' } });
  });
}

// A ringing person declines / doesn't answer. The first call (not answered yet) ends; in a group
// call only that person's invitation ends and the call goes on. Called with the lock held.
async function onDeclineLocked(userId: number, callId: number, status: 'DECLINED' | 'MISSED', reason: string) {
  const st = await getCall(callId);
  const m = st?.members.find((x) => x.userId === userId && x.state === 'RINGING');
  if (!st || !m) return;
  clearRing(callId, userId);
  if (st.status === 'RINGING') {
    await finish(callId, ['RINGING'], status === 'DECLINED' ? 'REJECTED' : 'MISSED', reason);
    return;
  }
  st.members = st.members.filter((x) => x !== m);
  await saveCall(st);
  await pgSql`UPDATE call_participants SET status = ${status}, left_at = NOW() WHERE call_id = ${callId} AND user_id = ${userId}`;
  await clearBusy(userId, callId);
  send({ to: userId, m: { type: 'ended', callId, status: status === 'DECLINED' ? 'REJECTED' : 'MISSED', reason } });
  for (const x of joined(st)) toMember(x, { type: 'member', callId, member: pub(m), state: status });
  void publishPresence(userId);
}

// end / reject: a ringing person declines; the caller cancels before the first answer; anyone
// talking leaves (the call ends when fewer than 2 people are left)
async function onLeave(userId: number, device: string, callId: number, reason?: string) {
  await withCallLock(callId, async () => {
    const st = await getCall(callId);
    if (!st) {
      // no live state (expired / another process lost it): close the row if this user is in it
      const [row] = await pgSql<Array<{ caller_id: number; callee_id: number; status: string }>>`
        SELECT caller_id, callee_id, status FROM call_logs WHERE id = ${callId}`;
      if (row && (row.caller_id === userId || row.callee_id === userId)) {
        await finish(callId, ['RINGING', 'ANSWERED'], row.status === 'RINGING' ? 'CANCELLED' : 'ENDED', reason || 'hangup');
      }
      return;
    }
    const me = st.members.find((m) => m.userId === userId);
    if (!me) return;
    if (me.state === 'RINGING') { await onDeclineLocked(userId, callId, 'DECLINED', reason || 'rejected'); return; }
    if (me.device !== device) return; // the user's other browser / phone is not in the call
    if (st.status === 'RINGING') { await finish(callId, ['RINGING'], 'CANCELLED', reason || 'cancelled'); return; }

    const left = joined(st).filter((m) => m !== me);
    if (left.length < 2) {
      await finish(callId, ['ANSWERED'], 'ENDED', reason || 'hangup');
      return;
    }
    st.members = st.members.filter((m) => m !== me);
    await saveCall(st);
    const [p] = await pgSql<Array<{ d: number | null }>>`
      UPDATE call_participants SET status = 'LEFT', left_at = NOW() WHERE call_id = ${callId} AND user_id = ${userId}
      RETURNING GREATEST(0, EXTRACT(EPOCH FROM (NOW() - joined_at))::int) AS d`;
    await clearBusy(userId, callId);
    for (const c of byUser.get(userId) || []) if (c.device === device) c.calls.delete(callId);
    send({ to: userId, device, m: { type: 'ended', callId, status: 'ENDED', reason: reason || 'left', durationSec: p?.d ?? null } });
    for (const m of joined(st)) toMember(m, { type: 'member', callId, member: pub(me), state: 'LEFT', reason: reason || 'left' });
    void publishPresence(userId);
  });
}

async function onSignal(c: Conn, callId: number, msg: any) {
  const st = await getCall(callId);
  if (!st || st.status !== 'ANSWERED' || msg.data === undefined) return;
  const me = st.members.find((m) => m.userId === c.userId && m.state === 'JOINED' && m.device === c.device);
  if (!me) return;
  const others = joined(st).filter((m) => m !== me);
  // "to": the person this is for (a 1-to-1 app may leave it out: then the only other person)
  const target = Number.isInteger(Number(msg.to)) && msg.to != null
    ? others.find((m) => m.userId === Number(msg.to))
    : others.length === 1 ? others[0] : undefined;
  if (!target) return;
  send({ to: target.userId, device: target.device, m: { type: 'signal', callId, from: c.userId, data: msg.data } });
}

async function onMessage(c: Conn, raw: string) {
  const now = Date.now();
  if (now - c.msgWindow > 10_000) { c.msgWindow = now; c.msgCount = 0; }
  if (++c.msgCount > MSG_LIMIT) return;
  let msg: any;
  try { msg = JSON.parse(raw); } catch { return; }
  if (!msg || typeof msg.type !== 'string') return;
  const callId = Number(msg.callId);
  const hasCall = Number.isInteger(callId) && callId > 0;
  try {
    switch (msg.type) {
      case 'invite': await onInvite(c, msg); break;
      case 'add': if (hasCall) await onAdd(c, callId, msg); break;
      case 'accept': if (hasCall) await onAccept(c, callId); break;
      case 'reject':
      case 'end': if (hasCall) await onLeave(c.userId, c.device, callId); break;
      case 'signal': if (hasCall) await onSignal(c, callId, msg); break;
      case 'ping': reply(c, { type: 'pong' }); break;
      default: break;
    }
  } catch (err: any) {
    console.warn('[Calls WS] message error:', err?.message || err);
    reply(c, { type: 'call-error', reqId: msg.reqId ?? null, callId: hasCall ? callId : null, message: 'Something went wrong' });
  }
}

async function onConnect(c: Conn) {
  conns.add(c);
  let set = byUser.get(c.userId);
  if (!set) { set = new Set(); byUser.set(c.userId, set); }
  set.add(c);
  for (const [k, t] of graceTimers) {
    if (k.startsWith(`${c.device}:`)) { clearTimeout(t); graceTimers.delete(k); }
  }
  await markDevice(c.device);
  await setOnline([c.userId]);
  reply(c, { type: 'hello', userId: c.userId, device: c.device });
  void publishPresence(c.userId);
  // A call already going on for this user: ringing for them, or theirs on this phone (reconnect)
  const cid = await busyCallOf(c.userId);
  const st = cid ? await getCall(cid) : null;
  const me = st?.members.find((m) => m.userId === c.userId);
  if (!st || !me) return;
  if (me.state === 'RINGING') {
    const inviter = st.members.find((m) => m.userId === me.invitedBy) || st.members[0];
    reply(c, {
      type: 'incoming', callId: st.id, media: st.media, group: st.isGroup,
      from: { id: inviter.userId, username: inviter.name, role: inviter.role }, members: joined(st).map(pub),
    });
  } else if (me.device === c.device) {
    c.calls.add(st.id);
    reply(c, { type: 'resume', callId: st.id, status: st.status });
  }
}

function onClose(c: Conn) {
  conns.delete(c);
  const set = byUser.get(c.userId);
  set?.delete(c);
  const lastOfUser = !set || set.size === 0;
  if (lastOfUser) byUser.delete(c.userId);
  const sameDevice = [...conns].some((o) => o.device === c.device);
  void (async () => {
    if (!sameDevice) await unmarkDevice(c.device);
    if (lastOfUser) await setOffline(c.userId);
    await publishPresence(c.userId);
  })().catch(() => undefined);
  // calls on this phone: left unless it comes back within 20 s
  for (const callId of c.calls) {
    const key = `${c.device}:${callId}`;
    if (graceTimers.has(key)) continue;
    graceTimers.set(key, setTimeout(() => {
      graceTimers.delete(key);
      void (async () => {
        if (await deviceConnected(c.device)) return;
        const st = await getCall(callId);
        if (!st || !st.members.some((m) => m.userId === c.userId && m.device === c.device)) return;
        await onLeave(c.userId, c.device, callId, 'disconnected');
      })().catch(() => undefined);
    }, GRACE_MS));
  }
}

function originAllowed(req: IncomingMessage): boolean {
  const origin = req.headers.origin;
  if (!origin) return true; // the phone app (not a browser)
  if ((env.CORS_ORIGINS as readonly string[]).includes(origin)) return true;
  const host = req.headers['x-forwarded-host'] || req.headers.host;
  try { return !!host && new URL(origin).host === String(host).split(',')[0].trim(); } catch { return false; }
}

const refuse = (socket: Duplex, status: string) => {
  socket.write(`HTTP/1.1 ${status}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
  socket.destroy();
};

export function attachCallsWs(server: Server) {
  const path = `${env.API_PREFIX}/calls/ws`;
  const otherWsPaths = [`${env.API_PREFIX}/chat-admin/ws`];
  const wss = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024 });

  server.on('upgrade', (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    const url = new URL(req.url || '/', 'http://localhost');
    const p = url.pathname.replace(/\/+$/, '');
    if (p !== path) {
      // another WebSocket of the API handles its own path; any other address is refused here
      if (!otherWsPaths.includes(p)) refuse(socket, '404 Not Found');
      return;
    }
    if (!originAllowed(req)) { refuse(socket, '403 Forbidden'); return; }
    const device = url.searchParams.get('device') || '';
    if (!DEVICE_RE.test(device)) { refuse(socket, '400 Bad Request'); return; }
    CallsService.useTicket(url.searchParams.get('ticket')).then((user) => {
      if (!user) { refuse(socket, '401 Unauthorized'); return; }
      wss.handleUpgrade(req, socket, head, (ws) => {
        const c = Object.assign(ws, {
          alive: true, userId: user.userId, username: user.username, role: user.role, device,
          calls: new Set<number>(), msgCount: 0, msgWindow: Date.now(),
        }) as Conn;
        c.on('pong', () => { c.alive = true; });
        c.on('message', (data) => { void onMessage(c, data.toString()); });
        c.on('error', () => undefined);
        const life = setTimeout(() => c.close(4000, 'reconnect'), MAX_LIFE_MS);
        c.on('close', () => { clearTimeout(life); onClose(c); });
        void onConnect(c).catch(() => undefined);
      });
    }).catch(() => socket.destroy());
  });

  redisSubscriber.on('message', (channel: string, raw: string) => {
    if (channel !== CHANNEL || conns.size === 0) return;
    try { deliverLocal(JSON.parse(raw) as Envelope); } catch { /* ignore */ }
  });
  redisSubscriber.subscribe(CHANNEL).catch((err) => console.warn('[Calls WS] subscribe warning:', err.message));

  // Keep-alive, Online refresh, dead connections dropped
  const ping = setInterval(() => {
    const ids = new Set<number>();
    for (const c of conns) {
      if (!c.alive) { c.terminate(); continue; }
      c.alive = false;
      c.ping();
      ids.add(c.userId);
      void markDevice(c.device).catch(() => undefined);
    }
    void setOnline([...ids]).catch(() => undefined);
  }, PING_MS);
  ping.unref();
  server.on('close', () => clearInterval(ping));
}
