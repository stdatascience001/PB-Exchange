import React, { useCallback, useEffect, useRef, useState } from 'react';
import { toast } from 'react-toastify';
import { apiRequest } from '../api/client.js';
import { ConfirmDialog } from '../components/ConfirmDialog.js';
import { useFitToViewport } from '../utils/useFitToViewport.js';
import {
  ArrowLeft, BadgeCheck, Camera, ChartBar, Check, CheckCheck, CheckSquare, ChevronRight, Clock, Contact, Eye, EyeOff, FileText, Hourglass, Link2, Loader2,
  LogOut, MapPin, MessageCircle, Mic, Music, QrCode, Reply, Search, Send, Smartphone, Sticker, TriangleAlert, User, Users, Video, X,
  XCircle, Settings, Trash2,
} from 'lucide-react';

// Transactions → WhatsApp Groups. A WhatsApp number is linked to the CRM by QR code (like
// WhatsApp Web); then every group that number is in shows here (and its 1-on-1 chats, when
// "Show 1-on-1 chats" is on), with its messages, and a reply
// written here goes to the group from that number. An optional automatic reply (e.g. "✅ Received")
// answers each new message. See apps/api/src/modules/whatsapp.
//
// The page refreshes on timers: status every 3 s while connecting, the group list every 5 s and
// the open group every 3 s.

interface WaStatus {
  enabled: boolean;
  status: 'DISABLED' | 'IDLE' | 'CONNECTING' | 'QR' | 'CONNECTED' | 'RECONNECTING';
  qr: string | null;
  phone: string | null;
  displayName: string | null;
  lastError: string | null;
  autoReplyEnabled: boolean;
  autoReplyText: string;
  personalEnabled: boolean;
  // group messages like "DELHI BAZAAR / 2=10" become shift entries pending Admin approval
  entriesEnabled?: boolean;
  // the CRM's own replies in the groups (shift entries): current texts and the defaults
  replyTemplates?: Record<string, string>;
  replyTemplateDefaults?: Record<string, string>;
  replyOff?: string[];
  connectRequested?: boolean;
  logoutRequested?: boolean;
  workerAlive: boolean;
}
interface WaGroup {
  jid: string;
  subject: string;
  isGroup: boolean;
  // WhatsApp profile photo (small); null = none, or hidden by the person's privacy setting
  avatarUrl: string | null;
  participants: number;
  enabled: boolean;
  leftGroup: boolean;
  lastMessageAt: string | null;
  lastMessagePreview: string | null;
  unread: number;
}
interface WaMessage {
  id: number;
  senderName: string;
  senderPhone: string;
  fromMe: boolean;
  kind: string;
  body: string;
  quotedWaId: string | null;
  quotedBody: string | null;
  status: 'RECEIVED' | 'QUEUED' | 'SENDING' | 'SENT' | 'FAILED';
  error: string | null;
  autoReply: boolean;
  sentByName: string | null;
  createdAt: string;
  // A shift entry made from this message: PENDING / PROCESSING / ACCEPTED / REJECTED / CANCELLED,
  // ERROR (not added; entryNote says why) or DUPLICATE (same as an entry already sent)
  entryStatus?: string | null;
  entryNote?: string | null;
  entrySlip?: string | null;
}

// The shift-entry badge under a party's message
const ENTRY_BADGE: Record<string, { label: string; cls: string }> = {
  PENDING: { label: '⏳ Entry pending approval', cls: 'bg-amber-50 text-amber-800 border-amber-200' },
  PROCESSING: { label: '⏳ Entry being accepted', cls: 'bg-amber-50 text-amber-800 border-amber-200' },
  ACCEPTED: { label: '✅ Entry accepted', cls: 'bg-emerald-50 text-emerald-800 border-emerald-200' },
  REJECTED: { label: '❌ Entry rejected', cls: 'bg-red-50 text-red-700 border-red-200' },
  CANCELLED: { label: 'Entry cancelled', cls: 'bg-slate-50 text-slate-600 border-slate-200' },
  ERROR: { label: '⚠️ Entry not added', cls: 'bg-red-50 text-red-700 border-red-200' },
  DUPLICATE: { label: '⚠️ Duplicate message — no new entry', cls: 'bg-orange-50 text-orange-800 border-orange-200' },
  UNREGISTERED: { label: '⚠️ Number not registered — waiting on WhatsApp → New Users', cls: 'bg-red-50 text-red-700 border-red-200' },
};

const KIND_LABEL: Record<string, string> = {
  image: '📷 Photo', video: '🎥 Video', voice: '🎤 Voice message', audio: '🎵 Audio', document: '📄 Document',
  sticker: 'Sticker', location: '📍 Location', contact: '👤 Contact', poll: '📊 Poll',
};

const fmtTime = (iso: string | null) => {
  if (!iso) return '';
  const d = new Date(iso);
  const today = new Date();
  const time = d.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', hour12: true });
  if (d.toDateString() === today.toDateString()) return time;
  return `${String(d.getDate()).padStart(2, '0')}-${String(d.getMonth() + 1).padStart(2, '0')} ${time}`;
};

// Round profile photo; without one (or if WhatsApp's link has expired) the name's first letter
const AVATAR_COLORS = ['#0d9488', '#2563eb', '#7c3aed', '#db2777', '#ea580c', '#059669', '#4f46e5', '#b45309'];
const Avatar: React.FC<{ url: string | null; name: string; isGroup: boolean; size?: number }> = ({ url, name, isGroup, size = 36 }) => {
  const [broken, setBroken] = useState(false);
  useEffect(() => { setBroken(false); }, [url]);
  const letter = (name.match(/[\p{L}\p{N}]/u)?.[0] || (isGroup ? 'G' : '?')).toUpperCase();
  const color = AVATAR_COLORS[[...name].reduce((a, ch) => a + ch.charCodeAt(0), 0) % AVATAR_COLORS.length];
  const style = { width: size, height: size, minWidth: size };
  if (url && !broken) {
    return <img src={url} alt="" referrerPolicy="no-referrer" onError={() => setBroken(true)} style={style} className="rounded-full object-cover bg-slate-200" />;
  }
  return (
    <span style={{ ...style, backgroundColor: color, fontSize: Math.round(size * 0.42) }}
      className="rounded-full text-white font-bold flex items-center justify-center select-none">
      {letter}
    </span>
  );
};

// Message kinds: icon + name (the list preview and the chat show these instead of the emoji)
const KIND_NAME: Record<string, string> = {
  image: 'Photo', video: 'Video', voice: 'Voice message', audio: 'Audio', document: 'Document',
  sticker: 'Sticker', location: 'Location', contact: 'Contact', poll: 'Poll',
};
const KindIcon: React.FC<{ kind: string; size?: number }> = ({ kind, size = 12 }) => {
  const p = { size, className: 'shrink-0' };
  switch (kind) {
    case 'image': return <Camera {...p} />;
    case 'video': return <Video {...p} />;
    case 'voice': return <Mic {...p} />;
    case 'audio': return <Music {...p} />;
    case 'document': return <FileText {...p} />;
    case 'sticker': return <Sticker {...p} />;
    case 'location': return <MapPin {...p} />;
    case 'contact': return <Contact {...p} />;
    case 'poll': return <ChartBar {...p} />;
    default: return <Check {...p} />;
  }
};
// The server's preview text starts with the kind's label ("📷 Photo: caption"): shown with an icon
const Preview: React.FC<{ text: string }> = ({ text }) => {
  const kind = Object.keys(KIND_LABEL).find(k => text.startsWith(KIND_LABEL[k]));
  if (!kind) return <>{text}</>;
  const rest = text.slice(KIND_LABEL[kind].length).replace(/^:\s*/, '');
  return (
    <span className="inline-flex items-center gap-1 max-w-full">
      <KindIcon kind={kind} />
      <span className="truncate">{rest || KIND_NAME[kind]}</span>
    </span>
  );
};

// A party's entry message ("DELHI BAZAAR / 44=160 / 444=160") drawn as a card: the shift name,
// "3 numbers · ₹336" and the numbers as chips. Only for messages the CRM read as an entry
// (entryStatus set); any line it cannot read here → the plain message text, as before.
const ENTRY_LINE = /^([AaBb]?\d{1,4})\s*[=:\-]\s*(\d+(?:\.\d+)?)$/;
const readEntryCard = (body: string) => {
  const lines = body.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
  let title = '';
  const nums: { n: string; a: number }[] = [];
  for (const l of lines) {
    const m = ENTRY_LINE.exec(l);
    if (m) nums.push({ n: m[1].toUpperCase(), a: Number(m[2]) });
    else if (!title && nums.length === 0) title = l;
    else return null;
  }
  if (!title || nums.length === 0) return null;
  return { title: title.toUpperCase(), nums, total: nums.reduce((t, x) => t + x.a, 0) };
};
const fmtAmount = (n: number) => (Number.isInteger(n) ? String(n) : n.toFixed(2));

// The CRM's own shift-entry replies (✅ / ❌ / ⏳ / ⚠️ at the start) drawn as coloured cards
type ReplyLook = { label: string; card: string; pill: string; icon: React.ReactNode };
const shiftReplyLook = (body: string): ReplyLook => {
  if (body.startsWith('✅')) return { label: 'Accepted', card: 'bg-[#dcfce7] border-[#86efac]', pill: 'bg-white text-[#166534] border-[#86efac]', icon: <CheckSquare size={14} className="text-[#15803d] shrink-0 mt-0.5" /> };
  if (body.startsWith('⏳')) return { label: 'Pending approval', card: 'bg-[#eef2f8] border-[#d5dde9]', pill: 'bg-[#fef3c7] text-[#92400e] border-[#fde68a]', icon: <Hourglass size={14} className="text-[#b45309] shrink-0 mt-0.5" /> };
  if (body.startsWith('❌')) return { label: 'Rejected', card: 'bg-[#fef2f2] border-[#fecaca]', pill: 'bg-white text-[#b91c1c] border-[#fecaca]', icon: <XCircle size={14} className="text-[#dc2626] shrink-0 mt-0.5" /> };
  const label = /duplicate/i.test(body) ? 'Duplicate' : /not registered/i.test(body) ? 'Not registered' : 'Not added';
  return { label, card: 'bg-[#fef9c3] border-[#fde68a]', pill: 'bg-white text-[#92400e] border-[#fde68a]', icon: <TriangleAlert size={14} className="text-[#b45309] shrink-0 mt-0.5" /> };
};
const stripLeadEmoji = (t: string) => t.replace(/^(✅|❌|⏳|⚠️|⚠)\s*/u, '');

// Settings → Auto Reply: the group replies the CRM sends by itself, each editable
const REPLY_TEMPLATES: { key: string; title: string; when: string; vars: string[] }[] = [
  { key: 'pending', title: 'Entry received (pending approval)', when: 'A shift entry is made and waits for Admin approval.', vars: ['{shift}', '{total}', '{numbers}', '{count}'] },
  { key: 'accepted', title: 'Entry accepted', when: 'An Admin accepts the entry on WhatsApp Transaction.', vars: ['{shift}', '{total}', '{slip}'] },
  { key: 'rejected', title: 'Entry rejected', when: 'An Admin rejects the entry (with the reason).', vars: ['{shift}', '{total}', '{reason}'] },
  { key: 'duplicate', title: 'Duplicate entry', when: 'The same numbers and amounts were already sent for the shift.', vars: [] },
  { key: 'notRegistered', title: 'Number not registered', when: "The sender's number is not on any party (goes to WhatsApp → New Users).", vars: ['{phone}', '{shift}', '{total}'] },
  { key: 'error', title: 'Entry not added (any other reason)', when: 'Shift not found, time over, limit, line not understood… {reason} is the CRM\'s explanation.', vars: ['{reason}'] },
];

// The old settings card at the top of the page (Auto reply / Received / Save text / 1-on-1 / Shift
// entries): off — those settings are on the Settings screen. true shows it again.
const SHOW_TOP_SETTINGS = false;

const STATUS_TEXT: Record<WaStatus['status'], string> = {
  DISABLED: 'Turned off on the server',
  IDLE: 'Not connected',
  CONNECTING: 'Connecting…',
  QR: 'Scan the QR code',
  CONNECTED: 'Connected',
  RECONNECTING: 'Reconnecting…',
};

export const WhatsAppGroupsPage: React.FC = () => {
  const [st, setSt] = useState<WaStatus | null>(null);
  const [groups, setGroups] = useState<WaGroup[]>([]);
  const [showHidden, setShowHidden] = useState(false);
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState<'all' | 'groups' | 'personal'>('all');
  const [confirmPersonal, setConfirmPersonal] = useState(false);
  const [open, setOpen] = useState<WaGroup | null>(null);
  const [messages, setMessages] = useState<WaMessage[]>([]);
  const [draft, setDraft] = useState('');
  const [replyingTo, setReplyingTo] = useState<WaMessage | null>(null);
  const [sending, setSending] = useState(false);
  const [busy, setBusy] = useState(false);
  const [confirmLogout, setConfirmLogout] = useState(false);
  const [autoText, setAutoText] = useState('');
  // Settings screen (gear button under the chat list): WhatsApp account detail / auto reply
  const [showSettings, setShowSettings] = useState(false);
  const [settingsTab, setSettingsTab] = useState<'account' | 'auto' | 'delete'>('account');
  // Settings → Delete Data: by day / by month (India time), which chats, and what it would remove
  const todayIso = (() => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; })();
  const [delScope, setDelScope] = useState<'day' | 'month'>('day');
  const [delDay, setDelDay] = useState(todayIso);
  const [delMonth, setDelMonth] = useState(todayIso.slice(0, 7));
  const [delChats, setDelChats] = useState<'all' | 'groups' | 'personal'>('all');
  const [delPreview, setDelPreview] = useState<{ messages: number; chats: number; kept: number } | null>(null);
  const [delAllPreview, setDelAllPreview] = useState<{ messages: number; chats: number; kept: number } | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<null | 'selected' | 'all'>(null);
  const [deleting, setDeleting] = useState(false);
  const autoTextTouched = useRef(false);
  // Settings → Auto Reply: the shift-entry reply texts being edited (key → text)
  const [tplDraft, setTplDraft] = useState<Record<string, string>>({});
  const [tplSaving, setTplSaving] = useState<string | null>(null);
  const tplTouched = useRef<Set<string>>(new Set());
  const listEndRef = useRef<HTMLDivElement | null>(null);
  const lastMsgId = useRef<number>(0);

  // ---- loading ----
  const statusLoaded = useRef(false);
  const loadStatus = useCallback(async () => {
    try {
      const res = await apiRequest<WaStatus>('/whatsapp/status');
      setSt(res.data);
      statusLoaded.current = true;
      if (!autoTextTouched.current) setAutoText(res.data.autoReplyText || '');
      // keep what is being typed; fill the rest from the server
      setTplDraft(d => {
        const next: Record<string, string> = { ...(res.data.replyTemplates || {}) };
        tplTouched.current.forEach(k => { if (d[k] !== undefined) next[k] = d[k]; });
        return next;
      });
    } catch (err: any) {
      if (!statusLoaded.current) toast.error(err.message || 'Failed to load WhatsApp status');
    }
  }, []);

  const loadGroups = useCallback(async () => {
    try {
      const res = await apiRequest<WaGroup[]>(`/whatsapp/groups${showHidden ? '?all=true' : ''}`);
      setGroups(res.data || []);
    } catch { /* shown by the status bar */ }
  }, [showHidden]);

  const loadMessages = useCallback(async (jid: string) => {
    try {
      const res = await apiRequest<WaMessage[]>(`/whatsapp/groups/${encodeURIComponent(jid)}/messages`);
      setMessages(res.data || []);
    } catch (err: any) {
      toast.error(err.message || 'Failed to load messages');
    }
  }, []);

  const markRead = useCallback(async (jid: string) => {
    try {
      await apiRequest(`/whatsapp/groups/${encodeURIComponent(jid)}/read`, { method: 'POST' });
      setGroups(gs => gs.map(g => (g.jid === jid ? { ...g, unread: 0 } : g)));
    } catch { /* next refresh */ }
  }, []);

  useEffect(() => { loadStatus(); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // status: every 3 s while connecting / showing a QR, every 15 s otherwise
  const fastStatus = !st || ['CONNECTING', 'QR', 'RECONNECTING'].includes(st.status) || !!st.logoutRequested;
  useEffect(() => {
    const t = window.setInterval(loadStatus, fastStatus ? 3000 : 15000);
    return () => window.clearInterval(t);
  }, [fastStatus, loadStatus]);

  const enabled = !!st?.enabled;
  useEffect(() => {
    if (!enabled) return;
    loadGroups();
    const t = window.setInterval(loadGroups, 5000);
    return () => window.clearInterval(t);
  }, [enabled, loadGroups]);

  useEffect(() => {
    if (!open) return;
    loadMessages(open.jid);
    markRead(open.jid);
    const t = window.setInterval(() => loadMessages(open.jid), 3000);
    return () => window.clearInterval(t);
  }, [open?.jid]); // eslint-disable-line react-hooks/exhaustive-deps

  // new messages in the open group: scroll down, and clear its unread count
  useEffect(() => {
    const last = messages[messages.length - 1]?.id ?? 0;
    if (last !== lastMsgId.current) {
      const hadNew = lastMsgId.current !== 0 && last > lastMsgId.current;
      lastMsgId.current = last;
      listEndRef.current?.scrollIntoView({ block: 'end' });
      if (hadNew && open && messages[messages.length - 1] && !messages[messages.length - 1].fromMe) markRead(open.jid);
    }
  }, [messages]); // eslint-disable-line react-hooks/exhaustive-deps

  // ---- actions ----
  const connect = async () => {
    setBusy(true);
    try {
      const res = await apiRequest<WaStatus>('/whatsapp/connect', { method: 'POST' });
      setSt(res.data);
    } catch (err: any) {
      toast.error(err.message || 'Could not connect');
    } finally {
      setBusy(false);
    }
  };

  const logout = async () => {
    setBusy(true);
    try {
      const res = await apiRequest<WaStatus>('/whatsapp/logout', { method: 'POST' });
      setSt(res.data);
      toast.success('Logging out…');
    } catch (err: any) {
      toast.error(err.message || 'Could not log out');
    } finally {
      setBusy(false);
      setConfirmLogout(false);
    }
  };

  const saveAutoReply = async (patch: { autoReplyEnabled?: boolean; autoReplyText?: string; personalEnabled?: boolean; entriesEnabled?: boolean }) => {
    try {
      const res = await apiRequest<WaStatus>('/whatsapp/settings', { method: 'PUT', body: JSON.stringify(patch) });
      setSt(res.data);
      if (patch.personalEnabled !== undefined) loadGroups();
      if (patch.autoReplyText !== undefined) {
        autoTextTouched.current = false;
        toast.success('Auto reply text saved');
      }
    } catch (err: any) {
      toast.error(err.message || 'Could not save');
    }
  };

  // switch one shift-entry reply on / off (off = the CRM does not send it in the group)
  const toggleTemplate = async (key: string, on: boolean) => {
    setTplSaving(key);
    try {
      const res = await apiRequest<WaStatus>('/whatsapp/settings', { method: 'PUT', body: JSON.stringify({ replyEnabled: { [key]: on } }) });
      setSt(res.data);
      toast.success(on ? 'Auto message on' : 'Auto message off');
    } catch (err: any) {
      toast.error(err.message || 'Could not save');
    } finally {
      setTplSaving(null);
    }
  };

  // save one shift-entry reply text (empty or "Default" = back to the default text)
  const saveTemplate = async (key: string, text: string) => {
    setTplSaving(key);
    try {
      const res = await apiRequest<WaStatus>('/whatsapp/settings', { method: 'PUT', body: JSON.stringify({ replyTemplates: { [key]: text } }) });
      setSt(res.data);
      tplTouched.current.delete(key);
      setTplDraft(d => ({ ...d, [key]: res.data.replyTemplates?.[key] ?? text }));
      toast.success('Reply text saved');
    } catch (err: any) {
      toast.error(err.message || 'Could not save');
    } finally {
      setTplSaving(null);
    }
  };

  // ---- Settings → Delete Data ----
  const delQuery = (all: boolean) => (all
    ? { scope: 'all', chats: delChats }
    : delScope === 'day' ? { scope: 'day', day: delDay, chats: delChats } : { scope: 'month', month: delMonth, chats: delChats });
  const loadDelPreview = useCallback(async () => {
    try {
      const q = (o: Record<string, string>) => new URLSearchParams(o).toString();
      const sel: Record<string, string> = delScope === 'day' ? { scope: 'day', day: delDay, chats: delChats } : { scope: 'month', month: delMonth, chats: delChats };
      const [a, b] = await Promise.all([
        apiRequest<any>(`/whatsapp/data/preview?${q(sel)}`),
        apiRequest<any>(`/whatsapp/data/preview?${q({ scope: 'all', chats: delChats })}`),
      ]);
      setDelPreview(a.data); setDelAllPreview(b.data);
    } catch (err: any) {
      setDelPreview(null);
      toast.error(err.message || 'Could not check');
    }
  }, [delScope, delDay, delMonth, delChats]);
  useEffect(() => {
    if (showSettings && settingsTab === 'delete' && (delScope === 'month' ? delMonth : delDay)) loadDelPreview();
  }, [showSettings, settingsTab, loadDelPreview, delScope, delDay, delMonth]);
  const doDelete = async () => {
    if (!confirmDelete) return;
    setDeleting(true);
    try {
      const res = await apiRequest<any>('/whatsapp/data/delete', { method: 'POST', body: JSON.stringify(delQuery(confirmDelete === 'all')) });
      toast.success(`Deleted ${res.data.messagesDeleted} message${res.data.messagesDeleted === 1 ? '' : 's'}${res.data.chatsRemoved ? ` and ${res.data.chatsRemoved} empty chat${res.data.chatsRemoved === 1 ? '' : 's'}` : ''}`);
      setConfirmDelete(null);
      loadGroups();
      loadDelPreview();
    } catch (err: any) {
      toast.error(err.message || 'Could not delete');
    } finally {
      setDeleting(false);
    }
  };

  const toggleGroup = async (g: WaGroup) => {
    try {
      await apiRequest(`/whatsapp/groups/${encodeURIComponent(g.jid)}`, { method: 'PATCH', body: JSON.stringify({ enabled: !g.enabled }) });
      if (open?.jid === g.jid && g.enabled && !showHidden) setOpen(null);
      loadGroups();
    } catch (err: any) {
      toast.error(err.message || 'Failed');
    }
  };

  const send = async () => {
    if (!open || sending) return;
    const text = draft.trim();
    if (!text) return;
    setSending(true);
    try {
      await apiRequest(`/whatsapp/groups/${encodeURIComponent(open.jid)}/messages`, {
        method: 'POST',
        body: JSON.stringify(replyingTo ? { text, quotedId: replyingTo.id } : { text }),
      });
      setDraft('');
      setReplyingTo(null);
      await loadMessages(open.jid);
    } catch (err: any) {
      toast.error(err.message || 'Message not sent');
    } finally {
      setSending(false);
    }
  };

  const retry = async (m: WaMessage) => {
    try {
      await apiRequest(`/whatsapp/messages/${m.id}/retry`, { method: 'POST' });
      if (open) loadMessages(open.jid);
    } catch (err: any) {
      toast.error(err.message || 'Failed');
    }
  };

  // ---- view ----
  const shownGroups = groups.filter(g =>
    (filter === 'all' || (filter === 'groups' ? g.isGroup : !g.isGroup))
    && (!search.trim() || g.subject.toLowerCase().includes(search.trim().toLowerCase()) || g.jid.startsWith(search.trim().replace(/^\+/, ''))));
  const phoneOfJid = (jid: string) => jid.split('@')[0];
  const status = st?.status ?? 'CONNECTING';
  const statusPill = status === 'CONNECTED' ? 'bg-emerald-100 text-emerald-700 ring-emerald-200'
    : status === 'QR' ? 'bg-blue-100 text-blue-700 ring-blue-200'
      : status === 'IDLE' || status === 'DISABLED' ? 'bg-slate-100 text-slate-600 ring-slate-200'
        : 'bg-amber-100 text-amber-700 ring-amber-200';
  const statusDot = status === 'CONNECTED' ? 'bg-emerald-500' : status === 'QR' ? 'bg-blue-500' : status === 'IDLE' || status === 'DISABLED' ? 'bg-slate-400' : 'bg-amber-500 animate-pulse';
  const openRow = open ? groups.find(g => g.jid === open.jid) : undefined;

  const card = 'bg-white border border-slate-200 rounded-2xl shadow-sm';
  // Desktop (lg+): the page is exactly the room under the header, so the chat (and its message box)
  // reaches the bottom of the screen with no empty space; the list and messages scroll inside.
  const { ref: fitRef, height: fitHeight } = useFitToViewport<HTMLDivElement>(560);
  const checkbox = 'h-3.5 w-3.5 rounded accent-[#0f6b4f] cursor-pointer';

  // Connected (and the API's connection running): the status and settings cards at the top are
  // hidden — they are on the Settings screen. Not connected: shown as before (Connect, QR, errors).
  const topHidden = status === 'CONNECTED' && !!st?.workerAlive;
  const groupCount = groups.filter(g => g.isGroup).length;
  const lastSyncedAt = groups.reduce<string | null>((a, g) => (g.lastMessageAt && (!a || g.lastMessageAt > a) ? g.lastMessageAt : a), null);
  const fmtSynced = (iso: string | null) => {
    if (!iso) return '—';
    const t = fmtTime(iso);
    return new Date(iso).toDateString() === new Date().toDateString() ? `Today, ${t}` : t;
  };
  const accountName = st?.displayName || 'WhatsApp';
  const initials = (accountName.match(/[\p{L}\p{N}]+/gu) || ['W']).slice(0, 2).map(w => w[0]).join('').toUpperCase();
  const openSettings = () => { setShowSettings(true); setSettingsTab('account'); setOpen(null); setReplyingTo(null); };

  // Settings → Delete Data panel
  const fmtN = (n?: number) => (n ?? 0).toLocaleString('en-IN');
  const deletePanel = (
    <div className={`${card} overflow-hidden flex flex-col lg:min-h-0 lg:max-h-full`}>
      <div className="bg-[#152847] text-white px-4 py-2.5 flex items-center gap-2">
        <Trash2 size={15} className="text-red-300" />
        <span className="flex-1 font-bold text-[14px]">Delete Data</span>
      </div>
      <div className="p-4 flex flex-col gap-4 lg:min-h-0 lg:overflow-y-auto pbmax-table-scrollbar">
        <div className="flex items-start gap-2 text-[11.5px] text-slate-700 bg-slate-50 border border-slate-200 rounded-xl p-3">
          <TriangleAlert size={14} className="text-amber-600 shrink-0 mt-0.5" />
          <span>
            Deletes the CRM's saved copy of WhatsApp chats. Nothing is deleted on WhatsApp or on the phone.
            <b> Always kept:</b> the messages shift entries were made from (WhatsApp Transaction, Duplicate Entries, New Users),
            the CRM's shift-entry replies, and replies still waiting to be sent. A deleted message cannot be brought back.
          </span>
        </div>

        <div className="flex flex-col gap-2">
          <div className="font-bold text-slate-900">Chats</div>
          <div className="flex p-0.5 bg-slate-100 rounded-full w-full sm:w-fit">
            {([['all', 'All chats'], ['groups', 'Groups only'], ['personal', '1-on-1 only']] as const).map(([k, label]) => (
              <button key={k} type="button" onClick={() => setDelChats(k)}
                className={`flex-1 sm:flex-none px-4 py-1 rounded-full font-bold transition-colors ${delChats === k ? 'bg-[#152847] text-white shadow-sm' : 'text-slate-600 hover:text-slate-900'}`}>{label}</button>
            ))}
          </div>
        </div>

        {/* By day / by month */}
        <div className="rounded-xl border border-slate-200 bg-[#f8fafc] p-3 flex flex-col gap-3">
          <div className="font-bold text-slate-900">Delete by day or month</div>
          <div className="flex flex-wrap items-center gap-3">
            <label className="flex items-center gap-1.5 cursor-pointer font-semibold">
              <input type="radio" name="wa-del-scope" className="accent-[#152847]" checked={delScope === 'day'} onChange={() => setDelScope('day')} /> Day
            </label>
            <label className="flex items-center gap-1.5 cursor-pointer font-semibold">
              <input type="radio" name="wa-del-scope" className="accent-[#152847]" checked={delScope === 'month'} onChange={() => setDelScope('month')} /> Month
            </label>
            {delScope === 'day'
              ? <input type="date" value={delDay} max={todayIso} onChange={e => setDelDay(e.target.value)}
                  className="px-3 py-1.5 bg-white border border-slate-200 rounded-lg text-xs focus:outline-none focus:ring-2 focus:ring-red-200" />
              : <input type="month" value={delMonth} max={todayIso.slice(0, 7)} onChange={e => setDelMonth(e.target.value)}
                  className="px-3 py-1.5 bg-white border border-slate-200 rounded-lg text-xs focus:outline-none focus:ring-2 focus:ring-red-200" />}
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <span className="flex-1 min-w-[12rem] text-[11.5px] text-slate-700">
              {delPreview
                ? <><b>{fmtN(delPreview.messages)}</b> message{delPreview.messages === 1 ? '' : 's'} in <b>{fmtN(delPreview.chats)}</b> chat{delPreview.chats === 1 ? '' : 's'} will be deleted
                    {delPreview.kept > 0 && <> · {fmtN(delPreview.kept)} kept (entries)</>}</>
                : 'Checking…'}
            </span>
            <button type="button" disabled={!delPreview || delPreview.messages === 0 || deleting} onClick={() => setConfirmDelete('selected')}
              className="inline-flex items-center gap-1.5 px-4 py-1.5 bg-[#fee2e2] hover:bg-[#fecaca] text-[#b91c1c] border border-[#fecaca] font-bold rounded-full disabled:opacity-40">
              <Trash2 size={13} /> Delete {delScope === 'day' ? 'this day' : 'this month'}
            </button>
          </div>
        </div>

        {/* All data */}
        <div className="rounded-xl border border-[#fecaca] bg-[#fff7f7] p-3 flex flex-wrap items-center gap-3">
          <div className="flex-1 min-w-[12rem]">
            <div className="font-bold text-[#991b1b]">Delete all data</div>
            <div className="text-[11.5px] text-slate-700">
              {delAllPreview
                ? <><b>{fmtN(delAllPreview.messages)}</b> message{delAllPreview.messages === 1 ? '' : 's'}, every date, and <b>{fmtN(delAllPreview.chats)}</b>
                    {delChats === 'groups' ? ' group' : delChats === 'personal' ? ' 1-on-1 chat' : ' chat'}{delAllPreview.chats === 1 ? '' : 's'} removed from the list
                    {' '}(the linked number's groups come back at the next login)
                    {delAllPreview.kept > 0 && <> · {fmtN(delAllPreview.kept)} kept (entries)</>}</>
                : 'Checking…'}
            </div>
          </div>
          <button type="button" disabled={!delAllPreview || (delAllPreview.messages === 0 && delAllPreview.chats === 0) || deleting} onClick={() => setConfirmDelete('all')}
            className="inline-flex items-center gap-1.5 px-4 py-1.5 bg-[#dc2626] hover:bg-[#b91c1c] text-white font-bold rounded-full disabled:opacity-40">
            <Trash2 size={13} /> Delete all data
          </button>
        </div>
      </div>
    </div>
  );

  const settingsView = (
    <div className="flex flex-col gap-3 flex-1 lg:min-h-0">
      {/* Header: back to chats, title, connection */}
      <div className={`${card} px-3 sm:px-4 py-2.5 flex items-center gap-3`}>
        <button type="button" onClick={() => setShowSettings(false)}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-slate-50 hover:bg-slate-100 border border-slate-200 rounded-full font-bold text-[#152847] whitespace-nowrap">
          <ArrowLeft size={13} /> Back to Chats
        </button>
        <div className="flex-1 min-w-0">
          <div className="font-extrabold text-[15px] text-[#152847] tracking-tight">WhatsApp Settings</div>
          <div className="text-[11px] text-slate-500 truncate">Manage connected WhatsApp account and group auto-reply rules</div>
        </div>
        <span className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full ring-1 font-bold text-[11px] whitespace-nowrap ${statusPill}`}>
          <span className={`h-1.5 w-1.5 rounded-full ${statusDot}`} />{STATUS_TEXT[status]}
        </span>
      </div>

      <div className="flex gap-3 flex-1 lg:min-h-0 flex-col lg:flex-row">
        {/* Options */}
        <div className={`${card} lg:w-[380px] xl:w-[420px] lg:shrink-0 flex flex-col overflow-hidden`}>
          <div className="px-4 py-3 border-b border-slate-100 font-extrabold text-[14px] text-[#152847]">Options</div>
          {([
            ['account', <Smartphone size={15} />, 'WhatsApp Account Detail', `${st?.displayName ? `${st.displayName} · ` : ''}${st?.phone ? `+${st.phone}` : STATUS_TEXT[status]}`, 'bg-[#d1fae5] text-[#047857]'],
            ['auto', <Reply size={15} />, 'Auto Reply', st?.autoReplyEnabled ? 'Enabled for new group messages' : 'Off', 'bg-[#e0e7ff] text-[#3730a3]'],
            ['delete', <Trash2 size={15} />, 'Delete Data', 'Delete saved chats: all, by month or by day', 'bg-[#fee2e2] text-[#b91c1c]'],
          ] as const).map(([k, icon, title, sub, iconCls]) => (
            <button key={k} type="button" onClick={() => setSettingsTab(k)}
              className={`text-left px-3 py-3 border-b border-slate-100 border-l-[3px] flex items-center gap-3 transition-colors
                ${settingsTab === k ? 'bg-[#eef2fb] border-l-[#152847]' : 'border-l-transparent hover:bg-slate-50'}`}>
              <span className={`h-9 w-9 rounded-xl flex items-center justify-center shrink-0 ${iconCls}`}>{icon}</span>
              <span className="flex-1 min-w-0">
                <span className="block font-bold text-slate-900">{title}</span>
                <span className={`block text-[11px] text-slate-500 truncate ${k === 'account' ? 'font-mono' : ''}`}>{sub}</span>
              </span>
              <ChevronRight size={14} className="text-slate-400 shrink-0" />
            </button>
          ))}
          <div className="flex-1" />
          <div className="border-t border-slate-100 px-3 py-2.5 flex items-center gap-2 text-[11px] text-slate-600">
            <button type="button" onClick={() => setShowSettings(false)} title="Back to chats"
              className="h-8 w-8 rounded-full bg-[#152847] text-white flex items-center justify-center hover:bg-[#1e3a64]">
              <Settings size={15} />
            </button>
            Settings open
          </div>
        </div>

        {/* Detail (on desktop the panel's body scrolls under its header) */}
        <div className="flex-1 min-w-0 lg:min-h-0 flex flex-col">
          {settingsTab === 'account' ? (
            <div className={`${card} overflow-hidden flex flex-col lg:min-h-0 lg:max-h-full`}>
              <div className="bg-[#152847] text-white px-4 py-2.5 flex items-center gap-2">
                <Smartphone size={15} className="text-emerald-300" />
                <span className="flex-1 font-bold text-[14px]">WhatsApp Account Detail</span>
                {status === 'CONNECTED' && <span className="px-2.5 py-0.5 rounded-full bg-emerald-200 text-emerald-900 text-[10px] font-bold">Active Session</span>}
              </div>
              <div className="p-4 flex flex-col gap-4 lg:min-h-0 lg:overflow-y-auto pbmax-table-scrollbar">
                <div className="flex items-center gap-3 pb-4 border-b border-slate-100">
                  <span className="h-11 w-11 rounded-full bg-[#152847] text-white font-bold text-[15px] flex items-center justify-center shrink-0">{initials}</span>
                  <div className="flex-1 min-w-0">
                    <div className="font-bold text-[14px] text-slate-900 truncate">{accountName}</div>
                    <div className="text-[11px] text-slate-600">{st?.phone ? `+${st.phone}` : '—'}</div>
                  </div>
                  <span className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full ring-1 font-bold text-[11px] whitespace-nowrap ${statusPill}`}>
                    {status === 'CONNECTED' && <BadgeCheck size={12} />}{STATUS_TEXT[status]}
                  </span>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  {[
                    ['Connection Mode', 'WhatsApp Web'],
                    ['Synced Groups', `${groupCount} Group${groupCount === 1 ? '' : 's'}`],
                    ['Last Synced', fmtSynced(lastSyncedAt)],
                  ].map(([k, v]) => (
                    <div key={k} className="rounded-xl border border-slate-200 bg-[#f1f5fb] px-3 py-2.5">
                      <div className="text-[10.5px] text-slate-500">{k}</div>
                      <div className="font-bold text-slate-900">{v}</div>
                    </div>
                  ))}
                </div>
                {enabled && !st?.workerAlive && (
                  <div className="flex items-center gap-1 text-red-600 font-bold">
                    <TriangleAlert size={13} /> The API's WhatsApp connection is not running
                  </div>
                )}
                <div className="flex flex-wrap items-center gap-3 pt-4 border-t border-slate-100">
                  <div className="flex-1 min-w-[12rem]">
                    <div className="font-bold text-slate-900">Disconnect Account</div>
                    <div className="text-[11px] text-slate-600">Logging out pauses group message sync and shift entry replies until you reconnect.</div>
                  </div>
                  {status === 'IDLE' ? (
                    <button type="button" disabled={busy} onClick={connect}
                      className="inline-flex items-center gap-1.5 px-4 py-1.5 bg-[#0f6b4f] hover:bg-[#0b5a42] text-white font-bold rounded-full disabled:opacity-50">
                      <Link2 size={14} /> Connect
                    </button>
                  ) : (
                    <button type="button" disabled={busy || st?.logoutRequested} onClick={() => setConfirmLogout(true)}
                      className="inline-flex items-center gap-1.5 px-4 py-1.5 bg-[#fee2e2] hover:bg-[#fecaca] text-[#b91c1c] border border-[#fecaca] font-bold rounded-full disabled:opacity-50">
                      {st?.logoutRequested ? <Loader2 size={14} className="animate-spin" /> : <LogOut size={14} />}
                      {st?.logoutRequested ? 'Logging out…' : 'Logout'}
                    </button>
                  )}
                </div>
              </div>
            </div>
          ) : settingsTab === 'auto' ? (
            <div className={`${card} overflow-hidden flex flex-col lg:min-h-0 lg:max-h-full`}>
              <div className="bg-[#152847] text-white px-4 py-2.5 flex items-center gap-2">
                <Reply size={15} className="text-indigo-200" />
                <span className="flex-1 font-bold text-[14px]">Auto Reply</span>
                <span className={`px-2.5 py-0.5 rounded-full text-[10px] font-bold ${st?.autoReplyEnabled ? 'bg-emerald-200 text-emerald-900' : 'bg-white/15 text-white'}`}>
                  {st?.autoReplyEnabled ? 'On' : 'Off'}
                </span>
              </div>
              <div className="p-4 flex flex-col gap-4 lg:min-h-0 lg:overflow-y-auto pbmax-table-scrollbar">
                <div className="flex flex-col gap-2 pb-4 border-b border-slate-100">
                  <label className="flex items-center gap-2 cursor-pointer font-bold text-slate-900">
                    <input type="checkbox" className={checkbox} checked={!!st?.autoReplyEnabled} onChange={e => saveAutoReply({ autoReplyEnabled: e.target.checked })} />
                    Auto reply to every new group message
                  </label>
                  <div className="text-[11px] text-slate-600">Sent as a reply to the message, from the linked number.</div>
                  <div className="flex flex-wrap items-center gap-2">
                    <input value={autoText} maxLength={500}
                      onChange={e => { autoTextTouched.current = true; setAutoText(e.target.value); }}
                      className="px-3 py-2 bg-slate-50 border border-slate-200 rounded-lg text-xs flex-1 min-w-[12rem] focus:outline-none focus:ring-2 focus:ring-emerald-200 focus:border-emerald-400" placeholder="✅ Received" />
                    <button type="button" disabled={!autoText.trim() || autoText === st?.autoReplyText}
                      onClick={() => saveAutoReply({ autoReplyText: autoText })}
                      className="px-4 py-2 bg-[#0f6b4f] hover:bg-[#0b5a42] text-white font-bold rounded-lg disabled:opacity-40">Save text</button>
                  </div>
                </div>
                <div className="flex flex-col gap-1 pb-4 border-b border-slate-100">
                  <label className="flex items-center gap-2 cursor-pointer font-bold text-slate-900">
                    <input type="checkbox" className={checkbox} checked={!!st?.entriesEnabled}
                      onChange={e => saveAutoReply({ entriesEnabled: e.target.checked })} />
                    Shift entries
                  </label>
                  <div className="text-[11px] text-slate-600">A group message with a shift name and numbers (e.g. DELHI BAZAAR / 2=10 / 444=20) becomes an entry pending approval on WhatsApp → WhatsApp Transaction, with a reply in the group.</div>
                </div>
                <div className="flex flex-col gap-1">
                  <label className="flex items-center gap-2 cursor-pointer font-bold text-slate-900">
                    <input type="checkbox" className={checkbox} checked={!!st?.personalEnabled}
                      onChange={e => (e.target.checked ? setConfirmPersonal(true) : saveAutoReply({ personalEnabled: false }))} />
                    Show 1-on-1 chats
                  </label>
                  <div className="text-[11px] text-slate-600">Also save and show the linked number's personal chats.</div>
                </div>
                {/* The CRM's own replies in the groups for shift entries — each text editable */}
                <div className="flex flex-col gap-3 pt-4 border-t border-slate-100">
                  <div>
                    <div className="font-extrabold text-[13px] text-[#152847]">Shift entry replies</div>
                    <div className="text-[11px] text-slate-600">
                      The messages the CRM sends in the group by itself. Words in {'{ }'} are filled in for each entry
                      (e.g. {'{shift}'} → DELHI BAZAAR, {'{total}'} → 336). Keep ✅ ⏳ ❌ ⚠️ at the start so the chat shows the right colour.
                    </div>
                  </div>
                  {REPLY_TEMPLATES.map(t => {
                    const saved = st?.replyTemplates?.[t.key] ?? '';
                    const def = st?.replyTemplateDefaults?.[t.key] ?? '';
                    const value = tplDraft[t.key] ?? saved;
                    const changed = value.trim() !== saved.trim();
                    const isOn = !(st?.replyOff || []).includes(t.key);
                    return (
                      <div key={t.key} className={`rounded-xl border p-3 flex flex-col gap-2 ${isOn ? 'border-slate-200 bg-[#f8fafc]' : 'border-slate-200 bg-slate-100'}`}>
                        <div className="flex flex-wrap items-center gap-2">
                          {/* on / off: off = this auto message is not sent in the group */}
                          <label className="flex items-center gap-2 cursor-pointer select-none" title={isOn ? 'On: sent in the group. Untick to stop it.' : 'Off: not sent. Tick to send it again.'}>
                            <input type="checkbox" checked={isOn} disabled={tplSaving !== null}
                              onChange={e => toggleTemplate(t.key, e.target.checked)}
                              className="w-4 h-4 accent-[#0f6b4f] cursor-pointer disabled:opacity-50" />
                            <span className={`font-bold ${isOn ? 'text-slate-900' : 'text-slate-500'}`}>{t.title}</span>
                          </label>
                          <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold border ${isOn ? 'bg-emerald-50 text-emerald-700 border-emerald-200' : 'bg-slate-200 text-slate-600 border-slate-300'}`}>{isOn ? 'On' : 'Off'}</span>
                          {saved !== def && <span className="px-2 py-0.5 rounded-full bg-indigo-50 text-indigo-700 border border-indigo-200 text-[10px] font-bold">Edited</span>}
                          <span className="flex-1" />
                          {t.vars.map(v => (
                            <button key={v} type="button" title="Add to the text"
                              onClick={() => tplTouched.current.add(t.key) && setTplDraft(d => ({ ...d, [t.key]: `${(d[t.key] ?? saved).replace(/\s+$/, '')} ${v}` }))}
                              className="px-1.5 py-0.5 rounded bg-white border border-slate-200 font-mono text-[10.5px] text-slate-700 hover:border-emerald-400">{v}</button>
                          ))}
                        </div>
                        <div className="text-[11px] text-slate-500">{t.when}</div>
                        <textarea value={value} rows={2} maxLength={500}
                          onChange={e => { tplTouched.current.add(t.key); setTplDraft(d => ({ ...d, [t.key]: e.target.value })); }}
                          className="w-full px-3 py-2 bg-white border border-slate-200 rounded-lg text-xs resize-y focus:outline-none focus:ring-2 focus:ring-emerald-200 focus:border-emerald-400" />
                        <div className="flex flex-wrap items-center gap-2 justify-end">
                          {saved !== def && (
                            <button type="button" disabled={tplSaving !== null} onClick={() => saveTemplate(t.key, '')}
                              className="px-3 py-1.5 bg-white hover:bg-slate-50 border border-slate-200 text-slate-700 font-bold rounded-lg disabled:opacity-40">Reset to default</button>
                          )}
                          {changed && (
                            <button type="button" onClick={() => { tplTouched.current.delete(t.key); setTplDraft(d => ({ ...d, [t.key]: saved })); }}
                              className="px-3 py-1.5 text-slate-600 font-bold hover:text-slate-900">Cancel</button>
                          )}
                          <button type="button" disabled={!changed || !value.trim() || tplSaving !== null} onClick={() => saveTemplate(t.key, value)}
                            className="px-4 py-1.5 bg-[#0f6b4f] hover:bg-[#0b5a42] text-white font-bold rounded-lg disabled:opacity-40">
                            {tplSaving === t.key ? 'Saving…' : 'Save'}
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            </div>
          ) : deletePanel}
        </div>
      </div>
    </div>
  );

  return (
    <div ref={fitRef} style={fitHeight ? ({ '--wa-fit': `${fitHeight}px` } as React.CSSProperties) : undefined}
      className={`min-h-full ${fitHeight ? 'lg:h-[var(--wa-fit)] lg:min-h-0' : ''} bg-[#f3f5f9] flex flex-col gap-3 text-slate-800 font-sans text-xs ${open ? 'p-0 sm:p-3 lg:p-4' : 'p-2 sm:p-3 lg:p-4'}`}>
      {/* Top: two cards with space between — status + Logout on the left, settings on the right */}
      {/* Phone / tablet: hidden while a chat is open (the chat takes the screen, like WhatsApp) */}
      <div className={`flex-wrap items-stretch gap-2 sm:gap-3 ${topHidden || showSettings ? 'hidden' : open ? 'hidden lg:flex' : 'flex'}`}>
      <div className={`${card} w-full sm:w-auto px-3 sm:px-4 py-2.5 flex flex-wrap items-center gap-x-3 sm:gap-x-4 gap-y-2`}>
        <span className="font-extrabold text-[15px] text-[#152847] tracking-tight">WhatsApp Groups</span>
        <span className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full ring-1 font-bold text-[11px] ${statusPill}`}>
          <span className={`h-1.5 w-1.5 rounded-full ${statusDot}`} />
          {STATUS_TEXT[status]}
        </span>
        {status === 'CONNECTED' && (
          <span className="inline-flex items-center gap-1 text-slate-600">
            <Smartphone size={13} className="text-slate-400" />
            {st?.displayName ? `${st.displayName} · ` : ''}+{st?.phone}
          </span>
        )}
        {enabled && !st?.workerAlive && (
          <span className="inline-flex items-center gap-1 text-red-600 font-bold">
            <TriangleAlert size={13} /> The API's WhatsApp connection is not running
          </span>
        )}
        {/* Connect / Logout: right after the number */}
        {enabled && (status === 'IDLE') && (
          <button type="button" disabled={busy} onClick={connect}
            className="inline-flex items-center gap-1.5 px-3.5 py-1.5 bg-[#0f6b4f] hover:bg-[#0b5a42] text-white font-bold rounded-lg shadow-sm disabled:opacity-50">
            <Link2 size={14} /> Connect
          </button>
        )}
        {enabled && status !== 'IDLE' && (
          <button type="button" disabled={busy || st?.logoutRequested} onClick={() => setConfirmLogout(true)}
            className="inline-flex items-center gap-1.5 px-3.5 py-1.5 bg-[#c81e1e] hover:bg-[#a51616] text-white font-bold rounded-lg shadow-sm disabled:opacity-50">
            {st?.logoutRequested ? <Loader2 size={14} className="animate-spin" /> : <LogOut size={14} />}
            {st?.logoutRequested ? 'Logging out…' : 'Logout'}
          </button>
        )}
      </div>
        <div className="hidden sm:block flex-1" />
        {/* Auto reply + 1-on-1 setting (its own card; goes under the status card on a narrow screen).
            Hidden: the same settings are on the Settings screen (gear under the chat list → Auto Reply). */}
        {SHOW_TOP_SETTINGS && enabled && (
          <div className={`${card} w-full sm:w-auto px-3 sm:px-4 py-2.5 flex flex-wrap items-center gap-x-3 gap-y-2`}>
            <label className="flex items-center gap-2 cursor-pointer font-bold text-slate-800"
              title="Auto reply to every new group message. Sent as a reply to the message, from the linked number.">
              <input type="checkbox" className={checkbox} checked={!!st?.autoReplyEnabled} onChange={e => saveAutoReply({ autoReplyEnabled: e.target.checked })} />
              Auto reply
            </label>
            <input value={autoText} maxLength={500}
              onChange={e => { autoTextTouched.current = true; setAutoText(e.target.value); }}
              title="Sent as a reply to the message, from the linked number."
              className="px-3 py-1.5 bg-slate-50 border border-slate-200 rounded-lg text-xs flex-1 min-w-[8rem] sm:flex-none sm:w-52 focus:outline-none focus:ring-2 focus:ring-emerald-200 focus:border-emerald-400" placeholder="✅ Received" />
            <button type="button" disabled={!autoText.trim() || autoText === st?.autoReplyText}
              onClick={() => saveAutoReply({ autoReplyText: autoText })}
              className="px-3.5 py-1.5 bg-[#0f6b4f] hover:bg-[#0b5a42] text-white font-bold rounded-lg disabled:opacity-40">Save text</button>
            <span className="hidden sm:block h-5 w-px bg-slate-200" />
            <label className="flex items-center gap-2 cursor-pointer font-bold text-slate-800">
              <input type="checkbox" className={checkbox} checked={!!st?.personalEnabled}
                onChange={e => (e.target.checked ? setConfirmPersonal(true) : saveAutoReply({ personalEnabled: false }))} />
              Show 1-on-1 chats
            </label>
            <span className="hidden sm:block h-5 w-px bg-slate-200" />
            <label className="flex items-center gap-2 cursor-pointer font-bold text-slate-800"
              title={'A group message with a shift name and numbers, e.g.\nDELHI BAZAAR\n2=10\n444=20\nbecomes an entry pending approval on WhatsApp → WhatsApp Transaction, with a reply in the group.'}>
              <input type="checkbox" className={checkbox} checked={!!st?.entriesEnabled}
                onChange={e => saveAutoReply({ entriesEnabled: e.target.checked })} />
              Shift entries
            </label>
          </div>
        )}
      </div>

      {st?.lastError && status !== 'CONNECTED' && (
        <div className="flex items-start gap-2 bg-amber-50 border border-amber-200 text-amber-800 rounded-xl px-4 py-2.5">
          <TriangleAlert size={15} className="mt-px shrink-0" /> <span>{st.lastError}</span>
        </div>
      )}

      {!enabled && st && (
        <div className={`${card} p-8 flex flex-col items-center gap-2 text-center text-slate-600`}>
          <MessageCircle size={32} className="text-slate-300" />
          <div>WhatsApp is turned off. Set <span className="font-mono font-bold text-slate-800">WHATSAPP_ENABLED=true</span> in the API's environment and restart the API.</div>
        </div>
      )}

      {enabled && (status === 'QR' || status === 'CONNECTING' || (status === 'IDLE' && groups.length === 0)) && (
        <div className={`${card} p-6 flex flex-col md:flex-row items-center gap-8 justify-center`}>
          <div className="w-[270px] h-[270px] rounded-2xl border-2 border-dashed border-slate-200 flex items-center justify-center bg-slate-50">
            {status === 'QR' && st?.qr
              ? <img src={st.qr} alt="WhatsApp QR code" className="w-[250px] h-[250px] rounded-lg" />
              : (
                <span className="flex flex-col items-center gap-2 text-slate-400 text-center px-4">
                  {status === 'IDLE' ? <QrCode size={40} className="text-slate-300" /> : <Loader2 size={32} className="animate-spin text-slate-300" />}
                  {status === 'IDLE' ? 'Click Connect to show the QR code' : 'Getting the QR code…'}
                </span>
              )}
          </div>
          <div className="max-w-sm text-[13px] leading-relaxed text-slate-700">
            <div className="flex items-center gap-2 font-extrabold text-[15px] text-[#152847] mb-3">
              <QrCode size={18} /> Link a WhatsApp number
            </div>
            <ol className="space-y-2">
              {[
                <>Open <b>WhatsApp</b> on the phone</>,
                <>Tap <b>⋮ Menu</b> (Android) or <b>Settings</b> (iPhone)</>,
                <>Tap <b>Linked devices</b> → <b>Link a device</b></>,
                <>Point the phone at this QR code</>,
              ].map((t, i) => (
                <li key={i} className="flex items-start gap-2.5">
                  <span className="h-5 w-5 shrink-0 rounded-full bg-[#152847] text-white text-[11px] font-bold flex items-center justify-center">{i + 1}</span>
                  <span>{t}</span>
                </li>
              ))}
            </ol>
            <div className="mt-4 flex items-start gap-2 text-[12px] text-amber-800 bg-amber-50 border border-amber-200 rounded-xl p-2.5">
              <TriangleAlert size={14} className="mt-0.5 shrink-0" />
              <span>This uses WhatsApp Web, which WhatsApp does not officially allow: the number can be banned.
                Use a separate number added to the groups, not the owner's own number.</span>
            </div>
          </div>
        </div>
      )}

      {enabled && showSettings && settingsView}

      {enabled && !showSettings && (
        <>
          {/* Inbox */}
          {/* Desktop: list and chat side by side. Phone / tablet: the list, or the open chat (with a
              back button), one at a time — as WhatsApp does on a phone. */}
          <div className="flex gap-3 flex-1 lg:min-h-0 flex-col lg:flex-row">
            {/* Chat list */}
            <div className={`${card} lg:w-[380px] xl:w-[420px] lg:shrink-0 flex-col min-h-0 overflow-hidden ${open ? 'hidden lg:flex' : 'flex'}`}>
              <div className="p-3 border-b border-slate-100 flex flex-col gap-2">
                <div className="relative">
                  <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
                  <input value={search} onChange={e => setSearch(e.target.value)} placeholder="SEARCH NAME / NUMBER..."
                    className="w-full pl-8 pr-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs focus:outline-none focus:ring-2 focus:ring-emerald-200 focus:border-emerald-400" />
                </div>
                {st?.personalEnabled && (
                  <div className="flex p-0.5 bg-slate-100 rounded-full">
                    {([['all', 'All'], ['groups', 'Groups'], ['personal', '1-on-1']] as const).map(([k, label]) => (
                      <button key={k} type="button" onClick={() => setFilter(k)}
                        className={`flex-1 px-2 py-1 rounded-full font-bold transition-colors ${filter === k ? 'bg-[#152847] text-white shadow-sm' : 'text-slate-600 hover:text-slate-900'}`}>
                        {label}
                      </button>
                    ))}
                  </div>
                )}
                <label className="flex items-center gap-2 cursor-pointer text-slate-600">
                  <input type="checkbox" className={checkbox} checked={showHidden} onChange={e => setShowHidden(e.target.checked)} />
                  Show hidden chats
                </label>
              </div>
              <div className="overflow-y-auto flex-1 min-h-0 max-h-[calc(100dvh-16rem)] lg:max-h-none">
                {shownGroups.length === 0 ? (
                  <div className="py-12 flex flex-col items-center gap-2 text-slate-400">
                    <MessageCircle size={28} className="text-slate-300" />
                    {status === 'CONNECTED' ? 'No chats yet' : 'Connect a number to see its chats'}
                  </div>
                ) : shownGroups.map(g => {
                  const active = open?.jid === g.jid;
                  return (
                    <div key={g.jid} onClick={() => { setOpen(g); setReplyingTo(null); lastMsgId.current = 0; }}
                      className={`px-3 py-2.5 border-b border-slate-100 border-l-[3px] cursor-pointer transition-colors
                        ${active ? 'bg-slate-50 border-l-[#152847]' : 'border-l-transparent hover:bg-slate-50'}
                        ${!g.enabled || g.leftGroup ? 'opacity-60' : ''}`}>
                      <div className="flex items-center gap-3">
                        <Avatar url={g.avatarUrl} name={g.subject} isGroup={g.isGroup} size={38} />
                        <div className="flex-1 min-w-0">
                          <div className="flex items-center gap-2">
                            <span className="font-bold text-slate-900 truncate flex-1 flex items-center gap-1">
                              <span title={g.isGroup ? 'Group' : '1-on-1 chat'} className="text-slate-500 shrink-0">
                                {g.isGroup ? <Users size={12} /> : <User size={12} />}
                              </span>
                              <span className="truncate">{g.subject}</span>
                              {!g.enabled && <EyeOff size={11} className="text-slate-400 shrink-0" />}
                            </span>
                            <span className={`text-[10px] whitespace-nowrap ${g.unread > 0 ? 'text-[#0f6b4f] font-bold' : 'text-slate-400'}`}>{fmtTime(g.lastMessageAt)}</span>
                          </div>
                          <div className="flex items-center gap-2 mt-0.5">
                            <span className="text-slate-500 truncate flex-1">
                              {g.isGroup && g.leftGroup
                                ? 'Not a member any more'
                                : g.lastMessagePreview
                                  ? <Preview text={g.lastMessagePreview} />
                                  : (g.isGroup ? `${g.participants} members` : `+${phoneOfJid(g.jid)}`)}
                            </span>
                            {g.unread > 0 && (
                              <span className="min-w-[18px] h-[18px] px-1 bg-[#0f6b4f] text-white rounded-full text-[10px] font-bold flex items-center justify-center">{g.unread}</span>
                            )}
                          </div>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
              {/* Settings: account detail (status, Logout) and auto reply / shift entries / 1-on-1 */}
              <div className="shrink-0 border-t border-slate-100 px-3 py-2.5 flex items-center gap-2">
                <button type="button" onClick={openSettings} title="WhatsApp settings" aria-label="WhatsApp settings"
                  className="h-8 w-8 rounded-full bg-[#152847] text-white flex items-center justify-center hover:bg-[#1e3a64]">
                  <Settings size={15} />
                </button>
                {!topHidden && <span className="text-[11px] text-slate-500">Settings</span>}
              </div>
            </div>

            {/* Open chat */}
            <div className={`${card} flex-1 flex-col min-h-0 overflow-hidden ${open ? 'flex h-[calc(100dvh-3.5rem)] sm:h-[calc(100dvh-5rem)] lg:h-auto rounded-none sm:rounded-2xl' : 'hidden lg:flex'}`}>
              {!open ? (
                <div className="flex-1 flex flex-col items-center justify-center gap-2 text-slate-400">
                  <MessageCircle size={40} className="text-slate-300" />
                  Choose a chat
                </div>
              ) : (
                <>
                  <div className="bg-[#152847] text-white px-2 sm:px-4 py-2.5 flex items-center gap-2 sm:gap-2.5">
                    {/* Phone / tablet: back to the chat list */}
                    <button type="button" onClick={() => { setOpen(null); setReplyingTo(null); }}
                      className="lg:hidden p-1.5 -ml-0.5 rounded-full hover:bg-white/15" title="Back to chats" aria-label="Back to chats">
                      <ArrowLeft size={18} />
                    </button>
                    <Avatar url={openRow?.avatarUrl ?? open.avatarUrl} name={open.subject} isGroup={open.isGroup} size={32} />
                    <span className="flex-1 min-w-0">
                      <span className="font-bold text-[14px] truncate flex items-center gap-1.5">
                        {open.isGroup ? <Users size={14} className="shrink-0 opacity-80" /> : <User size={14} className="shrink-0 opacity-80" />}
                        <span className="truncate">{open.subject}</span>
                      </span>
                      <span className="sm:hidden block text-[10px] text-slate-300 truncate">
                        {open.isGroup ? `${open.participants} members` : (open.jid.endsWith('@s.whatsapp.net') ? `+${phoneOfJid(open.jid)}` : '1-on-1 chat')}
                      </span>
                      {open.isGroup && st?.entriesEnabled && (
                        <span className="hidden sm:block text-[10px] text-slate-300 truncate">Shift entry automation active</span>
                      )}
                    </span>
                    <span className="hidden sm:inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-white/10 text-[11px] font-semibold whitespace-nowrap">
                      {open.isGroup ? <><Users size={12} /> {open.participants} members</> : (open.jid.endsWith('@s.whatsapp.net') ? `+${phoneOfJid(open.jid)}` : '1-on-1 chat')}
                    </span>
                    {/* "Hide group / Hide chat" removed from here (a hidden group gets no shift entries or auto
                        reply, and was hidden by mistake). A chat hidden before still shows "Show in inbox". */}
                    {openRow?.enabled === false && (
                      <button type="button" onClick={() => toggleGroup(open)} title="Show in inbox"
                        className="inline-flex items-center gap-1 px-2 sm:px-2.5 py-1 rounded-full bg-white/10 hover:bg-white/20 text-[11px] font-semibold whitespace-nowrap">
                        <Eye size={12} /> <span className="hidden sm:inline">Show in inbox</span>
                      </button>
                    )}
                  </div>

                  <div className="flex-1 min-h-0 overflow-y-auto px-2.5 sm:px-4 py-3 space-y-2.5 bg-[#f4f6fa]"
                    style={{ backgroundImage: 'radial-gradient(#dfe4ec 1px, transparent 1px)', backgroundSize: '18px 18px' }}>
                    {messages.length === 0 && (
                      <div className="flex flex-col items-center gap-2 text-slate-400 py-10">
                        <MessageCircle size={28} className="text-slate-300" /> No messages yet
                      </div>
                    )}
                    {messages.map(m => {
                      // The CRM's shift-entry reply → coloured card; a party's entry message → numbers card
                      const shiftReply = m.fromMe && m.autoReply && m.sentByName === 'Shift entry' && m.kind === 'text' ? shiftReplyLook(m.body) : null;
                      const entryCard = !m.fromMe && m.entryStatus && m.kind === 'text' ? readEntryCard(m.body) : null;
                      return (
                      <div key={m.id} className={`flex ${m.fromMe ? 'justify-end' : 'justify-start'}`}>
                        <div className={`group relative max-w-[85%] sm:max-w-[75%] rounded-2xl px-3 py-2 shadow-sm border
                          ${shiftReply ? `${shiftReply.card} sm:min-w-[340px]` : m.fromMe ? 'bg-[#dcfce7] border-[#bbf7d0] rounded-tr-md' : 'bg-white border-slate-200 rounded-tl-md'}
                          ${entryCard ? 'sm:min-w-[300px]' : ''}`}>
                          {!m.fromMe && open.isGroup && (
                            <div className="text-[11px] font-bold text-[#0f6b4f] mb-0.5 flex items-center gap-2">
                              <span className="flex-1 min-w-0 truncate">
                                {m.senderName}{m.senderPhone && m.senderName !== m.senderPhone ? <span className="font-normal text-slate-400"> · +{m.senderPhone}</span> : null}
                              </span>
                              {entryCard && <span className="font-normal text-[10px] text-slate-400 whitespace-nowrap">{fmtTime(m.createdAt)}</span>}
                            </div>
                          )}
                          {shiftReply && (
                            <div className="flex items-center gap-2 mb-1.5">
                              <span className="flex-1 text-[10px] font-extrabold tracking-wide text-[#b45309] uppercase">Shift entry</span>
                              <span className={`px-2 py-0.5 rounded-full border text-[10px] font-bold ${shiftReply.pill}`}>{shiftReply.label}</span>
                            </div>
                          )}
                          {!shiftReply && m.fromMe && (m.sentByName || m.autoReply) && (
                            <div className="text-[10px] font-semibold text-[#0f6b4f]/80 mb-0.5">{m.autoReply ? (m.sentByName === 'Shift entry' ? 'Shift entry' : 'Auto reply') : m.sentByName}</div>
                          )}
                          {m.quotedBody && (shiftReply ? (
                            <div className="border-l-[3px] border-[#152847] bg-white rounded-lg px-2.5 py-1.5 mb-1.5 font-mono text-[10.5px] font-semibold text-slate-800 truncate">
                              {m.quotedBody.replace(/\s*\n\s*/g, ' ')}
                            </div>
                          ) : (
                            <div className="border-l-[3px] border-[#0f6b4f] bg-white/80 rounded-lg px-2 py-1 mb-1 text-[11px] text-slate-600 line-clamp-2">{m.quotedBody}</div>
                          ))}
                          {m.kind !== 'text' && (
                            <div className="flex items-center gap-1 text-[11px] text-slate-500"><KindIcon kind={m.kind} /> {KIND_NAME[m.kind] || m.kind}</div>
                          )}
                          {shiftReply ? (
                            <div className="flex items-start gap-2 text-[12.5px] leading-snug text-slate-900">
                              {shiftReply.icon}
                              <span className="whitespace-pre-wrap break-words">{stripLeadEmoji(m.body)}</span>
                            </div>
                          ) : entryCard ? (
                            <div title={m.body} className="mt-1 rounded-xl border border-slate-200 bg-[#f8fafc] p-2">
                              <div className="flex items-center gap-2 mb-1.5 px-0.5">
                                <span className="flex-1 font-extrabold text-[12px] text-[#152847] truncate">{entryCard.title}</span>
                                <span className="text-[10.5px] text-slate-500 font-mono whitespace-nowrap">
                                  {entryCard.nums.length} number{entryCard.nums.length === 1 ? '' : 's'} · ₹{fmtAmount(entryCard.total)}
                                </span>
                              </div>
                              <div className="grid grid-cols-2 sm:grid-cols-3 gap-1.5">
                                {entryCard.nums.map((x, i) => (
                                  <span key={i} className="bg-white border border-slate-200 rounded-lg px-2 py-1.5 text-center font-mono text-[12px] font-semibold text-slate-800">
                                    {x.n}={fmtAmount(x.a)}
                                  </span>
                                ))}
                              </div>
                            </div>
                          ) : (
                            m.body && <div className="whitespace-pre-wrap break-words text-[13px] leading-snug text-slate-900">{m.body}</div>
                          )}
                          <div className="flex items-center justify-end gap-1.5 mt-1 text-[10px] text-slate-400">
                            {m.status !== 'FAILED' && (
                              <button type="button" onClick={() => setReplyingTo(m)}
                                className="inline-flex lg:hidden lg:group-hover:inline-flex items-center gap-0.5 text-[#0f6b4f] font-bold mr-1">
                                <Reply size={11} /> Reply
                              </button>
                            )}
                            {!entryCard && <span>{fmtTime(m.createdAt)}</span>}
                            {m.fromMe && m.status === 'SENT' && <CheckCheck size={13} className="text-[#0f6b4f]" />}
                            {m.fromMe && (m.status === 'QUEUED' || m.status === 'SENDING') && <span title="Waiting to be sent"><Clock size={11} /></span>}
                          </div>
                          {!m.fromMe && m.entryStatus && ENTRY_BADGE[m.entryStatus] && (
                            <div className={`mt-1 px-2.5 py-1 rounded-full border text-[11px] font-semibold ${m.entryNote ? 'rounded-xl' : 'w-fit'} ${ENTRY_BADGE[m.entryStatus].cls}`}>
                              {ENTRY_BADGE[m.entryStatus].label}{m.entrySlip ? ` · ${m.entrySlip}` : ''}
                              {m.entryNote && <div className="font-normal whitespace-pre-wrap">{m.entryNote}</div>}
                            </div>
                          )}
                          {m.status === 'FAILED' && (
                            <div className="flex items-center gap-1 text-[11px] text-red-600 mt-0.5">
                              <TriangleAlert size={11} className="shrink-0" />
                              <span>Not sent{m.error ? `: ${m.error}` : ''}</span>
                              <button type="button" onClick={() => retry(m)} className="font-bold underline ml-1">Retry</button>
                            </div>
                          )}
                        </div>
                      </div>
                      );
                    })}
                    <div ref={listEndRef} />
                  </div>

                  <div className="shrink-0 border-t border-slate-100 px-2 sm:px-3 pt-2.5 pb-[max(0.625rem,env(safe-area-inset-bottom))] bg-white">
                    {replyingTo && (
                      <div className="flex items-center gap-2 mb-2 bg-slate-50 border border-slate-200 border-l-[3px] border-l-[#0f6b4f] rounded-lg px-2.5 py-1.5">
                        <Reply size={13} className="text-[#0f6b4f] shrink-0" />
                        <div className="flex-1 min-w-0">
                          <div className="text-[11px] font-bold text-[#0f6b4f]">Replying to {replyingTo.fromMe ? 'you' : replyingTo.senderName}</div>
                          <div className="text-[11px] text-slate-600 truncate">{replyingTo.body || KIND_NAME[replyingTo.kind] || replyingTo.kind}</div>
                        </div>
                        <button type="button" onClick={() => setReplyingTo(null)} className="text-slate-400 hover:text-slate-700 p-0.5" title="Cancel reply">
                          <X size={14} />
                        </button>
                      </div>
                    )}
                    <div className="flex items-end gap-2">
                      <textarea value={draft} onChange={e => setDraft(e.target.value)} rows={1} maxLength={4000}
                        onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(); } }}
                        disabled={open.isGroup && open.leftGroup}
                        placeholder={open.isGroup && open.leftGroup ? 'The linked number is not in this group any more' : 'Type a message… (Enter = send, Shift+Enter = new line)'}
                        className="flex-1 px-4 py-2.5 bg-slate-50 border border-slate-200 rounded-[20px] text-[13px] resize-none min-h-[40px] max-h-32
                          focus:outline-none focus:ring-2 focus:ring-emerald-200 focus:border-emerald-400 disabled:bg-slate-100" />
                      <button type="button" onClick={send} disabled={sending || !draft.trim() || (open.isGroup && open.leftGroup)}
                        aria-label="Send" className="inline-flex items-center gap-1.5 h-10 px-3 sm:px-5 bg-[#0f6b4f] hover:bg-[#0b5a42] text-white font-bold rounded-full shadow-sm disabled:opacity-50">
                        {sending ? <Loader2 size={14} className="animate-spin" /> : <Send size={14} />} <span className="hidden sm:inline">Send</span>
                      </button>
                    </div>
                    {status !== 'CONNECTED' && (
                      <div className="flex items-center gap-1 text-[11px] text-amber-700 mt-1.5">
                        <TriangleAlert size={11} /> Not connected: messages wait and go out once the number is connected again.
                      </div>
                    )}
                  </div>
                </>
              )}
            </div>
          </div>
        </>
      )}

      <ConfirmDialog
        open={confirmPersonal}
        title="Show 1-on-1 chats"
        message={'Also save and show the linked number\'s 1-on-1 (personal) chats?\nEvery person\'s messages to this number will be saved in the CRM, and every Admin / Developer can read them here.\n\nNew messages show from now on. To also load the recent older chats, Logout and scan the QR code again.'}
        okText="Show"
        busy={busy}
        onOk={() => { setConfirmPersonal(false); saveAutoReply({ personalEnabled: true }); }}
        onCancel={() => setConfirmPersonal(false)}
      />
      <ConfirmDialog
        open={confirmDelete !== null}
        title={confirmDelete === 'all' ? 'Delete all WhatsApp data' : 'Delete WhatsApp data'}
        message={(() => {
          const p = confirmDelete === 'all' ? delAllPreview : delPreview;
          const when = confirmDelete === 'all' ? 'every date' : delScope === 'day' ? delDay.split('-').reverse().join('-') : delMonth.split('-').reverse().join('-');
          const which = delChats === 'groups' ? 'groups' : delChats === 'personal' ? '1-on-1 chats' : 'all chats';
          return `Delete ${(p?.messages ?? 0).toLocaleString('en-IN')} saved messages (${which}, ${when}) from the CRM?\n`
            + (confirmDelete === 'all' ? `All ${(p?.chats ?? 0).toLocaleString('en-IN')} ${which} also leave the list (the linked number's groups come back at the next login).\n` : '')
            + 'Entry messages and shift-entry replies are kept. This cannot be undone. Nothing is deleted on WhatsApp.';
        })()}
        okText="Delete"
        okClassName="bg-red-600 hover:bg-red-700"
        busy={deleting}
        onOk={doDelete}
        onCancel={() => setConfirmDelete(null)}
      />
      <ConfirmDialog
        open={confirmLogout}
        title="Logout WhatsApp"
        message={'Unlink this WhatsApp number from the CRM?\nGroup messages stop coming in until a number is linked again by QR code. Messages already saved stay.'}
        okText="Logout"
        okClassName="bg-red-600 hover:bg-red-700"
        busy={busy}
        onOk={logout}
        onCancel={() => setConfirmLogout(false)}
      />
    </div>
  );
};
