import React, { useCallback, useEffect, useRef, useState } from 'react';
import { toast } from 'react-toastify';
import { apiRequest, BASE_URL } from '../api/client.js';
import { ConfirmDialog } from '../components/ConfirmDialog.js';

// Admin Reports → Chat Users. The parties (ledgers) as chat-app users: online / last seen,
// pending entries, unread messages, and the chat with each one. Chat ON/OFF, Reset Password
// (next login uses the ledger's own Ledger Update password again) and Logout act on the chat
// app only — the ledger itself (Ledgers page) is not changed.

interface ChatUserRow {
  ledgerId: number;
  partyName: string;
  userName: string;
  isLocked: boolean;
  chatEnabled: boolean;
  mustChangePassword: boolean;
  hasLoggedIn: boolean;
  isOnline: boolean;
  lastSeenAt: string | null;
  device: string | null;
  unread: number;
  pending: number;
  lastMessageAt: string | null;
}
// editedAt / deletedAt: the user changed its message before an admin read it; originalBody = its
// text before the first edit (a deleted message keeps its text in body)
interface ChatMessage {
  id: number; sender: 'USER' | 'ADMIN'; senderName: string; body: string; createdAt: string; readAt: string | null;
  editedAt?: string | null; deletedAt?: string | null; originalBody?: string;
  // Reply: the message this one answers
  replyTo?: { id: number; sender: 'USER' | 'ADMIN'; senderName: string; body: string; deleted: boolean } | null;
  // Voice message: a signed link to play it
  kind?: 'text' | 'voice' | 'image';
  voice?: { url: string; durationMs: number } | null;
  // Photo message: a signed link to the picture
  image?: { url: string; width: number | null; height: number | null } | null;
}

const VOICE_MAX_MS = 120_000;
const fmtDur = (ms: number) => { const s = Math.max(0, Math.round(ms / 1000)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
const blobToBase64 = (b: Blob) => new Promise<string>((resolve, reject) => {
  const r = new FileReader();
  r.onload = () => resolve(String(r.result).replace(/^data:[^,]*,/, ''));
  r.onerror = () => reject(r.error);
  r.readAsDataURL(b);
});

// A photo chosen on the computer is made smaller (1280 px JPEG) before it is sent, like in the app
const IMAGE_MAX_BYTES = 1_400_000;
const shrinkImage = (file: File) => new Promise<string>((resolve, reject) => {
  const url = URL.createObjectURL(file);
  const img = new Image();
  img.onload = () => {
    URL.revokeObjectURL(url);
    for (const [side, q] of [[1280, 0.75], [1024, 0.6], [800, 0.5]] as const) {
      const s = Math.min(1, side / Math.max(img.naturalWidth, img.naturalHeight));
      const c = document.createElement('canvas');
      c.width = Math.max(1, Math.round(img.naturalWidth * s));
      c.height = Math.max(1, Math.round(img.naturalHeight * s));
      const ctx = c.getContext('2d');
      if (!ctx) { reject(new Error('Photo could not be read')); return; }
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, c.width, c.height);
      ctx.drawImage(img, 0, 0, c.width, c.height);
      const b64 = c.toDataURL('image/jpeg', q).replace(/^data:[^,]*,/, '');
      if (b64.length * 0.75 <= IMAGE_MAX_BYTES) { resolve(b64); return; }
    }
    reject(new Error('This photo is too large to send'));
  };
  img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('This file is not a photo')); };
  img.src = url;
});

const fmtTime = (iso: string | null) => {
  if (!iso) return '-';
  const d = new Date(iso);
  return `${String(d.getDate()).padStart(2, '0')}-${String(d.getMonth() + 1).padStart(2, '0')}-${d.getFullYear()} ${d.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', hour12: true })}`;
};

export const ChatUsersPage: React.FC = () => {
  const [rows, setRows] = useState<ChatUserRow[]>([]);
  const [search, setSearch] = useState('');
  const [onlyActive, setOnlyActive] = useState(true);
  const [loading, setLoading] = useState(false);
  const [open, setOpen] = useState<ChatUserRow | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [draft, setDraft] = useState('');
  // Reply: the user's / admin's message being answered (Send sends it as a reply)
  const [replyingTo, setReplyingTo] = useState<ChatMessage | null>(null);
  const [sending, setSending] = useState(false);
  const [confirming, setConfirming] = useState<{ u: ChatUserRow; kind: 'toggle' | 'reset' | 'logout' } | null>(null);
  const [acting, setActing] = useState(false);
  const listEndRef = useRef<HTMLDivElement | null>(null);
  // Voice message recorded in the browser (microphone): 🎤 starts, ■ sends, ✕ drops it
  const [recMs, setRecMs] = useState<number | null>(null);
  const recRef = useRef<{ mr: MediaRecorder; stream: MediaStream; chunks: Blob[]; started: number; timer: number; cancelled: boolean } | null>(null);
  // Photo: 📷 opens the file chooser; the picture is sent right away (as a reply, if replying)
  const fileRef = useRef<HTMLInputElement | null>(null);

  const load = useCallback(async (quiet = false) => {
    if (!quiet) setLoading(true);
    try {
      const p = new URLSearchParams();
      if (search.trim()) p.set('search', search.trim());
      if (onlyActive) p.set('onlyActive', 'true');
      const res = await apiRequest<ChatUserRow[]>(`/chat-admin/users?${p.toString()}`);
      setRows(res.data || []);
    } catch (err: any) {
      if (!quiet) toast.error(err.message || 'Failed to load chat users');
    } finally {
      if (!quiet) setLoading(false);
    }
  }, [search, onlyActive]);

  useEffect(() => { load(); }, [onlyActive]); // eslint-disable-line react-hooks/exhaustive-deps

  const loadMessages = useCallback(async (ledgerId: number) => {
    try {
      const res = await apiRequest<ChatMessage[]>(`/chat-admin/users/${ledgerId}/messages`);
      setMessages(res.data || []);
    } catch (err: any) {
      toast.error(err.message || 'Failed to load messages');
    }
  }, []);

  // Live updates (WebSocket /chat-admin/ws): a user's message / entry shows right away. While it is
  // connected the 10 s refresh below slows to 60 s (kept as a backup, and for online status).
  const [live, setLive] = useState(false);
  const liveHandler = useRef<(ev: { type: string; ledgerId: number; sender?: string }) => void>(() => undefined);
  // "typing…": users typing right now (ledgerId → shown until), from the live connection
  const [typing, setTyping] = useState<Record<number, number>>({});
  const typingTimers = useRef(new Map<number, number>());
  const setUserTyping = (ledgerId: number, on: boolean) => {
    window.clearTimeout(typingTimers.current.get(ledgerId));
    typingTimers.current.delete(ledgerId);
    setTyping(t => {
      if (!on && !(ledgerId in t)) return t;
      const next = { ...t };
      if (on) next[ledgerId] = Date.now() + 5000; else delete next[ledgerId];
      return next;
    });
    // the app repeats the signal every ~3 s while typing: no signal for 5 s = stopped
    if (on) typingTimers.current.set(ledgerId, window.setTimeout(() => setUserTyping(ledgerId, false), 5000));
  };
  useEffect(() => () => { typingTimers.current.forEach(t => window.clearTimeout(t)); }, []);
  useEffect(() => {
    let ws: WebSocket | null = null;
    let closed = false;
    let tries = 0;
    let retry: number | undefined;
    const again = () => {
      if (closed) return;
      tries += 1;
      retry = window.setTimeout(connect, Math.min(30000, 2000 * tries));
    };
    const connect = async () => {
      if (closed || typeof WebSocket === 'undefined') return;
      try {
        const res = await apiRequest<{ ticket: string }>('/chat-admin/ws-ticket', { method: 'POST' });
        if (closed || !res.data?.ticket) { again(); return; }
        const u = new URL(BASE_URL, window.location.href);
        u.protocol = u.protocol === 'https:' ? 'wss:' : 'ws:';
        u.pathname = `${u.pathname.replace(/\/+$/, '')}/chat-admin/ws`;
        u.search = `?ticket=${encodeURIComponent(res.data.ticket)}`;
        ws = new WebSocket(u.toString());
        ws.onopen = () => { tries = 0; setLive(true); };
        ws.onmessage = (e) => {
          try {
            const ev = JSON.parse(String(e.data));
            if (ev?.type === 'typing' && ev.sender === 'USER' && Number.isInteger(ev.ledgerId)) setUserTyping(ev.ledgerId, true);
            else if (ev?.type === 'message' || ev?.type === 'entry') liveHandler.current(ev);
          } catch { /* ignore */ }
        };
        ws.onclose = () => { ws = null; setLive(false); again(); };
      } catch {
        again();
      }
    };
    void connect();
    return () => {
      closed = true;
      window.clearTimeout(retry);
      if (ws) { ws.onclose = null; ws.close(); }
    };
  }, []);

  // several events close together (e.g. 5 quick messages) → one refresh
  const liveTimer = useRef<number | undefined>(undefined);
  const liveLedgers = useRef(new Set<number>());
  liveHandler.current = (ev) => {
    // the user's message arrived: no longer "typing"
    if (ev.type === 'message' && ev.sender === 'USER') setUserTyping(ev.ledgerId, false);
    liveLedgers.current.add(ev.ledgerId);
    window.clearTimeout(liveTimer.current);
    liveTimer.current = window.setTimeout(() => {
      const ids = liveLedgers.current;
      liveLedgers.current = new Set();
      load(true);
      if (open && ids.has(open.ledgerId)) loadMessages(open.ledgerId);
    }, 300);
  };
  useEffect(() => () => window.clearTimeout(liveTimer.current), []);

  // Open chat and the list refresh every 10 s (new messages / online status); 60 s while live
  useEffect(() => {
    const t = window.setInterval(() => {
      load(true);
      if (open) loadMessages(open.ledgerId);
    }, live ? 60000 : 10000);
    return () => window.clearInterval(t);
  }, [load, loadMessages, open, live]);

  // also when "typing…" shows at the bottom of the open chat
  const openTyping = !!(open && typing[open.ledgerId]);
  useEffect(() => { listEndRef.current?.scrollIntoView({ block: 'end' }); }, [messages, openTyping]);

  const openChat = (u: ChatUserRow) => {
    setOpen(u);
    setMessages([]);
    setDraft('');
    setReplyingTo(null);
    loadMessages(u.ledgerId).then(() => load(true));
  };

  // Esc closes the chat popup
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(null); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open]);

  const stopTracks = () => {
    const r = recRef.current;
    if (!r) return;
    window.clearInterval(r.timer);
    r.stream.getTracks().forEach(t => t.stop());
  };

  const startVoice = async () => {
    if (!open || recRef.current || sending) return;
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
      toast.error('Voice recording is not supported in this browser');
      return;
    }
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch {
      toast.error('Microphone is not allowed. Please allow it for this site.');
      return;
    }
    const mime = MediaRecorder.isTypeSupported('audio/webm') ? 'audio/webm' : MediaRecorder.isTypeSupported('audio/mp4') ? 'audio/mp4' : '';
    const mr = new MediaRecorder(stream, mime ? { mimeType: mime, audioBitsPerSecond: 48000 } : { audioBitsPerSecond: 48000 });
    const ledgerId = open.ledgerId;
    const replyId = replyingTo?.id;
    const rec = { mr, stream, chunks: [] as Blob[], started: Date.now(), timer: 0, cancelled: false };
    mr.ondataavailable = e => { if (e.data.size > 0) rec.chunks.push(e.data); };
    mr.onstop = async () => {
      stopTracks();
      recRef.current = null;
      setRecMs(null);
      const durationMs = Math.min(Date.now() - rec.started, VOICE_MAX_MS);
      if (rec.cancelled) return;
      if (durationMs < 700) { toast.info('Too short — record a little longer'); return; }
      setSending(true);
      try {
        const audio = await blobToBase64(new Blob(rec.chunks, { type: mr.mimeType || 'audio/webm' }));
        await apiRequest(`/chat-admin/users/${ledgerId}/messages/voice`, {
          method: 'POST',
          body: JSON.stringify(replyId ? { audio, durationMs, replyToId: replyId } : { audio, durationMs }),
        });
        setReplyingTo(null);
        await loadMessages(ledgerId);
      } catch (err: any) {
        toast.error(err.message || 'Voice message not sent');
      } finally {
        setSending(false);
      }
    };
    rec.timer = window.setInterval(() => {
      const ms = Date.now() - rec.started;
      setRecMs(ms);
      if (ms >= VOICE_MAX_MS && mr.state === 'recording') mr.stop();
    }, 250);
    recRef.current = rec;
    setRecMs(0);
    mr.start(1000);
  };

  const finishVoice = (cancel: boolean) => {
    const r = recRef.current;
    if (!r) return;
    r.cancelled = cancel;
    if (r.mr.state !== 'inactive') r.mr.stop(); else { stopTracks(); recRef.current = null; setRecMs(null); }
  };

  // closing the chat / leaving the page drops a recording in progress
  useEffect(() => () => { if (recRef.current) { recRef.current.cancelled = true; if (recRef.current.mr.state !== 'inactive') recRef.current.mr.stop(); } }, [open?.ledgerId]);

  const send = async () => {
    if (!open || !draft.trim() || sending) return;
    setSending(true);
    try {
      await apiRequest(`/chat-admin/users/${open.ledgerId}/messages`, {
        method: 'POST',
        body: JSON.stringify(replyingTo ? { body: draft.trim(), replyToId: replyingTo.id } : { body: draft.trim() }),
      });
      setDraft('');
      setReplyingTo(null);
      await loadMessages(open.ledgerId);
    } catch (err: any) {
      toast.error(err.message || 'Message not sent');
    } finally {
      setSending(false);
    }
  };

  const sendPhoto = async (file: File | undefined) => {
    if (!open || !file || sending) return;
    if (!file.type.startsWith('image/')) { toast.error('Please choose a photo (JPG / PNG)'); return; }
    const ledgerId = open.ledgerId;
    const replyId = replyingTo?.id;
    setSending(true);
    try {
      const image = await shrinkImage(file);
      await apiRequest(`/chat-admin/users/${ledgerId}/messages/image`, {
        method: 'POST',
        body: JSON.stringify(replyId ? { image, replyToId: replyId } : { image }),
      });
      setReplyingTo(null);
      await loadMessages(ledgerId);
    } catch (err: any) {
      toast.error(err.message || 'Photo not sent');
    } finally {
      setSending(false);
    }
  };

  // Enable/Disable, Reset Pwd, Logout: asked first in the in-page popup (OK / Cancel)
  const act = (u: ChatUserRow, kind: 'toggle' | 'reset' | 'logout') => setConfirming({ u, kind });

  const confirmText = (c: { u: ChatUserRow; kind: 'toggle' | 'reset' | 'logout' }) => c.kind === 'toggle'
    ? `${c.u.chatEnabled ? 'Disable' : 'Enable'} chat app for ${c.u.partyName}?`
    : c.kind === 'reset'
      ? `Reset chat password of ${c.u.partyName}?\nNext login will use the ledger's own password (Ledger Update → Password).`
      : `Log ${c.u.partyName} out of the chat app?`;

  const doAct = async () => {
    if (!confirming || acting) return;
    const { u, kind } = confirming;
    setActing(true);
    try {
      if (kind === 'toggle') {
        await apiRequest(`/chat-admin/users/${u.ledgerId}`, { method: 'PATCH', body: JSON.stringify({ chatEnabled: !u.chatEnabled }) });
      } else {
        await apiRequest(`/chat-admin/users/${u.ledgerId}/${kind === 'reset' ? 'reset-password' : 'logout'}`, { method: 'POST' });
      }
      toast.success('Done');
      load(true);
    } catch (err: any) {
      toast.error(err.message || 'Failed');
    } finally {
      setActing(false);
      setConfirming(null);
    }
  };

  const th = 'py-2 px-2.5 border-r border-[#223b63]';
  const td = 'py-1.5 px-2.5 border-r border-slate-200';

  return (
    <div className="min-h-full bg-[#eaedf2] p-2.5 sm:p-3 flex flex-col text-slate-800 font-sans text-xs">
      <div className="bg-white border border-slate-300 rounded-xl md:rounded-md shadow-sm md:shadow-xs p-3 md:px-3 md:py-2 mb-2.5 grid grid-cols-2 md:flex md:flex-wrap items-center gap-2">
        <span className="col-span-2 font-extrabold md:font-bold text-[17px] md:text-sm text-[#152847] md:text-slate-900 md:mr-2">Chat Users</span>
        <label className="col-span-2 flex flex-col md:contents gap-1">
          <span className="md:hidden text-[11px] font-semibold text-slate-500">Search</span>
          <input value={search} onChange={e => setSearch(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') load(); }}
            placeholder="SEARCH PARTY / USERNAME..." className="px-2.5 md:px-2 py-2 md:py-1 border border-slate-300 rounded-lg md:rounded text-xs w-full md:w-56" />
        </label>
        <label className="col-span-2 flex items-center gap-1.5 md:ml-2 cursor-pointer md:order-last">
          <input type="checkbox" checked={onlyActive} onChange={e => setOnlyActive(e.target.checked)} />
          Only users who have used the app
        </label>
        <button type="button" onClick={() => load()} className="col-span-2 w-full md:w-auto px-3 py-2.5 md:py-1 bg-[#0d9488] hover:bg-[#0f766e] text-white font-bold rounded-xl md:rounded">Search</button>
        {!loading && (
          <div className="col-span-2 md:hidden flex flex-wrap gap-1.5">
            <span className="px-2 py-1 rounded-full bg-[#f1f4fa] text-[#152847] text-[11px] font-bold">Users {rows.length}</span>
            <span className="px-2 py-1 rounded-full bg-emerald-50 text-emerald-700 text-[11px] font-bold">Online {rows.filter(r => r.isOnline).length}</span>
            <span className="px-2 py-1 rounded-full bg-amber-50 text-amber-700 text-[11px] font-bold">Pending {rows.reduce((s, r) => s + (r.pending || 0), 0)}</span>
            <span className="px-2 py-1 rounded-full bg-red-50 text-red-700 text-[11px] font-bold">Unread {rows.reduce((s, r) => s + (r.unread || 0), 0)}</span>
          </div>
        )}
      </div>

      <div className="flex gap-2.5 flex-1 min-h-0 flex-col lg:flex-row">
        {/* Phone: a card per user */}
        <div className="md:hidden space-y-2">
          {loading ? (
            <div className="rounded-xl border border-slate-200 bg-white shadow-sm py-10 text-center text-slate-400">Loading...</div>
          ) : rows.length === 0 ? (
            <div className="rounded-xl border border-slate-200 bg-white shadow-sm py-10 text-center text-slate-400">No chat users found.</div>
          ) : rows.map((u, i) => (
            <div key={u.ledgerId} className={`rounded-xl border shadow-sm p-3 ${open?.ledgerId === u.ledgerId ? 'border-blue-300 bg-blue-50' : 'border-slate-200 bg-white'}`}>
              <div className="flex items-start gap-2">
                <span className="h-5 min-w-6 px-1.5 rounded-md bg-[#152847] text-white text-[10px] font-bold font-mono flex items-center justify-center shrink-0">{i + 1}</span>
                <div className="flex-1 min-w-0">
                  <div className="font-bold text-[13px] text-slate-900 break-words">
                    {u.partyName}
                    {u.isLocked && <span className="ml-1.5 px-1.5 py-0.5 rounded bg-red-100 text-red-700 text-[9px] align-middle">LOCKED</span>}
                  </div>
                  <div className="font-mono text-[11px] text-slate-500 break-all">{u.userName}</div>
                  {typing[u.ledgerId] && <div className="text-[10px] italic text-emerald-600">typing…</div>}
                </div>
                <span className={`shrink-0 px-2 py-0.5 rounded-full text-[10px] font-bold ${u.chatEnabled ? 'bg-[#00897b] text-white' : 'bg-red-600 text-white'}`}>
                  Chat {u.chatEnabled ? 'ON' : 'OFF'}
                </span>
              </div>
              <div className="grid grid-cols-3 gap-1.5 mt-2">
                <div className="rounded-lg px-2 py-1.5 bg-[#f1f4fa]">
                  <div className="text-[9px] font-semibold text-slate-500 uppercase">Status</div>
                  {u.isOnline
                    ? <div className="text-[11px] font-bold text-emerald-700">● Online</div>
                    : <div className="text-[11px] text-slate-500">{u.hasLoggedIn ? '○ Offline' : 'Never logged in'}</div>}
                </div>
                <div className="rounded-lg px-2 py-1.5 bg-[#f1f4fa]">
                  <div className="text-[9px] font-semibold text-slate-500 uppercase">Last Seen</div>
                  <div className="text-[11px] text-slate-700 break-words">{fmtTime(u.lastSeenAt)}</div>
                </div>
                <div className="rounded-lg px-2 py-1.5 bg-[#f1f4fa]">
                  <div className="text-[9px] font-semibold text-slate-500 uppercase">Pending</div>
                  <div className={`text-[13px] font-bold ${u.pending ? 'text-amber-700' : 'text-slate-400'}`}>{u.pending}</div>
                </div>
              </div>
              <div className="grid grid-cols-2 gap-1.5 mt-2.5 pt-2.5 border-t border-slate-200/80">
                <button type="button" onClick={() => openChat(u)} className="relative py-2 bg-[#1d4ed8] hover:bg-[#1e40af] text-white font-bold rounded-lg">
                  Chat
                  {u.unread > 0 && <span className="absolute -top-1.5 -right-1.5 bg-red-600 text-white rounded-full text-[9px] px-1.5">{u.unread}</span>}
                </button>
                <button type="button" onClick={() => act(u, 'toggle')} className="py-2 bg-slate-600 hover:bg-slate-700 text-white font-bold rounded-lg">
                  {u.chatEnabled ? 'Disable' : 'Enable'}
                </button>
                <button type="button" onClick={() => act(u, 'reset')} className="py-2 bg-amber-600 hover:bg-amber-700 text-white font-bold rounded-lg">Reset Pwd</button>
                <button type="button" onClick={() => act(u, 'logout')} className="py-2 bg-[#dc2626] hover:bg-[#b91c1c] text-white font-bold rounded-lg">Logout</button>
              </div>
            </div>
          ))}
        </div>

        <div className="hidden md:block bg-white rounded-md shadow-sm border border-slate-300 overflow-hidden flex-1">
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs border-collapse">
              <thead>
                <tr className="bg-[#152847] text-white font-bold text-[11px] whitespace-nowrap">
                  <th className={`${th} w-10 text-center`}>Sr</th>
                  <th className={th}>Party</th>
                  <th className={th}>UserName</th>
                  <th className={`${th} text-center`}>Status</th>
                  <th className={th}>Last Seen</th>
                  <th className={`${th} text-center`}>Pending</th>
                  <th className={`${th} text-center`}>Chat App</th>
                  <th className="py-2 px-2.5 text-center">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200">
                {loading ? (
                  <tr><td colSpan={8} className="py-12 text-center text-slate-400">Loading...</td></tr>
                ) : rows.length === 0 ? (
                  <tr><td colSpan={8} className="py-12 text-center text-slate-400">No chat users found.</td></tr>
                ) : rows.map((u, i) => (
                  <tr key={u.ledgerId} className={`hover:bg-slate-50 ${open?.ledgerId === u.ledgerId ? 'bg-blue-50' : ''}`}>
                    <td className={`${td} text-center font-mono text-slate-500`}>{i + 1}</td>
                    <td className={`${td} font-bold text-slate-900 whitespace-nowrap`}>
                      {u.partyName}
                      {u.isLocked && <span className="ml-1.5 px-1.5 py-0.5 rounded bg-red-100 text-red-700 text-[9px]">LOCKED</span>}
                      {typing[u.ledgerId] && <span className="ml-1.5 text-[10px] font-normal italic text-emerald-600">typing…</span>}
                    </td>
                    <td className={`${td} font-mono`}>{u.userName}</td>
                    <td className={`${td} text-center whitespace-nowrap`}>
                      {u.isOnline
                        ? <span className="text-emerald-700 font-bold">● Online</span>
                        : <span className="text-slate-400">{u.hasLoggedIn ? '○ Offline' : 'Never logged in'}</span>}
                    </td>
                    <td className={`${td} whitespace-nowrap`}>{fmtTime(u.lastSeenAt)}</td>
                    <td className={`${td} text-center font-bold ${u.pending ? 'text-amber-700' : 'text-slate-400'}`}>{u.pending}</td>
                    <td className={`${td} text-center`}>
                      <span className={`inline-block px-2 py-0.5 rounded text-[10px] font-bold ${u.chatEnabled ? 'bg-[#00897b] text-white' : 'bg-red-600 text-white'}`}>
                        {u.chatEnabled ? 'ON' : 'OFF'}
                      </span>
                    </td>
                    <td className="py-1.5 px-2.5 whitespace-nowrap text-center">
                      <div className="flex gap-1 justify-center">
                        <button type="button" onClick={() => openChat(u)} className="relative px-2 py-1 bg-[#1d4ed8] hover:bg-[#1e40af] text-white font-bold rounded">
                          Chat
                          {u.unread > 0 && <span className="absolute -top-1.5 -right-1.5 bg-red-600 text-white rounded-full text-[9px] px-1.5">{u.unread}</span>}
                        </button>
                        <button type="button" onClick={() => act(u, 'toggle')} className="px-2 py-1 bg-slate-600 hover:bg-slate-700 text-white font-bold rounded">
                          {u.chatEnabled ? 'Disable' : 'Enable'}
                        </button>
                        <button type="button" onClick={() => act(u, 'reset')} className="px-2 py-1 bg-amber-600 hover:bg-amber-700 text-white font-bold rounded">Reset Pwd</button>
                        <button type="button" onClick={() => act(u, 'logout')} className="px-2 py-1 bg-[#dc2626] hover:bg-[#b91c1c] text-white font-bold rounded">Logout</button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>

        {/* Chat opens as a popup over the page (click outside / Esc / × closes it) */}
        {open && (
          <div className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-1.5 sm:p-3"
            onMouseDown={e => { if (e.target === e.currentTarget) setOpen(null); }}>
          <div role="dialog" aria-modal="true" aria-label={`Chat with ${open.partyName}`}
            className="bg-white rounded-lg shadow-2xl border border-slate-300 w-full max-w-[560px] h-[92dvh] sm:h-[85vh] flex flex-col">
            <div className="bg-[#152847] text-white px-3 py-2 rounded-t-md flex items-center">
              <div className="font-bold">{open.partyName} <span className="font-mono font-normal text-[10px] opacity-80">({open.userName})</span></div>
              <span title={live ? 'New messages show right away' : 'Refreshing every 10 seconds'}
                className={`ml-2 text-[9px] font-bold ${live ? 'text-emerald-300' : 'text-slate-300'}`}>
                {live ? '● LIVE' : '○ 10s'}
              </span>
              {typing[open.ledgerId] && <span className="ml-2 text-[10px] italic text-emerald-300">typing…</span>}
              <button type="button" onClick={() => setOpen(null)} title="Close (Esc)" className="ml-auto text-2xl leading-none px-1 hover:text-slate-300">×</button>
            </div>
            <div className="flex-1 overflow-y-auto p-2.5 space-y-1.5 bg-[#f4f6f9] min-h-[240px]">
              {messages.length === 0 && <div className="text-center text-slate-400 py-8">No messages yet.</div>}
              {messages.map(m => (
                <div key={m.id} id={`chat-msg-${m.id}`} className={`group flex items-center gap-1 ${m.sender === 'ADMIN' ? 'justify-end' : 'justify-start'}`}>
                  {/* Reply (shows on hover), before an admin bubble */}
                  {m.sender === 'ADMIN' && !m.deletedAt && m.senderName !== 'Result' && (
                    <button type="button" title="Reply" onClick={() => setReplyingTo(m)}
                      className="opacity-0 group-hover:opacity-100 text-slate-400 hover:text-blue-600 text-sm px-1">↩</button>
                  )}
                  <div className={`max-w-[80%] rounded-lg px-2.5 py-1.5 shadow-xs ${m.sender === 'ADMIN' ? 'bg-[#1d4ed8] text-white' : m.deletedAt ? 'bg-red-50 border border-red-200' : m.editedAt ? 'bg-amber-50 border border-amber-200' : 'bg-white border border-slate-200'}`}>
                    {/* the user's edit / delete: a status badge, and the text it had */}
                    {m.deletedAt && (
                      <div className="mb-0.5"><span className="inline-block rounded px-1.5 py-px text-[9px] font-bold bg-red-600 text-white">{m.sender === 'ADMIN' ? 'DELETED BY ADMIN' : 'DELETED BY USER'} · {fmtTime(m.deletedAt)}</span></div>
                    )}
                    {m.editedAt && !m.deletedAt && (
                      <div className="mb-0.5"><span className="inline-block rounded px-1.5 py-px text-[9px] font-bold bg-amber-500 text-white">EDITED · {fmtTime(m.editedAt)}</span></div>
                    )}
                    {m.replyTo && (
                      <button type="button"
                        onClick={() => document.getElementById(`chat-msg-${m.replyTo!.id}`)?.scrollIntoView({ block: 'center', behavior: 'smooth' })}
                        className={`block w-full text-left mb-1 rounded px-1.5 py-1 border-l-2 text-[10px] ${m.sender === 'ADMIN' ? 'bg-white/15 border-white/70' : 'bg-slate-100 border-[#152847]'}`}>
                        <div className="font-semibold">{m.replyTo.sender === 'ADMIN' ? m.replyTo.senderName : 'User'}</div>
                        <div className={`line-clamp-2 whitespace-pre-wrap break-words ${m.replyTo.deleted ? 'italic' : ''} ${m.sender === 'ADMIN' ? 'text-blue-100' : 'text-slate-500'}`}>
                          {m.replyTo.deleted ? '(deleted) ' : ''}{m.replyTo.body}
                        </div>
                      </button>
                    )}
                    {m.kind === 'voice' && m.voice ? (
                      <div className={`flex items-center gap-1.5 ${m.deletedAt ? 'opacity-60' : ''}`}>
                        <audio controls preload="none" src={`${BASE_URL}${m.voice.url}`} className="h-8 w-[210px] max-w-full" />
                        <span className={`text-[10px] ${m.sender === 'ADMIN' ? 'text-blue-100' : 'text-slate-500'}`}>🎤 {fmtDur(m.voice.durationMs)}</span>
                      </div>
                    ) : m.kind === 'image' && m.image ? (
                      <a href={`${BASE_URL}${m.image.url}`} target="_blank" rel="noopener noreferrer" title="Open photo"
                        className={`block ${m.deletedAt ? 'opacity-60' : ''}`}>
                        <img src={`${BASE_URL}${m.image.url}`} alt="Photo" loading="lazy"
                          className="block max-w-[220px] max-h-[260px] rounded object-cover bg-slate-200" />
                      </a>
                    ) : (
                      <div className={`whitespace-pre-wrap break-words ${m.deletedAt ? 'line-through text-red-700/80' : ''}`}>{m.body}</div>
                    )}
                    {m.originalBody != null && m.originalBody !== m.body && (
                      <div className="mt-1 pt-1 border-t border-dashed border-amber-300 text-[10px] text-slate-500">
                        <span className="font-semibold">Original:</span> <span className="whitespace-pre-wrap break-words">{m.originalBody}</span>
                      </div>
                    )}
                    <div className={`text-[9px] mt-0.5 ${m.sender === 'ADMIN' ? 'text-blue-100' : 'text-slate-400'}`}>
                      {m.sender === 'ADMIN' ? m.senderName + ' · ' : ''}{fmtTime(m.createdAt)}
                    </div>
                  </div>
                  {/* Reply (shows on hover), after a user bubble */}
                  {m.sender === 'USER' && !m.deletedAt && (
                    <button type="button" title="Reply" onClick={() => setReplyingTo(m)}
                      className="opacity-0 group-hover:opacity-100 text-slate-400 hover:text-blue-600 text-sm px-1">↩</button>
                  )}
                </div>
              ))}
              {typing[open.ledgerId] && (
                <div className="flex justify-start">
                  <div className="rounded-lg px-2.5 py-1.5 bg-white border border-slate-200 text-slate-500 italic shadow-xs flex items-center gap-1">
                    <span className="inline-flex gap-0.5">
                      <span className="w-1.5 h-1.5 rounded-full bg-slate-400 animate-bounce" />
                      <span className="w-1.5 h-1.5 rounded-full bg-slate-400 animate-bounce [animation-delay:150ms]" />
                      <span className="w-1.5 h-1.5 rounded-full bg-slate-400 animate-bounce [animation-delay:300ms]" />
                    </span>
                    <span className="text-[10px]">{open.partyName} is typing…</span>
                  </div>
                </div>
              )}
              <div ref={listEndRef} />
            </div>
            {replyingTo && (
              <div className="px-2 pt-1.5 border-t border-slate-200 flex items-start gap-1.5 text-[11px]">
                <div className="flex-1 min-w-0 border-l-2 border-[#152847] bg-slate-50 rounded px-1.5 py-1">
                  <div className="font-semibold text-[#152847]">Replying to {replyingTo.sender === 'ADMIN' ? replyingTo.senderName : 'User'}</div>
                  <div className="truncate text-slate-500">{replyingTo.body}</div>
                </div>
                <button type="button" onClick={() => setReplyingTo(null)} className="text-slate-400 hover:text-slate-700 text-base leading-none px-1" title="Cancel reply">×</button>
              </div>
            )}
            {recMs !== null ? (
              <div className="p-2 border-t border-slate-200 flex items-center gap-1.5">
                <button type="button" onClick={() => finishVoice(true)} title="Cancel recording"
                  className="px-2 py-1.5 text-red-600 hover:bg-red-50 rounded font-bold">✕</button>
                <span className="inline-block w-2.5 h-2.5 rounded-full bg-red-600 animate-pulse" />
                <span className="font-mono text-xs">{fmtDur(recMs)}</span>
                <span className="text-[10px] text-slate-500 flex-1">Recording… (max {fmtDur(VOICE_MAX_MS)})</span>
                <button type="button" onClick={() => finishVoice(false)}
                  className="px-3 py-1.5 bg-[#059669] hover:bg-[#047857] text-white font-bold rounded">Send</button>
              </div>
            ) : (
            <div className="p-2 border-t border-slate-200 flex gap-1.5">
              <button type="button" onClick={startVoice} disabled={sending} title="Record voice message"
                className="px-2 py-1.5 border border-slate-300 rounded hover:bg-slate-50 disabled:opacity-50">🎤</button>
              <button type="button" onClick={() => fileRef.current?.click()} disabled={sending} title="Send photo"
                className="px-2 py-1.5 border border-slate-300 rounded hover:bg-slate-50 disabled:opacity-50">📷</button>
              <input ref={fileRef} type="file" accept="image/*" className="hidden"
                onChange={e => { const f = e.target.files?.[0]; e.target.value = ''; void sendPhoto(f); }} />
              <input value={draft} maxLength={2000} onChange={e => setDraft(e.target.value)}
                onKeyDown={e => { if (e.key === 'Enter') send(); }} placeholder="Type a message..."
                className="flex-1 px-2.5 py-1.5 border border-slate-300 rounded text-xs focus:outline-none focus:ring-1 focus:ring-blue-500" />
              <button type="button" disabled={sending || !draft.trim()} onClick={send}
                className="px-3 py-1.5 bg-[#059669] hover:bg-[#047857] text-white font-bold rounded disabled:opacity-50">Send</button>
            </div>
            )}
          </div>
          </div>
        )}
      </div>

      <ConfirmDialog
        open={confirming !== null}
        title={confirming?.kind === 'toggle' ? (confirming.u.chatEnabled ? 'Disable Chat' : 'Enable Chat')
          : confirming?.kind === 'reset' ? 'Reset Password' : 'Logout'}
        message={confirming ? confirmText(confirming) : ''}
        okClassName={confirming?.kind === 'toggle' && !confirming.u.chatEnabled ? 'bg-[#059669] hover:bg-[#047857]' : 'bg-[#dc2626] hover:bg-[#b91c1c]'}
        busy={acting}
        onOk={doAct}
        onCancel={() => { if (!acting) setConfirming(null); }}
      />
    </div>
  );
};
