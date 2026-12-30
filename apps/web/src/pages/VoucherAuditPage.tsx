import React, { useState, useEffect } from 'react';
import { apiRequest } from '../api/client.js';
import { ArrowLeft } from 'lucide-react';
import { toast } from 'react-toastify';
import { DateDMYInput } from '../components/DateDMYInput.js';

interface VoucherAuditPageProps {
  onNavigate?: (page: string) => void;
}

interface ManualVoucherItem {
  id: number;
  totalAmount: number;
  auditStatus: string;
  partyName: string;
  oppositePartyName: string;
  createdAt: string;
}

const todayInputDate = () => new Date().toISOString().slice(0, 10);

const formatDateOnly = (dateVal?: string) => {
  if (!dateVal) return '-';
  const d = new Date(dateVal);
  if (isNaN(d.getTime())) return dateVal;
  const day = String(d.getDate()).padStart(2, '0');
  const month = String(d.getMonth() + 1).padStart(2, '0');
  return `${day} / ${month} / ${d.getFullYear()}`;
};

export const VoucherAuditPage: React.FC<VoucherAuditPageProps> = ({ onNavigate }) => {
  const [list, setList] = useState<ManualVoucherItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [fromDate, setFromDate] = useState(todayInputDate());
  const [toDate, setToDate] = useState(todayInputDate());
  const [auditStatus, setAuditStatus] = useState('FOR_AUDIT');

  // announce: Search says "Record not found!" when nothing comes back (as live); the automatic
  // load on page open and the refresh after Allow / Cancel stay quiet.
  const fetchList = async (announce = false) => {
    // Same checks the Search button needs before it can ask for a date range.
    const problem = !fromDate || !toDate
      ? 'Please select both Dates!'
      : fromDate > toDate
        ? 'From Date cannot be after To Date!'
        : '';
    if (problem) {
      toast.error(
        <div>
          <div className="font-bold text-base">Message</div>
          <div className="text-sm mt-0.5">{problem}</div>
        </div>,
        { toastId: 'voucher-audit-date' }
      );
      return;
    }
    setLoading(true);
    try {
      // manualOnly: Journal/Limit/Kist/Vapsi/Hawa Patti only — not the system payout vouchers.
      const params = new URLSearchParams({ fromDate, toDate, auditStatus, manualOnly: '1' });
      const res = await apiRequest<ManualVoucherItem[]>(`/vouchers/manual?${params.toString()}`);
      if (res.data) setList(res.data);
      if (announce && (!res.data || res.data.length === 0)) {
        setList([]);
        toast.error(
          <div>
            <div className="font-bold text-base">Message</div>
            <div className="text-sm mt-0.5">Record not found!</div>
          </div>,
          { toastId: 'voucher-audit-none' }
        );
      }
    } catch (err) {
      console.warn('Failed to load vouchers for audit:', err);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchList();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Live Enter flow: the page opens on From's day; Enter walks From DD -> MM -> YYYY ->
  // To DD -> MM -> YYYY -> Audit -> Search, and Enter on Search searches (spinner while it runs)
  const focusVa = (id: string) => {
    const el = document.getElementById(id) as HTMLInputElement | null;
    el?.focus();
    if (el instanceof HTMLInputElement) el.select();
  };
  useEffect(() => {
    const id = requestAnimationFrame(() => focusVa('va-from-dd'));
    return () => cancelAnimationFrame(id);
  }, []);

  const handleSearch = (e: React.FormEvent) => {
    e.preventDefault();
    if (loading) return;
    fetchList(true);
  };

  const handleAuditAction = async (id: number, status: 'ALLOWED' | 'CANCELED') => {
    try {
      await apiRequest(`/vouchers/${id}/audit`, {
        method: 'PATCH',
        body: JSON.stringify({ auditStatus: status }),
      });
      fetchList();
    } catch (err: any) {
      alert(err.message || 'Audit action failed');
    }
  };

  const handleExportExcel = () => {
    if (list.length === 0) {
      alert('No records available to export.');
      return;
    }
    const csvContent = 'data:text/csv;charset=utf-8,' +
      ['V-Date,Ledger,Amount,O-Ledger,For'].concat(
        list.map(r => `${formatDateOnly(r.createdAt)},"${r.partyName}",${r.totalAmount},"${r.oppositePartyName}",${r.auditStatus}`)
      ).join('\n');
    const link = document.createElement('a');
    link.setAttribute('href', encodeURI(csvContent));
    link.setAttribute('download', `voucher_audit_${fromDate}_${toDate}.csv`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  return (
    <div className="min-h-full bg-[#eaedf2] p-2 sm:p-3 flex flex-col justify-between text-slate-800 select-none font-sans text-xs">
      <div className="bg-white rounded-md shadow-sm border border-slate-300 overflow-hidden flex flex-col flex-1">
        {/* Phone (below md): Back + title, Date from-to, Audit, Search | Excel in a grid — same fields and ids */}
        <form onSubmit={handleSearch} className="p-3 md:p-2.5 grid grid-cols-2 md:flex md:flex-wrap items-center gap-2.5 border-b border-slate-200 bg-white">
          <div className="col-span-2 flex items-center gap-2 md:contents">
          <button
            type="button"
            onClick={() => onNavigate && onNavigate('vouchers')}
            title="Back"
            className="p-1 text-slate-800 hover:bg-slate-100 rounded transition-colors"
          >
            <ArrowLeft className="w-4 h-4" />
          </button>

          <span className="font-extrabold md:font-bold text-[17px] md:text-sm text-[#152847] md:text-slate-900 tracking-tight md:mr-1">Voucher Audit</span>
          <span className="md:hidden ml-auto font-mono font-semibold text-[11px] text-slate-500">{list.length} voucher{list.length === 1 ? '' : 's'}</span>
          </div>

          <div className="col-span-2 flex flex-wrap md:flex-nowrap items-center gap-1.5 [&>div]:flex-1 md:[&>div]:flex-none [&>div]:justify-center md:[&>div]:justify-start [&>div]:py-1.5 md:[&>div]:py-1 [&>div]:rounded-lg md:[&>div]:rounded">
            <span className="w-full md:w-auto text-slate-600 font-semibold md:font-medium text-[11px] md:text-xs">Date</span>
            {/* DD / MM / YYYY as live */}
            <DateDMYInput value={fromDate} onChange={setFromDate} idPrefix="va-from" onEnterFromYear={() => focusVa('va-to-dd')} />
            <DateDMYInput value={toDate} onChange={setToDate} idPrefix="va-to" onEnterFromYear={() => focusVa('va-audit')} />
          </div>

          <div className="col-span-2 flex flex-col md:flex-row items-stretch md:items-center gap-1 md:gap-1.5">
            <span className="text-slate-600 font-semibold md:font-medium text-[11px] md:text-xs">Audit</span>
            <select
              id="va-audit"
              value={auditStatus}
              onChange={(e) => setAuditStatus(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); focusVa('va-search-btn'); } }}
              className="px-2.5 py-2 md:py-1 bg-white border border-slate-300 rounded-lg md:rounded text-xs font-bold text-slate-900 uppercase focus:outline-none focus:bg-[#fef08a] focus:border-amber-300 cursor-pointer shadow-xs"
            >
              <option value="FOR_AUDIT">FOR AUDIT</option>
              <option value="ALLOWED">ALLOWED</option>
              <option value="CANCELED">CANCELED</option>
              <option value="ALL">ALL</option>
            </select>
          </div>

          <button
            id="va-search-btn"
            type="submit"
            disabled={loading}
            className="px-5 py-2.5 md:py-1 bg-[#00897b] hover:bg-[#00796b] active:bg-[#00695c] text-white font-bold text-[12.5px] md:text-xs rounded-xl md:rounded shadow-xs transition-colors focus:outline-none focus:ring-2 focus:ring-amber-400 disabled:opacity-80 inline-flex items-center justify-center gap-1.5"
          >
            Search
            {/* Spinner while the list loads, as on live */}
            {loading && <span className="inline-block h-3 w-3 rounded-full border-2 border-white border-t-transparent animate-spin" />}
          </button>

          <button
            type="button"
            onClick={handleExportExcel}
            className="md:ml-auto px-4 py-2.5 md:py-1 bg-[#15803d] hover:bg-[#166534] active:bg-[#14532d] text-white font-bold text-[12.5px] md:text-xs rounded-xl md:rounded shadow-xs transition-colors"
          >
            Excel
          </button>
        </form>

        {/* Phone: a card per voucher (V-Date, Ledger, Amount, O-Ledger, For, Allow / Cancel) */}
        <div className="md:hidden flex-1 bg-[#f4f6fa] p-2 flex flex-col gap-2">
          {loading ? (
            <div className="py-14 text-center text-slate-400 font-medium">Loading vouchers...</div>
          ) : list.length === 0 ? (
            <div className="py-14 text-center text-slate-400 font-medium">No vouchers found for this filter.</div>
          ) : list.map((v, idx) => (
            <div key={v.id} className="rounded-xl border border-slate-200 bg-white shadow-sm p-3">
              <div className="flex items-start gap-2">
                <span className="mt-px h-5 min-w-6 px-1.5 rounded-md bg-[#152847] text-white text-[10px] font-bold font-mono flex items-center justify-center">{idx + 1}</span>
                <div className="flex-1 min-w-0">
                  <div className="font-extrabold text-[13.5px] text-slate-900 uppercase leading-tight">{v.partyName}</div>
                  <div className="font-mono text-[10.5px] text-slate-500">{formatDateOnly(v.createdAt)}</div>
                </div>
                <div className="text-right shrink-0">
                  <span className={`inline-block px-2 py-0.5 rounded-full text-[10px] font-bold uppercase ${
                    v.auditStatus === 'ALLOWED' ? 'bg-emerald-100 text-emerald-800'
                    : v.auditStatus === 'CANCELED' ? 'bg-rose-100 text-rose-800'
                    : 'bg-amber-100 text-amber-800'
                  }`}>{v.auditStatus.replace('_', ' ')}</span>
                  <div className="font-mono font-extrabold text-[15px] text-slate-900 mt-0.5">{v.totalAmount.toLocaleString('en-IN')}</div>
                </div>
              </div>
              <div className="mt-2.5 rounded-lg px-2 py-1.5 bg-[#f1f4fa]">
                <div className="text-[9.5px] text-slate-500">O-Ledger</div>
                <div className="font-bold text-slate-900 uppercase text-[11.5px] break-words">{v.oppositePartyName || '-'}</div>
              </div>
              <div className="grid grid-cols-2 gap-1.5 mt-2.5 pt-2.5 border-t border-slate-200/80">
                <button type="button" onClick={() => handleAuditAction(v.id, 'ALLOWED')}
                  className="py-1.5 rounded-lg bg-[#e0f2fe] active:bg-[#bae6fd] text-[#0369a1] text-[11.5px] font-bold">Allow</button>
                <button type="button" onClick={() => handleAuditAction(v.id, 'CANCELED')}
                  className="py-1.5 rounded-lg bg-[#fee2e2] active:bg-[#fecaca] text-[#b91c1c] text-[11.5px] font-bold">Cancel</button>
              </div>
            </div>
          ))}
        </div>

        <div className="hidden md:block overflow-x-auto flex-1">
          <table className="w-full text-left text-xs border-collapse">
            <thead>
              <tr className="bg-[#152847] text-white font-bold text-[11px] whitespace-nowrap">
                <th className="py-2.5 px-3 border-r border-[#223b63] w-12 text-center">Sr</th>
                <th className="py-2.5 px-4 border-r border-[#223b63]">V-Date</th>
                <th className="py-2.5 px-4 border-r border-[#223b63]">Ledger</th>
                <th className="py-2.5 px-4 border-r border-[#223b63] text-right">Amount</th>
                <th className="py-2.5 px-4 border-r border-[#223b63]">O-Ledger</th>
                <th className="py-2.5 px-4 border-r border-[#223b63] text-center">For</th>
                <th className="py-2.5 px-4 text-center w-40">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 font-sans text-xs whitespace-nowrap">
              {loading ? (
                <tr><td colSpan={7} className="py-14 text-center text-slate-400 font-medium">Loading vouchers...</td></tr>
              ) : list.length === 0 ? (
                <tr><td colSpan={7} className="py-14 text-center text-slate-400 font-medium">No vouchers found for this filter.</td></tr>
              ) : (
                list.map((v, idx) => (
                  <tr key={v.id} className="hover:bg-slate-50 transition-colors">
                    <td className="py-2 px-3 text-center font-mono text-slate-600 border-r border-slate-200">{idx + 1}</td>
                    <td className="py-2 px-4 font-mono text-slate-600 border-r border-slate-200">{formatDateOnly(v.createdAt)}</td>
                    <td className="py-2 px-4 font-bold text-slate-900 uppercase border-r border-slate-200">{v.partyName}</td>
                    <td className="py-2 px-4 text-right font-mono font-bold text-slate-900 border-r border-slate-200">
                      {v.totalAmount.toLocaleString('en-IN')}
                    </td>
                    <td className="py-2 px-4 font-semibold uppercase text-slate-800 border-r border-slate-200">{v.oppositePartyName}</td>
                    <td className="py-2 px-4 text-center border-r border-slate-200">
                      <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold uppercase ${
                        v.auditStatus === 'ALLOWED' ? 'bg-emerald-100 text-emerald-800'
                        : v.auditStatus === 'CANCELED' ? 'bg-rose-100 text-rose-800'
                        : 'bg-amber-100 text-amber-800'
                      }`}>
                        {v.auditStatus.replace('_', ' ')}
                      </span>
                    </td>
                    <td className="py-2 px-4 text-center">
                      <div className="flex items-center justify-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => handleAuditAction(v.id, 'ALLOWED')}
                          className="px-2.5 py-0.5 bg-[#0284c7] hover:bg-[#0369a1] text-white text-[10px] font-bold rounded shadow-xs"
                        >
                          Allow
                        </button>
                        <button
                          type="button"
                          onClick={() => handleAuditAction(v.id, 'CANCELED')}
                          className="px-2.5 py-0.5 bg-[#dc2626] hover:bg-[#b91c1c] text-white text-[10px] font-bold rounded shadow-xs"
                        >
                          Cancel
                        </button>
                      </div>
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
