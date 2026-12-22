import React, { useCallback, useEffect, useRef, useState } from 'react';
import { toast } from 'react-toastify';
import { apiRequest } from '../api/client.js';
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
}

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
  const [sending, setSending] = useState(false);
  const [confirming, setConfirming] = useState<{ u: ChatUserRow; kind: 'toggle' | 'reset' | 'logout' } | null>(null);
  const [acting, setActing] = useState(false);
  const listEndRef = useRef<HTMLDivElement | null>(null);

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

  // Open chat and the list refresh every 10 s (new messages / online status)
  useEffect(() => {
    const t = window.setInterval(() => {
      load(true);
      if (open) loadMessages(open.ledgerId);
    }, 10000);
    return () => window.clearInterval(t);
  }, [load, loadMessages, open]);

  useEffect(() => { listEndRef.current?.scrollIntoView({ block: 'end' }); }, [messages]);

  const openChat = (u: ChatUserRow) => {
    setOpen(u);
    setMessages([]);
    setDraft('');
    loadMessages(u.ledgerId).then(() => load(true));
  };

  const send = async () => {
    if (!open || !draft.trim() || sending) return;
    setSending(true);
    try {
      await apiRequest(`/chat-admin/users/${open.ledgerId}/messages`, { method: 'POST', body: JSON.stringify({ body: draft.trim() }) });
      setDraft('');
      await loadMessages(open.ledgerId);
    } catch (err: any) {
      toast.error(err.message || 'Message not sent');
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
      <div className="bg-white border border-slate-300 rounded-md shadow-xs px-3 py-2 mb-2.5 flex flex-wrap items-center gap-2">
        <span className="font-bold text-sm text-slate-900 mr-2">Chat Users</span>
        <input value={search} onChange={e => setSearch(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') load(); }}
          placeholder="SEARCH PARTY / USERNAME..." className="px-2 py-1 border border-slate-300 rounded text-xs w-56" />
        <button type="button" onClick={() => load()} className="px-3 py-1 bg-[#0d9488] hover:bg-[#0f766e] text-white font-bold rounded">Search</button>
        <label className="flex items-center gap-1.5 ml-2 cursor-pointer">
          <input type="checkbox" checked={onlyActive} onChange={e => setOnlyActive(e.target.checked)} />
          Only users who have used the app
        </label>
      </div>

      <div className="flex gap-2.5 flex-1 min-h-0 flex-col lg:flex-row">
        <div className="bg-white rounded-md shadow-sm border border-slate-300 overflow-hidden flex-1">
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

        {open && (
          <div className="bg-white rounded-md shadow-sm border border-slate-300 w-full lg:w-[380px] flex flex-col max-h-[75vh]">
            <div className="bg-[#152847] text-white px-3 py-2 rounded-t-md flex items-center">
              <div className="font-bold">{open.partyName} <span className="font-mono font-normal text-[10px] opacity-80">({open.userName})</span></div>
              <button type="button" onClick={() => setOpen(null)} className="ml-auto text-lg leading-none px-1">×</button>
            </div>
            <div className="flex-1 overflow-y-auto p-2.5 space-y-1.5 bg-[#f4f6f9] min-h-[240px]">
              {messages.length === 0 && <div className="text-center text-slate-400 py-8">No messages yet.</div>}
              {messages.map(m => (
                <div key={m.id} className={`flex ${m.sender === 'ADMIN' ? 'justify-end' : 'justify-start'}`}>
                  <div className={`max-w-[80%] rounded-lg px-2.5 py-1.5 shadow-xs ${m.sender === 'ADMIN' ? 'bg-[#1d4ed8] text-white' : m.deletedAt ? 'bg-red-50 border border-red-200' : m.editedAt ? 'bg-amber-50 border border-amber-200' : 'bg-white border border-slate-200'}`}>
                    {/* the user's edit / delete: a status badge, and the text it had */}
                    {m.deletedAt && (
                      <div className="mb-0.5"><span className="inline-block rounded px-1.5 py-px text-[9px] font-bold bg-red-600 text-white">DELETED BY USER · {fmtTime(m.deletedAt)}</span></div>
                    )}
                    {m.editedAt && !m.deletedAt && (
                      <div className="mb-0.5"><span className="inline-block rounded px-1.5 py-px text-[9px] font-bold bg-amber-500 text-white">EDITED · {fmtTime(m.editedAt)}</span></div>
                    )}
                    <div className={`whitespace-pre-wrap break-words ${m.deletedAt ? 'line-through text-red-700/80' : ''}`}>{m.body}</div>
                    {m.originalBody != null && m.originalBody !== m.body && (
                      <div className="mt-1 pt-1 border-t border-dashed border-amber-300 text-[10px] text-slate-500">
                        <span className="font-semibold">Original:</span> <span className="whitespace-pre-wrap break-words">{m.originalBody}</span>
                      </div>
                    )}
                    <div className={`text-[9px] mt-0.5 ${m.sender === 'ADMIN' ? 'text-blue-100' : 'text-slate-400'}`}>
                      {m.sender === 'ADMIN' ? m.senderName + ' · ' : ''}{fmtTime(m.createdAt)}
                    </div>
                  </div>
                </div>
              ))}
              <div ref={listEndRef} />
            </div>
            <div className="p-2 border-t border-slate-200 flex gap-1.5">
              <input value={draft} maxLength={2000} onChange={e => setDraft(e.target.value)}
                onKeyDown={e => { if (e.key === 'Enter') send(); }} placeholder="Type a message..."
                className="flex-1 px-2.5 py-1.5 border border-slate-300 rounded text-xs focus:outline-none focus:ring-1 focus:ring-blue-500" />
              <button type="button" disabled={sending || !draft.trim()} onClick={send}
                className="px-3 py-1.5 bg-[#059669] hover:bg-[#047857] text-white font-bold rounded disabled:opacity-50">Send</button>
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
