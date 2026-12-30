import React, { useState, useEffect, useRef } from 'react';
import { ShiftDto } from '@pb/types';
import { apiRequest } from '../api/client.js';
import { ArrowLeft, X } from 'lucide-react';
import { DateDMYInput } from '../components/DateDMYInput.js';

interface ProductivityReportPageProps {
  shifts?: ShiftDto[];
  onNavigate?: (page: string) => void;
}

interface ProductivityRow {
  staffId: number;
  name: string;
  mobile: string;
  address: string;
  role: string;
  username: string;
  // slips saved (live Free Count)
  freeCount?: number;
  // seconds: Σ gaps longer than D-Min / Σ time on each slip / time at the desk (taken + gaps)
  freeTime: number;
  timeTaken: number;
  tTime: number;
  // number entries / Σ slip amount
  tCount: number;
  tAmount: number;
}

// GET /transactions/productivity-detail — one operator's slips (Name click popup)
interface ProductivitySlip {
  transactionId: number;
  partyName: string;
  shiftName: string;
  startAt: string;
  endAt: string;
  timeTaken: number;
  freeTime: number;
  tCount: number;
  tAmount: number;
  updatedBy: string;
  updatedAt: string;
}

// Summary times as live: hours.minutes — 0.17 (17 min), 1.50 (1 h 50 min); no time → 0
const hm = (sec: number) => {
  const s = Math.max(0, Math.round(sec || 0));
  if (s === 0) return '0';
  return `${Math.floor(s / 3600)}.${String(Math.floor((s % 3600) / 60)).padStart(2, '0')}`;
};
// Popup durations as live: 00:00:56
const hms = (sec: number) => {
  const s = Math.max(0, Math.round(sec || 0));
  return [Math.floor(s / 3600), Math.floor((s % 3600) / 60), s % 60].map(n => String(n).padStart(2, '0')).join(':');
};
// Popup stamps as live: 16-10-2026 14:31 (stored wall-clock values, printed as stored)
const stamp = (v: string) => {
  if (!v) return '-';
  const [d, t] = v.replace('T', ' ').slice(0, 16).split(' ');
  return `${d.split('-').reverse().join('-')} ${t || ''}`.trim();
};

// Browser-local today (toISOString() is UTC and gave yesterday before 05:30 IST)
const todayInputDate = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
// Whole numbers without grouping, as live prints them (11245, 415623)
const fmt = (n: number) => String(Math.round(n || 0));

const TH = 'py-2.5 px-3 border-r border-[#223b63]';
const TD = 'py-2 px-3 font-semibold text-slate-700 border-r border-slate-200';
// Name popup: a slip with more than 20 minutes of Free Time is shown in red (live 00:38:26)
const FREE_TIME_ALERT_SEC = 20 * 60;
// Live column order: Sr. | Name | Mobile | Address | User Type | User | Free Count | Free Time |
// Time Taken | T-Time | T-Count | T-Amount
const PROD_COLS = [
  { label: 'Sr.', w: 'w-10', align: 'text-center' },
  { label: 'Name', w: 'w-40', align: 'text-center' },
  { label: 'Mobile', w: 'w-20', align: 'text-center' },
  { label: 'Address', w: 'w-20', align: 'text-center' },
  { label: 'User Type', w: 'w-40', align: 'text-center' },
  { label: 'User', w: 'w-20', align: 'text-center' },
  { label: 'Free Count', w: 'w-20', align: 'text-right' },
  { label: 'Free Time', w: 'w-20', align: 'text-right' },
  { label: 'Time Taken', w: 'w-20', align: 'text-right' },
  { label: 'T-Time', w: 'w-20', align: 'text-right' },
  { label: 'T-Count', w: 'w-20', align: 'text-right' },
  { label: 'T-Amount', w: 'w-20', align: 'text-right' },
];

export const ProductivityReportPage: React.FC<ProductivityReportPageProps> = ({ shifts = [], onNavigate }) => {
  const [fromDate, setFromDate] = useState(todayInputDate());
  const [toDate, setToDate] = useState(todayInputDate());
  const [shiftId, setShiftId] = useState('');
  // D-Min: a gap between two of an operator's slips counts as Free Time only when it is longer
  // than this many minutes (blank → Free Time 0, as the live page shows)
  const [dMin, setDMin] = useState('');
  const [rows, setRows] = useState<ProductivityRow[]>([]);
  const [loading, setLoading] = useState(false);
  // Only the latest Search may fill the table
  const reqRef = useRef(0);
  // Name click → TRANSACTION PRODUCTIVITY REPORT popup (that operator's slips)
  const [detailFor, setDetailFor] = useState<ProductivityRow | null>(null);
  const [detail, setDetail] = useState<ProductivitySlip[]>([]);
  const [detailLoading, setDetailLoading] = useState(false);

  const fetchList = async () => {
    const reqId = ++reqRef.current;
    setLoading(true);
    try {
      const params = new URLSearchParams({ fromDate, toDate });
      if (shiftId) params.append('shiftId', shiftId);
      if (parseFloat(dMin) > 0) params.append('dMin', String(parseFloat(dMin)));
      const res = await apiRequest<ProductivityRow[]>(`/transactions/productivity-report?${params.toString()}`);
      if (reqId !== reqRef.current) return;
      setRows(res.data || []);
    } catch (err) {
      if (reqId !== reqRef.current) return;
      console.warn('Failed to load productivity report:', err);
    } finally {
      if (reqId === reqRef.current) setLoading(false);
    }
  };

  const openDetail = async (r: ProductivityRow) => {
    setDetailFor(r);
    setDetail([]);
    setDetailLoading(true);
    try {
      const params = new URLSearchParams({ fromDate, toDate, userId: String(r.staffId) });
      if (shiftId) params.append('shiftId', shiftId);
      const res = await apiRequest<ProductivitySlip[]>(`/transactions/productivity-detail?${params.toString()}`);
      setDetail(res.data || []);
    } catch (err) {
      console.warn('Failed to load productivity detail:', err);
    } finally {
      setDetailLoading(false);
    }
  };
  // Esc closes the popup
  useEffect(() => {
    if (!detailFor) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setDetailFor(null); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [detailFor]);

  // Live flow: the page opens with the cursor on From's day and an empty table; Enter walks
  // From DD -> MM -> YYYY -> To DD -> MM -> YYYY -> Shift -> D-Min -> Search, and the report
  // loads on Search (Enter or click) with a spinner on the button.
  const [hasSearched, setHasSearched] = useState(false);
  const focusById = (id: string) => {
    const el = document.getElementById(id) as HTMLInputElement | null;
    el?.focus();
    if (el instanceof HTMLInputElement) el.select();
  };
  const enterTo = (id: string) => (e: React.KeyboardEvent) => {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    focusById(id);
  };
  useEffect(() => {
    focusById('prod-fromDate-dd');
  }, []);

  const handleSearch = (e: React.FormEvent) => {
    e.preventDefault();
    if (loading) return;
    setHasSearched(true);
    fetchList();
  };

  const handleExportExcel = () => {
    if (rows.length === 0) {
      alert('No records available to export.');
      return;
    }
    const csvContent = 'data:text/csv;charset=utf-8,' +
      ['Sr,Name,Mobile,Address,User Type,User,Free Count,Free Time,Time Taken,T-Time,T-Count,T-Amount'].concat(
        rows.map((r, i) => `${i + 1},"${r.name}","${r.mobile}","${r.address}","${r.role}","${r.username}",${r.freeCount ?? 0},${hm(r.freeTime)},${hm(r.timeTaken)},${hm(r.tTime)},${r.tCount},${fmt(r.tAmount)}`)
      ).join('\n');
    const link = document.createElement('a');
    link.setAttribute('href', encodeURI(csvContent));
    link.setAttribute('download', 'productivity_report.csv');
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  const totalTCount = rows.reduce((s, r) => s + r.tCount, 0);
  const totalTAmount = rows.reduce((s, r) => s + r.tAmount, 0);

  return (
    <div className="min-h-full bg-[#eaedf2] p-2 sm:p-3 flex flex-col justify-between text-slate-800 select-none font-sans text-xs">
      <div className="bg-white rounded-md shadow-sm border border-slate-300 overflow-hidden flex flex-col flex-1">
        {/* Phone (below md): Back + title, From | To, Shift | D-Min, Search, Excel in a grid; the
            md:contents wrappers leave the desktop row exactly as before (same fields and ids) */}
        <form onSubmit={handleSearch} className="p-3 md:p-2.5 grid grid-cols-2 md:flex md:flex-wrap items-center justify-between gap-2.5 md:gap-3 border-b border-slate-200 bg-white">
          <div className="col-span-2 grid grid-cols-2 gap-2.5 md:flex md:flex-wrap md:items-center">
            <div className="col-span-2 flex items-center gap-2 md:contents">
            {onNavigate && (
              <button type="button" onClick={() => onNavigate('dashboard')} className="p-1 text-slate-800 hover:bg-slate-100 rounded">
                <ArrowLeft className="w-4 h-4" />
              </button>
            )}
            <span className="font-extrabold md:font-bold text-[17px] md:text-sm text-[#152847] md:text-slate-900 tracking-tight md:mr-2">Productivity Report</span>
            {hasSearched && !loading && <span className="md:hidden ml-auto font-mono font-semibold text-[11px] text-slate-500">{rows.length} user{rows.length === 1 ? '' : 's'}</span>}
            </div>
            <div className="flex flex-col gap-1 min-w-0 md:contents [&>div]:py-1.5 md:[&>div]:py-1 [&>div]:justify-center md:[&>div]:justify-start [&>div]:rounded-lg md:[&>div]:rounded">
            <span className="text-slate-600 font-semibold md:font-medium text-[11px] md:text-xs">From</span>
            <DateDMYInput value={fromDate} onChange={setFromDate} idPrefix="prod-fromDate" separator="-" onEnterFromYear={() => focusById('prod-toDate-dd')} />
            </div>
            <div className="flex flex-col gap-1 min-w-0 md:contents [&>div]:py-1.5 md:[&>div]:py-1 [&>div]:justify-center md:[&>div]:justify-start [&>div]:rounded-lg md:[&>div]:rounded">
            <span className="text-slate-600 font-semibold md:font-medium text-[11px] md:text-xs">To</span>
            <DateDMYInput value={toDate} onChange={setToDate} idPrefix="prod-toDate" separator="-" onEnterFromYear={() => focusById('prod-shift')} />
            </div>
            <div className="flex flex-col gap-1 min-w-0 md:contents">
            <span className="text-slate-600 font-semibold md:font-medium text-[11px] md:text-xs">Shift</span>
            <select
              id="prod-shift"
              value={shiftId}
              onChange={(e) => setShiftId(e.target.value)}
              onKeyDown={enterTo('prod-dmin')}
              className="w-full md:w-auto px-3 py-2 md:py-1 bg-[#fef08a] border border-amber-300 rounded-lg md:rounded text-xs font-bold text-slate-900 uppercase focus:outline-none focus:ring-1 focus:ring-amber-500 cursor-pointer min-w-0 md:min-w-32 shadow-xs"
            >
              <option value="">ALL</option>
              {/* only the Active shifts (Master → Shift: Active), as the other shift pickers */}
              {shifts.filter(s => s.isActive !== false).map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
            </select>
            </div>
            <div className="flex flex-col gap-1 min-w-0 md:contents">
            <span className="text-slate-600 font-semibold md:font-medium text-[11px] md:text-xs">D-Min</span>
            <input id="prod-dmin" type="number" value={dMin} onChange={(e) => setDMin(e.target.value)} onKeyDown={enterTo('prod-search-btn')} placeholder="D-Min" className="w-full md:w-20 px-2 py-2 md:py-1 bg-white border border-slate-300 rounded-lg md:rounded text-xs font-semibold text-slate-800 focus:outline-none focus:bg-[#fde68a]" />
            </div>
            <button id="prod-search-btn" type="submit" disabled={loading} className="col-span-2 md:col-auto px-10 py-2.5 md:py-1 bg-[#00897b] hover:bg-[#00796b] active:bg-[#00695c] text-white font-bold text-[12.5px] md:text-xs rounded-xl md:rounded shadow-xs transition-colors focus:outline-none focus:ring-2 focus:ring-amber-400 disabled:opacity-80 inline-flex items-center justify-center gap-1.5">
              Search
              {/* Spinner while the report loads, as on live */}
              {loading && <span className="inline-block h-3 w-3 rounded-full border-2 border-white border-t-transparent animate-spin" />}
            </button>
          </div>
          <button type="button" onClick={handleExportExcel} className="col-span-2 md:col-auto px-4 py-2.5 md:py-1 bg-[#15803d] hover:bg-[#166534] active:bg-[#14532d] text-white font-bold text-[12.5px] md:text-xs rounded-xl md:rounded shadow-xs transition-colors">
            Excel
          </button>
        </form>

        {/* Phone: totals bar, then a card per user — the name opens the user's slips, as on desktop */}
        <div className="md:hidden flex-1 bg-[#f4f6fa] p-2 flex flex-col gap-2">
          {loading ? (
            <div className="py-14 text-center text-slate-400 font-medium">Loading...</div>
          ) : !hasSearched ? (
            <div className="py-14 text-center text-slate-400 font-medium">Pick the dates and tap Search.</div>
          ) : rows.length === 0 ? (
            <div className="py-14 text-center text-slate-400 font-medium">No records found for this filter.</div>
          ) : (<>
            <div className="rounded-xl bg-[#152847] text-white px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
              <span className="text-[11.5px] font-semibold">Users: <span className="font-mono font-bold">{rows.length}</span></span>
              <span className="text-[11.5px] font-semibold">T-Count: <span className="font-mono font-bold">{fmt(totalTCount)}</span></span>
              <span className="text-[11.5px] font-semibold">T-Amount: <span className="font-mono font-extrabold text-[14px]">{fmt(totalTAmount)}</span></span>
            </div>
            {rows.map((r, idx) => (
              <div key={r.staffId} className="rounded-xl border border-slate-200 bg-white shadow-sm p-3">
                <div className="flex items-start gap-2">
                  <span className="mt-px h-5 min-w-6 px-1.5 rounded-md bg-[#152847] text-white text-[10px] font-bold font-mono flex items-center justify-center">{idx + 1}</span>
                  <div className="flex-1 min-w-0">
                    <button type="button" onClick={() => openDetail(r)} title="Show this user's slips"
                      className="text-left font-extrabold text-[13.5px] text-[#1e3a8a] uppercase leading-tight underline decoration-dotted underline-offset-2">{r.name}</button>
                    <div className="text-[10.5px] text-slate-500 uppercase">
                      {r.username}{r.role ? ` · ${r.role}` : ''}
                    </div>
                    {r.mobile && <a href={`tel:${r.mobile}`} className="text-[10.5px] font-mono text-[#1e4fa3]">{r.mobile}</a>}
                    {r.address && <div className="text-[10.5px] text-slate-500 uppercase break-words">{r.address}</div>}
                  </div>
                  <div className="text-right shrink-0">
                    <div className="text-[9.5px] text-slate-500">T-Amount</div>
                    <div className="font-mono font-extrabold text-[15px] text-slate-900">{fmt(r.tAmount)}</div>
                  </div>
                </div>
                <div className="grid grid-cols-3 gap-1.5 mt-2.5">
                  {([
                    ['Free Count', String(r.freeCount ?? 0)],
                    ['Free Time', hm(r.freeTime)],
                    ['Time Taken', hm(r.timeTaken)],
                    ['T-Time', hm(r.tTime)],
                    ['T-Count', fmt(r.tCount)],
                  ] as const).map(([k, v]) => (
                    <div key={k} className="rounded-lg px-2 py-1.5 bg-[#f1f4fa] min-w-0">
                      <div className="text-[9.5px] text-slate-500">{k}</div>
                      <div className="font-mono font-bold text-[12px] text-slate-900">{v}</div>
                    </div>
                  ))}
                </div>
              </div>
            ))}
          </>)}
        </div>

        <div className="hidden md:block overflow-auto flex-1 max-h-[calc(100vh-190px)]">
          <table className="w-auto min-w-[1080px] text-left text-xs border-separate border-spacing-0">
            <thead className="sticky top-0 z-10">
              <tr className="bg-[#152847] text-white font-bold text-[11px] whitespace-nowrap">
                {PROD_COLS.map(c => <th key={c.label} className={`${TH} ${c.w} ${c.align}`}>{c.label}</th>)}
              </tr>
            </thead>
            <tbody className="font-sans text-xs whitespace-nowrap">
              {loading ? (
                <tr><td colSpan={12} className="py-14 text-center text-slate-400 font-medium">Loading...</td></tr>
              ) : !hasSearched ? (
                <tr><td colSpan={12} className="py-14" /></tr>
              ) : rows.length === 0 ? (
                <tr><td colSpan={12} className="py-14 text-center text-slate-400 font-medium">No records found for this filter.</td></tr>
              ) : (
                rows.map((r, idx) => (
                  <tr key={r.staffId} className="even:bg-slate-50/60 hover:bg-slate-50 [&>td]:border-b [&>td]:border-slate-200">
                    <td className={`${TD} text-center`}>{idx + 1}</td>
                    <td
                      className={`${TD} text-center uppercase bg-[#f1f1f1] cursor-pointer hover:text-blue-700 hover:underline`}
                      onClick={() => openDetail(r)}
                      title="Show this user's slips"
                    >
                      {r.name}
                    </td>
                    <td className={`${TD} text-center`}>{r.mobile}</td>
                    <td className={`${TD} text-center uppercase whitespace-normal`}>{r.address}</td>
                    <td className={`${TD} text-center uppercase`}>{r.role}</td>
                    <td className={`${TD} text-center uppercase bg-[#f1f1f1]`}>{r.username}</td>
                    <td className={`${TD} text-right`}>{r.freeCount ?? 0}</td>
                    <td className={`${TD} text-right`}>{hm(r.freeTime)}</td>
                    <td className={`${TD} text-right`}>{hm(r.timeTaken)}</td>
                    <td className={`${TD} text-right`}>{hm(r.tTime)}</td>
                    <td className={`${TD} text-right`}>{fmt(r.tCount)}</td>
                    <td className={`${TD} text-right`}>{fmt(r.tAmount)}</td>
                  </tr>
                ))
              )}
            </tbody>
            {/* Live footer repeats the column names; T-Count / T-Amount carry the totals */}
            {!loading && rows.length > 0 && (
              <tfoot className="sticky bottom-0 z-10">
                <tr className="bg-[#152847] text-white font-bold text-[11px] whitespace-nowrap">
                  {PROD_COLS.map(c => (
                    <td key={c.label} className={`${TH} ${c.align}`} title={c.label === 'Sr.' ? `${rows.length} users` : undefined}>
                      {c.label === 'T-Count' ? fmt(totalTCount) : c.label === 'T-Amount' ? fmt(totalTAmount) : c.label}
                    </td>
                  ))}
                </tr>
              </tfoot>
            )}
          </table>
        </div>
      </div>

      {/* Name click (live): TRANSACTION PRODUCTIVITY REPORT — the user's slips in From–To / Shift */}
      {detailFor && (
        <div
          onClick={(e) => { if (e.target === e.currentTarget) setDetailFor(null); }}
          className="fixed inset-0 bg-black/60 backdrop-blur-xs flex items-start justify-center p-3 pt-10 z-50 animate-in fade-in duration-150"
        >
          <div className="bg-white rounded-lg shadow-2xl w-full max-w-[1720px] overflow-hidden border border-slate-300 flex flex-col max-h-[85vh]">
            <div className="bg-[#1f4277] text-white px-4 py-3 flex items-center justify-between">
              <h2 className="text-sm font-bold tracking-tight uppercase">Transaction Productivity Report</h2>
              <button type="button" onClick={() => setDetailFor(null)} className="text-white hover:text-slate-300 p-0.5" title="Close (Esc)">
                <X className="h-4 w-4" />
              </button>
            </div>
            {/* Phone: a card per slip (red when Free Time is over 20 minutes, as the table row) */}
            <div className="md:hidden overflow-y-auto flex-1 bg-[#f4f6fa] p-2 flex flex-col gap-2">
              {detailLoading ? (
                <div className="py-10 text-center text-slate-400">Loading...</div>
              ) : detail.length === 0 ? (
                <div className="py-10 text-center text-slate-400">No slips found.</div>
              ) : detail.map((d, i) => {
                const alert = d.freeTime > FREE_TIME_ALERT_SEC;
                return (
                  <div key={d.transactionId} className={`rounded-xl border shadow-sm p-3 ${alert ? 'bg-[#ff0033] border-[#ff4d6d] text-white' : 'bg-white border-slate-200 text-slate-900'}`}>
                    <div className="flex items-start gap-2">
                      <span className={`mt-px h-5 min-w-6 px-1.5 rounded-md text-[10px] font-bold font-mono flex items-center justify-center ${alert ? 'bg-white text-[#ff0033]' : 'bg-[#152847] text-white'}`}>{i + 1}</span>
                      <div className="flex-1 min-w-0">
                        <div className="font-extrabold text-[13px] uppercase leading-tight">{d.partyName}</div>
                        <div className={`text-[10.5px] uppercase ${alert ? 'text-white/85' : 'text-slate-500'}`}>{d.shiftName}</div>
                      </div>
                      <div className="text-right shrink-0">
                        <div className="font-mono font-extrabold text-[14px]">{fmt(d.tAmount)}</div>
                        <div className={`text-[10px] ${alert ? 'text-white/85' : 'text-slate-500'}`}>{d.tCount} count</div>
                      </div>
                    </div>
                    <div className="grid grid-cols-2 gap-1.5 mt-2 text-[10.5px]">
                      {([
                        ['Start', stamp(d.startAt)],
                        ['End', stamp(d.endAt)],
                        ['Time Taken', hms(d.timeTaken)],
                        ['Free Time', hms(d.freeTime)],
                        ['Update By', d.updatedBy],
                        ['Update Date', stamp(d.updatedAt)],
                      ] as const).map(([k, v]) => (
                        <div key={k} className={`rounded-lg px-2 py-1 ${alert ? 'bg-white/15' : 'bg-[#f1f4fa]'}`}>
                          <div className={`text-[9px] ${alert ? 'text-white/80' : 'text-slate-500'}`}>{k}</div>
                          <div className="font-mono font-semibold uppercase">{v}</div>
                        </div>
                      ))}
                    </div>
                  </div>
                );
              })}
            </div>
            <div className="hidden md:block overflow-auto flex-1">
              <table className="w-full text-xs border-separate border-spacing-0">
                <thead className="sticky top-0 z-10">
                  <tr className="bg-[#152847] text-white font-bold text-[11px] whitespace-nowrap">
                    <th className={`${TH} w-12 text-left`}>Sr.</th>
                    <th className={`${TH} text-left`}>Party</th>
                    <th className={`${TH} w-28 text-center`}>Shift</th>
                    <th className={`${TH} w-32 text-center`}>Start Time</th>
                    <th className={`${TH} w-24 text-center`}>Time Taken</th>
                    <th className={`${TH} w-32 text-center`}>End Time</th>
                    <th className={`${TH} w-24 text-center`}>Free Time</th>
                    <th className={`${TH} w-20 text-right`}>T-Count</th>
                    <th className={`${TH} w-24 text-right`}>T-Amt</th>
                    <th className={`${TH} w-28 text-center`}>Update By</th>
                    <th className="py-2.5 px-3 w-32 text-center">Update Date</th>
                  </tr>
                </thead>
                <tbody>
                  {detailLoading ? (
                    <tr><td colSpan={11} className="py-10 text-center text-slate-400">Loading...</td></tr>
                  ) : detail.length === 0 ? (
                    <tr><td colSpan={11} className="py-10 text-center text-slate-400">No slips found.</td></tr>
                  ) : detail.map((d, i) => (
                    // Live: a slip whose Free Time is over 20 minutes shows in red (background #f03, white text)
                    <tr
                      key={d.transactionId}
                      className={d.freeTime > FREE_TIME_ALERT_SEC
                        ? 'bg-[#ff0033] [&>td]:!text-white [&>td]:border-b [&>td]:border-[#ff4d6d]'
                        : 'even:bg-slate-50/60 [&>td]:border-b [&>td]:border-slate-200'}
                    >
                      <td className={TD}>{i + 1}</td>
                      <td className={`${TD} uppercase`}>{d.partyName}</td>
                      <td className={`${TD} text-center uppercase`}>{d.shiftName}</td>
                      <td className={`${TD} text-center`}>{stamp(d.startAt)}</td>
                      <td className={`${TD} text-center`}>{hms(d.timeTaken)}</td>
                      <td className={`${TD} text-center`}>{stamp(d.endAt)}</td>
                      <td className={`${TD} text-center`}>{hms(d.freeTime)}</td>
                      <td className={`${TD} text-right`}>{d.tCount}</td>
                      <td className={`${TD} text-right`}>{fmt(d.tAmount)}</td>
                      <td className={`${TD} text-center uppercase`}>{d.updatedBy}</td>
                      <td className="py-2 px-3 font-semibold text-slate-700 text-center">{stamp(d.updatedAt)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
