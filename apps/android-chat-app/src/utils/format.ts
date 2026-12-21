import type { ChatEntry } from '../api/types';

export const fmtAmount = (n: number) => (Math.round(n * 100) / 100).toLocaleString('en-IN');

export const fmtDate = (ymd: string) => (ymd ? ymd.split('-').reverse().join('-') : '');

export function fmtTime(iso: string | null): string {
  if (!iso) return '';
  const d = new Date(iso);
  let h = d.getHours();
  const m = String(d.getMinutes()).padStart(2, '0');
  const ap = h >= 12 ? 'PM' : 'AM';
  h = h % 12 || 12;
  return `${String(d.getDate()).padStart(2, '0')}-${String(d.getMonth() + 1).padStart(2, '0')} ${h}:${m} ${ap}`;
}

export function fmtCountdown(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
}

export const entryLabel = (e: Pick<ChatEntry, 'entryType' | 'numberValue'>) =>
  e.entryType === 'HARUF_ANDAR' ? `A${e.numberValue}` : e.entryType === 'HARUF_BAHAR' ? `B${e.numberValue}` : e.numberValue;

// Same NUMBER rule as the website's Add Transaction (Utar Mode):
//   Dara 1 to 100 (1 or 01 ... 99, 100 or 00), Bahar Akhar 000 to 999 (same digit 3 times),
//   Andar Akhar 0000 to 9999 (same digit 4 times). Returns the entry to send, or null.
export function parseTypedNumber(raw: string): { entryType: ChatEntry['entryType']; numberValue: string } | null {
  const v = raw.trim();
  if (/^\d{1,2}$/.test(v)) {
    if (v === '00') return { entryType: 'DARA', numberValue: '00' };
    const n = parseInt(v, 10);
    return n >= 1 && n <= 99 ? { entryType: 'DARA', numberValue: String(n).padStart(2, '0') } : null;
  }
  if (v === '100') return { entryType: 'DARA', numberValue: '00' };
  if (/^(\d)\1{2}$/.test(v)) return { entryType: 'HARUF_BAHAR', numberValue: v[0] };
  if (/^(\d)\1{3}$/.test(v)) return { entryType: 'HARUF_ANDAR', numberValue: v[0] };
  return null;
}

export const todayYmd = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

// Per-submit reference, so a resend after a network drop doesn't make a second entry
export function makeClientRef(): string {
  const hex = (n: number) => Array.from({ length: n }, () => Math.floor(Math.random() * 16).toString(16)).join('');
  return `${Date.now().toString(16)}-${hex(8)}-${hex(12)}`;
}
