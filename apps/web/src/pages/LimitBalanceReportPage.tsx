import React, { useState, useEffect, useMemo } from 'react';
import { apiRequest } from '../api/client.js';
import { toast } from 'react-toastify';

const PAGE_TITLE = 'Limit & Balance Report';

// One ledger of GET /vouchers/limit-balance (see VoucherService.getLimitBalanceReport):
// Balance and Limit are Dr − Cr; FinalLimit = Balance + Limit + TransConsum.
interface LimitBalanceRow {
  ledgerId: number;
  partyName: string;
  balance: number;
  limit: number;
  transConsum: number;
  finalLimit: number;
  status: 'SUFFICIENT' | 'INSUFFICIENT';
}

type FilterMode = 'ALL' | 'SUFFICIENT' | 'INSUFFICIENT';

// Whole numbers without grouping, as the live report prints them (697516, -120279572).
const fmt = (n: number) => String(Math.round(n || 0));

export const LimitBalanceReportPage: React.FC = () => {
  const [list, setList] = useState<LimitBalanceRow[]>([]);
  const [loading, setLoading] = useState(false);
  const [filter, setFilter] = useState<FilterMode>('ALL');
  // Party search: narrows the loaded list by party name as you type (blank = every party)
  const [partySearch, setPartySearch] = useState('');

  const fetchList = async () => {
    setLoading(true);
    try {
      const res = await apiRequest<LimitBalanceRow[]>('/vouchers/limit-balance');
      setList(res.data || []);
    } catch (err: any) {
      console.warn('Failed to load limit & balance report:', err);
      toast.error(
        <div>
          <div className="font-bold text-base">Message</div>
          <div className="text-sm mt-0.5">{err.message || 'Failed to load report'}</div>
        </div>,
        { toastId: 'limit-balance-load' }
      );
    } finally {
      setLoading(false);
    }
  };

  // Live page opens empty and only loads on Search (or F5 = Reload List).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'F5') {
        e.preventDefault();
        fetchList();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleSearch = (e: React.FormEvent) => {
    e.preventDefault();
    if (loading) return;
    fetchList();
  };

  // Filter narrows the loaded list: Sufficient = FinalLimit ≤ 0, Insufficient = FinalLimit > 0.
  // Party search then keeps the parties whose name contains the typed text (any case).
  const rows = useMemo(() => {
    const byStatus = filter === 'ALL' ? list : list.filter(r => r.status === filter);
    const q = partySearch.trim().toUpperCase();
    return q ? byStatus.filter(r => (r.partyName || '').toUpperCase().includes(q)) : byStatus;
  }, [list, filter, partySearch]);

  const totals = useMemo(() => rows.reduce(
    (t, r) => ({
      balance: t.balance + r.balance,
      limit: t.limit + r.limit,
      transConsum: t.transConsum + r.transConsum,
      finalLimit: t.finalLimit + r.finalLimit,
    }),
    { balance: 0, limit: 0, transConsum: 0, finalLimit: 0 }
  ), [rows]);

  const handleExportExcel = () => {
    if (rows.length === 0) {
      toast.error(
        <div>
          <div className="font-bold text-base">Message</div>
          <div className="text-sm mt-0.5">Record not found!</div>
        </div>,
        { toastId: 'limit-balance-excel' }
      );
      return;
    }
    const csvContent = 'data:text/csv;charset=utf-8,' +
      ['Sr,Party,Balance,Limit,TransConsum,FinalLimit'].concat(
        rows.map((r, i) => `${i + 1},"${r.partyName}",${fmt(r.balance)},${fmt(r.limit)},${fmt(r.transConsum)},${fmt(r.finalLimit)}`)
      ).join('\n');
    const link = document.createElement('a');
    link.setAttribute('href', encodeURI(csvContent));
    link.setAttribute('download', `${PAGE_TITLE.toLowerCase().replace(/[^a-z]+/g, '_')}.csv`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  const th = 'py-2.5 px-3 border-r border-[#223b63]';
  const td = 'py-2 px-3 text-right font-semibold text-slate-700 border-r border-slate-200';

  return (
    <div className="min-h-full bg-[#eaedf2] p-2 sm:p-3 flex flex-col justify-between text-slate-800 select-none font-sans text-xs">
      <div className="bg-white rounded-md shadow-sm border border-slate-300 overflow-hidden flex flex-col flex-1">
        {/* Phone (below md): title + count, Filter | Search Party, Search | Excel — same fields and ids
            (order-* only re-orders them on the phone grid) */}
        <form onSubmit={handleSearch} className="p-3 md:p-2.5 grid grid-cols-2 md:flex md:flex-wrap items-center gap-2.5 md:gap-4 border-b border-slate-200 bg-white">
          <span className="col-span-2 max-md:order-1 flex items-center justify-between md:block font-extrabold md:font-bold text-[17px] md:text-sm text-[#152847] md:text-slate-700 tracking-tight md:mx-3">
            {PAGE_TITLE}
            <span className="md:hidden font-mono font-semibold text-[11px] text-slate-500 tracking-normal">{rows.length} part{rows.length === 1 ? 'y' : 'ies'}</span>
          </span>
          {/* Live: the page opens with Search focused, so Enter runs it straight away; a spinner
              shows on it while the list loads */}
          <button id="limit-search-btn" type="submit" autoFocus disabled={loading} className="max-md:order-4 px-10 py-2.5 md:py-1.5 bg-[#00897b] hover:bg-[#00796b] active:bg-[#00695c] text-white font-bold text-[12.5px] md:text-xs rounded-xl md:rounded-xs shadow-xs transition-colors focus:outline-none focus:ring-2 focus:ring-amber-400 disabled:opacity-80 inline-flex items-center justify-center gap-1.5">
            Search
            {loading && <span className="inline-block h-3 w-3 rounded-full border-2 border-white border-t-transparent animate-spin" />}
          </button>
          <span className="hidden md:inline text-slate-600 font-semibold text-[11px] ml-4">Filter</span>
          <select
            value={filter}
            onChange={(e) => setFilter(e.target.value as FilterMode)}
            // Enter on Filter goes back to Search
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                document.getElementById('limit-search-btn')?.focus();
              }
            }}
            title="Filter"
            className="max-md:order-2 w-full md:w-32 px-2.5 py-2 md:py-1 bg-[#fde68a] border border-amber-300 rounded-lg md:rounded-xs text-xs font-bold text-slate-900 cursor-pointer focus:outline-none"
          >
            <option value="ALL">All</option>
            <option value="SUFFICIENT">Sufficient</option>
            <option value="INSUFFICIENT">Insufficient</option>
          </select>
          <input
            id="limit-party-search"
            type="text"
            value={partySearch}
            onChange={(e) => setPartySearch(e.target.value)}
            // Enter loads the list if it isn't loaded yet; the typed name filters it either way
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                if (list.length === 0 && !loading) fetchList();
              }
            }}
            placeholder="SEARCH PARTY..."
            className="max-md:order-3 w-full md:w-64 min-w-0 px-2.5 py-2 md:py-1 bg-[#f1f4fa] md:bg-white border border-slate-300 rounded-lg md:rounded-xs text-xs font-semibold text-slate-900 uppercase placeholder:text-slate-400 focus:outline-none focus:bg-[#fde68a] focus:border-amber-300"
          />
          <button type="button" onClick={handleExportExcel} className="max-md:order-5 md:ml-auto px-6 py-2.5 md:py-1.5 bg-[#15803d] md:bg-[#00897b] hover:bg-[#00796b] text-white font-bold text-[12.5px] md:text-xs rounded-xl md:rounded-xs shadow-xs transition-colors">
            Excel
          </button>
        </form>

        {/* Phone: totals bar, then a card per party (Balance, Limit, TransConsum, FinalLimit + status) */}
        <div className="md:hidden flex-1 bg-[#f4f6fa] p-2 flex flex-col gap-2">
          {loading ? (
            <div className="py-14 text-center text-slate-400 font-medium">Loading...</div>
          ) : rows.length === 0 ? (
            <div className="py-10 text-center text-slate-400 font-medium">{list.length ? 'No party matches this filter.' : 'Tap Search to load the list.'}</div>
          ) : (<>
            <div className="rounded-xl bg-[#152847] text-white px-3.5 py-2.5 grid grid-cols-2 gap-x-3 gap-y-1.5 text-[11px]">
              <div><span className="text-white/60">Balance </span><span className="font-mono font-bold">{fmt(totals.balance)}</span></div>
              <div className="text-right"><span className="text-white/60">Limit </span><span className="font-mono font-bold">{fmt(totals.limit)}</span></div>
              <div><span className="text-white/60">TransConsum </span><span className="font-mono font-bold">{fmt(totals.transConsum)}</span></div>
              <div className="text-right"><span className="text-white/60">FinalLimit </span><span className="font-mono font-extrabold">{fmt(totals.finalLimit)}</span></div>
            </div>
            {rows.map((r, idx) => (
              <div key={r.ledgerId} className="rounded-xl border border-slate-200 bg-white shadow-sm p-3">
                <div className="flex items-start gap-2">
                  <span className="mt-px h-5 min-w-6 px-1.5 rounded-md bg-[#152847] text-white text-[10px] font-bold font-mono flex items-center justify-center">{idx + 1}</span>
                  <div className="flex-1 min-w-0 font-extrabold text-[13.5px] text-slate-900 uppercase leading-tight">{r.partyName}</div>
                  {r.status && (
                    <span className={`shrink-0 px-2 py-0.5 rounded-full text-[10px] font-bold ${r.status === 'SUFFICIENT' ? 'bg-[#dcfce7] text-[#15803d]' : 'bg-[#fee2e2] text-[#b91c1c]'}`}>
                      {r.status === 'SUFFICIENT' ? 'Sufficient' : r.status === 'INSUFFICIENT' ? 'Insufficient' : r.status}
                    </span>
                  )}
                </div>
                <div className="grid grid-cols-2 gap-1.5 mt-2.5">
                  {([['Balance', r.balance], ['Limit', r.limit], ['TransConsum', r.transConsum], ['FinalLimit', r.finalLimit]] as const).map(([k, v]) => (
                    <div key={k} className="rounded-lg px-2 py-1.5 bg-[#f1f4fa] min-w-0">
                      <div className="text-[9.5px] text-slate-500">{k}</div>
                      <div className={`font-mono text-[12.5px] font-bold ${k === 'FinalLimit' ? (v < 0 ? 'text-rose-700' : 'text-emerald-800') : 'text-slate-800'}`}>{fmt(v)}</div>
                    </div>
                  ))}
                </div>
              </div>
            ))}
          </>)}
        </div>

        <div className="hidden md:block overflow-auto flex-1 max-h-[calc(100vh-190px)]">
          <table className="w-full text-left text-xs border-separate border-spacing-0">
            <thead className="sticky top-0 z-10">
              <tr className="bg-[#152847] text-white font-bold text-[11px] whitespace-nowrap">
                <th className={`${th} w-12`}>Sr.</th>
                <th className={`${th} w-72`}>Party</th>
                <th className={`${th} w-24 text-right`}>Balance</th>
                <th className={`${th} w-24 text-right`}>Limit</th>
                <th className={`${th} w-24 text-right`}>TransConsum</th>
                <th className={`${th} w-24 text-right`}>FinalLimit</th>
                <th className="py-2.5 px-3"></th>
              </tr>
            </thead>
            <tbody className="font-sans text-xs whitespace-nowrap">
              {loading ? (
                <tr><td colSpan={7} className="py-14 text-center text-slate-400 font-medium">Loading...</td></tr>
              ) : (
                rows.map((r, idx) => (
                  <tr key={r.ledgerId} className="hover:bg-slate-50 even:bg-slate-50/60 [&>td]:border-b [&>td]:border-slate-200">
                    <td className="py-2 px-3 text-slate-600 border-r border-slate-200">{idx + 1}</td>
                    <td className="py-2 px-3 font-semibold text-slate-700 uppercase border-r border-slate-200">{r.partyName}</td>
                    <td className={td}>{fmt(r.balance)}</td>
                    <td className={td}>{fmt(r.limit)}</td>
                    <td className={td}>{fmt(r.transConsum)}</td>
                    <td className={td}>{fmt(r.finalLimit)}</td>
                    <td></td>
                  </tr>
                ))
              )}
            </tbody>
            {!loading && rows.length > 0 && (
              <tfoot className="sticky bottom-0 z-10">
                <tr className="bg-[#152847] text-white font-bold text-[11px]">
                  <td className={th}>{rows.length}</td>
                  <td className={th}>Party</td>
                  <td className={`${th} text-right`}>{fmt(totals.balance)}</td>
                  <td className={`${th} text-right`}>{fmt(totals.limit)}</td>
                  <td className={`${th} text-right`}>{fmt(totals.transConsum)}</td>
                  <td className={`${th} text-right`}>{fmt(totals.finalLimit)}</td>
                  <td className="py-2.5 px-3"></td>
                </tr>
              </tfoot>
            )}
          </table>
        </div>
      </div>
      <div className="mt-2 px-1 text-[11px] text-slate-600">[F5 = Reload List]</div>
    </div>
  );
};
