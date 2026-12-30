import React, { useState, useEffect, useRef } from 'react';
import { X } from 'lucide-react';
import { apiRequest } from '../api/client.js';
import { DateDMYInput } from '../components/DateDMYInput.js';

interface StaffAttendanceRow {
  staffId: number;
  name: string;
  mobile: string;
  address: string;
  days: number;
  attendance: number;
  paid: number;
  unpaid: number;
  absent: number;
  count: number;
}

interface StaffAttendanceDays {
  staffId: number;
  name: string;
  mobile: string;
  address: string;
  days: Array<{ date: string; count: number }>;
}

const todayInputDate = () => new Date().toISOString().slice(0, 10);
const fmt = (n: number) => Math.round(n || 0).toLocaleString('en-IN');

export const StaffAttendancePage: React.FC = () => {
  const [fromDate, setFromDate] = useState(todayInputDate());
  const [toDate, setToDate] = useState(todayInputDate());
  const [rows, setRows] = useState<StaffAttendanceRow[]>([]);
  const [loading, setLoading] = useState(false);
  // The From / To the rows on screen were searched with — the popup uses these, not dates
  // edited since without pressing Search
  const [searchedRange, setSearchedRange] = useState({ fromDate, toDate });

  // Staff name click (live): popup "B20 | B20" with one row per day the staff entered slips —
  // Sr. / Date / Mobile / Address / Count
  const [detail, setDetail] = useState<StaffAttendanceDays | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const detailDownRef = useRef(false);

  const fetchList = async () => {
    setLoading(true);
    try {
      const params = new URLSearchParams({ fromDate, toDate });
      const res = await apiRequest<StaffAttendanceRow[]>(`/payroll/staff-attendance?${params.toString()}`);
      if (res.data) setRows(res.data);
      setSearchedRange({ fromDate, toDate });
    } catch (err) {
      console.warn('Failed to load staff attendance:', err);
    } finally {
      setLoading(false);
    }
  };

  // Live flow: the page opens with the cursor on From's day and an empty table; the report
  // loads when Search is pressed (by Enter through the dates or a click) — not on every date
  // change, which would also fire mid-typing as the date parts are filled in.
  const [hasSearched, setHasSearched] = useState(false);
  useEffect(() => {
    const el = document.getElementById('att-from-dd') as HTMLInputElement | null;
    el?.focus();
    el?.select();
  }, []);

  const handleSearch = (e: React.FormEvent) => {
    e.preventDefault();
    if (loading) return;
    setHasSearched(true);
    fetchList();
  };

  const openDetail = async (r: StaffAttendanceRow) => {
    setDetail({ staffId: r.staffId, name: r.name, mobile: r.mobile, address: r.address, days: [] });
    setDetailLoading(true);
    try {
      const params = new URLSearchParams(searchedRange);
      const res = await apiRequest<StaffAttendanceDays>(`/payroll/staff-attendance/${r.staffId}/days?${params.toString()}`);
      if (res.data) setDetail(res.data);
    } catch (err) {
      console.warn('Failed to load staff attendance days:', err);
    } finally {
      setDetailLoading(false);
    }
  };

  useEffect(() => {
    if (!detail) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setDetail(null); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [detail]);

  // Excel (CSV) of the rows on screen, columns as the live report
  const handleExportExcel = () => {
    if (rows.length === 0) {
      alert('No records available to export.');
      return;
    }
    const esc = (v: unknown) => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const lines = ['Sr.,Staff,Mobile,Address,Days,Attandance,Paid,UnPaid,Absent,Count'].concat(
      rows.map((r, i) => [i + 1, esc(r.name), esc(r.mobile), esc(r.address), r.days, r.attendance, r.paid, r.unpaid, r.absent, Math.round(r.count || 0)].join(','))
    );
    const link = document.createElement('a');
    link.setAttribute('href', 'data:text/csv;charset=utf-8,' + encodeURIComponent(lines.join('\n')));
    link.setAttribute('download', `staff_attandance_${fromDate}_to_${toDate}.csv`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  return (
    <div className="min-h-full bg-[#eaedf2] p-2 sm:p-3 flex flex-col justify-between text-slate-800 select-none font-sans text-xs">
      <div className="bg-white rounded-md shadow-sm border border-slate-300 overflow-hidden flex flex-col flex-1">
        {/* Phone (below md): title + count, From | To (labels above), Search, Excel — same fields and ids */}
        <form onSubmit={handleSearch} className="p-3 md:p-2.5 grid grid-cols-2 md:flex md:flex-wrap items-center gap-2.5 border-b border-slate-200 bg-white">
          {/* Title / labels spelled as on the live page ("Staff Attandance") */}
          <span className="col-span-2 flex items-center justify-between md:block font-extrabold md:font-bold text-[17px] md:text-sm text-[#152847] md:text-slate-900 tracking-tight md:mr-2">
            Staff Attandance
            {hasSearched && !loading && <span className="md:hidden font-mono font-semibold text-[11px] text-slate-500">{rows.length} staff</span>}
          </span>
          <div className="flex flex-col gap-1 min-w-0 md:contents [&>div]:py-1.5 md:[&>div]:py-1 [&>div]:justify-center md:[&>div]:justify-start [&>div]:rounded-lg md:[&>div]:rounded">
          <span className="text-slate-600 font-semibold md:font-medium text-[11px] md:text-xs">From</span>
          {/* DD / MM / YYYY as live; Enter steps DD -> MM -> YYYY -> To -> Search */}
          <DateDMYInput value={fromDate} onChange={setFromDate} idPrefix="att-from" onEnterFromYear={() => { const el = document.getElementById('att-to-dd') as HTMLInputElement | null; el?.focus(); el?.select(); }} />
          </div>
          <div className="flex flex-col gap-1 min-w-0 md:contents [&>div]:py-1.5 md:[&>div]:py-1 [&>div]:justify-center md:[&>div]:justify-start [&>div]:rounded-lg md:[&>div]:rounded">
          <span className="text-slate-600 font-semibold md:font-medium text-[11px] md:text-xs">To</span>
          <DateDMYInput value={toDate} onChange={setToDate} idPrefix="att-to" onEnterFromYear={() => document.getElementById('att-search-btn')?.focus()} />
          </div>
          <button id="att-search-btn" type="submit" disabled={loading} className="col-span-2 md:col-auto px-5 py-2.5 md:py-1 bg-[#00897b] hover:bg-[#00796b] active:bg-[#00695c] text-white font-bold text-[12.5px] md:text-xs rounded-xl md:rounded shadow-xs transition-colors focus:outline-none focus:ring-2 focus:ring-amber-400 disabled:opacity-80 inline-flex items-center justify-center gap-1.5">
            Search
            {/* Spinner while the report loads, as on live */}
            {loading && <span className="inline-block h-3 w-3 rounded-full border-2 border-white border-t-transparent animate-spin" />}
          </button>
          <button type="button" onClick={handleExportExcel} className="col-span-2 md:col-auto md:ml-auto px-4 py-2.5 md:py-1 bg-[#15803d] hover:bg-[#166534] active:bg-[#14532d] text-white font-bold text-[12.5px] md:text-xs rounded-xl md:rounded shadow-xs transition-colors">
            Excel
          </button>
        </form>

        {/* Phone: totals bar + a card per staff (name opens the date-wise popup) */}
        <div className="md:hidden flex-1 bg-[#f4f6fa] p-2 flex flex-col gap-2">
          {loading ? (
            <div className="py-14 text-center text-slate-400 font-medium">Loading...</div>
          ) : !hasSearched ? (
            <div className="py-14 text-center text-slate-400 font-medium">Pick the dates and tap Search.</div>
          ) : rows.length === 0 ? (
            <div className="py-14 text-center text-slate-400 font-medium">No staff found.</div>
          ) : (<>
            <div className="rounded-xl bg-[#152847] text-white px-3.5 py-2 flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-[11.5px] font-semibold">
              <span>Staff: <span className="font-mono font-bold">{rows.length}</span></span>
              <span>Attandance: <span className="font-mono font-bold text-emerald-300">{rows.reduce((t, r) => t + (r.attendance || 0), 0)}</span></span>
              <span>Count: <span className="font-mono font-extrabold text-[14px]">{fmt(rows.reduce((t, r) => t + (r.count || 0), 0))}</span></span>
            </div>
            {rows.map((r, idx) => (
              <div key={r.staffId} className="rounded-xl border border-slate-200 bg-white shadow-sm p-3">
                <div className="flex items-start gap-2">
                  <span className="mt-px h-5 min-w-6 px-1.5 rounded-md bg-[#152847] text-white text-[10px] font-bold font-mono flex items-center justify-center">{idx + 1}</span>
                  <div className="flex-1 min-w-0">
                    <button type="button" onClick={() => openDetail(r)} title="Date-wise attendance"
                      className="text-left font-extrabold text-[13.5px] text-[#1e3a8a] uppercase leading-tight underline decoration-dotted underline-offset-2">{r.name}</button>
                    <div className="text-[10.5px] text-slate-500">
                      {r.mobile && <a href={`tel:${r.mobile}`} className="font-mono text-[#1e4fa3]">{r.mobile}</a>}
                      {r.mobile && r.address ? ' · ' : ''}<span className="uppercase">{r.address}</span>
                    </div>
                  </div>
                  <div className="text-right shrink-0">
                    <div className="text-[9.5px] text-slate-500">Count</div>
                    <div className="font-mono font-extrabold text-[15px] text-slate-900">{fmt(r.count)}</div>
                  </div>
                </div>
                <div className="grid grid-cols-5 gap-1.5 mt-2.5 text-center">
                  {([
                    ['Days', r.days, 'text-slate-800'],
                    ['Attand.', r.attendance, 'text-emerald-700'],
                    ['Paid', r.paid, 'text-slate-800'],
                    ['UnPaid', r.unpaid, 'text-slate-800'],
                    ['Absent', r.absent, 'text-rose-700'],
                  ] as const).map(([k, v, cls]) => (
                    <div key={k} className="rounded-lg px-1 py-1.5 bg-[#f1f4fa]">
                      <div className="text-[9px] text-slate-500">{k}</div>
                      <div className={`font-mono font-bold text-[12.5px] ${cls}`}>{v}</div>
                    </div>
                  ))}
                </div>
              </div>
            ))}
          </>)}
        </div>

        {/* Scrolls inside its own box with the header row pinned, as on live */}
        <div className="hidden md:block overflow-auto flex-1 max-h-[calc(100vh-230px)] min-h-[240px] pbmax-table-scrollbar">
          <table className="w-full text-left text-xs border-collapse">
            <thead className="sticky top-0 z-10">
              <tr className="bg-[#152847] text-white font-bold text-[11px] whitespace-nowrap">
                <th className="py-2.5 px-3 border-r border-[#223b63] w-12 text-center">Sr.</th>
                <th className="py-2.5 px-4 border-r border-[#223b63]">Staff</th>
                <th className="py-2.5 px-4 border-r border-[#223b63] text-center">Mobile</th>
                <th className="py-2.5 px-4 border-r border-[#223b63] text-center">Address</th>
                <th className="py-2.5 px-4 border-r border-[#223b63] text-right">Days</th>
                <th className="py-2.5 px-4 border-r border-[#223b63] text-right">Attandance</th>
                <th className="py-2.5 px-4 border-r border-[#223b63] text-right">Paid</th>
                <th className="py-2.5 px-4 border-r border-[#223b63] text-right">UnPaid</th>
                <th className="py-2.5 px-4 border-r border-[#223b63] text-right">Absent</th>
                <th className="py-2.5 px-4 text-right">Count</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 font-sans text-xs whitespace-nowrap">
              {loading ? (
                <tr><td colSpan={10} className="py-14 text-center text-slate-400 font-medium">Loading...</td></tr>
              ) : !hasSearched ? (
                <tr><td colSpan={10} className="py-14" /></tr>
              ) : rows.length === 0 ? (
                <tr><td colSpan={10} className="py-14 text-center text-slate-400 font-medium">No staff found.</td></tr>
              ) : (
                rows.map((r, idx) => (
                  <tr key={r.staffId} className="hover:bg-slate-50 transition-colors">
                    <td className="py-2 px-3 text-center font-mono text-slate-600 border-r border-slate-200">{idx + 1}</td>
                    <td className="py-2 px-4 font-bold text-slate-900 uppercase border-r border-slate-200">
                      <button type="button" onClick={() => openDetail(r)} className="font-bold uppercase text-slate-900 hover:text-[#24497e] hover:underline focus:outline-none focus:underline" title="Date-wise attendance">
                        {r.name}
                      </button>
                    </td>
                    <td className="py-2 px-4 text-center font-mono text-slate-700 border-r border-slate-200">{r.mobile}</td>
                    <td className="py-2 px-4 text-center text-slate-700 uppercase border-r border-slate-200">{r.address}</td>
                    <td className="py-2 px-4 text-right font-mono text-slate-700 border-r border-slate-200">{r.days}</td>
                    <td className="py-2 px-4 text-right font-mono font-bold text-emerald-700 border-r border-slate-200">{r.attendance}</td>
                    <td className="py-2 px-4 text-right font-mono text-slate-700 border-r border-slate-200">{r.paid}</td>
                    <td className="py-2 px-4 text-right font-mono text-slate-700 border-r border-slate-200">{r.unpaid}</td>
                    <td className="py-2 px-4 text-right font-mono font-bold text-rose-700 border-r border-slate-200">{r.absent}</td>
                    <td className="py-2 px-4 text-right font-mono font-bold text-slate-900">{fmt(r.count)}</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {detail && (
        <div
          onMouseDown={(e) => { detailDownRef.current = e.target === e.currentTarget; }}
          onClick={(e) => { if (detailDownRef.current && e.target === e.currentTarget) setDetail(null); detailDownRef.current = false; }}
          className="fixed inset-0 bg-black/60 backdrop-blur-xs flex items-start justify-center p-2 sm:p-4 pt-16 z-50 animate-in fade-in duration-150"
        >
          <div className="bg-white rounded-lg shadow-2xl w-full max-w-6xl overflow-hidden border border-slate-300 max-h-[85vh] flex flex-col">
            <div className="bg-[#24497e] text-white px-4 py-3 flex items-center justify-between">
              <h2 className="text-sm sm:text-base font-bold tracking-tight uppercase">{detail.name}</h2>
              <button type="button" onClick={() => setDetail(null)} className="text-white hover:text-slate-200 p-0.5" title="Close (Esc)">
                <X className="h-4 w-4" />
              </button>
            </div>
            {/* Phone: one row card per day */}
            <div className="md:hidden overflow-auto p-2 flex flex-col gap-1.5 bg-[#f4f6fa]">
              {detailLoading ? (
                <div className="py-6 text-center text-slate-400">Loading...</div>
              ) : detail.days.length === 0 ? (
                <div className="py-6 text-center text-slate-400">Record not avaliable!</div>
              ) : detail.days.map((d, i) => (
                <div key={d.date} className="rounded-lg border border-slate-200 bg-white px-3 py-2 flex items-center gap-2">
                  <span className="h-5 min-w-6 px-1.5 rounded-md bg-[#152847] text-white text-[10px] font-bold font-mono flex items-center justify-center">{i + 1}</span>
                  <div className="flex-1 min-w-0">
                    <div className="font-semibold text-slate-800 text-[12px]">{d.date}</div>
                    <div className="text-[10px] text-slate-500 truncate">{detail.mobile}{detail.mobile && detail.address ? ' · ' : ''}<span className="uppercase">{detail.address}</span></div>
                  </div>
                  <div className="text-right">
                    <div className="text-[9px] text-slate-500">Count</div>
                    <div className="font-mono font-bold text-[13px] text-slate-900">{d.count}</div>
                  </div>
                </div>
              ))}
            </div>
            <div className="hidden md:block overflow-auto p-1 pbmax-table-scrollbar">
              <table className="w-full text-left text-xs border-collapse">
                <thead className="sticky top-0">
                  <tr className="bg-[#152847] text-white font-bold text-[11px] whitespace-nowrap">
                    <th className="py-2.5 px-3 border-r border-[#223b63] w-12">Sr.</th>
                    <th className="py-2.5 px-3 border-r border-[#223b63] w-60">Date</th>
                    <th className="py-2.5 px-3 border-r border-[#223b63] w-28 text-center">Mobile</th>
                    <th className="py-2.5 px-3 border-r border-[#223b63] w-28 text-center">Address</th>
                    <th className="py-2.5 px-3 border-r border-[#223b63] w-28 text-right">Count</th>
                    <th className="py-2.5 px-3" />
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 whitespace-nowrap">
                  {detailLoading ? (
                    <tr><td colSpan={6} className="py-6 text-center text-slate-400">Loading...</td></tr>
                  ) : detail.days.length === 0 ? (
                    <tr><td colSpan={6} className="py-6 text-center text-slate-400">Record not avaliable!</td></tr>
                  ) : (
                    detail.days.map((d, i) => (
                      <tr key={d.date} className="even:bg-slate-50/60">
                        <td className="py-2 px-3 text-slate-600 border-r border-slate-200">{i + 1}</td>
                        <td className="py-2 px-3 font-semibold text-slate-700 border-r border-slate-200">{d.date}</td>
                        <td className="py-2 px-3 text-center font-semibold text-slate-700 border-r border-slate-200">{detail.mobile}</td>
                        <td className="py-2 px-3 text-center font-semibold text-slate-700 uppercase border-r border-slate-200">{detail.address}</td>
                        <td className="py-2 px-3 text-right font-semibold text-slate-700 border-r border-slate-200">{d.count}</td>
                        <td className="py-2 px-3" />
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
