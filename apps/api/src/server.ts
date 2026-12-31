import type { Server } from 'http';
import { createApp } from './app.js';
import { env } from './config/env.js';
import { ensureReportIndexes } from './common/report-indexes.js';
import { initDbTimezone } from '@pb/database';
import { startLedgerAutoLock } from './modules/ledgers/ledger-auto-lock.js';
import { attachChatAdminWs } from './modules/chat/chat-admin-ws.js';
import { attachCallsWs } from './modules/calls/calls-ws.js';
import { startWhatsApp, stopWhatsApp } from './modules/whatsapp/whatsapp.client.js';

const app = createApp();

let server: Server | undefined;

// Timestamps are read / written in the database's own TimeZone (see @pb/database client) — known
// before the first request is served
void initDbTimezone().then((dbTimeZone) => {
  console.log(`[DB] TimeZone: ${dbTimeZone}`);
  server = app.listen(env.PORT, () => {
    console.log(`===============================================`);
    console.log(` PB EXCHANGE API SERVER RUNNING ON PORT ${env.PORT} `);
    console.log(` Environment: ${env.NODE_ENV}                  `);
    console.log(` Prefix:      ${env.API_PREFIX}                `);
    console.log(`===============================================`);
    // Report indexes (built once, in the background, without locking the tables)
    void ensureReportIndexes();
    // Daily 5:00 AM party auto lock (14 days without an entry)
    startLedgerAutoLock();
    // WhatsApp group inbox connection (only with WHATSAPP_ENABLED=true)
    void startWhatsApp();
  });
  // Chat Users page live updates (WebSocket on the same port, /api/v1/chat-admin/ws)
  attachChatAdminWs(server);
  // Staff app calls: ringing, answer / end, WebRTC offer / answer (/api/v1/calls/ws)
  attachCallsWs(server);
});

process.on('SIGTERM', () => {
  console.log('SIGTERM signal received: closing HTTP server');
  void stopWhatsApp();
  server?.close(() => {
    console.log('HTTP server closed');
  });
});
