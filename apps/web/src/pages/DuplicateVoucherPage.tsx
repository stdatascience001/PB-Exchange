import React, { useState, useEffect } from 'react';
import { apiRequest } from '../api/client.js';
import { toast } from 'react-toastify';
import { DateDMYInput } from '../components/DateDMYInput.js';

interface DuplicateVoucherGroup {
  partyLedgerId: number;
  partyName: string;
  amount: number;
  voucherDate: string;
  entrySide: string;
  oppositePartyName: string;
  count: number;
  voucherIds: number[];
}

const VOUCHER_TYPES = [
  { value: 'JOURNAL', label: 'Journal' },
  { value: 'LIMIT', label: 'Limit' },
  { value: 'KIST', label: 'Kist' },
  { value: 'VAPSI', label: 'Vapsi' },
  { value: 'HAWA_PATTI', label: 'Hawa Patti' },
];

// Local calendar date (toISOString is UTC, which shows yesterday before 05:30 IST).
const todayInputDate = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

const messageToast = (kind: 'success' | 'error', text: string, toastId?: string) =>
  toast[kind](
    <div>
      <div className="font-bold text-base">Message</div>
      <div className="text-sm mt-0.5">{text}</div>
    </div>,
    toastId ? { toastId } : undefined
  );

const formatDateOnly = (dateVal?: string) => {
  if (!dateVal) return '-';
  // voucherDate comes as YYYY-MM-DD — format the string itself so no timezone can shift it.
  const ymd = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateVal);
  if (ymd) return `${ymd[3]}-${ymd[2]}-${ymd[1]}`;
  const d = new Date(dateVal);
  if (isNaN(d.getTime())) return dateVal;
  const day = String(d.getDate()).padStart(2, '0');
  const month = String(d.getMonth() + 1).padStart(2, '0');
  return `${day}-${month}-${d.getFullYear()}`;
};

export const DuplicateVoucherPage: React.FC = () => {
  const [list, setList] = useState<DuplicateVoucherGroup[]>([]);
  const [loading, setLoading] = useState(false);
  const [voucherType, setVoucherType] = useState('JOURNAL');
  const [fromDate, setFromDate] = useState(todayInputDate());
  const [toDate, setToDate] = useState(todayInputDate());
  // Delete confirmation popup: the duplicate group whose latest repeat is about to go.
  const [deleteTarget, setDeleteTarget] = useState<DuplicateVoucherGroup | null>(null);
  const [deleting, setDeleting] = useState(false);

  // announce: the Search button (and Delete's refresh) say "Record not found!" when nothing
  // comes back, as the live page does; the automatic load on open / type change stays quiet.
  const fetchDuplicates = async (announce = false) => {
    const problem = !fromDate || !toDate
      ? 'Please select both Dates!'
      : fromDate > toDate
        ? 'From Date cannot be after To Date!'
        : '';
    if (problem) {
      messageToast('error', problem, 'dup-voucher-date');
      return;
    }
    setLoading(true);
    try {
      const params = new URLSearchParams({ voucherType, fromDate, toDate });
      const res = await apiRequest<DuplicateVoucherGroup[]>(`/vouchers/duplicates?${params.toString()}`);
      const rows = res.data || [];
      setList(rows);
      if (announce && rows.length === 0) messageToast('error', 'Record not found!', 'dup-voucher-none');
    } catch (err: any) {
      console.warn('Failed to load duplicate vouchers:', err);
      if (announce) messageToast('error', err.message || 'Failed to load duplicate vouchers');
    } finally {
      setLoading(false);
    }
  };

  // Delete removes the most recent repeat of the group and keeps the original (oldest)
  // voucher, so D-Count drops by one; the row goes once only the original is left.
  const handleConfirmDelete = async () => {
    if (!deleteTarget) return;
    const repeatId = deleteTarget.voucherIds[deleteTarget.voucherIds.length - 1];
    setDeleting(true);
    try {
      await apiRequest(`/vouchers/${repeatId}`, { method: 'DELETE' });
      messageToast('success', 'Duplicate voucher has been deleted successfully!', `dup-voucher-deleted-${repeatId}`);
      setDeleteTarget(null);
      fetchDuplicates();
    } catch (err: any) {
      messageToast('error', err.message || 'Failed to delete voucher');
    } finally {
      setDeleting(false);
    }
  };

  useEffect(() => {
    fetchDuplicates();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [voucherType]);

  // Live Enter flow: the page opens on the voucher type; Enter walks Type -> From DD -> MM ->
  // YYYY -> To DD -> MM -> YYYY -> Search, and Enter on Search searches (spinner while it runs)
  const focusDv = (id: string) => {
    const el = document.getElementById(id) as HTMLInputElement | null;
    el?.focus();
    if (el instanceof HTMLInputElement) el.select();
  };
  useEffect(() => {
    const id = requestAnimationFrame(() => focusDv('dv-type'));
    return () => cancelAnimationFrame(id);
  }, []);

  const handleSearch = (e: React.FormEvent) => {
    e.preventDefault();
    if (loading) return;
    fetchDuplicates(true);
  };

  const handleExportExcel = () => {
    if (list.length === 0) {
      messageToast('error', 'Record not found!', 'dup-voucher-none');
      return;
    }
    // Same columns as the table (minus Action). Quote every text cell and double inner quotes
    // so party names with commas/quotes stay in one cell; a Blob (not an encodeURI data: URL)
    // keeps '#' in names from truncating the file. BOM so Excel reads it as UTF-8.
    const cell = (v: unknown) => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const csv = [
      ['Sr.', 'Date', 'Party', 'Amount', 'Dr/Cr', 'O-Party', 'D-Count'].map(cell).join(','),
      ...list.map((r, i) => [
        i + 1,
        formatDateOnly(r.voucherDate),
        r.partyName,
        r.amount,
        r.entrySide === 'CR' ? 'Cr' : 'Dr',
        r.oppositePartyName,
        r.count,
      ].map(cell).join(',')),
    ].join('\r\n');
    const blob = new Blob(['﻿' + csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `duplicate_voucher_${voucherType}_${fromDate}_${toDate}.csv`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  };

  return (
    <div className="min-h-full bg-[#eaedf2] p-2 sm:p-3 flex flex-col justify-between text-slate-800 select-none font-sans text-xs">
      <div className="bg-white rounded-md shadow-sm border border-slate-300 overflow-hidden flex flex-col flex-1">
        {/* Phone (below md): title + count, Type, From | To, Search, Excel in a grid — same fields and ids */}
        <form onSubmit={handleSearch} className="p-3 md:p-2.5 grid grid-cols-2 md:flex md:flex-wrap items-center justify-between gap-2.5 md:gap-3 border-b border-slate-200 bg-white">
          <div className="col-span-2 grid grid-cols-2 gap-2.5 md:flex md:flex-wrap md:items-center [&>div]:justify-center md:[&>div]:justify-start [&>div]:py-1.5 md:[&>div]:py-1 [&>div]:rounded-lg md:[&>div]:rounded">
            <span className="col-span-2 flex items-center justify-between md:block font-extrabold md:font-bold text-[17px] md:text-sm text-[#152847] md:text-slate-900 tracking-tight md:mr-2">
              Duplicate Voucher
              <span className="md:hidden font-mono font-semibold text-[11px] text-slate-500">{list.length} record{list.length === 1 ? '' : 's'}</span>
            </span>

            <select
              id="dv-type"
              value={voucherType}
              onChange={(e) => setVoucherType(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); focusDv('dv-from-dd'); } }}
              className="col-span-2 px-3 py-2 md:py-1 bg-white border border-slate-300 rounded-lg md:rounded text-xs font-bold text-slate-900 focus:outline-none focus:bg-[#fef08a] focus:border-amber-300 cursor-pointer md:min-w-28 shadow-xs"
            >
              {VOUCHER_TYPES.map(t => (
                <option key={t.value} value={t.value}>{t.label}</option>
              ))}
            </select>

            {/* DD / MM / YYYY as live */}
            <DateDMYInput value={fromDate} onChange={setFromDate} idPrefix="dv-from" onEnterFromYear={() => focusDv('dv-to-dd')} />
            <DateDMYInput value={toDate} onChange={setToDate} idPrefix="dv-to" onEnterFromYear={() => focusDv('dv-search-btn')} />

            <button
              id="dv-search-btn"
              type="submit"
              disabled={loading}
              className="col-span-2 md:col-auto px-5 py-2.5 md:py-1 bg-[#00897b] hover:bg-[#00796b] active:bg-[#00695c] text-white font-bold text-[12.5px] md:text-xs rounded-xl md:rounded shadow-xs transition-colors focus:outline-none focus:ring-2 focus:ring-amber-400 disabled:opacity-80 inline-flex items-center justify-center gap-1.5"
            >
              Search
              {/* Spinner while the list loads, as on live */}
              {loading && <span className="inline-block h-3 w-3 rounded-full border-2 border-white border-t-transparent animate-spin" />}
            </button>
          </div>

          <button
            type="button"
            onClick={handleExportExcel}
            className="col-span-2 md:col-auto px-4 py-2.5 md:py-1 bg-[#15803d] hover:bg-[#166534] active:bg-[#14532d] text-white font-bold text-[12.5px] md:text-xs rounded-xl md:rounded shadow-xs transition-colors"
          >
            Excel
          </button>
        </form>

        {/* Phone: a card per duplicate (Date, Party, Amount, Dr/Cr, O-Party, D-Count, Delete) */}
        <div className="md:hidden flex-1 bg-[#f4f6fa] p-2 flex flex-col gap-2">
          {loading ? (
            <div className="py-14 text-center text-slate-400 font-medium">Checking for duplicate vouchers...</div>
          ) : list.length === 0 ? (
            <div className="py-14 text-center text-slate-400 font-medium">No duplicate vouchers detected.</div>
          ) : list.map((r, idx) => (
            <div key={idx} className="rounded-xl border border-slate-200 bg-white shadow-sm p-3">
              <div className="flex items-start gap-2">
                <span className="mt-px h-5 min-w-6 px-1.5 rounded-md bg-[#152847] text-white text-[10px] font-bold font-mono flex items-center justify-center">{idx + 1}</span>
                <div className="flex-1 min-w-0">
                  <div className="font-extrabold text-[13.5px] text-slate-900 uppercase leading-tight">{r.partyName}</div>
                  <div className="font-mono text-[10.5px] text-slate-500">{formatDateOnly(r.voucherDate)}</div>
                </div>
                <div className="text-right shrink-0">
                  <span className={`inline-block px-2 py-0.5 rounded-full text-[10.5px] font-bold ${r.entrySide === 'CR' ? 'bg-[#dcfce7] text-[#15803d]' : 'bg-[#fee2e2] text-[#b91c1c]'}`}>{r.entrySide === 'CR' ? 'Cr' : 'Dr'}</span>
                  <div className="font-mono font-extrabold text-[15px] text-slate-900 mt-0.5">{r.amount}</div>
                </div>
              </div>
              <div className="grid grid-cols-3 gap-1.5 mt-2.5">
                <div className="col-span-2 rounded-lg px-2 py-1.5 bg-[#f1f4fa] min-w-0">
                  <div className="text-[9.5px] text-slate-500">O-Party</div>
                  <div className="font-bold text-slate-900 uppercase text-[11.5px] break-words">{r.oppositePartyName || '-'}</div>
                </div>
                <div className="rounded-lg px-2 py-1.5 bg-amber-50 text-center" title={`Voucher IDs: ${r.voucherIds.join(', ')}`}>
                  <div className="text-[9.5px] text-amber-700">D-Count</div>
                  <div className="font-extrabold text-amber-800 text-[14px]">{r.count}</div>
                </div>
              </div>
              <div className="flex justify-end mt-2.5 pt-2.5 border-t border-slate-200/80">
                <button type="button" onClick={() => setDeleteTarget(r)}
                  className="px-4 py-1.5 rounded-lg bg-[#fee2e2] active:bg-[#fecaca] text-[#b91c1c] text-[11.5px] font-bold">Delete</button>
              </div>
            </div>
          ))}
        </div>

        <div className="hidden md:block overflow-x-auto flex-1">
          <table className="w-full text-left text-xs border-collapse">
            <thead>
              <tr className="bg-[#152847] text-white font-bold text-[11px] whitespace-nowrap">
                <th className="py-2.5 px-3 border-r border-[#223b63] w-12 text-center">Sr.</th>
                <th className="py-2.5 px-4 border-r border-[#223b63]">Date</th>
                <th className="py-2.5 px-4 border-r border-[#223b63]">Party</th>
                <th className="py-2.5 px-4 border-r border-[#223b63] text-right">Amount</th>
                <th className="py-2.5 px-4 border-r border-[#223b63] text-center">Dr/Cr</th>
                <th className="py-2.5 px-4 border-r border-[#223b63]">O-Party</th>
                <th className="py-2.5 px-4 border-r border-[#223b63] text-center w-24">D-Count</th>
                <th className="py-2.5 px-4 text-center w-28">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 font-sans text-xs whitespace-nowrap">
              {loading ? (
                <tr><td colSpan={8} className="py-16 text-center text-slate-400 font-medium">Checking for duplicate vouchers...</td></tr>
              ) : list.length === 0 ? (
                <tr><td colSpan={8} className="py-16 text-center text-slate-400 font-medium">No duplicate vouchers detected.</td></tr>
              ) : (
                list.map((r, idx) => (
                  <tr key={idx} className="hover:bg-slate-50 transition-colors">
                    <td className="py-2 px-3 text-center font-mono text-slate-600 border-r border-slate-200">{idx + 1}</td>
                    <td className="py-2 px-4 text-center font-mono text-slate-600 border-r border-slate-200">{formatDateOnly(r.voucherDate)}</td>
                    <td className="py-2 px-4 font-bold text-slate-900 uppercase border-r border-slate-200">{r.partyName}</td>
                    <td className="py-2 px-4 text-right font-mono font-bold text-slate-900 border-r border-slate-200">
                      {r.amount}
                    </td>
                    <td className="py-2 px-4 text-center font-semibold text-slate-800 border-r border-slate-200">
                      {r.entrySide === 'CR' ? 'Cr' : 'Dr'}
                    </td>
                    <td className="py-2 px-4 font-semibold uppercase text-slate-800 border-r border-slate-200">{r.oppositePartyName}</td>
                    <td className="py-2 px-4 text-center font-semibold text-slate-900 border-r border-slate-200" title={`Voucher IDs: ${r.voucherIds.join(', ')}`}>
                      {r.count}
                    </td>
                    <td className="py-2 px-4 text-center">
                      <button
                        type="button"
                        onClick={() => setDeleteTarget(r)}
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

      {/* Delete confirmation (in-page popup, not the browser's confirm) */}
      {deleteTarget && (
        <div
          className="fixed inset-0 bg-black/60 backdrop-blur-xs flex items-start justify-center p-3 pt-16 z-50 animate-in fade-in duration-150"
          onKeyDown={(e) => { if (e.key === 'Escape') setDeleteTarget(null); }}
        >
          <div className="bg-white rounded-xl shadow-2xl w-full max-w-md overflow-hidden border border-slate-300">
            <div className="px-5 pt-5 pb-4">
              <h2 className="text-base font-bold text-slate-900 mb-2">Delete Duplicate Voucher</h2>
              <p className="text-sm text-slate-700">
                Delete one duplicate of <span className="font-bold uppercase">{deleteTarget.partyName}</span>{' '}
                {deleteTarget.amount} {deleteTarget.entrySide === 'CR' ? 'Cr' : 'Dr'} ({formatDateOnly(deleteTarget.voucherDate)})?
                The original voucher is kept.
              </p>
            </div>
            <div className="px-5 pb-5 flex justify-end gap-2">
              <button
                type="button"
                autoFocus
                disabled={deleting}
                onClick={handleConfirmDelete}
                className="px-6 py-1.5 bg-[#dc2626] hover:bg-[#b91c1c] text-white font-bold text-sm rounded-full shadow-xs disabled:opacity-60"
              >
                {deleting ? 'Deleting...' : 'OK'}
              </button>
              <button
                type="button"
                onClick={() => setDeleteTarget(null)}
                className="px-5 py-1.5 bg-[#dbe6fb] hover:bg-[#c9d8f7] text-[#1f3f7a] font-bold text-sm rounded-full"
              >
                Cancel
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
