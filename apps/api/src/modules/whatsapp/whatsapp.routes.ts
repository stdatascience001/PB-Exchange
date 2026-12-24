import { Router, Request, Response, NextFunction } from 'express';
import { sendSuccess } from '../../common/response.js';
import { rateLimit } from '../../middleware/rate-limit.middleware.js';
import { authenticate, requireRoles } from '../../middleware/auth.middleware.js';
import { WhatsAppService } from './whatsapp.service.js';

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

const wa = Router();
const ADMIN_ROLES = ['DEVELOPER', 'SUPER ADMIN', 'ADMIN'] as const;
wa.use(authenticate, requireRoles(...ADMIN_ROLES));

wa.get('/status', h(() => WhatsAppService.status()));
wa.post('/connect', rateLimit('wa-connect', 10, 60 * 1000), h(() => WhatsAppService.connect(), 'Connecting'));
wa.post('/logout', rateLimit('wa-connect', 10, 60 * 1000), h(() => WhatsAppService.logout(), 'Logging out'));
wa.put('/settings', h(req => WhatsAppService.saveSettings(req.body), 'Settings saved'));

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
