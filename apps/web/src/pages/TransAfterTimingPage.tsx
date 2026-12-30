import React, { useState, useEffect } from 'react';
import { toast } from 'react-toastify';
import { apiRequest } from '../api/client.js';
import { DateDMYInput } from '../components/DateDMYInput.js';

interface TransAfterTimingRow {
  id: number;
  date: string;
  shiftName: string;
  partyName: string;
  status: string;
  amount: number;
  addedBy: string;
  createdAt: string;
  updatedBy: string;
  updatedAt: string;
  allowTill: string | null;
}

const todayInputDate = () => new Date().toISOString().slice(0, 10);
const fmt = (n: number) => Math.round(n || 0).toLocaleString('en-IN');

const formatTimestamp = (val: string | null) => {
  if (!val) return '-';
  const d = new Date(val);
  if (isNaN(d.getTime())) return '-';
  const day = String(d.getDate()).padStart(2, '0');
  const month = String(d.getMonth() + 1).padStart(2, '0');
  let hours = d.getHours();
  const minutes = String(d.getMinutes()).padStart(2, '0');
  const ampm = hours >= 12 ? 'PM' : 'AM';
  hours = hours % 12 || 12;
  return `${day}-${month}-${d.getFullYear()} ${String(hours).padStart(2, '0')}:${minutes} ${ampm}`;
};

export const TransAfterTimingPage: React.FC = () => {
  const [fromDate, setFromDate] = useState(todayInputDate());
  const [toDate, setToDate] = useState(todayInputDate());
  const [rows, setRows] = useState<TransAfterTimingRow[]>([]);
  const [loading, setLoading] = useState(false);
  const [searched, setSearched] = useState(false);

  const showNotFound = () => {
    toast.error(
      <div>
        <div className="font-bold text-base">Error</div>
        <div className="text-sm mt-0.5">Record not avaliable!</div>
      </div>,
      { toastId: 'tat-empty' }
    );
  };

  const fetchList = async () => {
    setLoading(true);
    try {
      const params = new URLSearchParams({ fromDate, toDate });
      const res = await apiRequest<TransAfterTimingRow[]>(`/transactions/after-timing?${params.toString()}`);
      const data = res.data || [];
      setRows(data);
      setSearched(true);
      // Live: a Search that finds nothing (null / empty response) says so in a red Error toast
      if (data.length === 0) showNotFound();
    } catch (err) {
      console.warn('Failed to load trans after timing:', err);
      setSearched(true);
    } finally {
      setLoading(false);
    }
  };

  // Live flow: the page opens with the cursor on From's day; Enter walks From DD -> MM ->
  // YYYY -> To DD -> MM -> YYYY -> Search, and Search (Enter or click) shows a spinner.
  const focusById = (id: string) => {
    const el = document.getElementById(id) as HTMLInputElement | null;
    el?.focus();
    if (el instanceof HTMLInputElement) el.select();
  };
  useEffect(() => {
    focusById('tat-fromDate-dd');
  }, []);

  const handleSearch = (e: React.FormEvent) => {
    e.preventDefault();
    if (loading) return;
    fetchList();
  };

  const handleExportExcel = () => {
    if (rows.length === 0) {
      alert('No records available to export.');
      return;
    }
    const csvContent = 'data:text/csv;charset=utf-8,' +
      ['Date,Shift,Party,Status,Amount,Added,Updated,Allow Till'].concat(
        rows.map(r => `${r.date},"${r.shiftName}","${r.partyName}",${r.status},${r.amount},"${r.addedBy}","${r.updatedBy}","${r.allowTill || ''}"`)
      ).join('\n');
    const link = document.createElement('a');
    link.setAttribute('href', encodeURI(csvContent));
    link.setAttribute('download', 'trans_after_timing.csv');
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  return (
    <div className="min-h-full bg-[#eaedf2] p-2 sm:p-3 flex flex-col justify-between text-slate-800 select-none font-sans text-xs relative">
      <div className="bg-white rounded-md shadow-sm border border-slate-300 overflow-hidden flex flex-col flex-1">
        {/* Phone (below md): title + count, From | To (labels above), Search, Excel — same fields and ids */}
        <form onSubmit={handleSearch} className="p-3 md:p-2.5 grid grid-cols-2 md:flex md:flex-wrap items-center justify-between gap-2.5 md:gap-3 border-b border-slate-200 bg-white">
          <div className="col-span-2 grid grid-cols-2 gap-x-2.5 gap-y-1 md:flex md:flex-wrap md:items-center md:gap-2.5 [&>div]:justify-center md:[&>div]:justify-start [&>div]:py-1.5 md:[&>div]:py-1 [&>div]:rounded-lg md:[&>div]:rounded">
            <span className="col-span-2 flex items-center justify-between md:block font-extrabold md:font-bold text-[17px] md:text-sm text-[#152847] md:text-slate-900 tracking-tight md:mr-2 mb-1.5 md:mb-0">
              Trans After Timing
              {searched && <span className="md:hidden font-mono font-semibold text-[11px] text-slate-500">{rows.length} record{rows.length === 1 ? '' : 's'}</span>}
            </span>
            <span className="row-start-2 md:row-auto text-slate-600 font-semibold md:font-medium text-[11px] md:text-xs">From</span>
            <DateDMYInput value={fromDate} onChange={setFromDate} idPrefix="tat-fromDate" separator="-" onEnterFromYear={() => focusById('tat-toDate-dd')} />
            <span className="row-start-2 col-start-2 md:row-auto md:col-auto text-slate-600 font-semibold md:font-medium text-[11px] md:text-xs">To</span>
            <DateDMYInput value={toDate} onChange={setToDate} idPrefix="tat-toDate" separator="-" onEnterFromYear={() => focusById('tat-search-btn')} />
            <button id="tat-search-btn" type="submit" disabled={loading} className="col-span-2 mt-1.5 md:mt-0 px-5 py-2.5 md:py-1 bg-[#00897b] hover:bg-[#00796b] active:bg-[#00695c] text-white font-bold text-[12.5px] md:text-xs rounded-xl md:rounded shadow-xs transition-colors focus:outline-none focus:ring-2 focus:ring-amber-400 disabled:opacity-80 inline-flex items-center justify-center gap-1.5">
              Search
              {/* Spinner while the report loads, as on live */}
              {loading && <span className="inline-block h-3 w-3 rounded-full border-2 border-white border-t-transparent animate-spin" />}
            </button>
          </div>
          <button type="button" onClick={handleExportExcel} className="col-span-2 md:col-auto px-4 py-2.5 md:py-1 bg-[#15803d] hover:bg-[#166534] active:bg-[#14532d] text-white font-bold text-[12.5px] md:text-xs rounded-xl md:rounded shadow-xs transition-colors">
            Excel
          </button>
        </form>

        {/* Phone: summary bar, then a card per slip entered after the shift timing */}
        <div className="md:hidden flex-1 bg-[#f4f6fa] p-2 flex flex-col gap-2">
          {loading ? (
            <div className="py-14 text-center text-slate-400 font-medium">Loading...</div>
          ) : rows.length === 0 ? (
            <div className="py-14 text-center text-slate-400 font-medium">{searched ? 'No records found for this filter.' : 'Choose a date range and Search.'}</div>
          ) : (<>
            <div className="rounded-xl bg-[#152847] text-white px-3.5 py-2 flex items-center justify-between">
              <span className="text-[11.5px] font-semibold">Rows: <span className="font-mono font-bold">{rows.length}</span></span>
              <span className="text-[11.5px] font-semibold">Amount: <span className="font-mono font-extrabold text-[14px]">{fmt(rows.reduce((t, r) => t + (r.amount || 0), 0))}</span></span>
            </div>
            {rows.map((r, idx) => (
              <div key={r.id} className="rounded-xl border border-slate-200 bg-white shadow-sm p-3">
                <div className="flex items-start gap-2">
                  <span className="mt-px h-5 min-w-6 px-1.5 rounded-md bg-[#152847] text-white text-[10px] font-bold font-mono flex items-center justify-center">{idx + 1}</span>
                  <div className="flex-1 min-w-0">
                    <div className="font-extrabold text-[13.5px] text-slate-900 uppercase leading-tight">{r.partyName}</div>
                    <div className="text-[10.5px] text-slate-500"><span className="font-bold uppercase text-slate-700">{r.shiftName}</span> · <span className="font-mono">{r.date.split('-').reverse().join('-')}</span></div>
                  </div>
                  <div className="text-right shrink-0">
                    <span className={`inline-block px-2 py-0.5 rounded-full text-[10px] font-bold ${r.status === 'ACTIVE' ? 'bg-[#dcfce7] text-[#15803d]' : 'bg-[#fee2e2] text-[#b91c1c]'}`}>{r.status}</span>
                    <div className="font-mono font-extrabold text-[15px] text-slate-900 mt-0.5">{fmt(r.amount)}</div>
                  </div>
                </div>
                <div className="grid grid-cols-2 gap-1.5 mt-2.5">
                  <div className="rounded-lg px-2 py-1.5 bg-[#f1f4fa] min-w-0">
                    <div className="text-[9.5px] text-slate-500">Added</div>
                    <div className="font-bold text-slate-900 uppercase text-[11px] truncate">{r.addedBy}</div>
                    <div className="font-mono text-slate-500 text-[10px]">{formatTimestamp(r.createdAt)}</div>
                  </div>
                  <div className="rounded-lg px-2 py-1.5 bg-[#f1f4fa] min-w-0">
                    <div className="text-[9.5px] text-slate-500">Updated</div>
                    <div className="font-bold text-slate-900 uppercase text-[11px] truncate">{r.updatedBy}</div>
                    <div className="font-mono text-slate-500 text-[10px]">{formatTimestamp(r.updatedAt)}</div>
                  </div>
                  <div className="col-span-2 rounded-lg px-2 py-1.5 bg-amber-50 min-w-0 flex items-center justify-between">
                    <span className="text-[9.5px] text-amber-700 font-semibold">Allow Till</span>
                    <span className="font-mono text-amber-900 text-[11px] font-bold">{formatTimestamp(r.allowTill)}</span>
                  </div>
                </div>
              </div>
            ))}
          </>)}
        </div>

        <div className="hidden md:block overflow-x-auto flex-1">
          <table className="w-full text-left text-xs border-collapse">
            <thead>
              <tr className="bg-[#152847] text-white font-bold text-[11px] whitespace-nowrap">
                <th className="py-2.5 px-3 border-r border-[#223b63] w-12 text-center">Sr.</th>
                <th className="py-2.5 px-4 border-r border-[#223b63]">Date</th>
                <th className="py-2.5 px-4 border-r border-[#223b63]">Shift</th>
                <th className="py-2.5 px-4 border-r border-[#223b63]">Party</th>
                <th className="py-2.5 px-4 border-r border-[#223b63] text-center">Status</th>
                <th className="py-2.5 px-4 border-r border-[#223b63] text-right">Amount</th>
                <th className="py-2.5 px-4 border-r border-[#223b63]">Added</th>
                <th className="py-2.5 px-4 border-r border-[#223b63]">Updated</th>
                <th className="py-2.5 px-4">Allow Till</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 font-sans text-xs whitespace-nowrap">
              {loading ? (
                <tr><td colSpan={9} className="py-14 text-center text-slate-400 font-medium">Loading...</td></tr>
              ) : rows.length === 0 ? (
                <tr><td colSpan={9} className="py-14 text-center text-slate-400 font-medium">{searched ? 'No records found for this filter.' : 'Choose a date range and Search.'}</td></tr>
              ) : (
                rows.map((r, idx) => (
                  <tr key={r.id} className="hover:bg-slate-50 transition-colors">
                    <td className="py-2 px-3 text-center font-mono text-slate-600 border-r border-slate-200">{idx + 1}</td>
                    <td className="py-2 px-4 font-mono text-slate-700 border-r border-slate-200">{r.date.split('-').reverse().join('-')}</td>
                    <td className="py-2 px-4 font-bold text-slate-900 uppercase border-r border-slate-200">{r.shiftName}</td>
                    <td className="py-2 px-4 font-semibold text-slate-800 uppercase border-r border-slate-200">{r.partyName}</td>
                    <td className="py-2 px-4 text-center border-r border-slate-200">
                      <span className={`px-2 py-0.5 rounded text-[10px] font-bold ${r.status === 'ACTIVE' ? 'bg-emerald-100 text-emerald-800' : 'bg-rose-100 text-rose-800'}`}>
                        {r.status}
                      </span>
                    </td>
                    <td className="py-2 px-4 text-right font-mono font-bold text-slate-900 border-r border-slate-200">{fmt(r.amount)}</td>
                    <td className="py-1 px-4 border-r border-slate-200 leading-snug">
                      <div className="font-bold text-slate-900 uppercase text-[11px]">{r.addedBy}</div>
                      <div className="font-mono text-slate-500 text-[10px]">{formatTimestamp(r.createdAt)}</div>
                    </td>
                    <td className="py-1 px-4 border-r border-slate-200 leading-snug">
                      <div className="font-bold text-slate-900 uppercase text-[11px]">{r.updatedBy}</div>
                      <div className="font-mono text-slate-500 text-[10px]">{formatTimestamp(r.updatedAt)}</div>
                    </td>
                    <td className="py-2 px-4 font-mono text-slate-700">{formatTimestamp(r.allowTill)}</td>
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
