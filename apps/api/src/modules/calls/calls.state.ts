import { redis } from '../../config/redis.js';

// Live call state shared by all API processes (Redis), with this process's memory as the fallback
// when Redis is down (calls then work between phones connected to the same process).
//
//   call:state:<callId>  the call (who, which device, ringing / answered)   — expires on its own
//   call:busy:<userId>   the call the user is in (ringing or talking)       — "Busy" for others
//   call:dev:<device>    a phone / browser of a user is connected right now
//   call:online          sorted set userId → last time seen connected (ms)

export type CallRole = 'DEVELOPER' | 'SUPER ADMIN' | 'ADMIN';
// A person in the call: RINGING (invited, phone ringing) or JOINED (talking, on that device)
export type Member = {
  userId: number;
  name: string;
  role: string;
  device: string | null;
  state: 'RINGING' | 'JOINED';
  invitedBy: number | null;
  joinedAt: number | null;
};
// status RINGING: the first call, not answered yet; ANSWERED: two or more people are talking.
// isGroup: someone was added to the call (up to MAX_MEMBERS people, ringing ones counted).
export type CallState = {
  id: number;
  media: 'audio' | 'video';
  status: 'RINGING' | 'ANSWERED';
  hostId: number;
  isGroup: boolean;
  members: Member[];
  createdAt: number;
  answeredAt: number | null;
};

export const MAX_MEMBERS = 4;
export const RING_TTL_S = 90; // a ringing call is gone from Redis after this even if nothing ends it
export const TALK_TTL_S = 8 * 60 * 60; // an answered call: at most 8 hours
export const ONLINE_WINDOW_MS = 70_000; // "online" = seen connected in the last 70 s

const mem = new Map<string, { v: string; exp: number }>();
const memGet = (k: string) => {
  const e = mem.get(k);
  if (!e) return null;
  if (e.exp < Date.now()) { mem.delete(k); return null; }
  return e.v;
};
const memZ = new Map<number, number>(); // userId → last seen (Redis down)

async function kvGet(k: string): Promise<string | null> {
  try { return await redis.get(k); } catch { return memGet(k); }
}
async function kvSet(k: string, v: string, ttlS: number, onlyIfNew = false): Promise<boolean> {
  try {
    const r = onlyIfNew ? await redis.set(k, v, 'EX', ttlS, 'NX') : await redis.set(k, v, 'EX', ttlS);
    return r === 'OK';
  } catch {
    if (onlyIfNew && memGet(k) !== null) return false;
    mem.set(k, { v, exp: Date.now() + ttlS * 1000 });
    return true;
  }
}
async function kvDel(k: string): Promise<void> {
  try { await redis.del(k); } catch { mem.delete(k); }
}

export async function getCall(id: number): Promise<CallState | null> {
  const raw = await kvGet(`call:state:${id}`);
  if (!raw) return null;
  try { return JSON.parse(raw) as CallState; } catch { return null; }
}
export async function saveCall(c: CallState): Promise<void> {
  await kvSet(`call:state:${c.id}`, JSON.stringify(c), c.status === 'RINGING' ? RING_TTL_S : TALK_TTL_S);
}
export async function dropCall(id: number): Promise<void> {
  await kvDel(`call:state:${id}`);
}

// Busy: set only if the user is not in another call already
export async function markBusy(userId: number, callId: number, ttlS: number): Promise<boolean> {
  return kvSet(`call:busy:${userId}`, String(callId), ttlS, true);
}
export async function refreshBusy(userId: number, callId: number, ttlS: number): Promise<void> {
  await kvSet(`call:busy:${userId}`, String(callId), ttlS);
}
export async function busyCallOf(userId: number): Promise<number | null> {
  const v = await kvGet(`call:busy:${userId}`);
  return v && /^\d+$/.test(v) ? Number(v) : null;
}
// Free the user only if the busy mark is for this call (not a newer one)
export async function clearBusy(userId: number, callId: number): Promise<void> {
  if ((await busyCallOf(userId)) === callId) await kvDel(`call:busy:${userId}`);
}

export async function markDevice(device: string): Promise<void> {
  await kvSet(`call:dev:${device}`, '1', 60);
}
export async function unmarkDevice(device: string): Promise<void> {
  await kvDel(`call:dev:${device}`);
}
export async function deviceConnected(device: string): Promise<boolean> {
  return (await kvGet(`call:dev:${device}`)) !== null;
}

export async function setOnline(userIds: number[]): Promise<void> {
  if (!userIds.length) return;
  const now = Date.now();
  try {
    const args: (string | number)[] = [];
    for (const id of userIds) args.push(now, id);
    await redis.zadd('call:online', ...args);
  } catch {
    for (const id of userIds) memZ.set(id, now);
  }
}
export async function setOffline(userId: number): Promise<void> {
  try { await redis.zrem('call:online', userId); } catch { memZ.delete(userId); }
}
export async function onlineUserIds(): Promise<Set<number>> {
  const since = Date.now() - ONLINE_WINDOW_MS;
  try {
    await redis.zremrangebyscore('call:online', 0, since);
    const ids = await redis.zrangebyscore('call:online', since, '+inf');
    return new Set(ids.map(Number));
  } catch {
    return new Set([...memZ].filter(([, t]) => t >= since).map(([id]) => id));
  }
}
export async function busyUserIds(userIds: number[]): Promise<Set<number>> {
  if (!userIds.length) return new Set();
  try {
    const vals = await redis.mget(...userIds.map((id) => `call:busy:${id}`));
    return new Set(userIds.filter((_, i) => vals[i]));
  } catch {
    return new Set(userIds.filter((id) => memGet(`call:busy:${id}`) !== null));
  }
}

// Who may call whom. Today every calling role may call every other (Developer, Super Admin,
// Admin — both ways); a pair left out of this table can't call.
const CALL_MATRIX: Record<CallRole, CallRole[]> = {
  DEVELOPER: ['DEVELOPER', 'SUPER ADMIN', 'ADMIN'],
  'SUPER ADMIN': ['DEVELOPER', 'SUPER ADMIN', 'ADMIN'],
  ADMIN: ['DEVELOPER', 'SUPER ADMIN', 'ADMIN'],
};
export const CALL_ROLES = Object.keys(CALL_MATRIX) as CallRole[];
export function canCall(fromRole: string, toRole: string): boolean {
  return (CALL_MATRIX[fromRole as CallRole] || []).includes(toRole as CallRole);
}

// One change to a call at a time (two people adding someone at the same moment, a join and a
// leave together…): a short Redis lock shared by all API processes, plus a queue in this process
const queues = new Map<number, Promise<unknown>>();
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
export async function withCallLock<T>(callId: number, fn: () => Promise<T>): Promise<T> {
  const prev = queues.get(callId) ?? Promise.resolve();
  let done!: () => void;
  const mine = new Promise<void>((r) => { done = r; });
  const chain = prev.then(() => mine);
  queues.set(callId, chain);
  await prev.catch(() => undefined);
  const key = `call:lock:${callId}`;
  const token = Math.random().toString(36).slice(2);
  let locked = false;
  try {
    for (let i = 0; i < 60; i++) {
      try {
        if ((await redis.set(key, token, 'PX', 5000, 'NX')) === 'OK') { locked = true; break; }
      } catch { break; } // Redis down: this process's queue only
      await sleep(50);
    }
    return await fn();
  } finally {
    if (locked) {
      try { if ((await redis.get(key)) === token) await redis.del(key); } catch { /* expires */ }
    }
    done();
    if (queues.get(callId) === chain) queues.delete(callId);
  }
}
