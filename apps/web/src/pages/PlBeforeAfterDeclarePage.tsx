import React, { useState, useEffect, useRef } from 'react';
import { ShiftDto } from '@pb/types';
import { apiRequest } from '../api/client.js';
import { DateDMYInput } from '../components/DateDMYInput.js';

interface PlBeforeAfterDeclarePageProps {
  shifts?: ShiftDto[];
}

interface PlRow {
  date: string;
  shiftName: string;
  result: string;
  saleBefore: number;
  saleAfter: number;
  saleDiff: number;
  plBefore: number;
  plAfter: number;
  plDiff: number;
}

// Browser-local today (toISOString() is UTC and gave yesterday before 05:30 IST)
const todayInputDate = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
// Whole numbers without grouping, signed, as live prints them (32989, 8237)
const fmt = (n: number) => String(Math.round(n || 0) + 0);

export const PlBeforeAfterDeclarePage: React.FC<PlBeforeAfterDeclarePageProps> = ({ shifts = [] }) => {
  const [shiftId, setShiftId] = useState('');
  const [fromDate, setFromDate] = useState(todayInputDate());
  const [toDate, setToDate] = useState(todayInputDate());
  const [rows, setRows] = useState<PlRow[]>([]);
  const [loading, setLoading] = useState(false);

  const fetchList = async () => {
    setLoading(true);
    try {
      const params = new URLSearchParams({ fromDate, toDate });
      if (shiftId) params.append('shiftId', shiftId);
      const res = await apiRequest<PlRow[]>(`/transactions/pl-before-after-declare?${params.toString()}`);
      if (res.data) setRows(res.data);
    } catch (err) {
      console.warn('Failed to load P&L before/after declare:', err);
    } finally {
      setLoading(false);
    }
  };

  // Live flow: the page opens on Shift with an empty table; Enter walks Shift -> From DD ->
  // MM -> YYYY -> To DD -> MM -> YYYY -> Search, and the list loads on Search (Enter, click or
  // F5) with a spinner on the button.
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
    focusById('plbad-shift');
  }, []);

  const runSearch = () => {
    if (loading) return;
    setHasSearched(true);
    fetchList();
  };
  const handleSearch = (e: React.FormEvent) => {
    e.preventDefault();
    runSearch();
  };
  const searchRef = useRef(runSearch);
  searchRef.current = runSearch;
  // F5 = Search (instead of reloading the page), as the button label says
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'F5') return;
      e.preventDefault();
      searchRef.current();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const totalSaleDiff = rows.reduce((t, r) => t + (r.saleDiff || 0), 0);
  const totalPlDiff = rows.reduce((t, r) => t + (r.plDiff || 0), 0);

  const handleExportExcel = () => {
    if (rows.length === 0) {
      alert('No records available to export.');
      return;
    }
    const csvContent = 'data:text/csv;charset=utf-8,' +
      ['Date,Shift,Result,S-Before,S-After,S-Diff,PL-Before,PL-After,PL-Diff'].concat(
        rows.map(r => `${r.date},"${r.shiftName}",${r.result},${r.saleBefore},${r.saleAfter},${r.saleDiff},${r.plBefore},${r.plAfter},${r.plDiff}`)
      ).join('\n');
    const link = document.createElement('a');
    link.setAttribute('href', encodeURI(csvContent));
    link.setAttribute('download', 'pl_before_after_declare.csv');
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  return (
    <div className="min-h-full bg-[#eaedf2] p-2 sm:p-3 flex flex-col justify-between text-slate-800 select-none font-sans text-xs">
      <div className="bg-white rounded-md shadow-sm border border-slate-300 overflow-hidden flex flex-col flex-1">
        {/* Phone (below md): title + count, Shift, From | To, Search (F5), Excel in a grid — same fields and ids */}
        <form onSubmit={handleSearch} className="p-3 md:p-2.5 grid grid-cols-2 md:flex md:flex-wrap items-center justify-between gap-2.5 md:gap-3 border-b border-slate-200 bg-white">
          <div className="col-span-2 grid grid-cols-2 gap-2.5 md:flex md:flex-wrap md:items-center [&>div]:justify-center md:[&>div]:justify-start [&>div]:py-1.5 md:[&>div]:py-1 [&>div]:rounded-lg md:[&>div]:rounded">
            <span className="col-span-2 flex items-center justify-between md:block font-extrabold md:font-bold text-[17px] md:text-sm text-[#152847] md:text-slate-900 tracking-tight md:mr-2">
              P&amp;L Before-After Declare
              {hasSearched && <span className="md:hidden font-mono font-semibold text-[11px] text-slate-500">{rows.length} row{rows.length === 1 ? '' : 's'}</span>}
            </span>
            <label className="col-span-2 flex flex-col gap-1 md:contents">
            <span className="text-slate-600 font-semibold md:font-medium text-[11px] md:text-xs">Shift</span>
            <select
              id="plbad-shift"
              value={shiftId}
              onChange={(e) => setShiftId(e.target.value)}
              onKeyDown={enterTo('plbad-fromDate-dd')}
              className="px-3 py-2 md:py-1 bg-white border border-slate-300 rounded-lg md:rounded text-xs font-bold text-slate-900 uppercase focus:outline-none focus:bg-[#fef08a] focus:border-amber-300 cursor-pointer md:min-w-32 shadow-xs"
            >
              <option value="">-- ALL SHIFT --</option>
              {/* only the Active shifts (Master → Shift: Active), as the other shift pickers */}
              {shifts.filter(s => s.isActive !== false).map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
            </select>
            </label>
            <DateDMYInput value={fromDate} onChange={setFromDate} idPrefix="plbad-fromDate" separator="-" onEnterFromYear={() => focusById('plbad-toDate-dd')} />
            <DateDMYInput value={toDate} onChange={setToDate} idPrefix="plbad-toDate" separator="-" onEnterFromYear={() => focusById('plbad-search-btn')} />
            <button id="plbad-search-btn" type="submit" disabled={loading} className="col-span-2 md:col-auto px-5 py-2.5 md:py-1 bg-[#00897b] hover:bg-[#00796b] active:bg-[#00695c] text-white font-bold text-[12.5px] md:text-xs rounded-xl md:rounded shadow-xs transition-colors focus:outline-none focus:ring-2 focus:ring-amber-400 disabled:opacity-80 inline-flex items-center justify-center gap-1.5">
              Search (F5)
              {/* Spinner while the list loads, as on live */}
              {loading && <span className="inline-block h-3 w-3 rounded-full border-2 border-white border-t-transparent animate-spin" />}
            </button>
          </div>
          <button type="button" onClick={handleExportExcel} className="col-span-2 md:col-auto px-4 py-2.5 md:py-1 bg-[#15803d] hover:bg-[#166534] active:bg-[#14532d] text-white font-bold text-[12.5px] md:text-xs rounded-xl md:rounded shadow-xs transition-colors">
            Excel
          </button>
        </form>

        {/* Phone: S-Diff / PL-Diff totals, then a card per declared shift (Date, Shift, Result,
            Sale before / after / diff, P&L before / after / diff) */}
        <div className="md:hidden flex-1 bg-[#f4f6fa] p-2 flex flex-col gap-2">
          <div className="rounded-xl bg-[#152847] text-white px-3.5 py-2 flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
            <span className="text-[11.5px] font-semibold">S-Diff: <span className="font-mono font-extrabold text-[14px]">{fmt(totalSaleDiff)}</span></span>
            <span className="text-[11.5px] font-semibold">PL-Diff: <span className="font-mono font-extrabold text-[14px]">{fmt(totalPlDiff)}</span></span>
          </div>
          {loading ? (
            <div className="py-14 text-center text-slate-400 font-medium">Loading...</div>
          ) : !hasSearched ? (
            <div className="py-14 text-center text-slate-400 font-medium">Pick the shift and dates, then tap Search.</div>
          ) : rows.length === 0 ? (
            <div className="py-14 text-center text-slate-400 font-medium">No declared shifts found for this filter.</div>
          ) : rows.map((r, idx) => (
            <div key={`${r.date}-${r.shiftName}`} className="rounded-xl border border-slate-200 bg-white shadow-sm p-3">
              <div className="flex items-start gap-2">
                <span className="mt-px h-5 min-w-6 px-1.5 rounded-md bg-[#152847] text-white text-[10px] font-bold font-mono flex items-center justify-center">{idx + 1}</span>
                <div className="flex-1 min-w-0">
                  <div className="font-extrabold text-[13.5px] text-slate-900 uppercase leading-tight">{r.shiftName}</div>
                  <div className="font-mono text-[10.5px] text-slate-500">{r.date.split('-').reverse().join('-')}</div>
                </div>
                <span className="shrink-0 px-2 py-0.5 rounded-full bg-[#dbe6fb] text-[#1e3a8a] text-[11px] font-bold font-mono">Result {r.result}</span>
              </div>
              <div className="grid grid-cols-3 gap-1.5 mt-2.5">
                <div className="rounded-lg px-2 py-1.5 bg-[#f1f4fa] min-w-0">
                  <div className="text-[9.5px] text-slate-500">S-Before</div>
                  <div className="font-mono text-[11.5px] font-semibold text-slate-800">{fmt(r.saleBefore)}</div>
                </div>
                <div className="rounded-lg px-2 py-1.5 bg-[#f1f4fa] min-w-0">
                  <div className="text-[9.5px] text-slate-500">S-After</div>
                  <div className="font-mono text-[11.5px] font-semibold text-slate-800">{fmt(r.saleAfter)}</div>
                </div>
                <div className="rounded-lg px-2 py-1.5 bg-[#f1f4fa] min-w-0">
                  <div className="text-[9.5px] text-slate-500">S-Diff</div>
                  <div className="font-mono text-[11.5px] font-bold text-slate-900">{fmt(r.saleDiff)}</div>
                </div>
                <div className="rounded-lg px-2 py-1.5 bg-[#f1f4fa] min-w-0">
                  <div className="text-[9.5px] text-slate-500">PL-Before</div>
                  <div className={`font-mono text-[11.5px] font-bold ${r.plBefore >= 0 ? 'text-emerald-800' : 'text-rose-800'}`}>{fmt(r.plBefore)}</div>
                </div>
                <div className="rounded-lg px-2 py-1.5 bg-[#f1f4fa] min-w-0">
                  <div className="text-[9.5px] text-slate-500">PL-After</div>
                  <div className={`font-mono text-[11.5px] font-bold ${r.plAfter >= 0 ? 'text-emerald-800' : 'text-rose-800'}`}>{fmt(r.plAfter)}</div>
                </div>
                <div className="rounded-lg px-2 py-1.5 bg-[#f1f4fa] min-w-0">
                  <div className="text-[9.5px] text-slate-500">PL-Diff</div>
                  <div className="font-mono text-[11.5px] font-bold text-slate-900">{fmt(r.plDiff)}</div>
                </div>
              </div>
            </div>
          ))}
        </div>

        <div className="hidden md:block overflow-x-auto flex-1">
          <table className="w-full text-left text-xs border-collapse">
            <thead>
              <tr className="bg-[#152847] text-white font-bold text-[11px] whitespace-nowrap">
                <th className="py-2.5 px-3 border-r border-[#223b63] w-12 text-center">Sr</th>
                <th className="py-2.5 px-4 border-r border-[#223b63]">Date</th>
                <th className="py-2.5 px-4 border-r border-[#223b63]">Shift</th>
                <th className="py-2.5 px-4 border-r border-[#223b63] text-center">Result</th>
                <th className="py-2.5 px-4 border-r border-[#223b63] text-right">S-Before</th>
                <th className="py-2.5 px-4 border-r border-[#223b63] text-right">S-After</th>
                <th className="py-2.5 px-4 border-r border-[#223b63] text-right">S-Diff</th>
                <th className="py-2.5 px-4 border-r border-[#223b63] text-right">PL-Before</th>
                <th className="py-2.5 px-4 border-r border-[#223b63] text-right">PL-After</th>
                <th className="py-2.5 px-4 text-right">PL-Diff</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 font-sans text-xs whitespace-nowrap">
              {loading ? (
                <tr><td colSpan={10} className="py-14 text-center text-slate-400 font-medium">Loading...</td></tr>
              ) : !hasSearched ? (
                null /* live: just the header + 0 total row until a Search */
              ) : rows.length === 0 ? (
                <tr><td colSpan={10} className="py-14 text-center text-slate-400 font-medium">No declared shifts found for this filter.</td></tr>
              ) : (
                rows.map((r, idx) => (
                  <tr key={`${r.date}-${r.shiftName}`} className="hover:bg-slate-50 transition-colors">
                    <td className="py-2 px-3 text-center font-mono text-slate-600 border-r border-slate-200">{idx + 1}</td>
                    <td className="py-2 px-4 font-mono text-slate-700 border-r border-slate-200">{r.date.split('-').reverse().join('-')}</td>
                    <td className="py-2 px-4 font-bold text-slate-900 uppercase border-r border-slate-200">{r.shiftName}</td>
                    <td className="py-2 px-4 text-center font-mono font-bold text-blue-800 border-r border-slate-200">{r.result}</td>
                    <td className="py-2 px-4 text-right font-mono text-slate-700 border-r border-slate-200">{fmt(r.saleBefore)}</td>
                    <td className="py-2 px-4 text-right font-mono text-slate-700 border-r border-slate-200">{fmt(r.saleAfter)}</td>
                    <td className="py-2 px-4 text-right font-mono text-slate-700 border-r border-slate-200">{fmt(r.saleDiff)}</td>
                    <td className={`py-2 px-4 text-right font-mono font-bold border-r border-slate-200 ${r.plBefore >= 0 ? 'text-emerald-800' : 'text-rose-800'}`}>{fmt(r.plBefore)}</td>
                    <td className={`py-2 px-4 text-right font-mono font-bold border-r border-slate-200 ${r.plAfter >= 0 ? 'text-emerald-800' : 'text-rose-800'}`}>{fmt(r.plAfter)}</td>
                    <td className="py-2 px-4 text-right font-mono font-bold text-slate-900">{fmt(r.plDiff)}</td>
                  </tr>
                ))
              )}
            </tbody>
            {/* Live keeps this total row under the header at all times: S-Diff and PL-Diff
                totals (0 before a Search or when nothing is found) */}
            <tfoot>
              <tr className="bg-[#152847] text-white font-bold text-[11px] whitespace-nowrap">
                <td className="py-2.5 px-3 border-r border-[#223b63] text-center">Sr</td>
                <td className="py-2.5 px-4 border-r border-[#223b63]">Date</td>
                <td className="py-2.5 px-4 border-r border-[#223b63]">Shift</td>
                <td className="py-2.5 px-4 border-r border-[#223b63] text-center">Result</td>
                <td className="py-2.5 px-4 border-r border-[#223b63] text-right">S-Before</td>
                <td className="py-2.5 px-4 border-r border-[#223b63] text-right">S-After</td>
                <td className="py-2.5 px-4 border-r border-[#223b63] text-right font-mono">{fmt(totalSaleDiff)}</td>
                <td className="py-2.5 px-4 border-r border-[#223b63] text-right">PL-Before</td>
                <td className="py-2.5 px-4 border-r border-[#223b63] text-right">PL-After</td>
                <td className="py-2.5 px-4 text-right font-mono">{fmt(totalPlDiff)}</td>
              </tr>
            </tfoot>
          </table>
        </div>
      </div>
    </div>
  );
};
