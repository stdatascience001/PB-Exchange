import { Router, Request, Response, NextFunction } from 'express';
import { sendSuccess } from '../../common/response.js';
import { rateLimit } from '../../middleware/rate-limit.middleware.js';
import { authenticate, requireRoles } from '../../middleware/auth.middleware.js';
import { AppError } from '../../common/errors.js';
import { WhatsAppService } from './whatsapp.service.js';
import { WhatsAppDuplicates } from './whatsapp.duplicates.js';
import { WhatsAppNewUsers } from './whatsapp.newusers.js';
import { WhatsAppData } from './whatsapp.data.js';

// /whatsapp — Admin Reports → WhatsApp Groups (Super Admin / Developer / Admin, the CRM's staff
// token, like /chat-admin).

type Handler = (req: Request) => Promise<unknown>;
const h = (fn: Handler, message = 'OK') => async (req: Request, res: Response, next: NextFunction) => {
  try {
    sendSuccess(res, await fn(req), message);
  } catch (err) {
    next(err);
  }
};
const jidParam = (req: Request) => String(req.params.jid || '');
const idOf = (req: Request) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) throw new AppError('Invalid id', 400);
  return id;
};

const wa = Router();
const ADMIN_ROLES = ['DEVELOPER', 'SUPER ADMIN', 'ADMIN'] as const;
wa.use(authenticate, requireRoles(...ADMIN_ROLES));

wa.get('/status', h(() => WhatsAppService.status()));

// WhatsApp → New Users (numbers that are no party's mobile)
wa.get('/new-users', h(req => WhatsAppNewUsers.list(req.query as Record<string, unknown>)));
wa.get('/new-users/parties', h(req => WhatsAppNewUsers.parties(req.query as Record<string, unknown>)));
wa.post('/new-users/:id/link', h(req => WhatsAppNewUsers.link(idOf(req), req.user!, req.body || {}), 'Linked to the party'));
wa.post('/new-users/:id/recheck', h(req => WhatsAppNewUsers.recheck(idOf(req), req.user!), 'Linked to the party'));
wa.post('/new-users/:id/ignore', h(req => WhatsAppNewUsers.ignore(idOf(req), req.user!, req.body || {}), 'Ignored'));
wa.post('/new-users/:id/restore', h(req => WhatsAppNewUsers.restore(idOf(req)), 'Restored'));

// WhatsApp → Duplicate Entries
wa.get('/duplicates', h(req => WhatsAppDuplicates.list(req.query as Record<string, unknown>)));
wa.post('/duplicates/:id/confirm', h(req => WhatsAppDuplicates.confirm(idOf(req), req.user!, req.body?.note), 'Marked as duplicate'));
wa.post('/duplicates/:id/convert', h(req => WhatsAppDuplicates.convert(idOf(req), req.user!, req.body?.note), 'Sent for approval as a new entry'));
wa.post('/connect', rateLimit('wa-connect', 10, 60 * 1000), h(() => WhatsAppService.connect(), 'Connecting'));
wa.post('/logout', rateLimit('wa-connect', 10, 60 * 1000), h(() => WhatsAppService.logout(), 'Logging out'));
wa.put('/settings', h(req => WhatsAppService.saveSettings(req.body), 'Settings saved'));

// Settings → Delete Data: the CRM's saved chats (all / a month / a day); entry records are kept
wa.get('/data/preview', h(req => WhatsAppData.preview(req.query)));
wa.post('/data/delete', rateLimit('wa-data-delete', 10, 60 * 1000), h(req => WhatsAppData.remove(req.body, req.user!), 'WhatsApp data deleted'));

wa.get('/groups', h(req => WhatsAppService.groups(req.query.all === 'true')));
wa.patch('/groups/:jid', h(req => WhatsAppService.setGroupEnabled(jidParam(req), !!req.body?.enabled)));
wa.get('/groups/:jid/messages', h(req => WhatsAppService.messages(
  jidParam(req), Number(req.query.beforeId) > 0 ? Number(req.query.beforeId) : undefined,
)));
wa.post('/groups/:jid/read', h(req => WhatsAppService.markRead(jidParam(req))));
wa.post('/groups/:jid/messages', rateLimit('wa-send', 30, 60 * 1000), h(req => WhatsAppService.send(
  jidParam(req), req.user!, req.body,
), 'Message queued'));
wa.post('/messages/:id/retry', rateLimit('wa-send', 30, 60 * 1000), h(req => WhatsAppService.retry(
  Number(req.params.id) > 0 ? Number(req.params.id) : 0,
), 'Sending again'));

export const whatsappRoutes = wa;
