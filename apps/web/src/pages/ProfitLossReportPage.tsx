import React, { useState, useEffect } from 'react';
import { apiRequest } from '../api/client.js';
import { toast } from 'react-toastify';
import { DateDMYInput } from '../components/DateDMYInput.js';

const PAGE_TITLE = 'Profit & Loss Report';

interface ShiftPnlRow {
  shiftId: number;
  shiftName: string;
  shiftCode: string;
  totalSale: number;
  dSale: number;
  aSale: number;
  comm: number;
  oDara: number;
  oAkhar: number;
  tpc: number;
  hissa: number;
  closing: number;
}

interface ShiftPnlResponse {
  rows: ShiftPnlRow[];
  masterTotal: (Omit<ShiftPnlRow, 'shiftId' | 'shiftName' | 'shiftCode'> & { shiftCount: number }) | null;
}

// Browser-local today (toISOString() is UTC and gave yesterday before 05:30 IST).
const todayInputDate = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

export const ProfitLossReportPage: React.FC = () => {
  const [data, setData] = useState<ShiftPnlResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [fromDate, setFromDate] = useState(todayInputDate());
  const [toDate, setToDate] = useState(todayInputDate());

  const fetchReport = async () => {
    if (!fromDate || !toDate || fromDate > toDate) {
      toast.error(
        <div>
          <div className="font-bold text-base">Message</div>
          <div className="text-sm mt-0.5">{!fromDate || !toDate ? 'Please select both Dates!' : 'From Date cannot be after To Date!'}</div>
        </div>,
        { toastId: 'pnl-date' }
      );
      return;
    }
    setLoading(true);
    try {
      const params = new URLSearchParams();
      params.append('fromDate', fromDate);
      params.append('toDate', toDate);
      const res = await apiRequest<ShiftPnlResponse>(`/transactions/shift-profit-loss?${params.toString()}`);
      if (res.data) setData(res.data);
    } catch (err) {
      console.warn('Failed to load Profit & Loss report:', err);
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
    focusById('pl-fromDate-dd');
  }, []);

  const handleSearch = (e: React.FormEvent) => {
    e.preventDefault();
    if (loading) return;
    setHasSearched(true);
    fetchReport();
  };

  const handleExportExcel = () => {
    if (!data || data.rows.length === 0) {
      alert('No records available to export.');
      return;
    }
    const csvContent = 'data:text/csv;charset=utf-8,' +
      ['Sr,Shift,Total Sale,Dara Sale,Akhar Sale,Comm,Dara Open,Akhar Open,TPC,Hissa,Closing'].concat(
        data.rows.map((r, i) => `${i + 1},"${r.shiftName} { ${r.shiftCode} }",${r.totalSale},${r.dSale},${r.aSale},${r.comm},${r.oDara},${r.oAkhar},${r.tpc},${r.hissa},${r.closing}`)
      ).join('\n');
    const link = document.createElement('a');
    link.setAttribute('href', encodeURI(csvContent));
    link.setAttribute('download', `${PAGE_TITLE.toLowerCase().replace(/\s+/g, '_')}.csv`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  // Whole numbers without grouping, as the live report prints them (736254, -90271).
  const fmt = (n: number) => String(Math.round(n || 0));

  return (
    <div className="min-h-full bg-[#eaedf2] p-2 sm:p-3 flex flex-col justify-between text-slate-800 select-none font-sans text-xs">
      <div className="bg-white rounded-md shadow-sm border border-slate-300 overflow-hidden flex flex-col flex-1">
        {/* Phone (below md): title, From | To (labels above), Search, Excel — same fields and ids */}
        <form onSubmit={handleSearch} className="p-3 md:p-2.5 grid grid-cols-2 md:flex md:flex-wrap items-center justify-between gap-2.5 md:gap-3 border-b border-slate-200 bg-white">
          <div className="col-span-2 grid grid-cols-2 gap-x-2.5 gap-y-1 md:flex md:flex-wrap md:items-center md:gap-2.5 [&>div]:justify-center md:[&>div]:justify-start [&>div]:py-1.5 md:[&>div]:py-1 [&>div]:rounded-lg md:[&>div]:rounded">
            <span className="col-span-2 font-extrabold md:font-bold text-[17px] md:text-sm text-[#152847] md:text-slate-900 tracking-tight md:mr-2 mb-1.5 md:mb-0">{PAGE_TITLE}</span>
            <span className="text-slate-600 font-semibold md:font-medium text-[11px] md:text-xs max-md:row-start-2 max-md:col-start-1">From</span>
            <DateDMYInput value={fromDate} onChange={setFromDate} idPrefix="pl-fromDate" separator="-" onEnterFromYear={() => focusById('pl-toDate-dd')} />
            <span className="text-slate-600 font-semibold md:font-medium text-[11px] md:text-xs max-md:row-start-2 max-md:col-start-2">To</span>
            <DateDMYInput value={toDate} onChange={setToDate} idPrefix="pl-toDate" separator="-" onEnterFromYear={() => focusById('pl-search-btn')} />
            <button id="pl-search-btn" type="submit" disabled={loading} className="col-span-2 mt-1.5 md:mt-0 px-5 py-2.5 md:py-1 bg-[#00897b] hover:bg-[#00796b] active:bg-[#00695c] text-white font-bold text-[12.5px] md:text-xs rounded-xl md:rounded shadow-xs transition-colors focus:outline-none focus:ring-2 focus:ring-amber-400 disabled:opacity-80 inline-flex items-center justify-center gap-1.5">
              Search
              {/* Spinner while the report loads, as on live */}
              {loading && <span className="inline-block h-3 w-3 rounded-full border-2 border-white border-t-transparent animate-spin" />}
            </button>
          </div>
          <button type="button" onClick={handleExportExcel} className="col-span-2 md:col-auto px-4 py-2.5 md:py-1 bg-[#15803d] hover:bg-[#166534] active:bg-[#14532d] text-white font-bold text-[12.5px] md:text-xs rounded-xl md:rounded shadow-xs transition-colors">
            Excel
          </button>
        </form>

        {/* Phone: totals bar, then a card per shift (Total / Dara / Akhar Sale, Comm, Dara / Akhar Open,
            TPC, Hissa, Closing) */}
        <div className="md:hidden flex-1 bg-[#f4f6fa] p-2 flex flex-col gap-2">
          {loading ? (
            <div className="py-14 text-center text-slate-400 font-medium">Loading...</div>
          ) : !hasSearched ? (
            <div className="py-10 text-center text-slate-400 font-medium">Pick the dates and tap Search.</div>
          ) : !data || data.rows.length === 0 ? (
            <div className="py-14 text-center text-slate-400 font-medium">No declared shifts found for this filter.</div>
          ) : (<>
            {data.masterTotal && (
              <div className="rounded-xl bg-[#152847] text-white px-3.5 py-2.5 grid grid-cols-3 gap-2 text-[11px]">
                <div><div className="text-white/60 text-[9.5px]">Shifts</div><div className="font-mono font-bold">{data.masterTotal.shiftCount}</div></div>
                <div><div className="text-white/60 text-[9.5px]">Total Sale</div><div className="font-mono font-bold">{fmt(data.masterTotal.totalSale)}</div></div>
                <div className="text-right"><div className="text-white/60 text-[9.5px]">Closing</div><div className="font-mono font-extrabold text-[14px]">{fmt(data.masterTotal.closing)}</div></div>
                <div><div className="text-white/60 text-[9.5px]">Comm</div><div className="font-mono font-bold">{fmt(data.masterTotal.comm)}</div></div>
                <div><div className="text-white/60 text-[9.5px]">TPC</div><div className="font-mono font-bold">{fmt(data.masterTotal.tpc)}</div></div>
                <div className="text-right"><div className="text-white/60 text-[9.5px]">Hissa</div><div className="font-mono font-bold">{fmt(data.masterTotal.hissa)}</div></div>
              </div>
            )}
            {data.rows.map((r, idx) => (
              <div key={r.shiftId} className="rounded-xl border border-slate-200 bg-white shadow-sm p-3">
                <div className="flex items-start gap-2">
                  <span className="mt-px h-5 min-w-6 px-1.5 rounded-md bg-[#152847] text-white text-[10px] font-bold font-mono flex items-center justify-center">{idx + 1}</span>
                  <div className="flex-1 min-w-0 font-extrabold text-[13.5px] text-slate-900 uppercase leading-tight">{r.shiftName} <span className="font-mono text-[11px] text-slate-500">{`{ ${r.shiftCode} }`}</span></div>
                  <div className="text-right shrink-0">
                    <div className="text-[9.5px] text-slate-500">Closing</div>
                    <span className={`inline-block px-2 py-0.5 rounded-full font-mono font-extrabold text-[12.5px] ${r.closing >= 0 ? 'bg-[#dcfce7] text-[#15803d]' : 'bg-[#fee2e2] text-[#b91c1c]'}`}>{fmt(r.closing)}</span>
                  </div>
                </div>
                <div className="grid grid-cols-3 gap-1.5 mt-2.5">
                  {([
                    ['Total Sale', r.totalSale, 'text-slate-900 font-bold'],
                    ['Dara Sale', r.dSale, 'text-slate-900'],
                    ['Akhar Sale', r.aSale, 'text-slate-900'],
                    ['Comm', r.comm, 'text-rose-700'],
                    ['Dara Open', r.oDara, 'text-slate-900'],
                    ['Akhar Open', r.oAkhar, 'text-slate-900'],
                    ['TPC', r.tpc, 'text-slate-900'],
                    ['Hissa', r.hissa, r.hissa >= 0 ? 'text-emerald-800' : 'text-rose-700'],
                  ] as const).map(([k, v, cls]) => (
                    <div key={k} className="rounded-lg px-2 py-1.5 bg-[#f1f4fa] min-w-0">
                      <div className="text-[9.5px] text-slate-500">{k}</div>
                      <div className={`font-mono text-[12px] ${cls}`}>{fmt(v)}</div>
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
                <th className="py-2.5 px-3 border-r border-[#223b63] w-12 text-center">Sr</th>
                <th className="py-2.5 px-4 border-r border-[#223b63]">Shift</th>
                <th className="py-2.5 px-4 border-r border-[#223b63] text-right">Total Sale</th>
                <th className="py-2.5 px-4 border-r border-[#223b63] text-right">Dara Sale</th>
                <th className="py-2.5 px-4 border-r border-[#223b63] text-right">Akhar Sale</th>
                <th className="py-2.5 px-4 border-r border-[#223b63] text-right">Comm</th>
                <th className="py-2.5 px-4 border-r border-[#223b63] text-right">Dara Open</th>
                <th className="py-2.5 px-4 border-r border-[#223b63] text-right">Akhar Open</th>
                <th className="py-2.5 px-4 border-r border-[#223b63] text-right">TPC</th>
                <th className="py-2.5 px-4 border-r border-[#223b63] text-right">Hissa</th>
                <th className="py-2.5 px-4 text-right">Closing</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 font-sans text-xs whitespace-nowrap">
              {loading ? (
                <tr><td colSpan={11} className="py-14 text-center text-slate-400 font-medium">Loading...</td></tr>
              ) : !hasSearched ? (
                <tr><td colSpan={11} className="py-14" /></tr>
              ) : !data || data.rows.length === 0 ? (
                <tr><td colSpan={11} className="py-14 text-center text-slate-400 font-medium">No declared shifts found for this filter.</td></tr>
              ) : (
                data.rows.map((r, idx) => (
                  <tr key={r.shiftId} className="hover:bg-slate-50 transition-colors">
                    <td className="py-2 px-3 text-center font-mono text-slate-600 border-r border-slate-200">{idx + 1}</td>
                    <td className="py-2 px-4 font-bold text-slate-900 uppercase border-r border-slate-200">
                      {r.shiftName} {`{ ${r.shiftCode} }`}
                    </td>
                    <td className="py-2 px-4 text-right font-mono text-slate-900 border-r border-slate-200">{fmt(r.totalSale)}</td>
                    <td className="py-2 px-4 text-right font-mono text-slate-900 border-r border-slate-200">{fmt(r.dSale)}</td>
                    <td className="py-2 px-4 text-right font-mono text-slate-900 border-r border-slate-200">{fmt(r.aSale)}</td>
                    <td className="py-2 px-4 text-right font-mono text-rose-700 border-r border-slate-200">{fmt(r.comm)}</td>
                    <td className="py-2 px-4 text-right font-mono text-slate-900 border-r border-slate-200">{fmt(r.oDara)}</td>
                    <td className="py-2 px-4 text-right font-mono text-slate-900 border-r border-slate-200">{fmt(r.oAkhar)}</td>
                    <td className="py-2 px-4 text-right font-mono text-slate-900 border-r border-slate-200">{fmt(r.tpc)}</td>
                    <td className={`py-2 px-4 text-right font-mono border-r border-slate-200 ${r.hissa >= 0 ? 'text-emerald-800' : 'text-rose-700'}`}>{fmt(r.hissa)}</td>
                    <td className={`py-2 px-4 text-right font-mono font-bold ${r.closing >= 0 ? 'text-emerald-800' : 'text-rose-800'}`}>{fmt(r.closing)}</td>
                  </tr>
                ))
              )}
            </tbody>
            {data && data.rows.length > 0 && data.masterTotal && (
              <tfoot>
                <tr className="bg-[#152847] text-white font-bold text-[11px]">
                  <td className="py-2 px-3 text-center border-r border-[#223b63]">{data.masterTotal.shiftCount}</td>
                  <td className="py-2 px-4 border-r border-[#223b63]">Shift</td>
                  <td className="py-2 px-4 text-right font-mono border-r border-[#223b63]">{fmt(data.masterTotal.totalSale)}</td>
                  <td className="py-2 px-4 text-right font-mono border-r border-[#223b63]">{fmt(data.masterTotal.dSale)}</td>
                  <td className="py-2 px-4 text-right font-mono border-r border-[#223b63]">{fmt(data.masterTotal.aSale)}</td>
                  <td className="py-2 px-4 text-right font-mono border-r border-[#223b63]">{fmt(data.masterTotal.comm)}</td>
                  <td className="py-2 px-4 text-right font-mono border-r border-[#223b63]">{fmt(data.masterTotal.oDara)}</td>
                  <td className="py-2 px-4 text-right font-mono border-r border-[#223b63]">{fmt(data.masterTotal.oAkhar)}</td>
                  <td className="py-2 px-4 text-right font-mono border-r border-[#223b63]">{fmt(data.masterTotal.tpc)}</td>
                  <td className="py-2 px-4 text-right font-mono border-r border-[#223b63]">{fmt(data.masterTotal.hissa)}</td>
                  <td className="py-2 px-4 text-right font-mono">{fmt(data.masterTotal.closing)}</td>
                </tr>
              </tfoot>
            )}
          </table>
        </div>
      </div>
    </div>
  );
};
