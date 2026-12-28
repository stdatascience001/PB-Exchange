import { sql as pgSql } from '@pb/database';

// The CRM's own replies in the WhatsApp groups (shift entries), editable on WhatsApp Groups →
// Settings → Auto Reply. Saved in wa_state.reply_templates (JSON: only the edited ones); an empty
// or missing one is the default below, which is exactly the text sent before this was editable.
//
// Placeholders: {shift} {total} {count} {numbers} ("3 numbers") {slip} {reason} {phone}.
// An empty {slip} / {reason} is dropped with the word before it ("Slip {slip}", "Reason: {reason}"),
// as before, when there was no slip or no reason.

export const REPLY_TEMPLATE_KEYS = ['pending', 'accepted', 'rejected', 'duplicate', 'notRegistered', 'error'] as const;
export type ReplyTemplateKey = typeof REPLY_TEMPLATE_KEYS[number];

export const DEFAULT_REPLY_TEMPLATES: Record<ReplyTemplateKey, string> = {
  pending: '⏳ {shift}: entry received (₹{total}, {numbers}). Waiting for admin approval.',
  accepted: '✅ {shift}: entry accepted and added (₹{total}). Slip {slip}',
  rejected: '❌ {shift}: entry rejected (₹{total}). Reason: {reason}',
  duplicate: '⚠️ Your entry is marked as Duplicate. This entry has already been received.',
  notRegistered: '⚠️ Your number (+{phone}) is not registered in the CRM, so the entry was not added. Please contact the admin.',
  error: '⚠️ {reason}',
};

export const MAX_TEMPLATE_LENGTH = 500;

// read at most every 5 s (one reply per message; the setting changes rarely)
let cache: { at: number; value: Partial<Record<ReplyTemplateKey, string>> } | null = null;

export function clearReplyTemplateCache() {
  cache = null;
}

export async function getReplyTemplates(): Promise<Record<ReplyTemplateKey, string>> {
  if (!cache || Date.now() - cache.at > 5000) {
    let saved: Partial<Record<ReplyTemplateKey, string>> = {};
    try {
      const [r] = await pgSql<Array<{ t: any }>>`SELECT reply_templates AS t FROM wa_state WHERE id = 1`;
      if (r?.t && typeof r.t === 'object') saved = r.t;
    } catch { /* column not made yet: defaults */ }
    cache = { at: Date.now(), value: saved };
  }
  const out = { ...DEFAULT_REPLY_TEMPLATES };
  for (const k of REPLY_TEMPLATE_KEYS) {
    const v = cache.value[k];
    if (typeof v === 'string' && v.trim()) out[k] = v;
  }
  return out;
}

export type ReplyVars = Partial<Record<'shift' | 'total' | 'count' | 'numbers' | 'slip' | 'reason' | 'phone', string | number | null>>;

export function fillTemplate(template: string, vars: ReplyVars): string {
  let text = template;
  for (const [k, raw] of Object.entries(vars)) {
    const v = raw === null || raw === undefined ? '' : String(raw);
    if (!v) {
      // "Slip {slip}" / "Reason: {reason}" with nothing to show: drop the label too
      // (only a label: the word Slip / Reason, or a word ending in ":")
      text = text.replace(new RegExp(`\\s*(?:\\b(?:slip|reason)\\b:?\\s*|\\S+:\\s*)?\\{${k}\\}`, 'gi'), '');
    } else {
      text = text.split(`{${k}}`).join(v);
    }
  }
  return text.trim();
}

export async function replyText(key: ReplyTemplateKey, vars: ReplyVars): Promise<string> {
  const t = await getReplyTemplates();
  return fillTemplate(t[key], vars);
}

export const numbersWord = (count: number) => `${count} number${count === 1 ? '' : 's'}`;
