import { Router, Request, Response, NextFunction } from 'express';
import { sendSuccess } from '../../common/response.js';
import { rateLimit } from '../../middleware/rate-limit.middleware.js';
import { authenticate, requireRoles } from '../../middleware/auth.middleware.js';
import { CallsService } from './calls.service.js';

// /calls — Staff app → Chat → Call (user-to-user audio / video calls). Developer, Super Admin and
// Admin, with the CRM's staff token. The calls themselves run over the WebSocket (calls-ws.ts).

type Handler = (req: Request) => Promise<unknown> | unknown;
const h = (fn: Handler, message = 'OK') => async (req: Request, res: Response, next: NextFunction) => {
  try {
    sendSuccess(res, await fn(req), message);
  } catch (err) {
    next(err);
  }
};

const calls = Router();
calls.use(authenticate, requireRoles('DEVELOPER', 'SUPER ADMIN', 'ADMIN'));

calls.post('/ws-ticket', rateLimit('calls-ws-ticket', 30, 60 * 1000), h((req) => CallsService.issueTicket(req.user!)));
calls.get('/users', h((req) => CallsService.users(req.user!)));
calls.get('/history', h((req) => CallsService.history(req.user!, req.query as Record<string, unknown>)));
calls.get('/missed-count', h(async (req) => ({ missedUnseen: await CallsService.missedCount(req.user!.userId) })));
calls.post('/history/seen', h((req) => CallsService.markSeen(req.user!)));
calls.get('/ice', rateLimit('calls-ice', 30, 60 * 1000), h((req) => CallsService.iceServers(req.user!)));

export const callsRoutes = calls;
