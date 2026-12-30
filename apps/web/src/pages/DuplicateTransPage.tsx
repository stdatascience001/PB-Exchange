import React, { useState, useEffect, useMemo } from 'react';
import { ShiftDto, UserSession } from '@pb/types';
import { apiRequest } from '../api/client.js';
import { toast } from 'react-toastify';
import { DateDMYInput } from '../components/DateDMYInput.js';
import { FileSpreadsheet, Eye, Trash2, CheckCircle2 } from 'lucide-react';

interface DuplicateTransItem {
  sr: number;
  id: number;
  party: string;
  shift: string;
  date: string;
  amount: number;
  dCount: number;
  // Every slip in the group, newest first — lets a row act on the repeats without a re-fetch.
  transactionIds?: number[];
}

interface DuplicateTransPageProps {
  shifts?: ShiftDto[];
  user?: UserSession | null;
}

export const DuplicateTransPage: React.FC<DuplicateTransPageProps> = ({ shifts = [] }) => {
  // Page opens with the cursor on the Shift dropdown
  useEffect(() => {
    const id = requestAnimationFrame(() => document.getElementById('dup-shift')?.focus());
    return () => cancelAnimationFrame(id);
  }, []);
  const [list, setList] = useState<DuplicateTransItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [selectedShiftId, setSelectedShiftId] = useState<string>('');
  // Was a hardcoded "10 / 09 / 2026" label in a plain div that never reached the query, so the
  // report ignored whatever date was on screen. Now a real filter, held as YYYY-MM-DD.
  const [dateStr, setDateStr] = useState<string>(() => {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  });

  // Only active shifts belong in this dropdown — the same guard the other shift pickers use.
  // "-- ALL --" still spans every shift, so nothing becomes unreachable.
  const availableShifts = useMemo(() => {
    const activeOnly = shifts.filter(s => s.isActive !== false);
    return activeOnly.length > 0 ? activeOnly : shifts;
  }, [shifts]);

  // notifyEmpty: a Search (button / Enter) that finds nothing shows the live "Record not
  // avaliable!" message; the automatic reload on a shift / date change stays quiet.
  const fetchDuplicates = async (notifyEmpty = false) => {
    setLoading(true);
    try {
      const params = new URLSearchParams();
      if (selectedShiftId) params.append('shiftId', selectedShiftId);
      if (dateStr) params.append('date', dateStr);

      const res = await apiRequest<DuplicateTransItem[]>(`/transactions/duplicates?${params.toString()}`);
      if (res.data) {
        setList(res.data);
      }
      if (notifyEmpty && (!res.data || res.data.length === 0)) {
        toast.error(
          <div>
            <div className="font-bold text-base">Message</div>
            <div className="text-sm mt-0.5">Record not avaliable!</div>
          </div>,
          { toastId: 'dup-no-record' }
        );
      }
    } catch (err) {
      console.warn('Failed to load duplicate transactions:', err);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchDuplicates();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedShiftId, dateStr]);

  const handleSearch = (e: React.FormEvent) => {
    e.preventDefault();
    fetchDuplicates(true);
  };

  // The live report's row action is Delete. A row stands for a GROUP of identical slips, so
  // this clears the repeats and leaves the original standing — spelled out in the confirm so
  // nothing is removed by surprise.
  const handleDelete = async (r: DuplicateTransItem) => {
    const ids = r.transactionIds && r.transactionIds.length > 0 ? r.transactionIds : [r.id];
    const extras = ids.slice(0, -1); // every slip except the earliest
    if (extras.length === 0) return;
    const ok = window.confirm(
      `${r.party} — ${r.shift} — ${r.date}\n` +
      `${r.dCount} identical slips of ${r.amount.toLocaleString('en-IN')}.\n\n` +
      `Delete ${extras.length} duplicate slip${extras.length > 1 ? 's' : ''} and keep the original?`
    );
    if (!ok) return;
    try {
      for (const id of extras) {
        await apiRequest(`/transactions/${id}`, { method: 'DELETE' });
      }
      await fetchDuplicates();
    } catch (err: any) {
      alert(err.message || 'Failed to delete duplicate transactions');
    }
  };

  const handleExportExcel = () => {
    if (list.length === 0) {
      alert('No duplicate records available to export.');
      return;
    }
    const csvContent = 'data:text/csv;charset=utf-8,' +
      ['Sr,Party,Shift,Date,Amount,D-Count'].concat(
        list.map(r => `${r.sr},"${r.party}","${r.shift}",${r.date},${r.amount},${r.dCount}`)
      ).join('\n');
    const encodedUri = encodeURI(csvContent);
    const link = document.createElement('a');
    link.setAttribute('href', encodedUri);
    link.setAttribute('download', `duplicate_trans_${dateStr.replace(/\s|\//g, '_')}.csv`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  return (
    <div className="min-h-full bg-[#eaedf2] p-2 sm:p-3 flex flex-col justify-between text-slate-800 select-none font-sans text-xs">
      {/* Outer Card matching pbmax1.com Screenshot 4 */}
      <div className="bg-white rounded-md shadow-sm border border-slate-300 overflow-hidden flex flex-col flex-1">
        {/* Subheader Filter Bar matching Screenshot 4 */}
        {/* Phone (below md): title + count, then Shift | Date, Search | Excel in a grid — same fields and ids */}
        <form onSubmit={handleSearch} className="p-3 md:p-2.5 grid grid-cols-2 md:flex md:flex-wrap items-center justify-between gap-2.5 md:gap-3 border-b border-slate-200 bg-white">
          <div className="col-span-2 grid grid-cols-2 gap-2.5 md:flex md:flex-wrap md:items-center">
            <span className="col-span-2 flex items-center justify-between md:block font-extrabold md:font-bold text-[17px] md:text-sm text-[#152847] md:text-slate-900 tracking-tight md:mr-2">
              Duplicate Trans
              <span className="md:hidden font-mono font-semibold text-[11px] text-slate-500">{list.length} record{list.length === 1 ? '' : 's'}</span>
            </span>

            {/* Shift select with soft yellow background matching Screenshot 4 */}
            <div className="flex flex-col md:flex-row items-stretch md:items-center gap-1 md:gap-1.5 min-w-0">
              <span className="text-slate-600 font-semibold md:font-medium text-[11px] md:text-xs">Shift</span>
              <select
                id="dup-shift"
                value={selectedShiftId}
                onChange={(e) => setSelectedShiftId(e.target.value)}
                // Up/Down picks the shift; Enter moves to the date's day part
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    const el = document.getElementById('dup-date-dd') as HTMLInputElement | null;
                    el?.focus();
                    el?.select();
                  }
                }}
                className="px-3 py-2 md:py-1 bg-[#fef08a] border border-amber-300 rounded-lg md:rounded text-xs font-bold text-slate-900 uppercase focus:outline-none focus:ring-1 focus:ring-amber-500 cursor-pointer min-w-0 md:min-w-32 shadow-xs"
              >
                <option value="">-- ALL --</option>
                {availableShifts.map(s => (
                  <option key={s.id} value={s.id}>{s.name}</option>
                ))}
              </select>
            </div>

            {/* Date */}
            <div className="flex flex-col md:flex-row items-stretch md:items-center gap-1 md:gap-1.5 min-w-0 [&>div]:py-1.5 md:[&>div]:py-1 [&>div]:rounded-lg md:[&>div]:rounded">
              <span className="text-slate-600 font-semibold md:font-medium text-[11px] md:text-xs">Date</span>
              {/* DD / MM / YYYY, as live (the browser picker showed MM/DD/YYYY) */}
              {/* Enter: DD -> MM -> YYYY -> Search (highlighted; its Enter runs the search) */}
              <DateDMYInput
                value={dateStr}
                onChange={setDateStr}
                idPrefix="dup-date"
                onEnterFromYear={() => document.getElementById('dup-search-btn')?.focus()}
              />
            </div>

            {/* Search Teal Button */}
            <button
              id="dup-search-btn"
              type="submit"
              className="col-span-2 md:col-auto px-5 py-2.5 md:py-1 bg-[#00897b] hover:bg-[#00796b] active:bg-[#00695c] text-white font-bold text-xs rounded-xl md:rounded shadow-xs transition-colors cursor-pointer outline-none focus:ring-2 focus:ring-offset-2 focus:ring-[#00897b]"
            >
              Search
            </button>
          </div>

          {/* Excel Green Button on Right matching Screenshot 4 */}
          <button
            type="button"
            onClick={handleExportExcel}
            className="col-span-2 md:col-auto px-4 py-2.5 md:py-1 bg-[#15803d] hover:bg-[#166534] active:bg-[#14532d] text-white font-bold text-xs rounded-xl md:rounded shadow-xs transition-colors flex items-center justify-center gap-1.5 cursor-pointer"
          >
            <span>Excel</span>
          </button>
        </form>

        {/* Phone: a card per duplicate (Party, Shift, Date, Amount, D-Count, Delete) */}
        <div className="md:hidden flex-1 bg-[#f4f6fa] p-2 flex flex-col gap-2">
          {loading ? (
            <div className="py-14 text-center text-slate-400 font-medium">Checking for duplicate transactions...</div>
          ) : list.length === 0 ? (
            <div className="py-14 text-center text-slate-400 font-medium">No duplicate transactions detected.</div>
          ) : list.map((r, idx) => (
            <div key={r.id || idx} className="rounded-xl border border-slate-200 bg-white shadow-sm p-3">
              <div className="flex items-start gap-2">
                <span className="mt-px h-5 min-w-6 px-1.5 rounded-md bg-[#152847] text-white text-[10px] font-bold font-mono flex items-center justify-center">{idx + 1}</span>
                <div className="flex-1 min-w-0">
                  <div className="font-extrabold text-[13.5px] text-slate-900 uppercase leading-tight">{r.party}</div>
                  <div className="text-[11px] text-slate-500 font-semibold uppercase">{r.shift} · <span className="font-mono">{r.date}</span></div>
                </div>
                <span className="shrink-0 px-2 py-0.5 bg-amber-100 text-amber-800 font-bold rounded-full text-[10.5px]">D-Count {r.dCount}</span>
              </div>
              <div className="flex items-center justify-between mt-2.5 pt-2.5 border-t border-slate-200/80">
                <div>
                  <div className="text-[9.5px] text-slate-500">Amount</div>
                  <div className="font-mono font-extrabold text-[15px] text-slate-900">₹{r.amount.toLocaleString('en-IN')}</div>
                </div>
                <button type="button" onClick={() => handleDelete(r)}
                  className="px-4 py-1.5 bg-[#fee2e2] active:bg-[#fecaca] text-[#b91c1c] font-bold text-[11.5px] rounded-lg">Delete</button>
              </div>
            </div>
          ))}
        </div>

        {/* 7-Column Table matching Screenshot 4 */}
        <div className="hidden md:block overflow-x-auto flex-1">
          <table className="w-full text-left text-xs border-collapse">
            <thead>
              <tr className="bg-[#152847] text-white font-bold text-[11px] whitespace-nowrap">
                <th className="py-2.5 px-3 border-r border-[#223b63] w-12 text-center">Sr.</th>
                <th className="py-2.5 px-4 border-r border-[#223b63]">Party</th>
                <th className="py-2.5 px-4 border-r border-[#223b63]">Shift</th>
                <th className="py-2.5 px-4 border-r border-[#223b63] text-center">Date</th>
                <th className="py-2.5 px-4 border-r border-[#223b63] text-right">Amount</th>
                <th className="py-2.5 px-4 border-r border-[#223b63] text-center w-24">D-Count</th>
                <th className="py-2.5 px-4 text-center w-28">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 font-sans text-xs whitespace-nowrap">
              {loading ? (
                <tr>
                  <td colSpan={7} className="py-16 text-center text-slate-400 font-medium">
                    Checking for duplicate transactions...
                  </td>
                </tr>
              ) : list.length === 0 ? (
                <tr>
                  <td colSpan={7} className="py-16 text-center text-slate-400 font-medium">
                    No duplicate transactions detected.
                  </td>
                </tr>
              ) : (
                list.map((r, idx) => (
                  <tr key={r.id || idx} className="hover:bg-slate-50 transition-colors">
                    <td className="py-2 px-3 text-center font-mono text-slate-600 border-r border-slate-200">
                      {idx + 1}
                    </td>
                    <td className="py-2 px-4 font-bold text-slate-900 uppercase border-r border-slate-200">
                      {r.party}
                    </td>
                    <td className="py-2 px-4 font-semibold uppercase text-slate-800 border-r border-slate-200">
                      {r.shift}
                    </td>
                    <td className="py-2 px-4 text-center font-mono text-slate-600 border-r border-slate-200">
                      {r.date}
                    </td>
                    <td className="py-2 px-4 text-right font-mono font-bold text-slate-900 border-r border-slate-200">
                      ₹{r.amount.toLocaleString('en-IN')}
                    </td>
                    <td className="py-2 px-4 text-center border-r border-slate-200">
                      <span className="px-2 py-0.5 bg-amber-100 text-amber-800 font-bold rounded-full text-[10px]">
                        {r.dCount}
                      </span>
                    </td>
                    <td className="py-2 px-4 text-center">
                      <button
                        type="button"
                        onClick={() => handleDelete(r)}
                        className="px-3 py-1 bg-[#dc2626] hover:bg-[#b91c1c] text-white font-bold text-[10px] rounded shadow-xs"
                      >
                        Delete
                      </button>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};
