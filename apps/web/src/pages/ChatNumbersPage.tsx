import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'react-toastify';
import { apiRequest } from '../api/client.js';
import { JantriViewModal } from '../components/JantriViewModal.js';
import { ConfirmDialog } from '../components/ConfirmDialog.js';
import type { TransactionItem } from './TransactionListPage.js';

// Admin Reports → Chat Numbers. Numbers the parties (ledgers) sent from the chat app
// (apps/android-chat-app), one row per submit. Accept turns the row into a normal slip (same
// checks as Add Transaction: cut-off, declared, Locked, limit); Reject sends the reason back to
// the app. New rows are picked up every 10 seconds (with a short beep).

interface ChatEntry { entryType: string; numberValue: string; amount: number }
interface ChatBatch {
  id: number;
  // 'WA-M…': sent as a WhatsApp group message (WhatsApp → WhatsApp Groups → Shift entries)
  batchUid?: string;
  whatsapp?: { senderName: string; phone: string; groupName: string; message: string };
  ledgerId: number;
  partyName: string;
  userName: string;
  shiftId: number;
  shiftName: string;
  businessDate: string;
  totalAmount: number;
  entryCount: number;
  status: string;
  note: string | null;
  rejectReason: string | null;
  lastError: string | null;
  transactionId: number | null;
  slipNumber: string | null;
  actionBy: string | null;
  actionAt: string | null;
  createdAt: string;
  // The user changed the numbers while it was pending (My Entries → Edit)
  editCount?: number;
  editedAt?: string | null;
  entries: ChatEntry[];
}
interface Summary { pending: number; accepted: number; rejected: number; pendingAmount: number; acceptedAmount: number }
interface ShiftOpt { id: number; name: string }

const todayStr = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
const fmtTime = (iso: string | null) => {
  if (!iso) return '';
  const d = new Date(iso);
  return `${String(d.getDate()).padStart(2, '0')}-${String(d.getMonth() + 1).padStart(2, '0')} ${d.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', hour12: true })}`;
};
const fmtDate = (ymd: string) => (ymd ? ymd.split('-').reverse().join('-') : '');
const fmtAmt = (n: number) => (Math.round(n * 100) / 100).toLocaleString('en-IN');

const STATUS_STYLE: Record<string, string> = {
  PENDING: 'bg-amber-100 text-amber-800 border-amber-300',
  PROCESSING: 'bg-blue-100 text-blue-800 border-blue-300',
  ACCEPTED: 'bg-emerald-100 text-emerald-800 border-emerald-300',
  REJECTED: 'bg-red-100 text-red-700 border-red-300',
  CANCELLED: 'bg-slate-100 text-slate-600 border-slate-300',
};

function beep() {
  try {
    const AC = (window as any).AudioContext || (window as any).webkitAudioContext;
    if (!AC) return;
    const ctx = new AC();
    const o = ctx.createOscillator();
    const g = ctx.createGain();
    o.frequency.value = 880;
    g.gain.value = 0.08;
    o.connect(g).connect(ctx.destination);
    o.start();
    o.stop(ctx.currentTime + 0.18);
    o.onended = () => ctx.close();
  } catch { /* no sound */ }
}

export const ChatNumbersPage: React.FC = () => {
  const [date, setDate] = useState(todayStr());
  const [shiftId, setShiftId] = useState('');
  const [status, setStatus] = useState('PENDING');
  const [search, setSearch] = useState('');
  const [searchInput, setSearchInput] = useState('');
  const [shifts, setShifts] = useState<ShiftOpt[]>([]);
  const [rows, setRows] = useState<ChatBatch[]>([]);
  const [summary, setSummary] = useState<Summary | null>(null);
  const [loading, setLoading] = useState(false);
  const [busyId, setBusyId] = useState<number | null>(null);
  const [rejecting, setRejecting] = useState<ChatBatch | null>(null);
  const [reason, setReason] = useState('');
  const [accepting, setAccepting] = useState<ChatBatch | null>(null);
  // View → the same Jantri View popup as the slip lists (Consolidate = this party's rows on screen)
  const [viewId, setViewId] = useState<number | null>(null);
  const jantriList = useMemo(() => rows.map(batchToSlip), [rows]);
  const jantriSelected = useMemo(() => jantriList.find(t => t.id === viewId) || null, [jantriList, viewId]);
  const lastBatchIdRef = useRef<number | null>(null);
  const reqRef = useRef(0);

  const load = useCallback(async (quiet = false) => {
    const id = ++reqRef.current;
    if (!quiet) setLoading(true);
    try {
      const p = new URLSearchParams();
      if (date) p.set('date', date);
      if (shiftId) p.set('shiftId', shiftId);
      if (status) p.set('status', status);
      if (search.trim()) p.set('search', search.trim());
      const res = await apiRequest<{ rows: ChatBatch[]; summary: Summary }>(`/chat-admin/entries?${p.toString()}`);
      if (id !== reqRef.current) return;
      setRows(res.data?.rows || []);
      setSummary(res.data?.summary || null);
    } catch (err: any) {
      if (!quiet) toast.error(err.message || 'Failed to load chat numbers');
    } finally {
      if (id === reqRef.current) setLoading(false);
    }
  }, [date, shiftId, status, search]);

  useEffect(() => { load(); }, [load]);

  useEffect(() => {
    apiRequest<ShiftOpt[]>('/shifts')
      .then(res => setShifts((res.data || []).map(s => ({ id: s.id, name: s.name }))))
      .catch(() => undefined);
  }, []);

  // New entries: a cheap count every 10 s; the list reloads (and beeps) when a new row came in
  useEffect(() => {
    let stopped = false;
    const tick = async () => {
      try {
        const res = await apiRequest<{ pending: number; lastBatchId: number }>('/chat-admin/summary');
        const last = res.data?.lastBatchId || 0;
        if (lastBatchIdRef.current !== null && last > lastBatchIdRef.current && !stopped) {
          beep();
          toast.info('New chat entry received', { toastId: `chat-new-${last}` });
          load(true);
        }
        lastBatchIdRef.current = last;
      } catch { /* next tick */ }
    };
    tick();
    const t = window.setInterval(tick, 10000);
    return () => { stopped = true; window.clearInterval(t); };
  }, [load]);

  // Accept asks first in the in-page popup (OK / Cancel), then creates the slip
  const accept = (b: ChatBatch) => {
    if (busyId) return;
    setAccepting(b);
  };

  const confirmAccept = async () => {
    const b = accepting;
    if (!b || busyId) return;
    setBusyId(b.id);
    try {
      const res = await apiRequest<ChatBatch>(`/chat-admin/entries/${b.id}/accept`, { method: 'POST' });
      toast.success(`Accepted — slip ${res.data?.slipNumber || ''} created`);
      load(true);
    } catch (err: any) {
      toast.error(err.message || 'Accept failed');
      load(true);
    } finally {
      setBusyId(null);
      setAccepting(null);
    }
  };

  const submitReject = async () => {
    if (!rejecting) return;
    if (!reason.trim()) { toast.error('Please give a reason'); return; }
    setBusyId(rejecting.id);
    try {
      await apiRequest(`/chat-admin/entries/${rejecting.id}/reject`, { method: 'POST', body: JSON.stringify({ reason: reason.trim() }) });
      toast.success('Entry rejected');
      setRejecting(null);
      setReason('');
      load(true);
    } catch (err: any) {
      toast.error(err.message || 'Reject failed');
    } finally {
      setBusyId(null);
    }
  };

  const th = 'py-2 px-2.5 border-r border-[#223b63]';
  const td = 'py-1.5 px-2.5 border-r border-slate-200';

  return (
    <div className="min-h-full bg-[#eaedf2] p-2 sm:p-3 flex flex-col text-slate-800 font-sans text-xs">
      {/* Phone (below md): a filter card — title, Date | Shift, Status, Search box + Search, the
          Pending / Accepted / Rejected summary — same fields and handlers */}
      <div className="bg-white border border-slate-300 rounded-xl md:rounded-md shadow-xs p-3 md:px-3 md:py-2 mb-2 md:mb-2.5 grid grid-cols-2 md:flex md:flex-wrap items-center gap-2">
        <span className="col-span-2 font-extrabold md:font-bold text-[17px] md:text-sm text-[#152847] md:text-slate-900 md:mr-2">WhatsApp Transaction</span>
        <label className="flex flex-col md:contents gap-1 min-w-0">
          <span className="text-slate-600 text-[11px] md:text-xs font-semibold md:font-normal">Date</span>
          <input type="date" value={date} onChange={e => setDate(e.target.value)}
            className="w-full md:w-auto px-2 py-2 md:py-1 border border-slate-300 rounded-lg md:rounded text-xs" />
        </label>
        <label className="flex flex-col md:contents gap-1 min-w-0">
          <span className="text-slate-600 text-[11px] md:text-xs font-semibold md:font-normal md:ml-1">Shift</span>
        <select value={shiftId} onChange={e => setShiftId(e.target.value)} className="w-full md:w-auto px-2 py-2 md:py-1 border border-slate-300 rounded-lg md:rounded text-xs">
          <option value="">-- ALL --</option>
          {shifts.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
        </select>
        </label>
        <label className="col-span-2 flex flex-col md:contents gap-1 min-w-0">
          <span className="text-slate-600 text-[11px] md:text-xs font-semibold md:font-normal md:ml-1">Status</span>
        <select value={status} onChange={e => setStatus(e.target.value)} className="w-full md:w-auto px-2 py-2 md:py-1 border border-slate-300 rounded-lg md:rounded text-xs">
          <option value="">ALL</option>
          <option value="PENDING">PENDING</option>
          <option value="ACCEPTED">ACCEPTED</option>
          <option value="REJECTED">REJECTED</option>
          <option value="CANCELLED">CANCELLED</option>
        </select>
        </label>
        <input value={searchInput} onChange={e => setSearchInput(e.target.value)} placeholder="SEARCH PARTY / USERNAME..."
          onKeyDown={e => { if (e.key === 'Enter') { if (searchInput !== search) setSearch(searchInput); else load(); } }}
          className="col-span-2 px-3 md:px-2 py-2.5 md:py-1 bg-[#f1f4fa] md:bg-white border border-slate-300 rounded-xl md:rounded text-[12.5px] md:text-xs w-full md:w-52" />
        <button type="button" onClick={() => { if (searchInput !== search) setSearch(searchInput); else load(); }} className="col-span-2 md:col-auto px-3 py-2.5 md:py-1 bg-[#0d9488] hover:bg-[#0f766e] text-white font-bold text-[12.5px] md:text-xs rounded-xl md:rounded">
          Search
        </button>
        {summary && (
          <div className="col-span-2 md:ml-auto flex flex-wrap gap-1.5 font-bold">
            <span className="px-2 py-1 rounded bg-amber-100 text-amber-800">Pending {summary.pending} · ₹{fmtAmt(summary.pendingAmount)}</span>
            <span className="px-2 py-1 rounded bg-emerald-100 text-emerald-800">Accepted {summary.accepted} · ₹{fmtAmt(summary.acceptedAmount)}</span>
            <span className="px-2 py-1 rounded bg-red-100 text-red-700">Rejected {summary.rejected}</span>
          </div>
        )}
      </div>

      {/* Phone: a card per entry — party (+ WhatsApp sender), time, shift / date, total, status
          with its notes, action by, View / Accept / Reject */}
      <div className="md:hidden flex-1 flex flex-col gap-2">
        {loading ? (
          <div className="py-12 text-center text-slate-400">Loading...</div>
        ) : rows.length === 0 ? (
          <div className="py-12 text-center text-slate-400">No chat entries found.</div>
        ) : rows.map((b, i) => (
          <div key={b.id} className="rounded-xl border border-slate-200 bg-white shadow-sm p-3">
            <div className="flex items-start gap-2">
              <span className="mt-px h-5 min-w-6 px-1.5 rounded-md bg-[#152847] text-white text-[10px] font-bold font-mono flex items-center justify-center">{i + 1}</span>
              <div className="flex-1 min-w-0">
                <div className="font-extrabold text-[13.5px] text-slate-900 uppercase leading-tight">{b.partyName}</div>
                <div className="font-mono text-[10.5px] text-slate-500">{b.userName} · {fmtTime(b.createdAt)}</div>
              </div>
              <div className="text-right shrink-0">
                <span className={`inline-block px-2 py-0.5 rounded-full border text-[10px] font-bold ${STATUS_STYLE[b.status] || ''}`}>{b.status}</span>
                <div className="font-mono font-extrabold text-[15px] text-slate-900 mt-0.5">₹{fmtAmt(b.totalAmount)}</div>
              </div>
            </div>
            {b.batchUid?.startsWith('WA-') && (
              <div className="mt-2 text-[10.5px] text-slate-600 break-words">
                <span className="inline-block px-1.5 py-px mr-1 rounded bg-[#dcfce7] text-[#0f6b4f] border border-[#bbf7d0] font-bold">WhatsApp</span>
                {b.whatsapp && <>{b.whatsapp.senderName}{b.whatsapp.phone ? ` · +${b.whatsapp.phone}` : ''}{b.whatsapp.groupName ? ` · ${b.whatsapp.groupName}` : ''}</>}
              </div>
            )}
            <div className="grid grid-cols-2 gap-1.5 mt-2.5">
              <div className="rounded-lg px-2 py-1.5 bg-[#f1f4fa] min-w-0">
                <div className="text-[9.5px] text-slate-500">Shift · Date</div>
                <div className="font-bold text-slate-900 uppercase text-[11px] truncate">{b.shiftName}</div>
                <div className="font-mono text-slate-500 text-[10px]">{fmtDate(b.businessDate)}</div>
              </div>
              <div className="rounded-lg px-2 py-1.5 bg-[#f1f4fa] min-w-0">
                <div className="text-[9.5px] text-slate-500">Action By</div>
                {b.actionBy
                  ? <><div className="font-bold text-[#dc2626] text-[11px] truncate">{b.actionBy}</div><div className="font-mono text-slate-500 text-[10px]">{fmtTime(b.actionAt)}</div></>
                  : <div className="text-slate-400 text-[11px]">-</div>}
              </div>
            </div>
            {(b.slipNumber || !!b.editCount || b.note || (b.status === 'PENDING' && b.lastError) || (b.status === 'REJECTED' && b.rejectReason)) && (
              <div className="mt-2 flex flex-col gap-0.5 text-[10.5px]">
                {b.slipNumber && <div className="font-mono text-slate-500">Slip {b.slipNumber}</div>}
                {!!b.editCount && <div className="font-bold text-amber-700">EDITED {fmtTime(b.editedAt ?? null)} ({b.editCount}×)</div>}
                {b.note && <div className="text-slate-500 italic">Note: {b.note}</div>}
                {b.status === 'PENDING' && b.lastError && <div className="text-red-600 font-semibold">Last try: {b.lastError}</div>}
                {b.status === 'REJECTED' && b.rejectReason && <div className="text-red-600">Reason: {b.rejectReason}</div>}
              </div>
            )}
            <div className={`grid ${b.status === 'PENDING' ? 'grid-cols-3' : 'grid-cols-1'} gap-1.5 mt-2.5 pt-2.5 border-t border-slate-200/80`}>
              <button type="button" onClick={() => setViewId(b.id)}
                className="py-2 rounded-lg bg-[#2563eb] active:bg-[#1d4ed8] text-white text-[11.5px] font-bold">View</button>
              {b.status === 'PENDING' && (
                <>
                  <button type="button" disabled={busyId !== null} onClick={() => accept(b)}
                    className="py-2 rounded-lg bg-[#059669] active:bg-[#047857] text-white text-[11.5px] font-bold disabled:opacity-50">
                    {busyId === b.id ? '...' : 'Accept'}
                  </button>
                  <button type="button" disabled={busyId !== null} onClick={() => { setRejecting(b); setReason(''); }}
                    className="py-2 rounded-lg bg-[#fee2e2] active:bg-[#fecaca] text-[#b91c1c] text-[11.5px] font-bold disabled:opacity-50">
                    Reject
                  </button>
                </>
              )}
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
                <th className={th}>Time</th>
                <th className={th}>Party</th>
                <th className={th}>UserName</th>
                <th className={th}>Shift</th>
                <th className={th}>Date</th>
                <th className={`${th} text-right`}>Total</th>
                <th className={`${th} text-center`}>Status</th>
                <th className={th}>Action By</th>
                <th className="py-2 px-2.5 text-center">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200">
              {loading ? (
                <tr><td colSpan={10} className="py-12 text-center text-slate-400">Loading...</td></tr>
              ) : rows.length === 0 ? (
                <tr><td colSpan={10} className="py-12 text-center text-slate-400">No chat entries found.</td></tr>
              ) : rows.map((b, i) => (
                <tr key={b.id} className="hover:bg-slate-50 align-top">
                  <td className={`${td} text-center font-mono text-slate-500`}>{i + 1}</td>
                  <td className={`${td} whitespace-nowrap`}>{fmtTime(b.createdAt)}</td>
                  <td className={`${td} font-bold text-slate-900 whitespace-nowrap`}>
                    {b.partyName}
                    {b.batchUid?.startsWith('WA-') && (
                      <div className="mt-1 font-normal text-[10px] text-slate-500" title={b.whatsapp?.message || ''}>
                        <span className="inline-block px-1.5 py-px mr-1 rounded bg-[#dcfce7] text-[#0f6b4f] border border-[#bbf7d0] font-bold">WhatsApp</span>
                        {b.whatsapp && <>{b.whatsapp.senderName}{b.whatsapp.phone ? ` · +${b.whatsapp.phone}` : ''}{b.whatsapp.groupName ? ` · ${b.whatsapp.groupName}` : ''}</>}
                      </div>
                    )}
                  </td>
                  <td className={`${td} font-mono`}>{b.userName}</td>
                  <td className={`${td} whitespace-nowrap`}>{b.shiftName}</td>
                  <td className={`${td} whitespace-nowrap`}>{fmtDate(b.businessDate)}</td>
                  {/* Numbers column hidden — the numbers are seen through View (Jantri popup) */}
                  <td className={`${td} text-right font-bold font-mono`}>{fmtAmt(b.totalAmount)}</td>
                  <td className={`${td} text-center`}>
                    <span className={`inline-block px-2 py-0.5 rounded border text-[10px] font-bold ${STATUS_STYLE[b.status] || ''}`}>{b.status}</span>
                    {b.slipNumber && <div className="mt-1 font-mono text-[10px] text-slate-500">{b.slipNumber}</div>}
                    {!!b.editCount && (
                      <div className="mt-1 text-[10px] font-bold text-amber-700" title={`Edited ${b.editCount} time(s)`}>
                        EDITED {fmtTime(b.editedAt ?? null)}
                      </div>
                    )}
                    {b.note && <div className="mt-1 text-slate-500 italic">Note: {b.note}</div>}
                    {b.status === 'PENDING' && b.lastError && <div className="mt-1 text-red-600 font-semibold">Last try: {b.lastError}</div>}
                    {b.status === 'REJECTED' && b.rejectReason && <div className="mt-1 text-red-600">Reason: {b.rejectReason}</div>}
                  </td>
                  <td className={`${td} whitespace-nowrap`}>
                    {b.actionBy && <><div className="font-bold text-[#dc2626]">{b.actionBy}</div><div className="text-[10px] text-slate-500">{fmtTime(b.actionAt)}</div></>}
                  </td>
                  <td className="py-1.5 px-2.5 text-center whitespace-nowrap">
                    <div className="flex gap-1 justify-center">
                      <button type="button" onClick={() => setViewId(b.id)}
                        className="px-2.5 py-1 bg-[#2563eb] hover:bg-[#1d4ed8] text-white font-bold rounded">
                        View
                      </button>
                    {b.status === 'PENDING' && (
                      <>
                        <button type="button" disabled={busyId !== null} onClick={() => accept(b)}
                          className="px-2.5 py-1 bg-[#059669] hover:bg-[#047857] text-white font-bold rounded disabled:opacity-50">
                          {busyId === b.id ? '...' : 'Accept'}
                        </button>
                        <button type="button" disabled={busyId !== null} onClick={() => { setRejecting(b); setReason(''); }}
                          className="px-2.5 py-1 bg-[#dc2626] hover:bg-[#b91c1c] text-white font-bold rounded disabled:opacity-50">
                          Reject
                        </button>
                      </>
                    )}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {rejecting && (
        <div className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-4" onMouseDown={() => setRejecting(null)}>
          <div className="bg-white rounded-md shadow-xl w-full max-w-md" onMouseDown={e => e.stopPropagation()}>
            <div className="bg-[#152847] text-white font-bold px-4 py-2.5 rounded-t-md">
              Reject — {rejecting.partyName} · ₹{fmtAmt(rejecting.totalAmount)}
            </div>
            <div className="p-4">
              <label className="block text-slate-600 mb-1">Reason (shown to the user)</label>
              <input autoFocus value={reason} maxLength={255} onChange={e => setReason(e.target.value)}
                onKeyDown={e => { if (e.key === 'Enter') submitReject(); }}
                className="w-full px-2.5 py-1.5 border border-slate-300 rounded text-xs focus:outline-none focus:ring-1 focus:ring-blue-500" />
              <div className="flex justify-end gap-2 mt-4">
                <button type="button" onClick={() => setRejecting(null)} className="px-3 py-1.5 bg-slate-200 hover:bg-slate-300 rounded font-bold">Cancel</button>
                <button type="button" disabled={busyId !== null} onClick={submitReject}
                  className="px-3 py-1.5 bg-[#dc2626] hover:bg-[#b91c1c] text-white rounded font-bold disabled:opacity-50">Reject</button>
              </div>
            </div>
          </div>
        </div>
      )}

      <ConfirmDialog
        open={accepting !== null}
        title="Accept Entry"
        message={accepting && (
          <>
            <div><span className="text-slate-500">Party:</span> <b>{accepting.partyName}</b> ({accepting.userName})</div>
            {accepting.batchUid?.startsWith('WA-') && accepting.whatsapp && (
              <div><span className="text-slate-500">WhatsApp:</span> {accepting.whatsapp.senderName}{accepting.whatsapp.phone ? ` · +${accepting.whatsapp.phone}` : ''}{accepting.whatsapp.groupName ? ` · ${accepting.whatsapp.groupName}` : ''}</div>
            )}
            <div><span className="text-slate-500">Shift:</span> <b>{accepting.shiftName}</b> · {fmtDate(accepting.businessDate)}</div>
            <div><span className="text-slate-500">Total:</span> <b>₹{fmtAmt(accepting.totalAmount)}</b> ({accepting.entries.length} numbers)</div>
            <div className="mt-2 text-slate-600">A slip will be created. Do you want to accept?</div>
          </>
        )}
        okText="OK"
        cancelText="Cancel"
        busy={accepting !== null && busyId === accepting.id}
        onOk={confirmAccept}
        onCancel={() => { if (!busyId) setAccepting(null); }}
      />

      <JantriViewModal
        open={viewId !== null && jantriSelected !== null}
        onClose={() => setViewId(null)}
        selectedTx={jantriSelected}
        list={jantriList}
      />
    </div>
  );
};

// A chat submit in the shape the Jantri View popup reads (party = the ledger, for its cut)
function batchToSlip(b: ChatBatch): TransactionItem {
  return {
    id: b.id,
    slipNumber: b.slipNumber || `CHAT-${b.id}`,
    shiftId: b.shiftId,
    shiftName: b.shiftName,
    partyId: b.ledgerId,
    partyName: b.partyName,
    totalAmount: Number(b.totalAmount) || 0,
    status: b.status,
    createdAt: b.createdAt,
    updatedAt: b.actionAt || b.createdAt,
    entries: b.entries.map(e => ({ numberValue: e.numberValue, amount: Number(e.amount) || 0, entryType: e.entryType })),
  };
}
