import crypto from 'crypto';
import type { IncomingMessage, Server } from 'http';
import type { Duplex } from 'stream';
import { WebSocketServer, WebSocket } from 'ws';
import type { UserSession } from '@pb/types';
import { env } from '../../config/env.js';
import { redis } from '../../config/redis.js';
import { redisSubscriber } from '../../config/redisPubSub.js';
import { CHAT_EVENTS_CHANNEL } from './chat.events.js';

// Live updates for the CRM's Chat Users page (WebSocket), so a user's message shows to the admin
// right away instead of at the page's next 10 s refresh.
//
//   1. The page asks POST /chat-admin/ws-ticket — a normal /chat-admin request, so the staff
//      token, session and role (DEVELOPER / SUPER ADMIN / ADMIN) are checked exactly as on every
//      other admin route — and gets a one-time ticket that works for 30 seconds.
//   2. It opens  ws(s)://<api>/api/v1/chat-admin/ws?ticket=...  (the login token itself is never put
//      in a URL). The ticket is used up on connect.
//   3. Every chat event of the users (chat:events in Redis: new / edited / deleted message, entry
//      sent / cancelled / accepted / rejected, the user typing) is sent on as  {"type":"message","ledgerId":..}.
//      Only ids and status — the page then loads the messages through the normal API.
// A connection is closed after 30 minutes; the page reconnects with a new ticket, so a logged-out
// or deactivated account loses the live updates too. A WebSocket doesn't count against the
// browser's 6-connections-per-site limit that made the CRM drop its SSE streams.

const TICKET_TTL_S = 30;
const MAX_LIFE_MS = 30 * 60 * 1000;
const PING_MS = 25_000;
const TICKET_RE = /^[A-Za-z0-9_-]{32}$/;

// Redis keeps the tickets (several API processes share them); if Redis is down, this process's
// own memory is used instead
const memTickets = new Map<string, { userId: number; exp: number }>();

export async function issueWsTicket(user: UserSession) {
  const ticket = crypto.randomBytes(24).toString('base64url');
  try {
    await redis.set(`chat-admin-ws:${ticket}`, String(user.userId), 'EX', TICKET_TTL_S);
  } catch {
    memTickets.set(ticket, { userId: user.userId, exp: Date.now() + TICKET_TTL_S * 1000 });
  }
  return { ticket, expiresIn: TICKET_TTL_S };
}

async function useTicket(ticket: string | null): Promise<boolean> {
  if (!ticket || !TICKET_RE.test(ticket)) return false;
  const mem = memTickets.get(ticket);
  if (mem) {
    memTickets.delete(ticket);
    return mem.exp > Date.now();
  }
  try {
    const key = `chat-admin-ws:${ticket}`;
    const res = await redis.multi().get(key).del(key).exec();
    return !!res?.[0]?.[1];
  } catch {
    return false;
  }
}

// A browser connecting from another site is refused (the CRM's own sites are in CORS_ORIGINS)
function originAllowed(req: IncomingMessage): boolean {
  const origin = req.headers.origin;
  if (!origin) return true;
  if ((env.CORS_ORIGINS as readonly string[]).includes(origin)) return true;
  // the CRM served from the same address as the API (e.g. behind one nginx)
  const host = req.headers['x-forwarded-host'] || req.headers.host;
  try { return !!host && new URL(origin).host === String(host).split(',')[0].trim(); } catch { return false; }
}

const refuse = (socket: Duplex, status: string) => {
  socket.write(`HTTP/1.1 ${status}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
  socket.destroy();
};

type Client = WebSocket & { alive?: boolean };
const clients = new Set<Client>();

export function attachChatAdminWs(server: Server) {
  const path = `${env.API_PREFIX}/chat-admin/ws`;
  const wss = new WebSocketServer({ noServer: true, maxPayload: 1024 });

  server.on('upgrade', (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    const url = new URL(req.url || '/', 'http://localhost');
    if (url.pathname.replace(/\/+$/, '') !== path) {
      // no other WebSocket address in the API
      if (server.listenerCount('upgrade') === 1) refuse(socket, '404 Not Found');
      return;
    }
    if (!originAllowed(req)) { refuse(socket, '403 Forbidden'); return; }
    useTicket(url.searchParams.get('ticket')).then((ok) => {
      if (!ok) { refuse(socket, '401 Unauthorized'); return; }
      wss.handleUpgrade(req, socket, head, (ws) => {
        const c = ws as Client;
        c.alive = true;
        clients.add(c);
        c.on('pong', () => { c.alive = true; });
        // the page only listens; anything it sends is ignored
        c.on('message', () => undefined);
        c.on('error', () => undefined);
        const life = setTimeout(() => c.close(4000, 'reconnect'), MAX_LIFE_MS);
        c.on('close', () => { clearTimeout(life); clients.delete(c); });
        c.send(JSON.stringify({ type: 'ready' }));
      });
    }).catch(() => socket.destroy());
  });

  // Users' chat events → every connected admin page. The automatic Result messages (sent to many
  // users at once after a declare) are left out: they aren't part of the admin chat.
  redisSubscriber.on('message', (channel: string, raw: string) => {
    if (channel !== CHAT_EVENTS_CHANNEL || clients.size === 0) return;
    let ev: any;
    try { ev = JSON.parse(raw); } catch { return; }
    if (ev?.thread === 'result' || !Number.isInteger(ev?.ledgerId)) return;
    if (ev.type === 'typing' && ev.sender !== 'USER') return;
    const out = JSON.stringify({
      type: ev.type === 'entry' ? 'entry' : ev.type === 'typing' ? 'typing' : 'message',
      ledgerId: ev.ledgerId,
      ...(Number.isInteger(ev.messageId) ? { messageId: ev.messageId } : {}),
      ...(ev.sender === 'USER' || ev.sender === 'ADMIN' ? { sender: ev.sender } : {}),
      ...(Number.isInteger(ev.batchId) ? { batchId: ev.batchId } : {}),
      ...(typeof ev.status === 'string' ? { status: ev.status } : {}),
    });
    for (const c of clients) if (c.readyState === WebSocket.OPEN) c.send(out);
  });
  redisSubscriber.subscribe(CHAT_EVENTS_CHANNEL).catch((err) => console.warn('[Chat WS] subscribe warning:', err.message));

  // keeps nginx / networks from closing a quiet connection, and drops dead ones
  const ping = setInterval(() => {
    for (const c of clients) {
      if (c.alive === false) { c.terminate(); clients.delete(c); continue; }
      c.alive = false;
      c.ping();
    }
    const now = Date.now();
    for (const [t, v] of memTickets) if (v.exp < now) memTickets.delete(t);
  }, PING_MS);
  ping.unref();
  server.on('close', () => clearInterval(ping));
}
