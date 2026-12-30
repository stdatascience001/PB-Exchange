import React, { useState, useEffect, useMemo, useRef } from 'react';
import { ShiftDto } from '@pb/types';
import { apiRequest } from '../api/client.js';
import { useFitToViewport } from '../utils/useFitToViewport.js';
import { DateDMYInput } from '../components/DateDMYInput.js';

const DECLARE_MODE = false;
const PAGE_TITLE = 'Transaction ASC';

interface TransactionAscPageProps {
  shifts?: ShiftDto[];
}

interface EntryAscRow {
  id: number;
  partyName: string;
  numberValue: string;
  entryType?: string;
  sale: number;
  pnlAmount: number;
  rate: string;
  sHissa: number;
  oHissa: number;
}

// Number as the live report prints it: Dara without the leading zero (05 -> 5, 00 -> 100),
// Andar / Bahar with their A / B prefix (as on the Jantri grid).
const displayNumber = (r: { numberValue: string; entryType?: string }) => {
  if (r.entryType === 'HARUF_ANDAR') return `A${r.numberValue}`;
  if (r.entryType === 'HARUF_BAHAR') return `B${r.numberValue}`;
  const n = parseInt(r.numberValue, 10);
  if (isNaN(n)) return r.numberValue;
  return String(n === 0 && r.numberValue.length === 2 ? 100 : n);
};

const todayInputDate = () => new Date().toISOString().slice(0, 10);

export const TransactionAscPage: React.FC<TransactionAscPageProps> = ({ shifts = [] }) => {
  const availableShifts = useMemo(() => {
    // Only active shifts belong in this dropdown — a disabled shift (Shift Manage's
    // Enable/Disable tab) shouldn't still be selectable here.
    const activeOnly = shifts.filter(s => s.isActive !== false);
    const base = activeOnly.length > 0 ? activeOnly : shifts;
    if (!DECLARE_MODE) return base;
    const declared = base.filter(s => !!s.declaredNumber || s.status === 'DECLARED' || s.status === 'AUDITED');
    return declared.length > 0 ? declared : base;
  }, [shifts]);

  const [shiftId, setShiftId] = useState('');
  // Live bar has a single "Date" — the report is for that one day, so it's sent as both
  // fromDate and toDate (the API's date-range filter is unchanged).
  const [reportDate, setReportDate] = useState(todayInputDate());
  const fromDate = reportDate;
  const toDate = reportDate;

  // Picking a shift sets Date to that shift's own open_date (its live cycle — e.g. an
  // undeclared HYDRABAD NIGHT still on 23-09), same as Transaction List. Once per selected
  // shift, so a date typed in by hand afterwards is left alone.
  const dateSyncedForShiftRef = useRef<string | null>(null);
  useEffect(() => {
    if (!shiftId || dateSyncedForShiftRef.current === shiftId) return;
    const shift = shifts.find(s => String(s.id) === shiftId);
    if (!shift?.openDate) return;
    dateSyncedForShiftRef.current = shiftId;
    if (/^\d{4}-\d{2}-\d{2}$/.test(shift.openDate)) setReportDate(shift.openDate);
  }, [shiftId, shifts]);
  const [minAmount, setMinAmount] = useState('');
  const [list, setList] = useState<EntryAscRow[]>([]);
  const [loading, setLoading] = useState(false);

  const fetchList = async () => {
    setLoading(true);
    try {
      const params = new URLSearchParams();
      if (shiftId) params.append('shiftId', shiftId);
      if (fromDate) params.append('fromDate', fromDate);
      if (toDate) params.append('toDate', toDate);
      if (minAmount) params.append('minAmount', minAmount);
      const res = await apiRequest<EntryAscRow[]>(`/transactions/entries/asc?${params.toString()}`);
      if (res.data) setList(res.data);
    } catch (err) {
      console.warn('Failed to load transaction ASC report:', err);
    } finally {
      setLoading(false);
    }
  };

  // Live flow: pick the filters, then press Search — the report only loads on Search (it no
  // longer reloads on its own whenever Shift or Date changes, or on page open).
  const [hasSearched, setHasSearched] = useState(false);

  // Live Enter flow: the page opens on Shift; Enter walks Shift -> Date DD -> MM -> YYYY ->
  // Amount -> Search, and Enter on Search searches (spinner while it runs)
  const focusAsc = (id: string) => {
    const el = document.getElementById(id) as HTMLInputElement | null;
    el?.focus();
    if (el instanceof HTMLInputElement) el.select();
  };
  useEffect(() => {
    const id = requestAnimationFrame(() => focusAsc('asc-shift'));
    return () => cancelAnimationFrame(id);
  }, []);

  const handleSearch = (e: React.FormEvent) => {
    e.preventDefault();
    if (loading) return;
    setHasSearched(true);
    fetchList();
  };

  const handleExportExcel = () => {
    if (list.length === 0) {
      alert('No records available to export.');
      return;
    }
    const csvContent = 'data:text/csv;charset=utf-8,' +
      ['Party,Number,Sale,P&L Amount,Rate,S-Hissa,O-Hissa'].concat(
        list.map(r => `"${r.partyName}",${displayNumber(r)},${r.sale},${r.pnlAmount},${r.rate},${r.sHissa},${r.oHissa}`)
      ).join('\n');
    const link = document.createElement('a');
    link.setAttribute('href', encodeURI(csvContent));
    link.setAttribute('download', `${PAGE_TITLE.toLowerCase().replace(/\s+/g, '_')}.csv`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  // The page fills the room under the header; the list scrolls inside its own box (live), with
  // the header row on top and the total row at the bottom always in view
  const { ref: pageRef, height: pageHeight } = useFitToViewport<HTMLDivElement>(420);

  return (
    <div
      ref={pageRef}
      style={pageHeight ? { height: pageHeight, maxHeight: pageHeight } : undefined}
      className="min-h-full bg-[#eaedf2] p-2 sm:p-3 flex flex-col justify-between text-slate-800 select-none font-sans text-xs overflow-hidden max-md:!h-auto max-md:!max-h-none max-md:overflow-visible"
    >
      <div className="bg-white rounded-xl md:rounded-md shadow-sm border border-slate-300 overflow-hidden flex flex-col flex-1 min-h-0">
        {/* Phone (below md): a card — title, Shift | Date, Amount, Search | Excel — same fields and ids */}
        <form onSubmit={handleSearch} className="p-3 md:p-2.5 grid grid-cols-2 md:flex md:flex-wrap items-center justify-between gap-2.5 md:gap-3 border-b border-slate-200 bg-white">
          <div className="col-span-2 grid grid-cols-2 gap-2.5 md:flex md:flex-wrap md:items-center">
            <span className="col-span-2 font-extrabold md:font-bold text-[17px] md:text-sm text-[#152847] md:text-slate-900 tracking-tight md:mr-2">{PAGE_TITLE}</span>
            <div className="flex flex-col md:flex-row items-stretch md:items-center gap-1 md:gap-1.5 min-w-0">
              <span className="text-slate-600 font-semibold md:font-medium text-[11px] md:text-xs">Shift</span>
              <select
                id="asc-shift"
                value={shiftId}
                onChange={(e) => setShiftId(e.target.value)}
                onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); focusAsc('asc-date-dd'); } }}
                className="px-3 py-2 md:py-1 bg-white border border-slate-300 rounded-lg md:rounded text-xs font-bold text-slate-900 uppercase focus:outline-none focus:bg-[#fef08a] focus:border-amber-300 cursor-pointer min-w-0 md:min-w-40 shadow-xs"
              >
                <option value="">-- ALL SHIFTS --</option>
                {availableShifts.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
              </select>
            </div>
            <div className="flex flex-col md:flex-row items-stretch md:items-center gap-1 md:gap-1.5 min-w-0 [&>div]:py-1.5 md:[&>div]:py-1 [&>div]:justify-center md:[&>div]:justify-start [&>div]:rounded-lg md:[&>div]:rounded">
              <span className="text-slate-600 font-semibold md:font-medium text-[11px] md:text-xs">Date</span>
              {/* DD / MM / YYYY as on live (the browser picker showed MM/DD/YYYY); still sends YYYY-MM-DD */}
              <DateDMYInput value={reportDate} onChange={setReportDate} idPrefix="asc-date" onEnterFromYear={() => focusAsc('asc-amount')} />
            </div>
            <div className="col-span-2 flex flex-col md:flex-row items-stretch md:items-center gap-1 md:gap-1.5 min-w-0">
              <span className="text-slate-600 font-semibold md:font-medium text-[11px] md:text-xs">Amount</span>
              <input
                id="asc-amount"
                type="number"
                value={minAmount}
                onChange={(e) => setMinAmount(e.target.value)}
                onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); focusAsc('asc-search-btn'); } }}
                placeholder="ABOVE"
                className="w-full md:w-32 px-2.5 py-2 md:py-1 bg-white border border-slate-300 rounded-lg md:rounded text-xs text-slate-900 focus:outline-none focus:bg-[#fef08a] focus:border-amber-300 placeholder:text-slate-400 font-semibold"
              />
            </div>
            <button
              id="asc-search-btn"
              type="submit"
              disabled={loading}
              className="col-span-2 md:col-auto px-5 py-2.5 md:py-1 bg-[#00897b] hover:bg-[#00796b] active:bg-[#00695c] text-white font-bold text-[12.5px] md:text-xs rounded-xl md:rounded shadow-xs transition-colors focus:outline-none focus:ring-2 focus:ring-amber-400 disabled:opacity-80 inline-flex items-center justify-center gap-1.5"
            >
              Search
              {/* Spinner while the report loads, as on live */}
              {loading && <span className="inline-block h-3 w-3 rounded-full border-2 border-white border-t-transparent animate-spin" />}
            </button>
          </div>
          <button type="button" onClick={handleExportExcel} className="col-span-2 md:col-auto px-4 py-2.5 md:py-1 bg-[#15803d] hover:bg-[#166534] active:bg-[#14532d] text-white font-bold text-[12.5px] md:text-xs rounded-xl md:rounded shadow-xs transition-colors">
            Excel
          </button>
        </form>

        {/* Phone: summary bar (rows, Sale, P&L) and a card per row (Party, Number, Sale, P&L, Rate, S-Hissa, O-Hissa) */}
        <div className="md:hidden flex-1 bg-[#f4f6fa] p-2 flex flex-col gap-2">
          {loading ? (
            <div className="py-14 text-center text-slate-400 font-medium">Loading...</div>
          ) : list.length === 0 ? (
            <div className="py-14 px-4 text-center text-slate-400 font-medium">{hasSearched ? 'No entries found for this filter.' : 'Select Shift and Date, then click Search.'}</div>
          ) : (<>
            <div className="rounded-xl bg-[#152847] text-white px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
              <span className="text-[11.5px] font-semibold">Rows: <span className="font-mono font-bold">{list.length}</span></span>
              <span className="text-[11.5px] font-semibold">Sale: <span className="font-mono font-bold">{list.reduce((sum, r) => sum + (r.sale || 0), 0).toLocaleString('en-IN')}</span></span>
              <span className="text-[11.5px] font-semibold">P&amp;L: <span className="font-mono font-extrabold text-[14px]">{list.reduce((sum, r) => sum + (r.pnlAmount || 0), 0).toLocaleString('en-IN')}</span></span>
            </div>
            {list.map((r, idx) => (
              <div key={r.id} className="rounded-xl border border-slate-200 bg-white shadow-sm p-3">
                <div className="flex items-center gap-2">
                  <span className="h-5 min-w-6 px-1.5 rounded-md bg-[#152847] text-white text-[10px] font-bold font-mono flex items-center justify-center">{idx + 1}</span>
                  <div className="flex-1 min-w-0 font-extrabold text-[13.5px] text-slate-900 uppercase leading-tight">{r.partyName}</div>
                  <span className="shrink-0 px-2.5 py-0.5 rounded-full bg-[#dbe6fb] text-[#1e3a8a] font-mono font-extrabold text-[13px]">{displayNumber(r)}</span>
                </div>
                <div className="grid grid-cols-2 gap-1.5 mt-2.5">
                  <div className="rounded-lg px-2 py-1.5 bg-[#f1f4fa]">
                    <div className="text-[9.5px] text-slate-500">Sale</div>
                    <div className="font-mono font-bold text-[13px] text-slate-900">{r.sale.toLocaleString('en-IN')}</div>
                  </div>
                  <div className={`rounded-lg px-2 py-1.5 ${r.pnlAmount >= 0 ? 'bg-[#dcfce7]' : 'bg-[#fee2e2]'}`}>
                    <div className="text-[9.5px] text-slate-500">P&amp;L Amount</div>
                    <div className={`font-mono font-extrabold text-[13px] ${r.pnlAmount >= 0 ? 'text-emerald-800' : 'text-rose-800'}`}>{r.pnlAmount.toLocaleString('en-IN')}</div>
                  </div>
                </div>
                <div className="grid grid-cols-3 gap-1.5 mt-1.5">
                  <div className="rounded-lg px-2 py-1 bg-[#f1f4fa] text-center"><div className="text-[9px] text-slate-500">Rate</div><div className="font-mono text-[11.5px] font-semibold text-slate-800">{r.rate}</div></div>
                  <div className="rounded-lg px-2 py-1 bg-[#f1f4fa] text-center"><div className="text-[9px] text-slate-500">S-Hissa</div><div className="font-mono text-[11.5px] font-semibold text-slate-800">{r.sHissa}</div></div>
                  <div className="rounded-lg px-2 py-1 bg-[#f1f4fa] text-center"><div className="text-[9px] text-slate-500">O-Hissa</div><div className="font-mono text-[11.5px] font-semibold text-slate-800">{r.oHissa}</div></div>
                </div>
              </div>
            ))}
          </>)}
        </div>

        <div className="hidden md:block overflow-auto flex-1 min-h-0 pbmax-table-scrollbar">
          <table className="w-full text-left text-xs border-collapse">
            <thead className="sticky top-0 z-10">
              <tr className="bg-[#152847] text-white font-bold text-[11px] whitespace-nowrap">
                <th className="py-2.5 px-3 border-r border-[#223b63] w-12 text-center">Sr</th>
                <th className="py-2.5 px-4 border-r border-[#223b63]">Party</th>
                <th className="py-2.5 px-4 border-r border-[#223b63] text-center">Number</th>
                <th className="py-2.5 px-4 border-r border-[#223b63] text-right">Sale</th>
                <th className="py-2.5 px-4 border-r border-[#223b63] text-right">P&amp;L Amount</th>
                <th className="py-2.5 px-4 border-r border-[#223b63] text-center">Rate</th>
                <th className="py-2.5 px-4 border-r border-[#223b63] text-center">S-Hissa</th>
                <th className="py-2.5 px-4 text-center">O-Hissa</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 font-sans text-xs whitespace-nowrap">
              {loading ? (
                <tr><td colSpan={8} className="py-14 text-center text-slate-400 font-medium">Loading...</td></tr>
              ) : list.length === 0 ? (
                <tr><td colSpan={8} className="py-14 text-center text-slate-400 font-medium">{hasSearched ? 'No entries found for this filter.' : 'Select Shift and Date, then click Search.'}</td></tr>
              ) : (
                list.map((r, idx) => (
                  <tr key={r.id} className="hover:bg-slate-50 transition-colors">
                    <td className="py-2 px-3 text-center font-mono text-slate-600 border-r border-slate-200">{idx + 1}</td>
                    <td className="py-2 px-4 font-bold text-slate-900 uppercase border-r border-slate-200">{r.partyName}</td>
                    <td className="py-2 px-4 text-center font-mono font-bold text-slate-900 border-r border-slate-200">{displayNumber(r)}</td>
                    <td className="py-2 px-4 text-right font-mono text-slate-900 border-r border-slate-200">{r.sale.toLocaleString('en-IN')}</td>
                    <td className={`py-2 px-4 text-right font-mono font-bold border-r border-slate-200 ${r.pnlAmount >= 0 ? 'text-emerald-800' : 'text-rose-800'}`}>
                      {r.pnlAmount.toLocaleString('en-IN')}
                    </td>
                    <td className="py-2 px-4 text-center font-mono text-slate-700 border-r border-slate-200">{r.rate}</td>
                    <td className="py-2 px-4 text-center font-mono text-slate-700 border-r border-slate-200">{r.sHissa}</td>
                    <td className="py-2 px-4 text-center font-mono text-slate-700">{r.oHissa}</td>
                  </tr>
                ))
              )}
            </tbody>
            {/* Footer row as on the live report: row count, the column names again, and the
                Sale / P&L Amount totals of the rows listed. Shown only when there are rows. */}
            {!loading && list.length > 0 && (
              <tfoot className="sticky bottom-0 z-10">
                <tr className="bg-[#152847] text-white font-bold text-[11px] whitespace-nowrap">
                  <td className="py-2.5 px-3 border-r border-[#223b63] text-center">{list.length}</td>
                  <td className="py-2.5 px-4 border-r border-[#223b63]">Party</td>
                  <td className="py-2.5 px-4 border-r border-[#223b63] text-center">Number</td>
                  <td className="py-2.5 px-4 border-r border-[#223b63] text-right font-mono">
                    {list.reduce((sum, r) => sum + (r.sale || 0), 0).toLocaleString('en-IN')}
                  </td>
                  <td className="py-2.5 px-4 border-r border-[#223b63] text-right font-mono">
                    {list.reduce((sum, r) => sum + (r.pnlAmount || 0), 0).toLocaleString('en-IN')}
                  </td>
                  <td className="py-2.5 px-4 border-r border-[#223b63] text-center">Rate</td>
                  <td className="py-2.5 px-4 border-r border-[#223b63] text-center">S-Hissa</td>
                  <td className="py-2.5 px-4 text-center">O-Hissa</td>
                </tr>
              </tfoot>
            )}
          </table>
        </div>
      </div>
    </div>
  );
};
