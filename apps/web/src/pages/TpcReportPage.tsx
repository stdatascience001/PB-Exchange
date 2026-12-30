import React, { useState, useEffect } from 'react';
import { ShiftDto } from '@pb/types';
import { apiRequest } from '../api/client.js';
import { toast } from 'react-toastify';
import { DateDMYInput } from '../components/DateDMYInput.js';
import { X } from 'lucide-react';

interface TpcReportPageProps {
  shifts?: ShiftDto[];
}

// One row of GET /transactions/tpc-report: a party that earns Third Party Commission
// through other ledgers' TPC links, with its agent.
interface TpcRow {
  partyName: string;
  amount: number;
  agentName: string;
  // the parties whose 3rd Party Comm pays it (Party name click popup)
  givers?: { partyId: number; partyName: string; agentName: string; amount: number }[];
}

// Browser-local today (toISOString() is UTC and gave yesterday before 05:30 IST).
const todayInputDate = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
// Whole numbers without grouping, as the live report prints them (240, 3102, 3342).
const fmt = (n: number) => String(Math.round(n || 0));

const messageToast = (text: string, toastId: string) =>
  toast.error(
    <div>
      <div className="font-bold text-base">Message</div>
      <div className="text-sm mt-0.5">{text}</div>
    </div>,
    { toastId }
  );

export const TpcReportPage: React.FC<TpcReportPageProps> = () => {
  const [list, setList] = useState<TpcRow[]>([]);
  const [loading, setLoading] = useState(false);
  const [fromDate, setFromDate] = useState(todayInputDate());
  const [toDate, setToDate] = useState(todayInputDate());
  // Party name click (live): who paid this party its commission
  const [detailRow, setDetailRow] = useState<TpcRow | null>(null);
  const detailDownRef = React.useRef(false);
  useEffect(() => {
    if (!detailRow) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setDetailRow(null); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [detailRow]);

  const fetchList = async () => {
    if (!fromDate || !toDate) return messageToast('Please select both Dates!', 'tpc-date');
    if (fromDate > toDate) return messageToast('From Date cannot be after To Date!', 'tpc-date');
    setLoading(true);
    try {
      const params = new URLSearchParams({ fromDate, toDate });
      const res = await apiRequest<{ rows: TpcRow[] }>(`/transactions/tpc-report?${params.toString()}`);
      const rows = res.data?.rows || [];
      setList(rows);
      // Live: a Search that finds nothing says so in a red Error toast
      if (rows.length === 0) {
        toast.error(
          <div>
            <div className="font-bold text-base">Error</div>
            <div className="text-sm mt-0.5">Record not avaliable!</div>
          </div>,
          { toastId: 'tpc-empty' }
        );
      }
    } catch (err: any) {
      console.warn('Failed to load TPC report:', err);
      messageToast(err.message || 'Failed to load TPC report', 'tpc-load');
    } finally {
      setLoading(false);
    }
  };

  // Live flow: the page opens with the cursor on From's day and an empty table; Enter walks
  // From DD -> MM -> YYYY -> To DD -> MM -> YYYY -> Search, and the report loads on Search
  // (Enter or click) with a spinner on the button — not on every date change.
  const focusById = (id: string) => {
    const el = document.getElementById(id) as HTMLInputElement | null;
    el?.focus();
    if (el instanceof HTMLInputElement) el.select();
  };
  useEffect(() => {
    focusById('tpc-fromDate-dd');
  }, []);

  const handleSearch = (e: React.FormEvent) => {
    e.preventDefault();
    if (loading) return;
    fetchList();
  };

  const handleExportExcel = () => {
    if (list.length === 0) {
      messageToast('Record not found!', 'tpc-excel');
      return;
    }
    const csvContent = 'data:text/csv;charset=utf-8,' +
      ['Sr,Party,Amount,Agent'].concat(
        list.map((r, i) => `${i + 1},"${r.partyName}",${fmt(r.amount)},"${r.agentName}"`)
      ).join('\n');
    const link = document.createElement('a');
    link.setAttribute('href', encodeURI(csvContent));
    link.setAttribute('download', `tpc_report_${fromDate}_${toDate}.csv`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  const grandTotal = list.reduce((s, r) => s + r.amount, 0);
  const th = 'py-2.5 px-3 border-r border-[#223b63]';

  return (
    <div className="min-h-full bg-[#eaedf2] p-2 sm:p-3 flex flex-col justify-between text-slate-800 select-none font-sans text-xs">
      <div className="bg-white rounded-xl md:rounded-md shadow-sm border border-slate-300 overflow-hidden flex flex-col flex-1">
        {/* Phone (below md): title, From | To, Search | Excel in a grid — same fields and ids */}
        <form onSubmit={handleSearch} className="p-3 md:p-2.5 grid grid-cols-2 md:flex md:flex-wrap items-center gap-2.5 md:gap-3 border-b border-slate-200 bg-white">
          <span className="col-span-2 font-extrabold md:font-bold text-[17px] md:text-sm text-[#152847] md:text-slate-700 tracking-tight md:mx-4">TPC Report</span>
          <div className="md:contents flex flex-col gap-1 min-w-0 max-md:[&>div]:py-2 max-md:[&>div]:justify-center max-md:[&>div]:rounded-lg">
          <span className="text-slate-600 font-semibold text-[11px] md:ml-10">From</span>
          <DateDMYInput value={fromDate} onChange={setFromDate} idPrefix="tpc-fromDate" separator="-" onEnterFromYear={() => focusById('tpc-toDate-dd')} />
          </div>
          <div className="md:contents flex flex-col gap-1 min-w-0 max-md:[&>div]:py-2 max-md:[&>div]:justify-center max-md:[&>div]:rounded-lg">
          <span className="text-slate-600 font-semibold text-[11px] md:mx-3">To</span>
          <DateDMYInput value={toDate} onChange={setToDate} idPrefix="tpc-toDate" separator="-" onEnterFromYear={() => focusById('tpc-search-btn')} />
          </div>
          <button id="tpc-search-btn" type="submit" disabled={loading} className="max-md:py-2.5 max-md:rounded-xl max-md:justify-center max-md:text-[12.5px] md:ml-3 px-10 py-1.5 bg-[#00897b] hover:bg-[#00796b] active:bg-[#00695c] text-white font-bold text-xs rounded-xs shadow-xs transition-colors focus:outline-none focus:ring-2 focus:ring-amber-400 disabled:opacity-80 inline-flex items-center gap-1.5">
            Search
            {/* Spinner while the report loads, as on live */}
            {loading && <span className="inline-block h-3 w-3 rounded-full border-2 border-white border-t-transparent animate-spin" />}
          </button>
          <button type="button" onClick={handleExportExcel} className="max-md:py-2.5 max-md:rounded-xl max-md:text-[12.5px] md:ml-auto px-6 py-1.5 bg-[#00897b] hover:bg-[#00796b] text-white font-bold text-xs rounded-xs shadow-xs transition-colors">
            Excel
          </button>
        </form>

        {/* Phone: total bar, then a card per party (party → who pays this commission, Amount, Agent) */}
        <div className="md:hidden bg-[#f4f6fa] p-2 flex flex-col gap-2">
          {loading ? (
            <div className="py-14 text-center text-slate-400 font-medium">Loading...</div>
          ) : list.length === 0 ? null : (<>
            <div className="rounded-xl bg-[#152847] text-white px-3.5 py-2.5 flex items-center justify-between">
              <span className="text-[11.5px] font-semibold">Parties: <span className="font-mono font-bold">{list.length}</span></span>
              <span className="text-[11.5px] font-semibold">Total: <span className="font-mono font-extrabold text-[14px]">{fmt(grandTotal)}</span></span>
            </div>
            {list.map((r, idx) => (
              <div key={`m-${r.partyName}`} className="rounded-xl border border-slate-200 bg-white shadow-sm p-3 flex items-center gap-2">
                <span className="h-5 min-w-6 px-1.5 rounded-md bg-[#152847] text-white text-[10px] font-bold font-mono flex items-center justify-center">{idx + 1}</span>
                <div className="flex-1 min-w-0">
                  <button type="button" onClick={() => setDetailRow(r)} title="View the parties that pay this commission"
                    className="font-extrabold text-[13.5px] uppercase text-[#1662c6] underline text-left leading-tight break-words">{r.partyName}</button>
                  <div className="text-[10.5px] text-slate-500 font-semibold uppercase">{r.agentName}</div>
                </div>
                <div className="rounded-lg px-2.5 py-1.5 bg-[#f1f4fa] text-right">
                  <div className="text-[9.5px] text-slate-500">Amount</div>
                  <div className="font-mono font-extrabold text-[13px] text-slate-900">{fmt(r.amount)}</div>
                </div>
              </div>
            ))}
          </>)}
        </div>

        <div className="hidden md:block overflow-x-auto flex-1">
          <table className="w-full text-left text-xs border-collapse">
            <thead>
              <tr className="bg-[#152847] text-white font-bold text-[11px] whitespace-nowrap">
                <th className={`${th} w-12`}>Sr.</th>
                <th className={`${th} w-64`}>Party</th>
                <th className={`${th} w-24 text-right`}>Amount</th>
                <th className="py-2.5 px-3">Agent</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 font-sans text-xs whitespace-nowrap">
              {loading ? (
                <tr><td colSpan={4} className="py-14 text-center text-slate-400 font-medium">Loading...</td></tr>
              ) : (
                list.map((r, idx) => (
                  <tr key={r.partyName} className="hover:bg-slate-50 transition-colors even:bg-slate-50/60">
                    <td className="py-2 px-3 text-slate-600 border-r border-slate-200">{idx + 1}</td>
                    <td className="py-2 px-3 font-semibold text-slate-700 uppercase border-r border-slate-200">
                      <button
                        type="button"
                        onClick={() => setDetailRow(r)}
                        title="View the parties that pay this commission"
                        className="font-semibold uppercase text-slate-700 hover:text-[#1662c6] hover:underline cursor-pointer text-left"
                      >
                        {r.partyName}
                      </button>
                    </td>
                    <td className="py-2 px-3 text-right font-semibold text-slate-700 border-r border-slate-200">{fmt(r.amount)}</td>
                    <td className="py-2 px-3 font-semibold text-slate-700 uppercase">{r.agentName}</td>
                  </tr>
                ))
              )}
            </tbody>
            {!loading && list.length > 0 && (
              <tfoot>
                <tr className="bg-[#152847] text-white font-bold text-[11px] whitespace-nowrap">
                  <td className={th}>{list.length}</td>
                  <td className={th}>Party</td>
                  <td className={`${th} text-right`}>{fmt(grandTotal)}</td>
                  <td className="py-2.5 px-3">Agent</td>
                </tr>
              </tfoot>
            )}
          </table>
        </div>
      </div>

      {/* Party name click (live): the parties whose 3rd Party Comm pays this one — Party (the
          paying ledger), Amount exact as live prints it (10728.900268554688), its Agent;
          the footer total rounded */}
      {detailRow && (
        <div
          onMouseDown={(e) => { detailDownRef.current = e.target === e.currentTarget; }}
          onClick={(e) => { if (detailDownRef.current && e.target === e.currentTarget) setDetailRow(null); detailDownRef.current = false; }}
          className="fixed inset-0 bg-black/60 backdrop-blur-xs flex items-start justify-center p-2 sm:p-4 pt-16 z-50 animate-in fade-in duration-150"
        >
          <div className="bg-white rounded-lg shadow-2xl w-full max-w-4xl overflow-hidden border border-slate-300 max-h-[85vh] flex flex-col">
            <div className="bg-[#24497e] text-white px-4 py-3 flex items-center justify-between">
              <h2 className="text-sm sm:text-base font-bold tracking-tight uppercase">{detailRow.partyName}</h2>
              <button type="button" onClick={() => setDetailRow(null)} className="text-white hover:text-slate-200 p-0.5" title="Close (Esc)">
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="overflow-auto p-1">
              <table className="w-full text-left text-xs border-collapse">
                <thead className="sticky top-0">
                  <tr className="bg-[#152847] text-white font-bold text-[11px] whitespace-nowrap">
                    <th className={`${th} w-12`}>Sr.</th>
                    <th className={`${th} w-56`}>Party</th>
                    <th className={`${th} w-32 text-right`}>Amount</th>
                    <th className="py-2.5 px-3">Agent</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 whitespace-nowrap">
                  {(detailRow.givers || []).length === 0 ? (
                    <tr><td colSpan={4} className="py-6 text-center text-slate-400">Record not avaliable!</td></tr>
                  ) : (
                    (detailRow.givers || []).map((g, i) => (
                      <tr key={g.partyId} className="even:bg-slate-50/60">
                        <td className="py-2 px-3 text-slate-600 border-r border-slate-200">{i + 1}</td>
                        <td className="py-2 px-3 font-semibold text-slate-700 uppercase border-r border-slate-200">{g.partyName}</td>
                        <td className="py-2 px-3 text-right font-semibold text-slate-700 border-r border-slate-200">{String(g.amount)}</td>
                        <td className="py-2 px-3 font-semibold text-slate-700 uppercase">{g.agentName}</td>
                      </tr>
                    ))
                  )}
                </tbody>
                {(detailRow.givers || []).length > 0 && (
                  <tfoot>
                    <tr className="bg-[#152847] text-white font-bold text-[11px] whitespace-nowrap">
                      <td className={th}>{(detailRow.givers || []).length}</td>
                      <td className={th}>Party</td>
                      <td className={`${th} text-right`}>{fmt((detailRow.givers || []).reduce((a, g) => a + g.amount, 0))}</td>
                      <td className="py-2.5 px-3">Agent</td>
                    </tr>
                  </tfoot>
                )}
              </table>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
