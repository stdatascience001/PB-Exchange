import React, { useState, useEffect, useMemo } from 'react';
import { apiRequest } from '../api/client.js';
import { ArrowLeft } from 'lucide-react';
import { DateDMYInput } from '../components/DateDMYInput.js';
import { ShiftDto } from '@pb/types';

interface ProductivityShiftPageProps {
  onNavigate?: (page: string) => void;
  // Master → Shift list (its own order): every Active shift gets a column, as on live
  shifts?: ShiftDto[];
}

// Live: each shift column on its own soft tint, cycling
const SHIFT_TINTS = ['bg-[#f7f3e3]', 'bg-[#e8f6fb]', 'bg-[#f3e8f8]', 'bg-[#f8ebe8]', 'bg-[#e9f8e9]', 'bg-[#e9e8fa]', 'bg-[#f6f4e6]', 'bg-[#e7f4f6]'];

interface ProductivityShiftRow {
  staffId: number;
  name: string;
  mobile: string;
  address: string;
  role: string;
  username: string;
  tCount: number;
  perShift: Record<string, number>;
}

// Browser-local today (toISOString() is UTC and gave yesterday before 05:30 IST)
const todayInputDate = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
// Whole numbers without grouping, as live prints them (1827, 9019)
const fmt = (n: number) => String(Math.round(n || 0));

export const ProductivityShiftPage: React.FC<ProductivityShiftPageProps> = ({ onNavigate, shifts = [] }) => {
  const [fromDate, setFromDate] = useState(todayInputDate());
  const [toDate, setToDate] = useState(todayInputDate());
  const [rows, setRows] = useState<ProductivityShiftRow[]>([]);
  const [loading, setLoading] = useState(false);

  const fetchList = async () => {
    setLoading(true);
    try {
      const params = new URLSearchParams({ fromDate, toDate });
      const res = await apiRequest<ProductivityShiftRow[]>(`/transactions/productivity-shift?${params.toString()}`);
      if (res.data) setRows(res.data);
    } catch (err) {
      console.warn('Failed to load productivity shift report:', err);
    } finally {
      setLoading(false);
    }
  };

  // Live flow: the page opens with the cursor on From's day and an empty table; Enter walks
  // From DD -> MM -> YYYY -> To DD -> MM -> YYYY -> Search, and the report loads on Search
  // (Enter or click) with a spinner on the button.
  const [hasSearched, setHasSearched] = useState(false);
  const focusById = (id: string) => {
    const el = document.getElementById(id) as HTMLInputElement | null;
    el?.focus();
    if (el instanceof HTMLInputElement) el.select();
  };
  useEffect(() => {
    focusById('prodshift-fromDate-dd');
  }, []);

  const handleSearch = (e: React.FormEvent) => {
    e.preventDefault();
    if (loading) return;
    setHasSearched(true);
    fetchList();
  };

  // Columns (live): every Active shift, in the Master → Shift order, a 0 where nobody entered —
  // then any other shift that has entries in the range (an inactive one still shows its count).
  // Nothing hardcoded: it is the shift list as it stands.
  const shiftColumns = useMemo(() => {
    const names: string[] = [];
    const seen = new Set<string>();
    for (const s of shifts) {
      if (s.isActive === false) continue;
      const n = s.name;
      if (n && !seen.has(n)) { seen.add(n); names.push(n); }
    }
    rows.forEach(r => Object.keys(r.perShift).forEach(n => {
      if (!seen.has(n)) { seen.add(n); names.push(n); }
    }));
    return names;
  }, [rows, shifts]);

  const handleExportExcel = () => {
    if (rows.length === 0) {
      alert('No records available to export.');
      return;
    }
    const header = ['Name', 'Mobile', 'Address', 'Role', 'User', 'T-Count', ...shiftColumns].join(',');
    const csvContent = 'data:text/csv;charset=utf-8,' +
      [header].concat(
        rows.map(r => [`"${r.name}"`, `"${r.mobile}"`, `"${r.address}"`, `"${r.role}"`, `"${r.username}"`, r.tCount, ...shiftColumns.map(c => r.perShift[c] || 0)].join(','))
      ).join('\n');
    const link = document.createElement('a');
    link.setAttribute('href', encodeURI(csvContent));
    link.setAttribute('download', 'productivity_shift.csv');
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  const totalTCount = rows.reduce((s, r) => s + r.tCount, 0);

  return (
    <div className="min-h-full bg-[#eaedf2] p-2 sm:p-3 flex flex-col justify-between text-slate-800 select-none font-sans text-xs">
      <div className="bg-white rounded-md shadow-sm border border-slate-300 overflow-hidden flex flex-col flex-1">
        {/* Phone (below md): Back + title + count, From | To, Search, Excel in a grid — same fields and ids */}
        <form onSubmit={handleSearch} className="p-3 md:p-2.5 grid grid-cols-2 md:flex md:flex-wrap items-center justify-between gap-2.5 md:gap-3 border-b border-slate-200 bg-white">
          <div className="col-span-2 grid grid-cols-2 gap-2.5 md:flex md:flex-wrap md:items-center">
            <div className="col-span-2 flex items-center gap-2 md:contents">
            {onNavigate && (
              <button type="button" onClick={() => onNavigate('dashboard')} className="p-1 text-slate-800 hover:bg-slate-100 rounded">
                <ArrowLeft className="w-4 h-4" />
              </button>
            )}
            <span className="font-extrabold md:font-bold text-[17px] md:text-sm text-[#152847] md:text-slate-900 tracking-tight md:mr-2">Productivity Shift</span>
            {hasSearched && <span className="md:hidden ml-auto font-mono font-semibold text-[11px] text-slate-500">{rows.length} staff</span>}
            </div>
            <div className="flex flex-col gap-1 min-w-0 md:contents [&>div]:justify-center md:[&>div]:justify-start [&>div]:py-1.5 md:[&>div]:py-1 [&>div]:rounded-lg md:[&>div]:rounded">
            <span className="text-slate-600 font-semibold md:font-medium text-[11px] md:text-xs">From</span>
            <DateDMYInput value={fromDate} onChange={setFromDate} idPrefix="prodshift-fromDate" separator="-" onEnterFromYear={() => focusById('prodshift-toDate-dd')} />
            </div>
            <div className="flex flex-col gap-1 min-w-0 md:contents [&>div]:justify-center md:[&>div]:justify-start [&>div]:py-1.5 md:[&>div]:py-1 [&>div]:rounded-lg md:[&>div]:rounded">
            <span className="text-slate-600 font-semibold md:font-medium text-[11px] md:text-xs">To</span>
            <DateDMYInput value={toDate} onChange={setToDate} idPrefix="prodshift-toDate" separator="-" onEnterFromYear={() => focusById('prodshift-search-btn')} />
            </div>
            <button id="prodshift-search-btn" type="submit" disabled={loading} className="col-span-2 md:col-auto px-5 py-2.5 md:py-1 bg-[#00897b] hover:bg-[#00796b] active:bg-[#00695c] text-white font-bold text-[12.5px] md:text-xs rounded-xl md:rounded shadow-xs transition-colors focus:outline-none focus:ring-2 focus:ring-amber-400 disabled:opacity-80 inline-flex items-center justify-center gap-1.5">
              Search
              {/* Spinner while the report loads, as on live */}
              {loading && <span className="inline-block h-3 w-3 rounded-full border-2 border-white border-t-transparent animate-spin" />}
            </button>
          </div>
          <button type="button" onClick={handleExportExcel} className="col-span-2 md:col-auto px-4 py-2.5 md:py-1 bg-[#15803d] hover:bg-[#166534] active:bg-[#14532d] text-white font-bold text-[12.5px] md:text-xs rounded-xl md:rounded shadow-xs transition-colors">
            Excel
          </button>
        </form>

        {/* Phone: totals, then a card per staff (Mobile, Address, Role, User, T-Count, a box per shift) */}
        <div className="md:hidden flex-1 bg-[#f4f6fa] p-2 flex flex-col gap-2">
          {loading ? (
            <div className="py-14 text-center text-slate-400 font-medium">Loading...</div>
          ) : !hasSearched ? (
            <div className="py-14 text-center text-slate-400 font-medium">Pick the dates, then tap Search.</div>
          ) : rows.length === 0 ? (
            <div className="py-14 text-center text-slate-400 font-medium">No records found for this filter.</div>
          ) : (<>
            <div className="rounded-xl bg-[#152847] text-white px-3.5 py-2 flex items-center justify-between">
              <span className="text-[11.5px] font-semibold">Total ({rows.length})</span>
              <span className="text-[11.5px] font-semibold">T-Count: <span className="font-mono font-extrabold text-[14px]">{fmt(totalTCount)}</span></span>
            </div>
            {rows.map((r, idx) => (
              <div key={r.staffId} className="rounded-xl border border-slate-200 bg-white shadow-sm p-3">
                <div className="flex items-start gap-2">
                  <span className="mt-px h-5 min-w-6 px-1.5 rounded-md bg-[#152847] text-white text-[10px] font-bold font-mono flex items-center justify-center">{idx + 1}</span>
                  <div className="flex-1 min-w-0">
                    <div className="font-extrabold text-[13.5px] text-slate-900 uppercase leading-tight">{r.name}</div>
                    <div className="text-[10.5px] text-slate-500 uppercase">{r.role} · <span className="font-semibold text-slate-700">{r.username}</span></div>
                  </div>
                  <div className="text-right shrink-0">
                    <div className="text-[9.5px] text-slate-500">T-Count</div>
                    <div className="font-mono font-extrabold text-[15px] text-slate-900">{fmt(r.tCount)}</div>
                  </div>
                </div>
                {(r.mobile || r.address) && (
                  <div className="mt-1.5 text-[10.5px] text-slate-600">
                    {r.mobile && <a href={`tel:${r.mobile}`} className="font-mono text-[#1e4fa3] font-semibold">{r.mobile}</a>}
                    {r.mobile && r.address && ' · '}
                    <span className="uppercase">{r.address}</span>
                  </div>
                )}
                <div className="grid grid-cols-3 gap-1.5 mt-2.5">
                  {shiftColumns.map((c, ci) => (
                    <div key={c} className={`rounded-lg px-2 py-1.5 min-w-0 ${SHIFT_TINTS[ci % SHIFT_TINTS.length] || 'bg-[#f1f4fa]'}`}>
                      <div className="text-[9px] text-slate-500 uppercase truncate">{c}</div>
                      <div className="font-mono text-[11.5px] font-semibold text-slate-800">{fmt(r.perShift[c] || 0)}</div>
                    </div>
                  ))}
                </div>
              </div>
            ))}
          </>)}
        </div>

        <div className="hidden md:block overflow-x-auto flex-1">
          <table className="w-full text-left text-xs border-collapse">
            <thead>
              <tr className="bg-[#152847] text-white font-bold text-[11px] whitespace-nowrap">
                <th className="py-2.5 px-3 border-r border-[#223b63] w-12 text-center">SR</th>
                <th className="py-2.5 px-4 border-r border-[#223b63]">Name</th>
                <th className="py-2.5 px-4 border-r border-[#223b63]">Mobile</th>
                <th className="py-2.5 px-4 border-r border-[#223b63]">Address</th>
                <th className="py-2.5 px-4 border-r border-[#223b63]">Role</th>
                <th className="py-2.5 px-4 border-r border-[#223b63]">User</th>
                <th className="py-2.5 px-4 border-r border-[#223b63] text-right">T-Count</th>
                {shiftColumns.map(c => (
                  <th key={c} className="py-2.5 px-4 border-r border-[#223b63] text-center uppercase">{c}</th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 font-sans text-xs whitespace-nowrap">
              {loading ? (
                <tr><td colSpan={7 + shiftColumns.length} className="py-14 text-center text-slate-400 font-medium">Loading...</td></tr>
              ) : !hasSearched ? (
                <tr><td colSpan={7 + shiftColumns.length} className="py-14" /></tr>
              ) : rows.length === 0 ? (
                <tr><td colSpan={7 + shiftColumns.length} className="py-14 text-center text-slate-400 font-medium">No records found for this filter.</td></tr>
              ) : (
                rows.map((r, idx) => (
                  <tr key={r.staffId} className="hover:bg-slate-50 transition-colors">
                    <td className="py-2 px-3 text-center font-mono text-slate-600 border-r border-slate-200">{idx + 1}</td>
                    <td className="py-2 px-4 font-bold text-slate-900 uppercase border-r border-slate-200">{r.name}</td>
                    <td className="py-2 px-4 font-mono text-slate-700 border-r border-slate-200">{r.mobile}</td>
                    <td className="py-2 px-4 text-slate-700 uppercase border-r border-slate-200">{r.address}</td>
                    <td className="py-2 px-4 text-slate-700 uppercase border-r border-slate-200">{r.role}</td>
                    <td className="py-2 px-4 font-semibold text-slate-800 uppercase border-r border-slate-200">{r.username}</td>
                    <td className="py-2 px-4 text-right font-mono font-bold text-slate-900 border-r border-slate-200">{fmt(r.tCount)}</td>
                    {shiftColumns.map((c, ci) => (
                      <td key={c} className={`py-2 px-4 text-right font-mono text-slate-700 border-r border-slate-200 ${SHIFT_TINTS[ci % SHIFT_TINTS.length]}`}>{fmt(r.perShift[c] || 0)}</td>
                    ))}
                  </tr>
                ))
              )}
            </tbody>
            {rows.length > 0 && (
              <tfoot>
                <tr className="bg-[#152847] text-white font-bold text-[11px]">
                  <td colSpan={6} className="py-2 px-4 border-r border-[#223b63]">Total ({rows.length})</td>
                  <td className="py-2 px-4 text-right font-mono border-r border-[#223b63]">{fmt(totalTCount)}</td>
                  {shiftColumns.map(c => (
                    <td key={c} className="py-2 px-4 text-right font-mono border-r border-[#223b63]">
                      {fmt(rows.reduce((s, r) => s + (r.perShift[c] || 0), 0))}
                    </td>
                  ))}
                </tr>
              </tfoot>
            )}
          </table>
        </div>
      </div>
    </div>
  );
};
