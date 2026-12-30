import os from 'os';
import crypto from 'crypto';
import pino from 'pino';
import QRCode from 'qrcode';
import { sql as pgSql } from '@pb/database';
import { env } from '../../config/env.js';
import { ensureWhatsAppTables } from './whatsapp.db.js';
import { handleEntryMessage } from './whatsapp.entries.js';

// The WhatsApp connection behind Transactions → WhatsApp Groups.
//
// A WhatsApp number is linked to the CRM like WhatsApp Web: the page shows a QR code, the phone
// scans it (WhatsApp → Linked devices → Link a device), and from then on this process receives the
// number's group messages (and its 1-on-1 chats, when that setting is on) and sends the replies
// written in the CRM. It uses Baileys, an
// unofficial WhatsApp Web library: WhatsApp does not allow it, and it can ban the number. Use a
// separate number, not the business owner's own.
//
// - The login keys are kept in PostgreSQL (wa_auth), so a restart / redeploy needs no new scan.
// - Only one API process may hold the connection (two at once make WhatsApp drop both). The
//   processes share a lease in wa_state: the holder renews it every 10 s; if it stops, another
//   takes over after 30 s.
// - The web page never talks to this process directly: it reads wa_state / wa_groups /
//   wa_messages, and asks for things (connect, logout, a reply) by writing rows that the holder
//   picks up every second. So it works the same with one API process or several.
// - Off unless WHATSAPP_ENABLED=true.

type Baileys = typeof import('@whiskeysockets/baileys');
let baileysPromise: Promise<Baileys> | null = null;
// Baileys is an ES module and this API is built as CommonJS: loaded with import() on first use
// A failed load is not kept: the next try loads it again (e.g. after npm install on the server)
const loadBaileys = () => (baileysPromise ??= import('@whiskeysockets/baileys').catch((err) => {
  baileysPromise = null;
  throw err;
}));

const OWNER = `${os.hostname()}:${process.pid}:${crypto.randomBytes(4).toString('hex')}`;
const LEASE_TICK_MS = 10_000;
const WORK_TICK_MS = 1_000;
// Replies go out one at a time, 1.5–2.5 s apart: a burst of messages is what gets numbers banned
const SEND_GAP_MS = 1_500;
const SEND_JITTER_MS = 1_000;
// Profile photos are asked for one chat at a time, 3 s apart (asking for all at once looks like a
// bot to WhatsApp), and asked again after a day (WhatsApp's photo links stop working after a while)
const AVATAR_GAP_MS = 3_000;
// How often the 1-on-1 chats kept under a privacy id are merged into the person's number chat
const MERGE_EVERY_MS = 60_000;
// Asking GitHub for WhatsApp Web's current version: given up after this (Baileys' own version is used)
const VERSION_FETCH_MS = 8_000;
// After Connect, WhatsApp must answer (a QR code, the linked number connected, or a refusal) in this
// time; if not, the attempt is stopped and the page goes back to Connect with a message
const FIRST_ANSWER_MS = 60_000;

const logger = pino({ level: process.env.WHATSAPP_LOG_LEVEL || 'silent' });

let isOwner = false;
let sock: any = null;
let starting = false;
let connected = false;
let retries = 0;
let reconnectAt = 0;
let nextSendAt = 0;
let nextAvatarAt = 0;
let nextMergeAt = 0;
let working = false;
// A logout bumps this: a connection still being set up when it happened is dropped
let startGen = 0;
// When the socket was made and WhatsApp has not answered yet (0: not waiting)
let awaitingSince = 0;
// The last work-loop error written to wa_state.last_error (not written again every second)
let lastLoopError = '';
let leaseTimer: NodeJS.Timeout | null = null;
let workTimer: NodeJS.Timeout | null = null;

const warn = (msg: string, err?: unknown) =>
  console.warn(`[WhatsApp] ${msg}${err ? `: ${(err as Error)?.message || err}` : ''}`);

async function setState(fields: Record<string, unknown>) {
  await pgSql`UPDATE wa_state SET ${pgSql(fields as Record<string, any>)}, updated_at = NOW() WHERE id = 1`;
}

// ---- Login keys in PostgreSQL ------------------------------------------------------------------
async function dbAuthState(B: Baileys) {
  const { BufferJSON, initAuthCreds, proto } = B;
  const decode = (value: string) => JSON.parse(value, BufferJSON.reviver);
  const encode = (data: unknown) => JSON.stringify(data, BufferJSON.replacer);

  const [row] = await pgSql<Array<{ value: string }>>`SELECT value FROM wa_auth WHERE id = 'creds'`;
  const creds = row ? decode(row.value) : initAuthCreds();

  const keys = {
    get: async (type: string, ids: string[]) => {
      const out: Record<string, any> = {};
      if (!ids.length) return out;
      const rows = await pgSql<Array<{ id: string; value: string }>>`
        SELECT id, value FROM wa_auth WHERE id IN ${pgSql(ids.map((id) => `${type}-${id}`))}`;
      const prefix = `${type}-`.length;
      for (const r of rows) {
        let value = decode(r.value);
        if (type === 'app-state-sync-key' && value) value = proto.Message.AppStateSyncKeyData.fromObject(value);
        if (value !== null && value !== undefined) out[r.id.slice(prefix)] = value;
      }
      return out;
    },
    set: async (data: Record<string, Record<string, unknown>>) => {
      await pgSql.begin(async (tx: any) => {
        for (const type of Object.keys(data)) {
          for (const id of Object.keys(data[type] || {})) {
            const key = `${type}-${id}`;
            const value = data[type][id];
            if (value) {
              await tx`INSERT INTO wa_auth (id, value) VALUES (${key}, ${encode(value)})
                       ON CONFLICT (id) DO UPDATE SET value = EXCLUDED.value`;
            } else {
              await tx`DELETE FROM wa_auth WHERE id = ${key}`;
            }
          }
        }
      });
    },
  };

  const saveCreds = async () => {
    await pgSql`INSERT INTO wa_auth (id, value) VALUES ('creds', ${encode(creds)})
                ON CONFLICT (id) DO UPDATE SET value = EXCLUDED.value`;
  };
  return { state: { creds, keys }, saveCreds };
}

// A number has been linked (the saved login has the account in it)
async function hasLinkedSession(): Promise<boolean> {
  const [r] = await pgSql<Array<{ me: string | null }>>`
    SELECT (value::json -> 'me' ->> 'id') AS me FROM wa_auth WHERE id = 'creds'`;
  return !!r?.me;
}

async function clearSession() {
  await pgSql`DELETE FROM wa_auth`;
}

// ---- Connection -------------------------------------------------------------------------------
const phoneOf = (jid?: string | null) => (jid ? jid.split('@')[0].split(':')[0] : '');

async function startSocket() {
  if (sock || starting) return;
  starting = true;
  const gen = startGen;
  try {
    const B = await loadBaileys();
    const { state, saveCreds } = await dbAuthState(B);
    let version: [number, number, number] | undefined;
    try {
      // No time limit of its own: a server that cannot reach GitHub would wait for minutes
      const latest = await Promise.race([
        B.fetchLatestBaileysVersion(),
        new Promise<never>((_, reject) => setTimeout(() => reject(new Error('timed out')), VERSION_FETCH_MS).unref()),
      ]);
      version = latest.version as [number, number, number];
    } catch (err) {
      warn('could not get the latest WhatsApp Web version, using the built-in one', err);
    }
    // Logged out (or the lease lost) while this was being set up: do not connect
    if (gen !== startGen || !isOwner) return;

    // Not over IDLE: a logout that lands while this runs keeps the page on Connect (Connect itself
    // already set CONNECTING)
    await pgSql`UPDATE wa_state SET status = 'CONNECTING', qr = NULL, updated_at = NOW() WHERE id = 1 AND status <> 'IDLE'`;
    if (gen !== startGen || !isOwner) return;
    const s = B.makeWASocket({
      auth: { creds: state.creds, keys: B.makeCacheableSignalKeyStore(state.keys as any, logger as any) },
      logger: logger as any,
      browser: B.Browsers.ubuntu('PB CRM'),
      ...(version ? { version } : {}),
      markOnlineOnConnect: false,
      // On linking, WhatsApp sends the recent chats (not the full history): they fill the inbox
      syncFullHistory: false,
      shouldSyncHistoryMessage: () => true,
      generateHighQualityLinkPreview: false,
      getMessage: async () => undefined,
    });
    sock = s;
    awaitingSince = Date.now();

    s.ev.on('creds.update', () => { saveCreds().catch((err) => warn('saving login failed', err)); });
    s.ev.on('connection.update', (u: any) => { onConnectionUpdate(B, s, state.creds, u).catch((err) => warn('connection update failed', err)); });
    s.ev.on('messages.upsert', (ev: any) => { onMessages(B, s, ev).catch((err) => warn('saving messages failed', err)); });
    s.ev.on('groups.upsert', (groups: any[]) => { saveGroups(groups).catch((err) => warn('saving groups failed', err)); });
    s.ev.on('groups.update', (updates: any[]) => { updateGroups(updates).catch((err) => warn('updating groups failed', err)); });
    s.ev.on('messaging-history.set', (ev: any) => { onHistory(B, s, ev).catch((err) => warn('saving chat history failed', err)); });
    s.ev.on('contacts.upsert', (contacts: any[]) => { saveContactNames(contacts).catch(() => undefined); });
    s.ev.on('contacts.update', (contacts: any[]) => { saveContactNames(contacts).catch(() => undefined); });
    // WhatsApp told us a privacy id's phone number: merge its chat on the next work tick
    s.ev.on('lid-mapping.update', () => { nextMergeAt = 0; });
  } catch (err) {
    warn('could not start', err);
    sock = null;
    awaitingSince = 0;
    const msg = String((err as Error)?.message || err);
    const linked = await hasLinkedSession().catch(() => false);
    if (!linked) {
      // Not linked yet (a Connect click): back to Connect with the reason, no endless retrying
      const missing = /cannot find (package|module)/i.test(msg) && msg.includes('baileys');
      await setState({
        status: 'IDLE', qr: null, connect_requested: false,
        last_error: (missing
          ? 'The WhatsApp package is not installed on the server: run npm install there, then restart the API.'
          : `Could not start WhatsApp: ${msg}`).slice(0, 500),
      }).catch(() => undefined);
    } else {
      scheduleReconnect();
      await setState({ status: 'RECONNECTING', last_error: msg.slice(0, 500) }).catch(() => undefined);
    }
  } finally {
    starting = false;
  }
}

function scheduleReconnect(immediate = false) {
  retries += 1;
  const delay = immediate ? 1_000 : Math.min(60_000, 2_000 * 2 ** Math.min(retries - 1, 5));
  reconnectAt = Date.now() + delay;
}

async function onConnectionUpdate(B: Baileys, s: any, creds: any, u: any) {
  if (sock !== s) return;
  const { connection, lastDisconnect, qr } = u;
  if (qr || connection === 'open' || connection === 'close') awaitingSince = 0;

  if (qr) {
    const dataUrl = await QRCode.toDataURL(qr, { margin: 1, width: 320 });
    await setState({ status: 'QR', qr: dataUrl, last_error: null });
  }

  if (connection === 'open') {
    connected = true;
    retries = 0;
    reconnectAt = 0;
    const me = s.user || {};
    await setState({
      status: 'CONNECTED', qr: null, last_error: null, connect_requested: false,
      phone: phoneOf(me.id) || null, display_name: (me.name || me.verifiedName || me.notify || null),
    });
    syncGroups(s).catch((err) => warn('loading groups failed', err));
    nextMergeAt = 0;
    return;
  }

  if (connection === 'close') {
    connected = false;
    sock = null;
    const code = (lastDisconnect?.error as any)?.output?.statusCode as number | undefined;
    const reason = String(lastDisconnect?.error?.message || 'Connection closed').slice(0, 500);
    const DR = B.DisconnectReason;

    if (code === DR.loggedOut) {
      // the CRM was removed from the phone's Linked devices (or the number was logged out)
      await clearSession();
      await setState({ status: 'IDLE', qr: null, phone: null, display_name: null, connect_requested: false, last_error: 'Logged out from the phone. Connect again to show a new QR code.' });
      return;
    }
    if (!creds?.me?.id && code !== DR.restartRequired) {
      // not linked yet, and the QR codes ran out without a scan: wait for the next Connect click
      await clearSession();
      await setState({ status: 'IDLE', qr: null, connect_requested: false, last_error: 'The QR code was not scanned in time. Click Connect to show a new one.' });
      return;
    }
    // 515 right after a scan is normal (WhatsApp asks for a fresh connection)
    scheduleReconnect(code === DR.restartRequired);
    await setState({ status: 'RECONNECTING', qr: null, last_error: code === DR.restartRequired ? null : `${reason}${code ? ` (${code})` : ''}` });
  }
}

async function stopSocket() {
  const s = sock;
  sock = null;
  connected = false;
  awaitingSince = 0;
  if (!s) return;
  try { await s.end(undefined); } catch { /* already closed */ }
}

// Needs no Baileys import of its own (works even when the package cannot be loaded), and drops a
// connection that is still being set up
async function doLogout() {
  startGen += 1;
  const s = sock;
  sock = null;
  connected = false;
  awaitingSince = 0;
  if (s) {
    try { await s.logout(); } catch { /* the phone may already have removed it */ }
    try { await s.end(undefined); } catch { /* already closed */ }
  }
  await clearSession();
  await setState({ status: 'IDLE', qr: null, phone: null, display_name: null, connect_requested: false, logout_requested: false, last_error: null });
}

// ---- Groups -----------------------------------------------------------------------------------
async function upsertGroup(g: any) {
  if (!g?.id || !String(g.id).endsWith('@g.us')) return;
  const subject = String(g.subject || '').slice(0, 255);
  const participants = Array.isArray(g.participants) ? g.participants.length : 0;
  await pgSql`
    INSERT INTO wa_groups (jid, subject, participants, left_group, updated_at)
    VALUES (${g.id}, ${subject}, ${participants}, FALSE, NOW())
    ON CONFLICT (jid) DO UPDATE SET subject = EXCLUDED.subject, participants = EXCLUDED.participants,
      left_group = FALSE, updated_at = NOW()`;
}

async function syncGroups(s: any) {
  const all = (await s.groupFetchAllParticipating()) as Record<string, any>;
  const groups = Object.values(all || {});
  for (const g of groups) await upsertGroup(g);
  const jids = groups.map((g) => g.id);
  if (jids.length) await pgSql`UPDATE wa_groups SET left_group = TRUE WHERE is_group AND jid NOT IN ${pgSql(jids)}`;
  else await pgSql`UPDATE wa_groups SET left_group = TRUE WHERE is_group`;
}

async function saveGroups(groups: any[]) {
  for (const g of groups || []) await upsertGroup(g);
}

async function updateGroups(updates: any[]) {
  for (const u of updates || []) {
    if (!u?.id) continue;
    if (typeof u.subject === 'string') {
      await pgSql`UPDATE wa_groups SET subject = ${u.subject.slice(0, 255)}, updated_at = NOW() WHERE jid = ${u.id}`;
    }
  }
}

// A chat this process has not seen yet: add it (a group's name is fetched; a 1-on-1 chat is named
// after the person: their WhatsApp name, else the number)
async function ensureChat(s: any, jid: string, isGroup: boolean, name: string | null) {
  const inserted = await pgSql`
    INSERT INTO wa_groups (jid, subject, is_group, participants)
    VALUES (${jid}, ${isGroup ? '' : (name || phoneOf(jid)).slice(0, 255)}, ${isGroup}, ${isGroup ? 0 : 2})
    ON CONFLICT (jid) DO NOTHING RETURNING jid`;
  if (inserted.length && isGroup) {
    try { await upsertGroup(await s.groupMetadata(jid)); } catch { /* the name stays empty until the next sync */ }
  } else if (!inserted.length && !isGroup && name) {
    // the number was the only name known so far
    await pgSql`UPDATE wa_groups SET subject = ${name.slice(0, 255)} WHERE jid = ${jid} AND NOT is_group AND subject = ${phoneOf(jid)}`;
  }
}

// Names from the phone's contacts (the name saved on the phone first, else their own WhatsApp name)
async function saveContactNames(contacts: any[]) {
  for (const c of contacts || []) {
    const name = String(c?.name || c?.notify || '').trim().slice(0, 255);
    if (!name) continue;
    const jids = [c.phoneNumber, c.id, c.lid].filter((j: unknown): j is string => typeof j === 'string' && !j.endsWith('@g.us'));
    if (!jids.length) continue;
    await pgSql`UPDATE wa_groups SET subject = ${name} WHERE NOT is_group AND jid IN ${pgSql(jids)} AND subject <> ${name}`;
  }
}

// 1-on-1 chats are kept only when WhatsApp Groups → "Show 1-on-1 chats" is on
async function personalEnabled(): Promise<boolean> {
  const [r] = await pgSql<Array<{ on: boolean }>>`SELECT personal_enabled AS on FROM wa_state WHERE id = 1`;
  return !!r?.on;
}

// The recent chats WhatsApp sends right after linking
async function onHistory(B: Baileys, s: any, ev: { messages?: any[]; contacts?: any[] }) {
  await onMessages(B, s, { messages: ev.messages || [], type: 'append' });
  await saveContactNames(ev.contacts || []);
}

// ---- Messages ---------------------------------------------------------------------------------
type Extracted = { kind: string; body: string; ctx?: any };

function extract(B: Baileys, message: any): Extracted | null {
  const content = B.normalizeMessageContent(message);
  if (!content) return null;
  const type = B.getContentType(content);
  const m: any = type ? (content as any)[type] : null;
  switch (type) {
    case 'conversation': return { kind: 'text', body: String(content.conversation || '') };
    case 'extendedTextMessage': return { kind: 'text', body: String(m?.text || ''), ctx: m?.contextInfo };
    case 'imageMessage': return { kind: 'image', body: String(m?.caption || ''), ctx: m?.contextInfo };
    case 'videoMessage': return { kind: 'video', body: String(m?.caption || ''), ctx: m?.contextInfo };
    case 'audioMessage': return { kind: m?.ptt ? 'voice' : 'audio', body: '', ctx: m?.contextInfo };
    case 'documentMessage': return { kind: 'document', body: String(m?.caption || m?.fileName || ''), ctx: m?.contextInfo };
    case 'stickerMessage': return { kind: 'sticker', body: '', ctx: m?.contextInfo };
    case 'locationMessage': return { kind: 'location', body: String(m?.name || m?.address || ''), ctx: m?.contextInfo };
    case 'contactMessage': return { kind: 'contact', body: String(m?.displayName || ''), ctx: m?.contextInfo };
    case 'pollCreationMessage':
    case 'pollCreationMessageV2':
    case 'pollCreationMessageV3': return { kind: 'poll', body: String(m?.name || ''), ctx: m?.contextInfo };
    // reactions, deletes, edits, key exchanges and the like are not shown
    default: return null;
  }
}

const KIND_LABEL: Record<string, string> = {
  image: '📷 Photo', video: '🎥 Video', voice: '🎤 Voice message', audio: '🎵 Audio', document: '📄 Document',
  sticker: 'Sticker', location: '📍 Location', contact: '👤 Contact', poll: '📊 Poll',
};
export const previewOf = (kind: string, body: string) =>
  (body ? (kind === 'text' ? body : `${KIND_LABEL[kind] || kind}: ${body}`) : (KIND_LABEL[kind] || '')).slice(0, 200);

// The message's time as ISO text (this project's postgres client does not take Date parameters)
const tsOf = (t: any): string => {
  const n = typeof t === 'number' ? t : typeof t?.toNumber === 'function' ? t.toNumber() : Number(t);
  return (Number.isFinite(n) && n > 0 ? new Date(n * 1000) : new Date()).toISOString();
};

// A privacy id (…@lid) as the person's phone-number address, when this number knows it (WhatsApp
// sends the pairs; Baileys keeps them with the login keys)
async function pnOf(B: Baileys, s: any, lid: string): Promise<string | null> {
  try {
    const pn = await s?.signalRepository?.lidMapping?.getPNForLID(lid);
    return pn ? B.jidNormalizedUser(pn) : null;
  } catch {
    return null;
  }
}

// The sender's phone-number address when it is known (in some groups the main address is a
// privacy id ending in @lid; the phone number comes as the "alt" address, or from the saved pairs)
async function senderOf(B: Baileys, s: any, key: any): Promise<string | null> {
  const a = key?.participant as string | undefined;
  const b = key?.participantAlt as string | undefined;
  if (a?.endsWith('@s.whatsapp.net')) return a;
  if (b?.endsWith('@s.whatsapp.net')) return b;
  const lid = a || b || null;
  if (lid && B.isLidUser(lid)) return (await pnOf(B, s, lid)) || lid;
  return lid;
}

// The chat a message belongs to: a group, or a person by phone number when it is known, so the
// same person stays one chat (WhatsApp sends some of a person's messages under a privacy id
// instead of the number). Status updates, channels and broadcast lists are left out.
async function chatOf(B: Baileys, s: any, key: any): Promise<{ jid: string; isGroup: boolean } | null> {
  const jid = key?.remoteJid as string | undefined;
  if (!jid) return null;
  if (B.isJidGroup(jid)) return { jid, isGroup: true };
  if (B.isJidBroadcast(jid) || B.isJidNewsletter(jid) || jid === 'status@broadcast') return null;
  const alt = key?.remoteJidAlt as string | undefined;
  if (B.isPnUser(jid)) return { jid, isGroup: false };
  if (alt && B.isPnUser(alt)) return { jid: alt, isGroup: false };
  if (B.isLidUser(jid)) return { jid: (await pnOf(B, s, jid)) || jid, isGroup: false };
  return null;
}

// ---- One chat per person ------------------------------------------------------------------------
// A 1-on-1 chat saved under a privacy id (from before its phone number was known) is merged into
// the person's number chat: its messages move over (a message both have is kept once), the
// unread counts add up, the newest message stays the preview, and the privacy-id chat is removed.
// Group messages whose sender was a privacy id get the number too. Uses the id ↔ number pairs
// Baileys saved in wa_auth ('lid-mapping-<id>_reverse' → the number).
const LID_PN = (col: string) => pgSql.unsafe(`(
  SELECT a.value::json #>> '{}' FROM wa_auth a
  WHERE a.id = 'lid-mapping-' || split_part(split_part(${col}, '@', 1), ':', 1) || '_reverse'
    AND json_typeof(a.value::json) = 'string' AND (a.value::json #>> '{}') ~ '^[0-9]+$')`);

async function mergeLidChats() {
  const pairs = await pgSql<Array<{ lid: string; pn: string }>>`
    SELECT jid AS lid, ${LID_PN('jid')} || '@s.whatsapp.net' AS pn
    FROM wa_groups WHERE NOT is_group AND jid LIKE '%@lid' AND ${LID_PN('jid')} IS NOT NULL`;
  for (const { lid, pn } of pairs) {
    await pgSql.begin(async (tx: any) => {
      await tx`DELETE FROM wa_messages l WHERE l.group_jid = ${lid} AND l.wa_message_id IS NOT NULL
               AND EXISTS (SELECT 1 FROM wa_messages p WHERE p.group_jid = ${pn} AND p.wa_message_id = l.wa_message_id)`;
      await tx`UPDATE wa_messages SET group_jid = ${pn} WHERE group_jid = ${lid}`;
      await tx`
        INSERT INTO wa_groups (jid, subject, is_group, participants, enabled, left_group, last_message_at,
                               last_message_preview, unread_count, avatar_url, avatar_checked_at, updated_at)
        SELECT ${pn}, CASE WHEN subject = '' OR subject = split_part(${lid}, '@', 1) THEN split_part(${pn}, '@', 1) ELSE subject END,
               FALSE, participants, enabled, left_group, last_message_at, last_message_preview, unread_count,
               avatar_url, avatar_checked_at, NOW()
        FROM wa_groups WHERE jid = ${lid}
        ON CONFLICT (jid) DO UPDATE SET
          subject = CASE WHEN wa_groups.subject = '' OR wa_groups.subject = split_part(wa_groups.jid, '@', 1)
                         THEN EXCLUDED.subject ELSE wa_groups.subject END,
          enabled = wa_groups.enabled AND EXCLUDED.enabled,
          last_message_preview = CASE WHEN wa_groups.last_message_at IS NULL
                                        OR EXCLUDED.last_message_at > wa_groups.last_message_at
                                      THEN EXCLUDED.last_message_preview ELSE wa_groups.last_message_preview END,
          last_message_at = GREATEST(wa_groups.last_message_at, EXCLUDED.last_message_at),
          unread_count = wa_groups.unread_count + EXCLUDED.unread_count,
          avatar_url = COALESCE(wa_groups.avatar_url, EXCLUDED.avatar_url),
          updated_at = NOW()`;
      await tx`DELETE FROM wa_groups WHERE jid = ${lid}`;
    });
  }
  if (pairs.length) console.log(`[WhatsApp] merged ${pairs.length} chat(s) kept under a privacy id into the number's chat`);

  // group messages: the sender's number instead of the privacy id (and as the name when the
  // privacy id was the only name known)
  await pgSql`
    UPDATE wa_messages SET
      sender_name = CASE WHEN sender_name = split_part(sender_jid, '@', 1) THEN ${LID_PN('sender_jid')} ELSE sender_name END,
      sender_jid = ${LID_PN('sender_jid')} || '@s.whatsapp.net'
    WHERE sender_jid LIKE '%@lid' AND ${LID_PN('sender_jid')} IS NOT NULL`;
}

async function onMessages(B: Baileys, s: any, ev: { messages: any[]; type: string }) {
  let personal: boolean | null = null;
  const live = ev.type === 'notify';
  for (const msg of ev.messages || []) {
    if (!msg?.message) continue;
    const chat = await chatOf(B, s, msg.key);
    if (!chat) continue;
    if (!chat.isGroup) {
      if (personal === null) personal = await personalEnabled();
      if (!personal) continue;
    }
    const ex = extract(B, msg.message);
    if (!ex) continue;

    const { jid, isGroup } = chat;
    const fromMe = !!msg.key.fromMe;
    const senderJid = fromMe ? null : (isGroup ? await senderOf(B, s, msg.key) : jid);
    const pushName = msg.pushName ? String(msg.pushName).slice(0, 150) : null;
    const senderName = fromMe ? 'Phone' : String(pushName || phoneOf(senderJid) || 'Unknown').slice(0, 150);
    const quotedId = ex.ctx?.stanzaId ? String(ex.ctx.stanzaId) : null;
    const quotedEx = ex.ctx?.quotedMessage ? extract(B, ex.ctx.quotedMessage) : null;
    const quotedBody = quotedEx ? previewOf(quotedEx.kind, quotedEx.body) : null;
    const at = tsOf(msg.messageTimestamp);
    const preview = previewOf(ex.kind, ex.body);

    await ensureChat(s, jid, isGroup, fromMe ? null : pushName);
    // A reply sent from the CRM comes back here too: its id is already saved, so it is skipped
    const rows = await pgSql<Array<{ id: number }>>`
      INSERT INTO wa_messages (wa_message_id, group_jid, sender_jid, sender_name, from_me, kind, body,
                               quoted_wa_id, quoted_body, status, sent_by_name, created_at)
      VALUES (${msg.key.id || null}, ${jid}, ${senderJid}, ${senderName}, ${fromMe}, ${ex.kind}, ${ex.body},
              ${quotedId}, ${quotedBody}, ${fromMe ? 'SENT' : 'RECEIVED'}, ${fromMe ? 'Phone' : null}, ${at}::timestamptz)
      ON CONFLICT (group_jid, wa_message_id) WHERE wa_message_id IS NOT NULL DO NOTHING
      RETURNING id`;
    if (!rows.length) continue;

    // older messages (history) don't replace the newest preview, and only new ones count as unread
    await pgSql`
      UPDATE wa_groups SET
        last_message_preview = CASE WHEN last_message_at IS NULL OR ${at}::timestamptz >= last_message_at
                                    THEN ${preview} ELSE last_message_preview END,
        last_message_at = GREATEST(COALESCE(last_message_at, ${at}::timestamptz), ${at}::timestamptz),
        unread_count = unread_count + ${live && !fromMe ? 1 : 0}, updated_at = NOW()
      WHERE jid = ${jid}`;

    // A new group message from someone else: a shift entry ("DELHI BAZAAR / 2=10") becomes a
    // PENDING entry for Admin approval, with its own reply (whatsapp.entries.ts)
    let entryHandled = false;
    if (live && !fromMe && isGroup && ex.kind === 'text') {
      try {
        entryHandled = await handleEntryMessage({
          messageRowId: rows[0].id, chatJid: jid, waMessageId: msg.key.id || null, body: ex.body, preview,
          senderJid, senderName: pushName, at,
        });
      } catch (err) {
        warn('shift entry', err);
      }
    }

    // Automatic reply (WhatsApp Groups → Auto reply): only for a new group message from someone else
    // (not for a shift entry: that one got its own reply)
    if (live && !fromMe && isGroup && !entryHandled) {
      const [cfg] = await pgSql<Array<{ on: boolean; text: string; enabled: boolean }>>`
        SELECT s.auto_reply_enabled AS on, s.auto_reply_text AS text, COALESCE(g.enabled, TRUE) AS enabled
        FROM wa_state s LEFT JOIN wa_groups g ON g.jid = ${jid} WHERE s.id = 1`;
      if (cfg?.on && cfg.enabled && cfg.text.trim()) {
        await pgSql`
          INSERT INTO wa_messages (group_jid, from_me, kind, body, quoted_wa_id, quoted_body, status, auto_reply, sent_by_name)
          VALUES (${jid}, TRUE, 'text', ${cfg.text.trim()}, ${msg.key.id || null}, ${preview}, 'QUEUED', TRUE, 'Auto reply')`;
      }
    }
  }
}

// ---- Sending (the CRM's replies, one at a time) -----------------------------------------------
async function sendNext(B: Baileys) {
  if (!sock || !connected || Date.now() < nextSendAt) return;
  const [m] = await pgSql<Array<{ id: number; group_jid: string; body: string; quoted_wa_id: string | null }>>`
    SELECT id, group_jid, body, quoted_wa_id FROM wa_messages WHERE status = 'QUEUED' ORDER BY id LIMIT 1`;
  if (!m) return;
  nextSendAt = Date.now() + SEND_GAP_MS + Math.floor(Math.random() * SEND_JITTER_MS);

  const s = sock;
  const waId = B.generateMessageIDV2(s.user?.id);
  // the id is saved first, so the copy WhatsApp hands back (messages.upsert) is not saved twice
  await pgSql`UPDATE wa_messages SET status = 'SENDING', wa_message_id = ${waId}, error = NULL WHERE id = ${m.id}`;

  let quoted: any;
  if (m.quoted_wa_id) {
    const [q] = await pgSql<Array<{ wa_message_id: string; sender_jid: string | null; from_me: boolean; body: string }>>`
      SELECT wa_message_id, sender_jid, from_me, body FROM wa_messages
      WHERE group_jid = ${m.group_jid} AND wa_message_id = ${m.quoted_wa_id} LIMIT 1`;
    if (q) {
      quoted = {
        // participant only in a group (in a 1-on-1 chat the chat itself says who wrote it)
        key: {
          remoteJid: m.group_jid, id: q.wa_message_id, fromMe: q.from_me,
          ...(q.from_me || !q.sender_jid || !m.group_jid.endsWith('@g.us') ? {} : { participant: q.sender_jid }),
        },
        message: { conversation: q.body || '' },
      };
    }
  }

  try {
    await s.sendMessage(m.group_jid, { text: m.body }, { messageId: waId, ...(quoted ? { quoted } : {}) });
    await pgSql`UPDATE wa_messages SET status = 'SENT', created_at = NOW() WHERE id = ${m.id}`;
    await pgSql`UPDATE wa_groups SET last_message_at = NOW(), last_message_preview = ${previewOf('text', m.body)}, updated_at = NOW()
                WHERE jid = ${m.group_jid}`;
  } catch (err) {
    await pgSql`UPDATE wa_messages SET status = 'FAILED', error = ${String((err as Error)?.message || err).slice(0, 500)} WHERE id = ${m.id}`;
  }
}

// ---- Profile photos -----------------------------------------------------------------------------
// One chat per turn: never asked first, then the oldest asked more than a day ago; recent chats
// first. No photo (the person's privacy setting, or none set) is saved as NULL: the page then
// shows the name's first letter.
async function fetchNextAvatar() {
  if (!sock || !connected || Date.now() < nextAvatarAt) return;
  nextAvatarAt = Date.now() + AVATAR_GAP_MS;
  const [c] = await pgSql<Array<{ jid: string }>>`
    SELECT jid FROM wa_groups
    WHERE NOT left_group AND (avatar_checked_at IS NULL OR avatar_checked_at < NOW() - INTERVAL '1 day')
    ORDER BY (avatar_checked_at IS NULL) DESC, last_message_at DESC NULLS LAST
    LIMIT 1`;
  if (!c) return;
  let url: string | null = null;
  try {
    url = (await sock.profilePictureUrl(c.jid, 'preview')) || null;
  } catch { /* no photo, or hidden by the person's privacy setting */ }
  await pgSql`UPDATE wa_groups SET avatar_url = ${url}, avatar_checked_at = NOW() WHERE jid = ${c.jid}`;
}

// Every second, on the lease holder: logout / connect requests from the page, then one reply
// and one profile photo
async function work() {
  if (!isOwner || working) return;
  working = true;
  try {
    const [st] = await pgSql<Array<{ connect_requested: boolean; logout_requested: boolean }>>`
      SELECT connect_requested, logout_requested FROM wa_state WHERE id = 1`;
    if (!st) return;
    // First, before anything that needs the Baileys package or the network: a logout always goes
    // through, even while a connection is still being set up
    if (st.logout_requested) {
      await doLogout();
      return;
    }
    // Connected socket made, but WhatsApp never answered (no QR, no open, no close): stop waiting
    if (sock && awaitingSince && Date.now() - awaitingSince > FIRST_ANSWER_MS) {
      warn('WhatsApp did not answer in time; the connection attempt was stopped');
      await stopSocket();
      const noAnswer = 'WhatsApp did not answer within 60 seconds. Check that the server can reach web.whatsapp.com';
      if (await hasLinkedSession()) {
        scheduleReconnect();
        await setState({ status: 'RECONNECTING', qr: null, last_error: `${noAnswer}. Trying again.` });
      } else {
        await setState({ status: 'IDLE', qr: null, connect_requested: false, last_error: `${noAnswer}, then click Connect again.` });
      }
      return;
    }
    if (!sock && !starting && Date.now() >= reconnectAt && (st.connect_requested || (await hasLinkedSession()))) {
      // Not awaited: a slow start (network) must not hold this loop up, so a logout still runs
      void startSocket().catch((err) => warn('could not start', err));
      return;
    }
    if (sock && connected) {
      const B = await loadBaileys();
      await sendNext(B);
      await fetchNextAvatar();
    }
    if (Date.now() >= nextMergeAt) {
      nextMergeAt = Date.now() + MERGE_EVERY_MS;
      await mergeLidChats();
    }
    lastLoopError = '';
  } catch (err) {
    // The same error every second is logged once
    const msg = String((err as Error)?.message || err);
    if (msg !== lastLoopError) {
      lastLoopError = msg;
      warn('work loop', err);
    }
  } finally {
    working = false;
  }
}

async function leaseTick() {
  try {
    const rows = await pgSql`
      UPDATE wa_state SET owner = ${OWNER}, lease_until = NOW() + INTERVAL '30 seconds'
      WHERE id = 1 AND (owner = ${OWNER} OR owner IS NULL OR lease_until IS NULL OR lease_until < NOW())
      RETURNING id`;
    const nowOwner = rows.length > 0;
    if (nowOwner && !isOwner) {
      isOwner = true;
      retries = 0;
      reconnectAt = 0;
      // a reply that was being sent when the last holder stopped: not known whether it went out
      await pgSql`UPDATE wa_messages SET status = 'FAILED', error = 'Interrupted — check the group, then Retry if needed'
                  WHERE status = 'SENDING'`;
      console.log(`[WhatsApp] this process (${OWNER}) holds the connection`);
    } else if (!nowOwner && isOwner) {
      isOwner = false;
      await stopSocket();
      console.log('[WhatsApp] another process took over the connection');
    }
  } catch (err) {
    warn('lease', err);
  }
}

export function whatsappEnabled() {
  return env.WHATSAPP_ENABLED;
}

export async function startWhatsApp() {
  if (!env.WHATSAPP_ENABLED) return;
  try {
    await ensureWhatsAppTables();
  } catch (err) {
    warn('tables could not be created; WhatsApp stays off', err);
    return;
  }
  await leaseTick();
  leaseTimer = setInterval(() => { void leaseTick(); }, LEASE_TICK_MS);
  workTimer = setInterval(() => { void work(); }, WORK_TICK_MS);
  leaseTimer.unref();
  workTimer.unref();
}

// On shutdown: close the connection and give the lease up, so another process can take over now
export async function stopWhatsApp() {
  if (leaseTimer) clearInterval(leaseTimer);
  if (workTimer) clearInterval(workTimer);
  leaseTimer = workTimer = null;
  if (!isOwner) return;
  isOwner = false;
  await stopSocket();
  await pgSql`UPDATE wa_state SET owner = NULL, lease_until = NULL WHERE id = 1 AND owner = ${OWNER}`.catch(() => undefined);
}
