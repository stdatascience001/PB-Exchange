import React, { useCallback, useEffect, useRef, useState } from 'react';
import { toast } from 'react-toastify';
import { apiRequest, BASE_URL } from '../api/client.js';
import { ConfirmDialog } from '../components/ConfirmDialog.js';

// Admin Reports → Chat Users. The parties (ledgers) as chat-app users: online / last seen and
// pending entries. Chat ON/OFF, Reset Password (next login uses the ledger's own Ledger Update
// password again) and Logout act on the chat app only — the ledger itself (Ledgers page) is not
// changed. (The admin ↔ user chat was taken out of this page and of the app.)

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
  const [confirming, setConfirming] = useState<{ u: ChatUserRow; kind: 'toggle' | 'reset' | 'logout' } | null>(null);
  const [acting, setActing] = useState(false);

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

  // Live updates (WebSocket /chat-admin/ws): a user's new entry shows right away. While it is
  // connected the 10 s refresh below slows to 60 s (kept as a backup, and for online status).
  const [live, setLive] = useState(false);
  const liveHandler = useRef<() => void>(() => undefined);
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
            if (ev?.type === 'message' || ev?.type === 'entry') liveHandler.current();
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

  // several events close together (e.g. 5 quick entries) → one refresh
  const liveTimer = useRef<number | undefined>(undefined);
  liveHandler.current = () => {
    window.clearTimeout(liveTimer.current);
    liveTimer.current = window.setTimeout(() => { load(true); }, 300);
  };
  useEffect(() => () => window.clearTimeout(liveTimer.current), []);

  // The list refresh every 10 s (pending entries / online status); 60 s while live
  useEffect(() => {
    const t = window.setInterval(() => { load(true); }, live ? 60000 : 10000);
    return () => window.clearInterval(t);
  }, [load, live]);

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
            <div key={u.ledgerId} className="rounded-xl border border-slate-200 bg-white shadow-sm p-3">
              <div className="flex items-start gap-2">
                <span className="h-5 min-w-6 px-1.5 rounded-md bg-[#152847] text-white text-[10px] font-bold font-mono flex items-center justify-center shrink-0">{i + 1}</span>
                <div className="flex-1 min-w-0">
                  <div className="font-bold text-[13px] text-slate-900 break-words">
                    {u.partyName}
                    {u.isLocked && <span className="ml-1.5 px-1.5 py-0.5 rounded bg-red-100 text-red-700 text-[9px] align-middle">LOCKED</span>}
                  </div>
                  <div className="font-mono text-[11px] text-slate-500 break-all">{u.userName}</div>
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
              <div className="grid grid-cols-3 gap-1.5 mt-2.5 pt-2.5 border-t border-slate-200/80">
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
                  <tr key={u.ledgerId} className="hover:bg-slate-50">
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
