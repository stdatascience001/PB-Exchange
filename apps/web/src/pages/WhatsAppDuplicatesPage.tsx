import React, { useCallback, useEffect, useState } from 'react';
import { toast } from 'react-toastify';
import { apiRequest } from '../api/client.js';

// WhatsApp → Duplicate Entries (Super Admin / Developer / Admin): WhatsApp group messages with the
// same numbers and amounts as the party's entry already sent for the shift and day. No entry was
// made for them. Compare each with the original, then:
//   - Confirm duplicate: checked, stays without an entry
//   - Send for approval: the party meant it twice — a new entry, pending on Admin Reports →
//     Chat Numbers (Accept / Reject there, with the WhatsApp reply)

interface EntryRow { entryType: string; numberValue: string; amount: number }
interface DupRow {
  id: number;
  status: 'DUPLICATE' | 'CONFIRMED' | 'CONVERTED';
  partyName: string;
  senderName: string;
  phone: string;
  groupName: string;
  message: string;
  receivedAt: string | null;
  shiftName: string;
  businessDate: string;
  totalAmount: number;
  entries: EntryRow[];
  original: {
    batchId: number;
    status: string | null;
    totalAmount: number | null;
    slipNumber: string | null;
    message: string | null;
    receivedAt: string | null;
    entries: EntryRow[];
  };
  convertedBatchId: number | null;
  convertedStatus: string | null;
  convertedSlip: string | null;
  reviewedBy: string | null;
  reviewedAt: string | null;
  reviewNote: string | null;
}
interface Summary { new: number; confirmed: number; converted: number }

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
// Andar 4 → A4, Bahar 4 → B4, numbers as they are
const label = (e: EntryRow) => (e.entryType === 'HARUF_ANDAR' ? `A${e.numberValue}` : e.entryType === 'HARUF_BAHAR' ? `B${e.numberValue}` : e.numberValue);

const STATUS: Record<DupRow['status'], { text: string; cls: string }> = {
  DUPLICATE: { text: 'NEW DUPLICATE', cls: 'bg-orange-100 text-orange-800 border-orange-300' },
  CONFIRMED: { text: 'CONFIRMED DUPLICATE', cls: 'bg-slate-100 text-slate-700 border-slate-300' },
  CONVERTED: { text: 'SENT FOR APPROVAL', cls: 'bg-blue-100 text-blue-800 border-blue-300' },
};
const ENTRY_STATUS: Record<string, string> = {
  PENDING: 'bg-amber-100 text-amber-800 border-amber-300',
  PROCESSING: 'bg-blue-100 text-blue-800 border-blue-300',
  ACCEPTED: 'bg-emerald-100 text-emerald-800 border-emerald-300',
  REJECTED: 'bg-red-100 text-red-700 border-red-300',
  CANCELLED: 'bg-slate-100 text-slate-600 border-slate-300',
};

const Entries: React.FC<{ list: EntryRow[] }> = ({ list }) => (
  <div className="flex flex-wrap gap-1">
    {list.map((e, i) => (
      <span key={i} className="px-1.5 py-0.5 rounded bg-slate-100 border border-slate-200 font-mono text-[11px]">{label(e)}={fmtAmt(e.amount)}</span>
    ))}
  </div>
);

export const WhatsAppDuplicatesPage: React.FC = () => {
  const [date, setDate] = useState(todayStr());
  const [status, setStatus] = useState('');
  const [searchInput, setSearchInput] = useState('');
  const [search, setSearch] = useState('');
  const [rows, setRows] = useState<DupRow[]>([]);
  const [summary, setSummary] = useState<Summary | null>(null);
  const [loading, setLoading] = useState(false);
  const [compareId, setCompareId] = useState<number | null>(null);
  const [acting, setActing] = useState<{ row: DupRow; action: 'confirm' | 'convert' } | null>(null);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const p = new URLSearchParams();
      if (date) p.set('date', date);
      if (status) p.set('status', status);
      if (search) p.set('search', search);
      const res = await apiRequest<{ rows: DupRow[]; summary: Summary }>(`/whatsapp/duplicates?${p.toString()}`);
      setRows(res.data?.rows || []);
      setSummary(res.data?.summary || null);
    } catch (err: any) {
      toast.error(err?.message || 'Could not load duplicate entries');
    } finally {
      setLoading(false);
    }
  }, [date, status, search]);

  useEffect(() => { load(); }, [load]);
  // new duplicates show up without a refresh
  useEffect(() => {
    const t = setInterval(() => { if (!document.hidden) load(); }, 15000);
    return () => clearInterval(t);
  }, [load]);

  const act = async () => {
    if (!acting) return;
    setBusy(true);
    try {
      await apiRequest(`/whatsapp/duplicates/${acting.row.id}/${acting.action}`, {
        method: 'POST', body: JSON.stringify({ note: note.trim() || undefined }),
      });
      toast.success(acting.action === 'confirm' ? 'Marked as duplicate' : 'Sent for approval — see WhatsApp → WhatsApp Transaction');
      setActing(null);
      load();
    } catch (err: any) {
      toast.error(err?.message || 'Could not save');
    } finally {
      setBusy(false);
    }
  };

  const th = 'py-2 px-2.5 border-r border-[#223b63]';
  const td = 'py-1.5 px-2.5 border-r border-slate-200';
  const compare = rows.find(r => r.id === compareId) || null;

  return (
    <div className="min-h-full bg-[#eaedf2] p-2 sm:p-3 flex flex-col text-slate-800 font-sans text-xs">
      {/* Phone (below md): a filter card — title, Date | Status, Search box + Search, summary pills —
          same fields and handlers */}
      <div className="bg-white border border-slate-300 rounded-xl md:rounded-md shadow-xs p-3 md:px-3 md:py-2 mb-2 md:mb-2.5 grid grid-cols-2 md:flex md:flex-wrap items-center gap-2">
        <span className="col-span-2 font-extrabold md:font-bold text-[17px] md:text-sm text-[#152847] md:text-slate-900 md:mr-2">WhatsApp Duplicate Entries</span>
        <div className="flex flex-col md:contents gap-1 min-w-0">
          <span className="flex items-center justify-between md:contents">
            <label className="text-slate-600 text-[11px] md:text-xs font-semibold md:font-normal">Date</label>
            {date && <button type="button" onClick={() => setDate('')} className="md:hidden text-[11px] text-slate-500 underline">All dates</button>}
          </span>
          <input type="date" value={date} onChange={e => setDate(e.target.value)} className="w-full md:w-auto px-2 py-2 md:py-1 border border-slate-300 rounded-lg md:rounded text-xs" />
          {date && <button type="button" onClick={() => setDate('')} className="hidden md:inline text-[11px] text-slate-500 underline">All dates</button>}
        </div>
        <div className="flex flex-col md:contents gap-1 min-w-0">
          <label className="text-slate-600 text-[11px] md:text-xs font-semibold md:font-normal md:ml-1">Status</label>
        <select value={status} onChange={e => setStatus(e.target.value)} className="w-full md:w-auto px-2 py-2 md:py-1 border border-slate-300 rounded-lg md:rounded text-xs">
          <option value="">ALL</option>
          <option value="DUPLICATE">NEW DUPLICATE</option>
          <option value="CONFIRMED">CONFIRMED DUPLICATE</option>
          <option value="CONVERTED">SENT FOR APPROVAL</option>
        </select>
        </div>
        <input value={searchInput} onChange={e => setSearchInput(e.target.value)} placeholder="SEARCH PARTY / NAME / PHONE..."
          onKeyDown={e => { if (e.key === 'Enter') { if (searchInput !== search) setSearch(searchInput); else load(); } }}
          className="col-span-2 px-3 md:px-2 py-2.5 md:py-1 bg-[#f1f4fa] md:bg-white border border-slate-300 rounded-xl md:rounded text-[12.5px] md:text-xs w-full md:w-52" />
        <button type="button" onClick={() => { if (searchInput !== search) setSearch(searchInput); else load(); }}
          className="col-span-2 md:col-auto px-3 py-2.5 md:py-1 bg-[#0d9488] hover:bg-[#0f766e] text-white font-bold text-[12.5px] md:text-xs rounded-xl md:rounded">Search</button>
        {summary && (
          <div className="col-span-2 md:ml-auto flex flex-wrap gap-1.5 font-bold">
            <span className="px-2 py-1 rounded bg-orange-100 text-orange-800">New {summary.new}</span>
            <span className="px-2 py-1 rounded bg-slate-100 text-slate-700">Confirmed {summary.confirmed}</span>
            <span className="px-2 py-1 rounded bg-blue-100 text-blue-800">Sent for approval {summary.converted}</span>
          </div>
        )}
      </div>

      {/* Phone: a card per duplicate — party + sender, received time, status, amount, message,
          numbers, shift, original entry, review notes, Compare / Confirm / Send for approval */}
      <div className="md:hidden flex flex-col gap-2">
        {loading && rows.length === 0 ? (
          <div className="py-12 text-center text-slate-400">Loading...</div>
        ) : rows.length === 0 ? (
          <div className="py-12 text-center text-slate-400">No duplicate WhatsApp entries.</div>
        ) : rows.map((r, i) => (
          <div key={r.id} className="rounded-xl border border-slate-200 bg-white shadow-sm p-3">
            <div className="flex items-start gap-2">
              <span className="mt-px h-5 min-w-6 px-1.5 rounded-md bg-[#152847] text-white text-[10px] font-bold font-mono flex items-center justify-center">{i + 1}</span>
              <div className="flex-1 min-w-0">
                <div className="font-extrabold text-[13.5px] text-slate-900 uppercase leading-tight">{r.partyName}</div>
                <div className="font-mono text-[10.5px] text-slate-500">{fmtTime(r.receivedAt)}</div>
              </div>
              <div className="text-right shrink-0">
                <span className={`inline-block px-2 py-0.5 rounded-full border text-[10px] font-bold whitespace-nowrap ${STATUS[r.status].cls}`}>{STATUS[r.status].text}</span>
                <div className="font-mono font-extrabold text-[15px] text-slate-900 mt-0.5">₹{fmtAmt(r.totalAmount)}</div>
              </div>
            </div>
            <div className="mt-2 text-[10.5px] text-slate-600 break-words">
              <span className="inline-block px-1.5 py-px mr-1 rounded bg-[#dcfce7] text-[#0f6b4f] border border-[#bbf7d0] font-bold">WhatsApp</span>
              {r.senderName}{r.phone ? ` · +${r.phone}` : ''}{r.groupName ? ` · ${r.groupName}` : ''}
            </div>
            {r.message && (
              <div className="mt-2 rounded-lg px-2 py-1.5 bg-[#f1f4fa] text-[11.5px] text-slate-800 whitespace-pre-wrap break-words line-clamp-4">{r.message}</div>
            )}
            <div className="mt-2"><Entries list={r.entries} /></div>
            <div className="grid grid-cols-2 gap-1.5 mt-2.5">
              <div className="rounded-lg px-2 py-1.5 bg-[#f1f4fa] min-w-0">
                <div className="text-[9.5px] text-slate-500">Shift · Date</div>
                <div className="font-bold text-slate-900 uppercase text-[11px] truncate">{r.shiftName}</div>
                <div className="font-mono text-slate-500 text-[10px]">{fmtDate(r.businessDate)}</div>
              </div>
              <div className="rounded-lg px-2 py-1.5 bg-[#f1f4fa] min-w-0">
                <div className="text-[9.5px] text-slate-500">Original Entry</div>
                <div className="flex flex-wrap items-center gap-1">
                  <span className="font-mono font-bold text-[11px]">#{r.original.batchId}</span>
                  {r.original.status && (
                    <span className={`inline-block px-1.5 py-px rounded border text-[9.5px] font-bold ${ENTRY_STATUS[r.original.status] || ''}`}>{r.original.status}</span>
                  )}
                </div>
                {r.original.slipNumber && <div className="font-mono text-[10px] text-slate-500">{r.original.slipNumber}</div>}
                <div className="font-mono text-[10px] text-slate-500">{fmtTime(r.original.receivedAt)}</div>
              </div>
            </div>
            {((r.status === 'CONVERTED' && r.convertedStatus) || r.reviewedBy || r.reviewNote) && (
              <div className="mt-2 flex flex-col gap-0.5 text-[10.5px]">
                {r.status === 'CONVERTED' && r.convertedStatus && (
                  <div className="text-slate-600">Entry #{r.convertedBatchId}: <b>{r.convertedStatus}</b>{r.convertedSlip ? ` · ${r.convertedSlip}` : ''}</div>
                )}
                {r.reviewedBy && <div><b className="text-[#dc2626]">{r.reviewedBy}</b> · {fmtTime(r.reviewedAt)}</div>}
                {r.reviewNote && <div className="italic text-slate-500">{r.reviewNote}</div>}
              </div>
            )}
            <div className={`grid ${r.status === 'DUPLICATE' ? 'grid-cols-3' : 'grid-cols-1'} gap-1.5 mt-2.5 pt-2.5 border-t border-slate-200/80`}>
              <button type="button" onClick={() => setCompareId(r.id)}
                className="py-2 rounded-lg bg-[#2563eb] active:bg-[#1d4ed8] text-white text-[11px] font-bold">Compare</button>
              {r.status === 'DUPLICATE' && (
                <>
                  <button type="button" onClick={() => { setActing({ row: r, action: 'confirm' }); setNote(''); }}
                    className="py-2 rounded-lg bg-slate-600 active:bg-slate-700 text-white text-[11px] font-bold leading-tight">Confirm duplicate</button>
                  <button type="button" onClick={() => { setActing({ row: r, action: 'convert' }); setNote(''); }}
                    className="py-2 rounded-lg bg-[#059669] active:bg-[#047857] text-white text-[11px] font-bold leading-tight">Send for approval</button>
                </>
              )}
            </div>
          </div>
        ))}
      </div>

      <div className="hidden md:block bg-white border border-slate-300 rounded-md shadow-xs overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs border-collapse">
            <thead>
              <tr className="bg-[#152847] text-white font-bold text-[11px] whitespace-nowrap">
                <th className={`${th} w-10 text-center`}>Sr</th>
                <th className={th}>Received</th>
                <th className={th}>User</th>
                <th className={th}>Phone</th>
                <th className={th}>WhatsApp Message</th>
                <th className={th}>Numbers</th>
                <th className={`${th} text-right`}>Amount</th>
                <th className={th}>Shift</th>
                <th className={th}>Original Entry</th>
                <th className={`${th} text-center`}>Status</th>
                <th className="py-2 px-2.5 text-center">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200">
              {loading && rows.length === 0 ? (
                <tr><td colSpan={11} className="py-12 text-center text-slate-400">Loading...</td></tr>
              ) : rows.length === 0 ? (
                <tr><td colSpan={11} className="py-12 text-center text-slate-400">No duplicate WhatsApp entries.</td></tr>
              ) : rows.map((r, i) => (
                <tr key={r.id} className="hover:bg-slate-50 align-top">
                  <td className={`${td} text-center font-mono text-slate-500`}>{i + 1}</td>
                  <td className={`${td} whitespace-nowrap`}>{fmtTime(r.receivedAt)}</td>
                  <td className={`${td} whitespace-nowrap`}>
                    <div className="font-bold text-slate-900">{r.partyName}</div>
                    <div className="text-[10px] text-slate-500">{r.senderName}{r.groupName ? ` · ${r.groupName}` : ''}</div>
                  </td>
                  <td className={`${td} font-mono whitespace-nowrap`}>{r.phone ? `+${r.phone}` : ''}</td>
                  <td className={`${td} max-w-[220px]`}><div className="whitespace-pre-wrap break-words line-clamp-4">{r.message}</div></td>
                  <td className={`${td} min-w-[140px]`}><Entries list={r.entries} /></td>
                  <td className={`${td} text-right font-bold font-mono`}>{fmtAmt(r.totalAmount)}</td>
                  <td className={`${td} whitespace-nowrap`}>{r.shiftName}<div className="text-[10px] text-slate-500">{fmtDate(r.businessDate)}</div></td>
                  <td className={`${td} whitespace-nowrap`}>
                    <div className="font-mono font-bold">#{r.original.batchId}</div>
                    {r.original.status && (
                      <span className={`inline-block mt-0.5 px-1.5 py-px rounded border text-[10px] font-bold ${ENTRY_STATUS[r.original.status] || ''}`}>{r.original.status}</span>
                    )}
                    {r.original.slipNumber && <div className="font-mono text-[10px] text-slate-500">{r.original.slipNumber}</div>}
                    <div className="text-[10px] text-slate-500">{fmtTime(r.original.receivedAt)}</div>
                  </td>
                  <td className={`${td} text-center`}>
                    <span className={`inline-block px-2 py-0.5 rounded border text-[10px] font-bold whitespace-nowrap ${STATUS[r.status].cls}`}>{STATUS[r.status].text}</span>
                    {r.status === 'CONVERTED' && r.convertedStatus && (
                      <div className="mt-1 text-[10px] text-slate-600">Entry #{r.convertedBatchId}: <b>{r.convertedStatus}</b>{r.convertedSlip ? ` · ${r.convertedSlip}` : ''}</div>
                    )}
                    {r.reviewedBy && <div className="mt-1 text-[10px]"><b className="text-[#dc2626]">{r.reviewedBy}</b> · {fmtTime(r.reviewedAt)}</div>}
                    {r.reviewNote && <div className="mt-0.5 text-[10px] italic text-slate-500">{r.reviewNote}</div>}
                  </td>
                  <td className="py-1.5 px-2.5 text-center whitespace-nowrap">
                    <div className="flex gap-1 justify-center">
                      <button type="button" onClick={() => setCompareId(r.id)}
                        className="px-2.5 py-1 bg-[#2563eb] hover:bg-[#1d4ed8] text-white font-bold rounded">Compare</button>
                      {r.status === 'DUPLICATE' && (
                        <>
                          <button type="button" onClick={() => { setActing({ row: r, action: 'confirm' }); setNote(''); }}
                            className="px-2.5 py-1 bg-slate-600 hover:bg-slate-700 text-white font-bold rounded">Confirm duplicate</button>
                          <button type="button" onClick={() => { setActing({ row: r, action: 'convert' }); setNote(''); }}
                            className="px-2.5 py-1 bg-[#059669] hover:bg-[#047857] text-white font-bold rounded">Send for approval</button>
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

      {/* Original vs duplicate, side by side */}
      {compare && (
        <div className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-3" onMouseDown={() => setCompareId(null)}>
          <div className="bg-white rounded-md shadow-xl w-full max-w-3xl max-h-[90vh] overflow-y-auto text-xs" onMouseDown={e => e.stopPropagation()}>
            <div className="bg-[#152847] text-white font-bold text-sm px-4 py-2.5 rounded-t-md flex items-center">
              <span className="flex-1">Compare — {compare.partyName} · {compare.shiftName} ({fmtDate(compare.businessDate)})</span>
              <button type="button" onClick={() => setCompareId(null)} className="px-2 text-lg leading-none" aria-label="Close">×</button>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 p-4">
              {[
                { title: `Original entry #${compare.original.batchId}`, at: compare.original.receivedAt, msg: compare.original.message, list: compare.original.entries,
                  total: compare.original.totalAmount, extra: compare.original.status ? `${compare.original.status}${compare.original.slipNumber ? ` · ${compare.original.slipNumber}` : ''}` : '' },
                { title: 'Duplicate message', at: compare.receivedAt, msg: compare.message, list: compare.entries, total: compare.totalAmount, extra: STATUS[compare.status].text },
              ].map((c, i) => (
                <div key={i} className={`border rounded-md p-3 ${i === 1 ? 'border-orange-300 bg-orange-50/40' : 'border-slate-200'}`}>
                  <div className="font-bold text-slate-900">{c.title}</div>
                  <div className="text-[11px] text-slate-500 mb-2">{fmtTime(c.at)}{c.extra ? ` · ${c.extra}` : ''}</div>
                  <div className="whitespace-pre-wrap break-words bg-white border border-slate-200 rounded p-2 mb-2 text-[12px]">{c.msg || '—'}</div>
                  <Entries list={c.list} />
                  <div className="mt-2 font-bold">Total: ₹{c.total != null ? fmtAmt(c.total) : '—'}</div>
                </div>
              ))}
            </div>
            <div className="px-4 pb-4 text-[11px] text-slate-500">
              From {compare.senderName}{compare.phone ? ` (+${compare.phone})` : ''}{compare.groupName ? ` in ${compare.groupName}` : ''}
            </div>
          </div>
        </div>
      )}

      {/* Confirm duplicate / Send for approval */}
      {acting && (
        <div className="fixed inset-0 z-[60] bg-black/40 flex items-center justify-center p-4" onMouseDown={() => !busy && setActing(null)}>
          <div className="bg-white rounded-md shadow-xl w-full max-w-md text-xs" onMouseDown={e => e.stopPropagation()}>
            <div className="bg-[#152847] text-white font-bold text-sm px-4 py-2.5 rounded-t-md">
              {acting.action === 'confirm' ? 'Confirm duplicate' : 'Send for approval as a new entry'}
            </div>
            <div className="px-4 py-4 text-slate-700 text-[13px] leading-relaxed space-y-2">
              <div><b>{acting.row.partyName}</b> · {acting.row.shiftName} · ₹{fmtAmt(acting.row.totalAmount)}</div>
              <div>
                {acting.action === 'confirm'
                  ? 'This message stays a duplicate: no entry is made for it.'
                  : 'A new entry is made from this message and waits for approval on WhatsApp → WhatsApp Transaction. The party gets the "waiting for approval" reply on WhatsApp.'}
              </div>
              <input value={note} onChange={e => setNote(e.target.value)} maxLength={255} placeholder="Note (optional)"
                className="w-full px-2 py-1.5 border border-slate-300 rounded text-xs" />
            </div>
            <div className="flex justify-end gap-2 px-4 pb-4">
              <button type="button" disabled={busy} onClick={() => setActing(null)}
                className="px-4 py-1.5 bg-slate-200 hover:bg-slate-300 text-slate-800 rounded font-bold disabled:opacity-50">Cancel</button>
              <button type="button" disabled={busy} onClick={act}
                className={`px-4 py-1.5 text-white rounded font-bold disabled:opacity-50 ${acting.action === 'confirm' ? 'bg-slate-600 hover:bg-slate-700' : 'bg-[#059669] hover:bg-[#047857]'}`}>
                {busy ? '...' : acting.action === 'confirm' ? 'Confirm duplicate' : 'Send for approval'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
