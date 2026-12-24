import { Router, Request, Response, NextFunction } from 'express';
import { sendSuccess } from '../../common/response.js';
import { extractClientIp } from '../../middleware/ip-block.middleware.js';
import { rateLimit } from '../../middleware/rate-limit.middleware.js';
import { authenticate, requireRoles } from '../../middleware/auth.middleware.js';
import { redisSubscriber } from '../../config/redisPubSub.js';
import { ChatAuthService } from './chat-auth.service.js';
import { authenticateChatUser, authenticateChatStream, requirePasswordChanged, forgetChatSession } from './chat-auth.middleware.js';
import { ChatService, parseThread } from './chat.service.js';
import { ChatAdminService } from './chat-admin.service.js';
import { CHAT_EVENTS_CHANNEL, publishChatEvent } from './chat.events.js';
import { getNotificationSettings, saveNotificationSettings } from './chat-notification-settings.js';
import { serveVoice, serveImage } from './chat-media.js';
import { issueWsTicket } from './chat-admin-ws.js';

// Chat app (apps/android-chat-app) API — three routers:
//   /chat-auth   the ledger's login (public + its own token)
//   /chat        the ledger's own data (chat token only)
//   /chat-admin  Super Admin / Admin (the CRM's staff token, as every other CRM page)
// A chat token is signed with its own secret, so it never opens /chat-admin or any CRM route,
// and a staff token never opens /chat.

type Handler = (req: Request) => Promise<unknown>;
const h = (fn: Handler, message = 'OK') => async (req: Request, res: Response, next: NextFunction) => {
  try {
    sendSuccess(res, await fn(req), message);
  } catch (err) {
    next(err);
  }
};
const idParam = (req: Request, name = 'id') => {
  const n = Number(req.params[name]);
  return Number.isInteger(n) && n > 0 ? n : 0;
};

// ---- /chat-auth -----------------------------------------------------------------------------
const auth = Router();
const loginLimit = rateLimit('chat-login', 20, 60 * 1000);
const refreshLimit = rateLimit('chat-refresh', 60, 60 * 1000);

auth.post('/login', loginLimit, h(req => ChatAuthService.login(
  String(req.body?.userName ?? req.body?.username ?? ''),
  String(req.body?.password ?? ''),
  extractClientIp(req),
  typeof req.body?.device === 'string' ? req.body.device : undefined,
), 'Login successful'));
auth.post('/refresh', refreshLimit, h(req => ChatAuthService.refresh(String(req.body?.refreshToken ?? ''))));
auth.post('/logout', authenticateChatUser, h(async req => {
  forgetChatSession(req.chatUser!.sid);
  return ChatAuthService.logout(req.chatUser!.sid);
}, 'Logged out'));
auth.get('/me', authenticateChatUser, h(req => ChatAuthService.me(req.chatUser!.ledgerId)));
auth.post('/change-password', authenticateChatUser, h(req => ChatAuthService.changePassword(
  req.chatUser!.ledgerId, String(req.body?.currentPassword ?? ''), String(req.body?.newPassword ?? ''),
), 'Password changed successfully'));
auth.post('/push-token', authenticateChatUser, h(req => ChatAuthService.savePushToken(
  req.chatUser!.sid, typeof req.body?.pushToken === 'string' ? req.body.pushToken : null,
)));

export const chatAuthRoutes = auth;

// ---- /chat (ledger) -------------------------------------------------------------------------
const chat = Router();
const submitLimit = rateLimit('chat-submit', 30, 60 * 1000);

// Live stream (SSE): "event: chat" with { type, batchId / messageId, status } for this ledger only
chat.get('/stream', authenticateChatStream, (req: Request, res: Response) => {
  const ledgerId = req.chatUser!.ledgerId;
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders?.();
  res.write(`event: ready\ndata: {}\n\n`);

  const onMessage = (channel: string, raw: string) => {
    if (channel !== CHAT_EVENTS_CHANNEL) return;
    try {
      const ev = JSON.parse(raw);
      // the user's own "typing" signal isn't sent back to its app
      if (ev.type === 'typing' && ev.sender === 'USER') return;
      if (ev.ledgerId === ledgerId) res.write(`event: chat\ndata: ${JSON.stringify(ev)}\n\n`);
    } catch { /* ignore */ }
  };
  redisSubscriber.on('message', onMessage);
  redisSubscriber.subscribe(CHAT_EVENTS_CHANNEL).catch((err) => console.warn('[Chat SSE] subscribe warning:', err.message));
  // keeps proxies from closing a quiet stream, and tells the app the stream is still alive
  // (a named event, not a comment: the app reopens a stream that stays silent for 70 s)
  const ping = setInterval(() => res.write(`event: ping\ndata: {}\n\n`), 25000);
  req.on('close', () => {
    clearInterval(ping);
    redisSubscriber.off('message', onMessage);
  });
});

chat.use(authenticateChatUser);
chat.get('/shifts', h(req => ChatService.listShifts(req.chatUser!.ledgerId)));
chat.get('/entries', requirePasswordChanged, h(req => ChatService.myEntries(req.chatUser!, req.query)));
chat.post('/entries', requirePasswordChanged, submitLimit, h(req => ChatService.submitEntries(req.chatUser!, req.body || {}), 'Entry sent'));
chat.put('/entries/:id', requirePasswordChanged, submitLimit, h(req => ChatService.updateEntry(req.chatUser!, idParam(req), req.body || {}), 'Entry updated'));
chat.post('/entries/:id/cancel', requirePasswordChanged, h(req => ChatService.cancelEntry(req.chatUser!, idParam(req)), 'Entry cancelled'));
chat.get('/messages', requirePasswordChanged, h(req => ChatService.messages(
  req.chatUser!.ledgerId, Number(req.query.beforeId) > 0 ? Number(req.query.beforeId) : undefined,
  50, parseThread(req.query.thread),
)));
// Chat list: Admin chat + Result chat, each with last message and unread count
chat.get('/threads', requirePasswordChanged, h(req => ChatService.threads(req.chatUser!.ledgerId)));
chat.post('/messages', requirePasswordChanged, submitLimit, h(req => ChatService.sendMessage(
  req.chatUser!.ledgerId, 'USER', req.chatUser!.partyName, req.body?.body, req.body?.replyToId,
), 'Message sent'));
// The user's own message: edit / delete, only until an admin has read it (not entry messages)
chat.put('/messages/:id', requirePasswordChanged, submitLimit, h(req => ChatService.editMessage(
  req.chatUser!.ledgerId, idParam(req), req.body?.body,
), 'Message updated'));
chat.delete('/messages/:id', requirePasswordChanged, submitLimit, h(req => ChatService.deleteMessage(
  req.chatUser!.ledgerId, idParam(req),
), 'Message deleted'));
// Voice message: { audio: base64, durationMs, replyToId? }
chat.post('/messages/voice', requirePasswordChanged, submitLimit, h(req => ChatService.sendVoice(
  req.chatUser!.ledgerId, 'USER', req.chatUser!.partyName, req.body?.audio, req.body?.durationMs, req.body?.replyToId,
), 'Voice message sent'));
// Photo message: { image: base64, replyToId? }
chat.post('/messages/image', requirePasswordChanged, submitLimit, h(req => ChatService.sendImage(
  req.chatUser!.ledgerId, 'USER', req.chatUser!.partyName, req.body?.image, req.body?.replyToId,
), 'Photo sent'));
// "typing…": the app sends this at most every few seconds while the user types (no database work)
chat.post('/typing', requirePasswordChanged, rateLimit('chat-typing', 40, 60 * 1000), h(async req => {
  publishChatEvent({ type: 'typing', ledgerId: req.chatUser!.ledgerId, sender: 'USER' });
  return { ok: true };
}));
chat.post('/messages/read', requirePasswordChanged, h(req => ChatService.markRead(req.chatUser!.ledgerId, 'USER', parseThread(req.body?.thread))));
chat.get('/messages/unread', h(req => ChatService.unreadCount(req.chatUser!.ledgerId)));
// The user's own notification settings (Profile → Notifications)
chat.get('/notification-settings', h(req => getNotificationSettings(req.chatUser!.ledgerId)));
chat.put('/notification-settings', submitLimit, h(req => saveNotificationSettings(
  req.chatUser!.ledgerId, (req.body && typeof req.body === 'object') ? req.body : {},
), 'Notification settings saved'));

export const chatRoutes = chat;

// ---- /chat-admin (Super Admin / Admin) -------------------------------------------------------
const admin = Router();
const ADMIN_ROLES = ['DEVELOPER', 'SUPER ADMIN', 'ADMIN'] as const;

admin.use(authenticate, requireRoles(...ADMIN_ROLES));
admin.get('/summary', h(() => ChatAdminService.pendingCount()));
// Live updates (WebSocket, chat-admin-ws.ts): a one-time ticket to open /chat-admin/ws with
admin.post('/ws-ticket', rateLimit('chat-admin-ws', 30, 60 * 1000), h(req => issueWsTicket(req.user!)));
admin.get('/entries', h(req => ChatAdminService.listEntries(req.query as Record<string, unknown>)));
admin.post('/entries/:id/accept', h(req => ChatAdminService.accept(idParam(req), req.user!), 'Entry accepted — slip created'));
admin.post('/entries/:id/reject', h(req => ChatAdminService.reject(idParam(req), req.user!, req.body?.reason), 'Entry rejected'));
admin.get('/users', h(req => ChatAdminService.listUsers(req.query as Record<string, unknown>)));
admin.patch('/users/:id', h(req => ChatAdminService.setChatEnabled(idParam(req), !!req.body?.chatEnabled)));
admin.post('/users/:id/reset-password', h(req => ChatAdminService.resetPassword(idParam(req)), 'Chat password reset'));
admin.post('/users/:id/logout', h(req => ChatAdminService.logoutAll(idParam(req)), 'Logged out'));
admin.get('/users/:id/messages', h(req => ChatAdminService.messages(
  idParam(req), Number(req.query.beforeId) > 0 ? Number(req.query.beforeId) : undefined,
)));
admin.delete('/users/:id/messages', rateLimit('chat-admin-clear', 20, 60 * 1000), h(req => ChatAdminService.clearChat(idParam(req), req.user!), 'Chat deleted'));
admin.post('/users/:id/messages', h(req => ChatAdminService.sendMessage(idParam(req), req.user!, req.body?.body, req.body?.replyToId), 'Message sent'));

// the admin's own message: edit (text, until the user read it) / delete; typing signal for the app
const msgIdParam = (req: Request) => idParam(req, 'messageId');
admin.put('/users/:id/messages/:messageId', rateLimit('chat-admin-edit', 60, 60 * 1000), h(req => ChatAdminService.editMessage(
  idParam(req), msgIdParam(req), req.body?.body,
), 'Message updated'));
admin.delete('/users/:id/messages/:messageId', rateLimit('chat-admin-edit', 60, 60 * 1000), h(req => ChatAdminService.deleteMessage(
  idParam(req), msgIdParam(req),
), 'Message deleted'));
admin.post('/users/:id/typing', rateLimit('chat-admin-typing', 60, 60 * 1000), h(req => ChatAdminService.typing(idParam(req))));

admin.post('/users/:id/messages/voice', h(req => ChatAdminService.sendVoice(
  idParam(req), req.user!, req.body?.audio, req.body?.durationMs, req.body?.replyToId,
), 'Voice message sent'));
admin.post('/users/:id/messages/image', h(req => ChatAdminService.sendImage(
  idParam(req), req.user!, req.body?.image, req.body?.replyToId,
), 'Photo sent'));

export const chatAdminRoutes = admin;

// ---- /chat-media (voice / photo files, opened by a signed link — see chat-media.ts) -----------------
const media = Router();
const mediaLimit = rateLimit('chat-media', 300, 60 * 1000);
media.get('/voice/:id', mediaLimit, (req: Request, res: Response, next: NextFunction) => {
  serveVoice(req, res).catch(next);
});
media.get('/image/:id', mediaLimit, (req: Request, res: Response, next: NextFunction) => {
  serveImage(req, res).catch(next);
});

export const chatMediaRoutes = media;
