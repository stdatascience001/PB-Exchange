import crypto from 'crypto';
import fs from 'fs/promises';
import path from 'path';
import type { Request, Response } from 'express';
import { sql as pgSql } from '@pb/database';
import { AppError } from '../../common/errors.js';
import { CHAT_JWT_SECRET } from './chat-auth.service.js';

// Voice and photo messages of the chat app. The recording comes in as base64 inside the normal JSON body
// (no new upload library), is checked by its first bytes (only real audio files are kept), and is
// saved on the API server's disk under CHAT_MEDIA_DIR (default: <api folder>/uploads/chat-media).
// It is played / shown through a signed link (/chat-media/voice|image/:id?v=&exp=&sig=): the link
// works for a few hours and only for that one message, so an <audio> / <img> tag / the phone's
// player can open it without sending the login token, and nobody can guess another message's file.
// Photos: only JPEG / PNG / GIF / WEBP (never SVG or anything that could run script).

export const MEDIA_DIR = path.resolve(process.env.CHAT_MEDIA_DIR || path.join(process.cwd(), 'uploads', 'chat-media'));

export const VOICE_MAX_BYTES = 1_300_000;   // ~2 minutes at 64 kbps (fits the API's 2 MB JSON limit as base64)
export const VOICE_MAX_MS = 120_000;        // 2 minutes
export const VOICE_BODY = '🎤 Voice message'; // text kept in body: chat list preview, notifications, reply quotes
export const IMAGE_MAX_BYTES = 1_400_000;   // the app shrinks a photo to ~1280 px JPEG first (usually 100–400 KB)
export const IMAGE_BODY = '📷 Photo';

const MEDIA_SECRET = crypto.createHmac('sha256', CHAT_JWT_SECRET).update('pb-chat-media-v1').digest();
const LINK_BUCKET_S = 6 * 3600;

type Audio = { mime: string; ext: string };

// What the file really is, from its first bytes (the sender's claim is not trusted)
function detectAudio(b: Buffer): Audio | null {
  if (b.length < 12) return null;
  if (b.toString('latin1', 4, 8) === 'ftyp') {
    const brand = b.toString('latin1', 8, 12);
    if (brand.startsWith('3gp')) return { mime: 'audio/3gpp', ext: '3gp' };
    return { mime: 'audio/mp4', ext: 'm4a' };
  }
  if (b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3) return { mime: 'audio/webm', ext: 'webm' };
  if (b.toString('latin1', 0, 4) === 'OggS') return { mime: 'audio/ogg', ext: 'ogg' };
  if (b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WAVE') return { mime: 'audio/wav', ext: 'wav' };
  if (b.toString('latin1', 0, 3) === 'ID3' || (b[0] === 0xff && (b[1] & 0xe0) === 0xe0)) {
    // ADTS AAC (FFF1 / FFF9) or MP3 frame
    return (b[1] & 0xf6) === 0xf0 ? { mime: 'audio/aac', ext: 'aac' } : { mime: 'audio/mpeg', ext: 'mp3' };
  }
  return null;
}

type MediaKind = 'voice' | 'image';
type Image = { mime: string; ext: string; width: number | null; height: number | null };

// What the picture really is, and its size, from its first bytes
function detectImage(b: Buffer): Image | null {
  if (b.length < 24) return null;
  const dims = (w: number, h: number) => (w > 0 && h > 0 && w <= 20000 && h <= 20000 ? { width: w, height: h } : { width: null, height: null });
  if (b[0] === 0x89 && b.toString('latin1', 1, 4) === 'PNG') {
    return { mime: 'image/png', ext: 'png', ...dims(b.readUInt32BE(16), b.readUInt32BE(20)) };
  }
  if (b.toString('latin1', 0, 4) === 'GIF8') {
    return { mime: 'image/gif', ext: 'gif', ...dims(b.readUInt16LE(6), b.readUInt16LE(8)) };
  }
  if (b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP') {
    const chunk = b.toString('latin1', 12, 16);
    let d = { width: null as number | null, height: null as number | null };
    if (chunk === 'VP8X' && b.length >= 30) d = dims(1 + b.readUIntLE(24, 3), 1 + b.readUIntLE(27, 3));
    else if (chunk === 'VP8 ' && b.length >= 30) d = dims(b.readUInt16LE(26) & 0x3fff, b.readUInt16LE(28) & 0x3fff);
    else if (chunk === 'VP8L' && b.length >= 25) {
      const bits = b.readUInt32LE(21);
      d = dims((bits & 0x3fff) + 1, ((bits >> 14) & 0x3fff) + 1);
    }
    return { mime: 'image/webp', ext: 'webp', ...d };
  }
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) {
    // walk the JPEG segments to the frame header (SOFn) for width / height
    let i = 2;
    let d = { width: null as number | null, height: null as number | null };
    while (i + 9 < b.length) {
      if (b[i] !== 0xff) { i++; continue; }
      const marker = b[i + 1];
      if (marker === 0xff) { i++; continue; }
      if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) { i += 2; continue; }
      const len = b.readUInt16BE(i + 2);
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
        d = dims(b.readUInt16BE(i + 7), b.readUInt16BE(i + 5));
        break;
      }
      if (marker === 0xda || len < 2) break;
      i += 2 + len;
    }
    return { mime: 'image/jpeg', ext: 'jpg', ...d };
  }
  return null;
}

// Base64 (or a data: URL) → bytes, refused when larger than max
function decodeBase64(data: unknown, max: number, missing: string, tooLarge: string, code: string): Buffer {
  if (typeof data !== 'string' || !data) throw new AppError(missing, 400, 'VALIDATION_ERROR');
  const b64 = data.replace(/^data:[^,]*,/, '');
  if (b64.length > Math.ceil(max / 3) * 4 + 8 || !/^[A-Za-z0-9+/=\s]+$/.test(b64)) throw new AppError(tooLarge, 413, code);
  const buf = Buffer.from(b64, 'base64');
  if (buf.length === 0) throw new AppError(missing, 400, 'VALIDATION_ERROR');
  if (buf.length > max) throw new AppError(tooLarge, 413, code);
  return buf;
}

async function writeMedia(ledgerId: number, ext: string, buf: Buffer): Promise<string> {
  const month = new Date().toISOString().slice(0, 7);
  const rel = `${month}/${ledgerId}-${crypto.randomUUID()}.${ext}`;
  await fs.mkdir(path.join(MEDIA_DIR, month), { recursive: true });
  await fs.writeFile(path.join(MEDIA_DIR, rel), buf, { flag: 'wx' });
  return rel;
}

export interface SavedImage { mediaPath: string; mime: string; size: number; width: number | null; height: number | null }

export async function saveImage(ledgerId: number, imageBase64: unknown): Promise<SavedImage> {
  const buf = decodeBase64(imageBase64, IMAGE_MAX_BYTES, 'Photo is missing', 'Photo is too large (1.4 MB at most)', 'IMAGE_TOO_LARGE');
  const img = detectImage(buf);
  if (!img) throw new AppError('Only JPG, PNG, GIF or WEBP photos can be sent', 400, 'IMAGE_FORMAT');
  const mediaPath = await writeMedia(ledgerId, img.ext, buf);
  return { mediaPath, mime: img.mime, size: buf.length, width: img.width, height: img.height };
}

export interface SavedVoice { mediaPath: string; mime: string; size: number; durationMs: number }

export async function saveVoice(ledgerId: number, audioBase64: unknown, durationMs: unknown): Promise<SavedVoice> {
  if (typeof audioBase64 !== 'string' || !audioBase64) throw new AppError('Voice recording is missing', 400, 'VALIDATION_ERROR');
  // "data:audio/webm;base64,...." from a browser is fine as well
  const b64 = audioBase64.replace(/^data:[^,]*,/, '');
  if (b64.length > Math.ceil(VOICE_MAX_BYTES / 3) * 4 + 8 || !/^[A-Za-z0-9+/=\s]+$/.test(b64)) {
    throw new AppError('Voice message is too long (2 minutes at most)', 413, 'VOICE_TOO_LARGE');
  }
  const buf = Buffer.from(b64, 'base64');
  if (buf.length === 0) throw new AppError('Voice recording is empty', 400, 'VALIDATION_ERROR');
  if (buf.length > VOICE_MAX_BYTES) throw new AppError('Voice message is too long (2 minutes at most)', 413, 'VOICE_TOO_LARGE');
  const kind = detectAudio(buf);
  if (!kind) throw new AppError('This is not a supported audio recording', 400, 'VOICE_FORMAT');
  const ms = Math.round(Number(durationMs));
  if (!Number.isFinite(ms) || ms < 500) throw new AppError('Voice message is too short', 400, 'VOICE_TOO_SHORT');
  if (ms > VOICE_MAX_MS + 2000) throw new AppError('Voice message is too long (2 minutes at most)', 400, 'VOICE_TOO_LONG');

  const month = new Date().toISOString().slice(0, 7);
  const name = `${ledgerId}-${crypto.randomUUID()}.${kind.ext}`;
  const rel = `${month}/${name}`;
  await fs.mkdir(path.join(MEDIA_DIR, month), { recursive: true });
  await fs.writeFile(path.join(MEDIA_DIR, rel), buf, { flag: 'wx' });
  return { mediaPath: rel, mime: kind.mime, size: buf.length, durationMs: Math.min(ms, VOICE_MAX_MS) };
}

// Removes a saved file when the message could not be stored after all
export async function discardVoice(rel: string) {
  await fs.unlink(path.join(MEDIA_DIR, rel)).catch(() => undefined);
}
export const discardMedia = discardVoice;

// v: 'u' = link for the app (refused once the user deleted the message), 'a' = for the admin page
const sign = (kind: MediaKind, id: number, v: 'u' | 'a', exp: number) =>
  crypto.createHmac('sha256', MEDIA_SECRET).update(`${kind}:${id}:${v}:${exp}`).digest('base64url');

// Same link for a few hours (so the app's 15 s refresh doesn't make a new one each time), valid 6–12 h
function signedUrl(kind: MediaKind, id: number, viewer: 'USER' | 'ADMIN'): string {
  const v = viewer === 'ADMIN' ? 'a' : 'u';
  const exp = (Math.floor(Date.now() / 1000 / LINK_BUCKET_S) + 2) * LINK_BUCKET_S;
  return `/chat-media/${kind}/${id}?v=${v}&exp=${exp}&sig=${sign(kind, id, v, exp)}`;
}
export const signedVoiceUrl = (id: number, viewer: 'USER' | 'ADMIN') => signedUrl('voice', id, viewer);
export const signedImageUrl = (id: number, viewer: 'USER' | 'ADMIN') => signedUrl('image', id, viewer);

// GET /chat-media/voice/:id — plays the file (Range requests supported, for seeking)
export const serveVoice = (req: Request, res: Response) => serveMedia('voice', req, res);
// GET /chat-media/image/:id — shows the photo
export const serveImage = (req: Request, res: Response) => serveMedia('image', req, res);

async function serveMedia(kind: MediaKind, req: Request, res: Response) {
  const label = kind === 'voice' ? 'Voice message' : 'Photo';
  const id = Number(req.params.id);
  const v = req.query.v === 'a' ? 'a' : req.query.v === 'u' ? 'u' : null;
  const exp = Number(req.query.exp);
  const sig = typeof req.query.sig === 'string' ? req.query.sig : '';
  const deny = (code: number, message: string) => res.status(code).json({ success: false, message });

  if (!Number.isInteger(id) || id <= 0 || !v || !Number.isInteger(exp) || !sig) return deny(400, 'Invalid link');
  if (exp * 1000 < Date.now()) return deny(410, 'This link has expired. Please reopen the chat.');
  const want = Buffer.from(sign(kind, id, v, exp));
  const got = Buffer.from(sig);
  if (want.length !== got.length || !crypto.timingSafeEqual(want, got)) return deny(403, 'Invalid link');

  const [m] = await pgSql<Array<{ media_path: string | null; media_mime: string | null; deleted_at: Date | null }>>`
    SELECT media_path, media_mime, deleted_at FROM chat_messages WHERE id = ${id} AND kind = ${kind}`;
  if (!m?.media_path) return deny(404, `${label} not found`);
  if (v === 'u' && m.deleted_at) return deny(404, 'This message was deleted');

  // the app (another origin on the web build) and the admin page play it in an <audio> / <img> tag
  res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
  res.setHeader('Cache-Control', 'private, max-age=3600');
  res.setHeader('Content-Disposition', 'inline');
  res.type(m.media_mime || 'application/octet-stream');
  res.sendFile(m.media_path, { root: MEDIA_DIR, dotfiles: 'deny' }, (err) => {
    if (err && !res.headersSent) deny(404, `${label} file is missing`);
  });
}
