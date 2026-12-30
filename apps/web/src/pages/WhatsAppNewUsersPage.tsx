import React, { useCallback, useEffect, useRef, useState } from 'react';
import { toast } from 'react-toastify';
import { apiRequest } from '../api/client.js';
import { LedgersPage } from './LedgersPage.js';

// WhatsApp → New Users (Super Admin / Developer / Admin): numbers that sent a shift entry in a
// WhatsApp group but are no party's mobile. They got "Your number … is not registered in the CRM"
// and their entry messages wait here. After checking the person:
//   - Add Party: the Ledger page's own Add popup (Master → Ledger), filled with the WhatsApp name
//     and number; once the party is saved the number is linked to it at once (as Link to party)
//   - Link to party: the number is this party's from now on; its waiting messages become entries
//     pending approval on WhatsApp → WhatsApp Transaction (a new party is first made on Master → Ledger)
//   - Check again: after saving the mobile on the party's Ledger, links it automatically
//   - Ignore: not a party (Restore brings it back)

interface EntryRow { entryType: string; numberValue: string; amount: number }
interface WaitingMsg {
  id: number;
  status: 'WAITING' | 'ADDED' | 'DUPLICATE' | 'FAILED' | 'IGNORED';
  entryStatus: string | null;
  error: string | null;
  batchId: number | null;
  message: string;
  receivedAt: string | null;
  shiftName: string;
  businessDate: string;
  openAtMessage: boolean;
  totalAmount: number;
  entries: EntryRow[];
}
interface NewUser {
  id: number;
  status: 'NEW' | 'LINKED' | 'IGNORED';
  phone: string;
  whatsappName: string;
  groupName: string;
  messageCount: number;
  firstSeenAt: string | null;
  lastSeenAt: string | null;
  ledgerId: number | null;
  partyName: string | null;
  resolvedBy: string | null;
  resolvedAt: string | null;
  note: string | null;
  messages: WaitingMsg[];
}
interface Summary { new: number; linked: number; ignored: number }
interface PartyOpt { id: number; partyName: string; userName: string; mobile: string; isLocked: boolean }

const fmtTime = (iso: string | null) => {
  if (!iso) return '';
  const d = new Date(iso);
  return `${String(d.getDate()).padStart(2, '0')}-${String(d.getMonth() + 1).padStart(2, '0')} ${d.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', hour12: true })}`;
};
const fmtAmt = (n: number) => (Math.round(n * 100) / 100).toLocaleString('en-IN');
const label = (e: EntryRow) => (e.entryType === 'HARUF_ANDAR' ? `A${e.numberValue}` : e.entryType === 'HARUF_BAHAR' ? `B${e.numberValue}` : e.numberValue);

const USER_STATUS: Record<NewUser['status'], { text: string; cls: string }> = {
  NEW: { text: 'NEW', cls: 'bg-orange-100 text-orange-800 border-orange-300' },
  LINKED: { text: 'REGISTERED', cls: 'bg-emerald-100 text-emerald-800 border-emerald-300' },
  IGNORED: { text: 'IGNORED', cls: 'bg-slate-100 text-slate-600 border-slate-300' },
};
const MSG_STATUS: Record<WaitingMsg['status'], { text: string; cls: string }> = {
  WAITING: { text: 'Waiting', cls: 'bg-amber-100 text-amber-800' },
  ADDED: { text: 'Entry made', cls: 'bg-emerald-100 text-emerald-800' },
  DUPLICATE: { text: 'Duplicate', cls: 'bg-orange-100 text-orange-800' },
  FAILED: { text: 'Not added', cls: 'bg-red-100 text-red-700' },
  IGNORED: { text: 'Ignored', cls: 'bg-slate-100 text-slate-600' },
};

export const WhatsAppNewUsersPage: React.FC = () => {
  const [status, setStatus] = useState('NEW');
  const [searchInput, setSearchInput] = useState('');
  const [search, setSearch] = useState('');
  const [rows, setRows] = useState<NewUser[]>([]);
  const [summary, setSummary] = useState<Summary | null>(null);
  const [loading, setLoading] = useState(false);
  const [busyId, setBusyId] = useState<number | null>(null);
  // Link to party popup
  const [linking, setLinking] = useState<NewUser | null>(null);
  const [partyQuery, setPartyQuery] = useState('');
  const [partyOpts, setPartyOpts] = useState<PartyOpt[]>([]);
  const [picked, setPicked] = useState<PartyOpt | null>(null);
  const [note, setNote] = useState('');
  const [ignoring, setIgnoring] = useState<NewUser | null>(null);
  // Add Party: the Ledger Add popup for this number
  const [adding, setAdding] = useState<NewUser | null>(null);
  const searchTimer = useRef<any>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const p = new URLSearchParams();
      if (status) p.set('status', status);
      if (search) p.set('search', search);
      const res = await apiRequest<{ rows: NewUser[]; summary: Summary }>(`/whatsapp/new-users?${p.toString()}`);
      setRows(res.data?.rows || []);
      setSummary(res.data?.summary || null);
    } catch (err: any) {
      toast.error(err?.message || 'Could not load new users');
    } finally {
      setLoading(false);
    }
  }, [status, search]);

  useEffect(() => { load(); }, [load]);
  useEffect(() => {
    const t = setInterval(() => { if (!document.hidden) load(); }, 15000);
    return () => clearInterval(t);
  }, [load]);

  // party search in the Link popup
  useEffect(() => {
    if (!linking) return;
    clearTimeout(searchTimer.current);
    if (partyQuery.trim().length < 2) { setPartyOpts([]); return; }
    searchTimer.current = setTimeout(async () => {
      try {
        const res = await apiRequest<PartyOpt[]>(`/whatsapp/new-users/parties?search=${encodeURIComponent(partyQuery.trim())}`);
        setPartyOpts(res.data || []);
      } catch { setPartyOpts([]); }
    }, 300);
  }, [partyQuery, linking]);

  const done = (msg: string, data: any) => {
    const parts = [msg];
    if (data && typeof data.added === 'number') {
      parts.push(`${data.added} entr${data.added === 1 ? 'y' : 'ies'} sent for approval`);
      if (data.duplicate) parts.push(`${data.duplicate} duplicate`);
      if (data.failed) parts.push(`${data.failed} not added`);
    }
    toast.success(parts.join(' · '));
    load();
  };

  const link = async () => {
    if (!linking || !picked) return;
    setBusyId(linking.id);
    try {
      const res = await apiRequest<any>(`/whatsapp/new-users/${linking.id}/link`, {
        method: 'POST', body: JSON.stringify({ ledgerId: picked.id, note: note.trim() || undefined }),
      });
      setLinking(null);
      done(`Linked to ${picked.partyName}`, res.data);
    } catch (err: any) {
      toast.error(err?.message || 'Could not link');
    } finally {
      setBusyId(null);
    }
  };

  // The party was saved in the Ledger popup: link the number to it (its waiting messages become
  // entries pending approval). If linking fails the party stays; Check again / Link to party links it.
  const linkCreated = async (u: NewUser, party: { id: number; partyName: string }) => {
    setBusyId(u.id);
    try {
      const res = await apiRequest<any>(`/whatsapp/new-users/${u.id}/link`, {
        method: 'POST', body: JSON.stringify({ ledgerId: party.id, note: 'Party created from New Users' }),
      });
      done(`Party ${party.partyName} created and linked`, res.data);
    } catch (err: any) {
      toast.error(`Party ${party.partyName} was created, but linking failed: ${err?.message || 'error'}. Use Check again.`);
      load();
    } finally {
      setBusyId(null);
    }
  };

  const recheck = async (u: NewUser) => {
    setBusyId(u.id);
    try {
      const res = await apiRequest<any>(`/whatsapp/new-users/${u.id}/recheck`, { method: 'POST' });
      done(`Linked to ${res.data?.partyName || 'the party'}`, res.data);
    } catch (err: any) {
      toast.error(err?.message || 'Not found');
    } finally {
      setBusyId(null);
    }
  };

  const ignore = async () => {
    if (!ignoring) return;
    setBusyId(ignoring.id);
    try {
      await apiRequest(`/whatsapp/new-users/${ignoring.id}/ignore`, { method: 'POST', body: JSON.stringify({ note: note.trim() || undefined }) });
      setIgnoring(null);
      toast.success('Ignored');
      load();
    } catch (err: any) {
      toast.error(err?.message || 'Could not save');
    } finally {
      setBusyId(null);
    }
  };

  const restore = async (u: NewUser) => {
    setBusyId(u.id);
    try {
      await apiRequest(`/whatsapp/new-users/${u.id}/restore`, { method: 'POST' });
      toast.success('Restored');
      load();
    } catch (err: any) {
      toast.error(err?.message || 'Could not restore');
    } finally {
      setBusyId(null);
    }
  };

  const th = 'py-2 px-2.5 border-r border-[#223b63]';
  const td = 'py-1.5 px-2.5 border-r border-slate-200';

  return (
    <div className="min-h-full bg-[#eaedf2] p-2 sm:p-3 flex flex-col text-slate-800 font-sans text-xs">
      {/* Phone (below md): a filter card — title, Status, Search box + Search, the summary pills */}
      <div className="bg-white border border-slate-300 rounded-xl md:rounded-md shadow-xs p-3 md:px-3 md:py-2 mb-2 md:mb-2.5 grid grid-cols-2 md:flex md:flex-wrap items-center gap-2">
        <span className="col-span-2 font-extrabold md:font-bold text-[17px] md:text-sm text-[#152847] md:text-slate-900 md:mr-2">New Users</span>
        <label className="col-span-2 flex flex-col md:contents gap-1 min-w-0">
          <span className="text-slate-600 text-[11px] md:text-xs font-semibold md:font-normal">Status</span>
        <select value={status} onChange={e => setStatus(e.target.value)} className="w-full md:w-auto px-2 py-2 md:py-1 border border-slate-300 rounded-lg md:rounded text-xs">
          <option value="">ALL</option>
          <option value="NEW">NEW</option>
          <option value="LINKED">REGISTERED</option>
          <option value="IGNORED">IGNORED</option>
        </select>
        </label>
        <input value={searchInput} onChange={e => setSearchInput(e.target.value)} placeholder="SEARCH NAME / PHONE..."
          onKeyDown={e => { if (e.key === 'Enter') { if (searchInput !== search) setSearch(searchInput); else load(); } }}
          className="col-span-2 px-3 md:px-2 py-2.5 md:py-1 bg-[#f1f4fa] md:bg-white border border-slate-300 rounded-xl md:rounded text-[12.5px] md:text-xs w-full md:w-52" />
        <button type="button" onClick={() => { if (searchInput !== search) setSearch(searchInput); else load(); }}
          className="col-span-2 md:col-auto px-3 py-2.5 md:py-1 bg-[#0d9488] hover:bg-[#0f766e] text-white font-bold text-[12.5px] md:text-xs rounded-xl md:rounded">Search</button>
        {summary && (
          <div className="col-span-2 md:ml-auto flex flex-wrap gap-1.5 font-bold">
            <span className="px-2 py-1 rounded bg-orange-100 text-orange-800">New {summary.new}</span>
            <span className="px-2 py-1 rounded bg-emerald-100 text-emerald-800">Registered {summary.linked}</span>
            <span className="px-2 py-1 rounded bg-slate-100 text-slate-700">Ignored {summary.ignored}</span>
          </div>
        )}
      </div>

      {/* Phone: a card per number — name, group, phone (tap = call), status + party, its waiting
          messages, and the same actions */}
      <div className="md:hidden flex flex-col gap-2">
        {loading && rows.length === 0 ? (
          <div className="py-12 text-center text-slate-400">Loading...</div>
        ) : rows.length === 0 ? (
          <div className="py-12 text-center text-slate-400">No new WhatsApp users.</div>
        ) : rows.map((u, i) => (
          <div key={u.id} className="rounded-xl border border-slate-200 bg-white shadow-sm p-3">
            <div className="flex items-start gap-2">
              <span className="mt-px h-5 min-w-6 px-1.5 rounded-md bg-[#152847] text-white text-[10px] font-bold font-mono flex items-center justify-center">{i + 1}</span>
              <div className="flex-1 min-w-0">
                <div className="font-extrabold text-[13.5px] text-slate-900 leading-tight break-words">{u.whatsappName || '—'}</div>
                <a href={`tel:+${u.phone}`} className="font-mono text-[11px] text-[#1e4fa3] font-semibold">+{u.phone}</a>
                {u.groupName && <div className="text-[10.5px] text-slate-500 truncate">{u.groupName}</div>}
              </div>
              <span className={`shrink-0 inline-block px-2 py-0.5 rounded-full border text-[10px] font-bold ${USER_STATUS[u.status].cls}`}>{USER_STATUS[u.status].text}</span>
            </div>
            <div className="grid grid-cols-2 gap-1.5 mt-2.5">
              <div className="rounded-lg px-2 py-1.5 bg-[#f1f4fa] min-w-0">
                <div className="text-[9.5px] text-slate-500">Messages</div>
                <div className="font-bold text-slate-900 text-[12px]">{u.messageCount}</div>
              </div>
              <div className="rounded-lg px-2 py-1.5 bg-[#f1f4fa] min-w-0">
                <div className="text-[9.5px] text-slate-500">First · Last</div>
                <div className="font-mono text-slate-700 text-[10px] leading-tight">{fmtTime(u.firstSeenAt)}</div>
                <div className="font-mono text-slate-700 text-[10px] leading-tight">{fmtTime(u.lastSeenAt)}</div>
              </div>
              {(u.partyName || u.resolvedBy || u.note) && (
                <div className="col-span-2 rounded-lg px-2 py-1.5 bg-[#f1f4fa] min-w-0 text-[11px]">
                  {u.partyName && <div className="font-bold text-slate-800">Party: {u.partyName}</div>}
                  {u.resolvedBy && <div className="text-[10px]"><b className="text-[#dc2626]">{u.resolvedBy}</b> · {fmtTime(u.resolvedAt)}</div>}
                  {u.note && <div className="text-[10px] italic text-slate-500">{u.note}</div>}
                </div>
              )}
            </div>
            {u.messages.length > 0 && (
              <div className="mt-2.5 space-y-1.5 max-h-72 overflow-y-auto">
                {u.messages.map(m => (
                  <div key={m.id} className="border border-slate-200 rounded-lg p-2">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <b>{m.shiftName}</b>
                      <span className="font-bold font-mono">₹{fmtAmt(m.totalAmount)}</span>
                      <span className={`px-1.5 py-px rounded text-[10px] font-bold ${MSG_STATUS[m.status].cls}`}>{MSG_STATUS[m.status].text}</span>
                      <span className="text-slate-500 text-[10px] w-full">{fmtTime(m.receivedAt)}</span>
                      {m.entryStatus && <span className="text-[10px] text-slate-600">Entry #{m.batchId}: <b>{m.entryStatus}</b></span>}
                      {!m.openAtMessage && m.status === 'WAITING' && <span className="text-[10px] text-red-600 font-semibold">sent after shift time</span>}
                    </div>
                    <div className="flex flex-wrap gap-1 mt-1">
                      {m.entries.map((e, k) => (
                        <span key={k} className="px-1.5 py-0.5 rounded bg-slate-100 border border-slate-200 font-mono text-[11px]">{label(e)}={fmtAmt(e.amount)}</span>
                      ))}
                    </div>
                    <div className="mt-1 text-[11px] text-slate-500 whitespace-pre-wrap break-words line-clamp-3">{m.message}</div>
                    {m.error && <div className="mt-0.5 text-[11px] text-red-600">{m.error}</div>}
                  </div>
                ))}
              </div>
            )}
            {u.status !== 'LINKED' && (
              <div className="grid grid-cols-2 gap-1.5 mt-2.5 pt-2.5 border-t border-slate-200/80">
                <>
                    <button type="button" disabled={busyId !== null} onClick={() => setAdding(u)}
                      className="py-2 rounded-lg bg-[#059669] active:bg-[#047857] text-white text-[11.5px] font-bold disabled:opacity-50">Add Party</button>
                    <button type="button" disabled={busyId !== null}
                      onClick={() => { setLinking(u); setPartyQuery(u.phone.slice(-10)); setPicked(null); setNote(''); }}
                      className="py-2 rounded-lg bg-white text-[#047857] border border-[#059669] text-[11.5px] font-bold disabled:opacity-50">Link to party</button>
                    <button type="button" disabled={busyId !== null} onClick={() => recheck(u)}
                      className="py-2 rounded-lg bg-[#2563eb] active:bg-[#1d4ed8] text-white text-[11.5px] font-bold disabled:opacity-50">{busyId === u.id ? '...' : 'Check again'}</button>
                </>
                {u.status === 'NEW' && (
                  <button type="button" disabled={busyId !== null} onClick={() => { setIgnoring(u); setNote(''); }}
                    className="py-2 rounded-lg bg-slate-500 active:bg-slate-600 text-white text-[11.5px] font-bold disabled:opacity-50">Ignore</button>
                )}
                {u.status === 'IGNORED' && (
                  <button type="button" disabled={busyId !== null} onClick={() => restore(u)}
                    className="py-2 rounded-lg bg-slate-200 active:bg-slate-300 text-slate-800 text-[11.5px] font-bold disabled:opacity-50">Restore</button>
                )}
              </div>
            )}
          </div>
        ))}
      </div>

      <div className="hidden md:block bg-white border border-slate-300 rounded-md shadow-xs overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs border-collapse">
            <thead>
              <tr className="bg-[#152847] text-white font-bold text-[11px] whitespace-nowrap">
                <th className={`${th} w-10 text-center`}>Sr</th>
                <th className={th}>User Name</th>
                <th className={th}>Phone Number</th>
                <th className={th}>Messages (Shift · Numbers · Amount · Received)</th>
                <th className={`${th} text-center`}>Status</th>
                <th className="py-2 px-2.5 text-center">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200">
              {loading && rows.length === 0 ? (
                <tr><td colSpan={6} className="py-12 text-center text-slate-400">Loading...</td></tr>
              ) : rows.length === 0 ? (
                <tr><td colSpan={6} className="py-12 text-center text-slate-400">No new WhatsApp users.</td></tr>
              ) : rows.map((u, i) => (
                <tr key={u.id} className="hover:bg-slate-50 align-top">
                  <td className={`${td} text-center font-mono text-slate-500`}>{i + 1}</td>
                  <td className={`${td} whitespace-nowrap`}>
                    <div className="font-bold text-slate-900">{u.whatsappName || '—'}</div>
                    {u.groupName && <div className="text-[10px] text-slate-500">{u.groupName}</div>}
                    <div className="text-[10px] text-slate-500">First {fmtTime(u.firstSeenAt)} · Last {fmtTime(u.lastSeenAt)}</div>
                  </td>
                  <td className={`${td} font-mono whitespace-nowrap`}>+{u.phone}<div className="font-sans text-[10px] text-slate-500">{u.messageCount} message{u.messageCount === 1 ? '' : 's'}</div></td>
                  <td className={`${td} min-w-[320px]`}>
                    <div className="space-y-1.5 max-h-56 overflow-y-auto pr-1">
                      {u.messages.map(m => (
                        <div key={m.id} className="border border-slate-200 rounded p-1.5">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <b>{m.shiftName}</b>
                            <span className="text-slate-500">{fmtTime(m.receivedAt)}</span>
                            <span className="font-bold font-mono">₹{fmtAmt(m.totalAmount)}</span>
                            <span className={`px-1.5 py-px rounded text-[10px] font-bold ${MSG_STATUS[m.status].cls}`}>{MSG_STATUS[m.status].text}</span>
                            {m.entryStatus && <span className="text-[10px] text-slate-600">Entry #{m.batchId}: <b>{m.entryStatus}</b></span>}
                            {!m.openAtMessage && m.status === 'WAITING' && <span className="text-[10px] text-red-600 font-semibold">sent after shift time</span>}
                          </div>
                          <div className="flex flex-wrap gap-1 mt-1">
                            {m.entries.map((e, k) => (
                              <span key={k} className="px-1.5 py-0.5 rounded bg-slate-100 border border-slate-200 font-mono text-[11px]">{label(e)}={fmtAmt(e.amount)}</span>
                            ))}
                          </div>
                          <div className="mt-1 text-[11px] text-slate-500 whitespace-pre-wrap break-words line-clamp-3" title={m.message}>{m.message}</div>
                          {m.error && <div className="mt-0.5 text-[11px] text-red-600">{m.error}</div>}
                        </div>
                      ))}
                    </div>
                  </td>
                  <td className={`${td} text-center`}>
                    <span className={`inline-block px-2 py-0.5 rounded border text-[10px] font-bold ${USER_STATUS[u.status].cls}`}>{USER_STATUS[u.status].text}</span>
                    {u.partyName && <div className="mt-1 font-bold text-slate-800">{u.partyName}</div>}
                    {u.resolvedBy && <div className="mt-1 text-[10px]"><b className="text-[#dc2626]">{u.resolvedBy}</b> · {fmtTime(u.resolvedAt)}</div>}
                    {u.note && <div className="mt-0.5 text-[10px] italic text-slate-500">{u.note}</div>}
                  </td>
                  <td className="py-1.5 px-2.5 text-center whitespace-nowrap">
                    <div className="flex flex-col gap-1 items-stretch">
                      {u.status !== 'LINKED' && (
                        <>
                          <button type="button" disabled={busyId !== null} onClick={() => setAdding(u)}
                            title="Make a new party (Ledger) for this number and link it"
                            className="px-2.5 py-1 bg-[#059669] hover:bg-[#047857] text-white font-bold rounded disabled:opacity-50">Add Party</button>
                          <button type="button" disabled={busyId !== null}
                            onClick={() => { setLinking(u); setPartyQuery(u.phone.slice(-10)); setPicked(null); setNote(''); }}
                            title="The party already exists: link the number to it"
                            className="px-2.5 py-1 bg-white hover:bg-emerald-50 text-[#047857] border border-[#059669] font-bold rounded disabled:opacity-50">Link to existing party</button>
                          <button type="button" disabled={busyId !== null} onClick={() => recheck(u)} title="After saving this mobile on the party in Master → Ledger"
                            className="px-2.5 py-1 bg-[#2563eb] hover:bg-[#1d4ed8] text-white font-bold rounded disabled:opacity-50">{busyId === u.id ? '...' : 'Check again'}</button>
                        </>
                      )}
                      {u.status === 'NEW' && (
                        <button type="button" disabled={busyId !== null} onClick={() => { setIgnoring(u); setNote(''); }}
                          className="px-2.5 py-1 bg-slate-500 hover:bg-slate-600 text-white font-bold rounded disabled:opacity-50">Ignore</button>
                      )}
                      {u.status === 'IGNORED' && (
                        <button type="button" disabled={busyId !== null} onClick={() => restore(u)}
                          className="px-2.5 py-1 bg-slate-200 hover:bg-slate-300 text-slate-800 font-bold rounded disabled:opacity-50">Restore</button>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {linking && (
        <div className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-4" onMouseDown={() => busyId === null && setLinking(null)}>
          <div className="bg-white rounded-md shadow-xl w-full max-w-lg text-xs" onMouseDown={e => e.stopPropagation()}>
            <div className="bg-[#152847] text-white font-bold text-sm px-4 py-2.5 rounded-t-md">Link +{linking.phone} to a party</div>
            <div className="px-4 py-4 space-y-2 text-[13px] text-slate-700">
              <div>WhatsApp name: <b>{linking.whatsappName || '—'}</b> · {linking.messageCount} message{linking.messageCount === 1 ? '' : 's'}</div>
              <input autoFocus value={partyQuery} onChange={e => { setPartyQuery(e.target.value); setPicked(null); }}
                placeholder="Search party name / username / mobile" className="w-full px-2 py-1.5 border border-slate-300 rounded text-xs" />
              <div className="max-h-56 overflow-y-auto border border-slate-200 rounded divide-y divide-slate-100">
                {partyOpts.length === 0 ? (
                  <div className="p-3 text-slate-400 text-xs">
                    {partyQuery.trim().length < 2 ? 'Type at least 2 letters.' : 'No party found. A new party is made on Master → Ledger first.'}
                  </div>
                ) : partyOpts.map(p => (
                  <button key={p.id} type="button" onClick={() => setPicked(p)}
                    className={`w-full text-left px-3 py-2 text-xs hover:bg-emerald-50 ${picked?.id === p.id ? 'bg-emerald-100' : ''}`}>
                    <b>{p.partyName}</b> <span className="text-slate-500">({p.userName || '—'})</span>
                    <span className="float-right font-mono text-slate-500">{p.mobile}{p.isLocked ? ' · LOCKED' : ''}</span>
                  </button>
                ))}
              </div>
              <input value={note} onChange={e => setNote(e.target.value)} maxLength={255} placeholder="Note (optional)"
                className="w-full px-2 py-1.5 border border-slate-300 rounded text-xs" />
              <div className="text-[11px] text-slate-500">
                The number's waiting messages become entries pending approval on WhatsApp → WhatsApp Transaction, and the party gets the reply on WhatsApp.
              </div>
            </div>
            <div className="flex justify-end gap-2 px-4 pb-4">
              <button type="button" disabled={busyId !== null} onClick={() => setLinking(null)}
                className="px-4 py-1.5 bg-slate-200 hover:bg-slate-300 text-slate-800 rounded font-bold disabled:opacity-50">Cancel</button>
              <button type="button" disabled={!picked || busyId !== null} onClick={link}
                className="px-4 py-1.5 bg-[#059669] hover:bg-[#047857] text-white rounded font-bold disabled:opacity-50">
                {busyId !== null ? '...' : picked ? `Link to ${picked.partyName}` : 'Choose a party'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Add Party: the Ledger page's Add popup (same fields, checks and Save), for this number */}
      {adding && (
        <LedgersPage
          addOnly
          addInitial={{
            partyName: /[A-Za-z0-9]{2,}/.test(adding.whatsappName) ? adding.whatsappName.trim().toUpperCase() : '',
            mobile: adding.phone.slice(-10),
          }}
          addInfo={
            <div className="px-3 py-2 rounded border border-[#bbf7d0] bg-[#f0fdf4] text-[#0f6b4f]">
              <b>New WhatsApp user:</b> {adding.whatsappName || '—'} · +{adding.phone}
              {adding.groupName ? ` · ${adding.groupName}` : ''} · {adding.messageCount} message{adding.messageCount === 1 ? '' : 's'} waiting
              <div className="text-[11px] text-slate-600">After Save, the number is linked to the new party and its waiting messages go for approval.</div>
            </div>
          }
          onAddCreated={party => { const u = adding; setAdding(null); void linkCreated(u, party); }}
          onAddClose={() => setAdding(null)}
        />
      )}

      {ignoring && (
        <div className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-4" onMouseDown={() => busyId === null && setIgnoring(null)}>
          <div className="bg-white rounded-md shadow-xl w-full max-w-md text-xs" onMouseDown={e => e.stopPropagation()}>
            <div className="bg-[#152847] text-white font-bold text-sm px-4 py-2.5 rounded-t-md">Ignore +{ignoring.phone}</div>
            <div className="px-4 py-4 space-y-2 text-[13px] text-slate-700">
              <div>This number is not a party: its waiting messages get no entry. Restore brings it back.</div>
              <input value={note} onChange={e => setNote(e.target.value)} maxLength={255} placeholder="Note (optional)"
                className="w-full px-2 py-1.5 border border-slate-300 rounded text-xs" />
            </div>
            <div className="flex justify-end gap-2 px-4 pb-4">
              <button type="button" disabled={busyId !== null} onClick={() => setIgnoring(null)}
                className="px-4 py-1.5 bg-slate-200 hover:bg-slate-300 text-slate-800 rounded font-bold disabled:opacity-50">Cancel</button>
              <button type="button" disabled={busyId !== null} onClick={ignore}
                className="px-4 py-1.5 bg-slate-600 hover:bg-slate-700 text-white rounded font-bold disabled:opacity-50">Ignore</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
