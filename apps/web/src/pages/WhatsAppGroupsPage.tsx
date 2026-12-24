import React, { useCallback, useEffect, useRef, useState } from 'react';
import { toast } from 'react-toastify';
import { apiRequest } from '../api/client.js';
import { ConfirmDialog } from '../components/ConfirmDialog.js';
import {
  ArrowLeft, Camera, ChartBar, Check, CheckCheck, Clock, Contact, Eye, EyeOff, FileText, Link2, Loader2, LogOut, MapPin,
  MessageCircle, Mic, Music, QrCode, Reply, Search, Send, Smartphone, Sticker, TriangleAlert, User, Users, Video, X,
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
}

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
  const autoTextTouched = useRef(false);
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

  const saveAutoReply = async (patch: { autoReplyEnabled?: boolean; autoReplyText?: string; personalEnabled?: boolean }) => {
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
  const checkbox = 'h-3.5 w-3.5 rounded accent-[#0f6b4f] cursor-pointer';

  return (
    <div className={`min-h-full bg-[#f3f5f9] flex flex-col gap-3 text-slate-800 font-sans text-xs ${open ? 'p-0 sm:p-3 lg:p-4' : 'p-2 sm:p-3 lg:p-4'}`}>
      {/* Top: two cards with space between — status + Logout on the left, settings on the right */}
      {/* Phone / tablet: hidden while a chat is open (the chat takes the screen, like WhatsApp) */}
      <div className={`flex-wrap items-stretch gap-2 sm:gap-3 ${open ? 'hidden lg:flex' : 'flex'}`}>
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
        {/* Auto reply + 1-on-1 setting (its own card; goes under the status card on a narrow screen) */}
        {enabled && (
          <div className={`${card} w-full sm:w-auto px-3 sm:px-4 py-2.5 flex flex-wrap items-center gap-x-3 gap-y-2`}>
            <label className="flex items-center gap-2 cursor-pointer font-bold text-slate-800"
              title="Sent as a reply to the message, from the linked number.">
              <input type="checkbox" className={checkbox} checked={!!st?.autoReplyEnabled} onChange={e => saveAutoReply({ autoReplyEnabled: e.target.checked })} />
              Auto reply to every new group message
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

      {enabled && (
        <>
          {/* Inbox */}
          {/* Desktop: list and chat side by side. Phone / tablet: the list, or the open chat (with a
              back button), one at a time — as WhatsApp does on a phone. */}
          <div className="flex gap-3 flex-1 lg:min-h-[520px] flex-col lg:flex-row">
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
              <div className="overflow-y-auto flex-1 max-h-[calc(100dvh-16rem)] lg:max-h-[640px]">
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
                    </span>
                    <span className="hidden sm:inline px-2.5 py-0.5 rounded-full bg-white/10 text-[11px] font-semibold whitespace-nowrap">
                      {open.isGroup ? `${open.participants} members` : (open.jid.endsWith('@s.whatsapp.net') ? `+${phoneOfJid(open.jid)}` : '1-on-1 chat')}
                    </span>
                    <button type="button" onClick={() => toggleGroup(open)}
                      title={openRow?.enabled === false ? 'Show in inbox' : (open.isGroup ? 'Hide group' : 'Hide chat')}
                      className="inline-flex items-center gap-1 px-2 sm:px-2.5 py-1 sm:py-0.5 rounded-full bg-white/10 hover:bg-white/20 text-[11px] font-semibold whitespace-nowrap">
                      {openRow?.enabled === false
                        ? <><Eye size={12} /> <span className="hidden sm:inline">Show in inbox</span></>
                        : <><EyeOff size={12} /> <span className="hidden sm:inline">{open.isGroup ? 'Hide group' : 'Hide chat'}</span></>}
                    </button>
                  </div>

                  <div className="flex-1 min-h-0 overflow-y-auto px-2.5 sm:px-4 py-3 space-y-2.5 lg:max-h-[540px] bg-[#f4f6fa]"
                    style={{ backgroundImage: 'radial-gradient(#dfe4ec 1px, transparent 1px)', backgroundSize: '18px 18px' }}>
                    {messages.length === 0 && (
                      <div className="flex flex-col items-center gap-2 text-slate-400 py-10">
                        <MessageCircle size={28} className="text-slate-300" /> No messages yet
                      </div>
                    )}
                    {messages.map(m => (
                      <div key={m.id} className={`flex ${m.fromMe ? 'justify-end' : 'justify-start'}`}>
                        <div className={`group relative max-w-[85%] sm:max-w-[75%] rounded-2xl px-3 py-2 shadow-sm border
                          ${m.fromMe ? 'bg-[#dcfce7] border-[#bbf7d0] rounded-tr-md' : 'bg-white border-slate-200 rounded-tl-md'}`}>
                          {!m.fromMe && open.isGroup && (
                            <div className="text-[11px] font-bold text-[#0f6b4f] mb-0.5">
                              {m.senderName}{m.senderPhone && m.senderName !== m.senderPhone ? <span className="font-normal text-slate-400"> · +{m.senderPhone}</span> : null}
                            </div>
                          )}
                          {m.fromMe && (m.sentByName || m.autoReply) && (
                            <div className="text-[10px] font-semibold text-[#0f6b4f]/80 mb-0.5">{m.autoReply ? 'Auto reply' : m.sentByName}</div>
                          )}
                          {m.quotedBody && (
                            <div className="border-l-[3px] border-[#0f6b4f] bg-white/80 rounded-lg px-2 py-1 mb-1 text-[11px] text-slate-600 line-clamp-2">{m.quotedBody}</div>
                          )}
                          {m.kind !== 'text' && (
                            <div className="flex items-center gap-1 text-[11px] text-slate-500"><KindIcon kind={m.kind} /> {KIND_NAME[m.kind] || m.kind}</div>
                          )}
                          {m.body && <div className="whitespace-pre-wrap break-words text-[13px] leading-snug text-slate-900">{m.body}</div>}
                          <div className="flex items-center justify-end gap-1.5 mt-1 text-[10px] text-slate-400">
                            {m.status !== 'FAILED' && (
                              <button type="button" onClick={() => setReplyingTo(m)}
                                className="inline-flex lg:hidden lg:group-hover:inline-flex items-center gap-0.5 text-[#0f6b4f] font-bold mr-1">
                                <Reply size={11} /> Reply
                              </button>
                            )}
                            <span>{fmtTime(m.createdAt)}</span>
                            {m.fromMe && m.status === 'SENT' && <CheckCheck size={13} className="text-[#0f6b4f]" />}
                            {m.fromMe && (m.status === 'QUEUED' || m.status === 'SENDING') && <span title="Waiting to be sent"><Clock size={11} /></span>}
                          </div>
                          {m.status === 'FAILED' && (
                            <div className="flex items-center gap-1 text-[11px] text-red-600 mt-0.5">
                              <TriangleAlert size={11} className="shrink-0" />
                              <span>Not sent{m.error ? `: ${m.error}` : ''}</span>
                              <button type="button" onClick={() => retry(m)} className="font-bold underline ml-1">Retry</button>
                            </div>
                          )}
                        </div>
                      </div>
                    ))}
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
                        className="flex-1 px-3.5 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-[13px] resize-none min-h-[40px] max-h-32
                          focus:outline-none focus:ring-2 focus:ring-emerald-200 focus:border-emerald-400 disabled:bg-slate-100" />
                      <button type="button" onClick={send} disabled={sending || !draft.trim() || (open.isGroup && open.leftGroup)}
                        aria-label="Send" className="inline-flex items-center gap-1.5 h-10 px-3 sm:px-4 bg-[#0f6b4f] hover:bg-[#0b5a42] text-white font-bold rounded-xl shadow-sm disabled:opacity-50">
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
