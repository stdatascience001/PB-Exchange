import React, { useState, useEffect, useMemo } from 'react';
import { LedgerDto } from '@pb/types';
import { apiRequest } from '../api/client.js';
import { PartyNameInput } from '../components/PartyNameInput.js';
import { DateDMYInput } from '../components/DateDMYInput.js';
import { X } from 'lucide-react';
import { toast } from 'react-toastify';

const VOUCHER_TYPE = 'JOURNAL';
const PAGE_TITLE = 'Journal Voucher';

interface ManualVoucherItem {
  id: number;
  voucherNumber: string;
  totalAmount: number;
  narration: string | null;
  auditStatus: string;
  partyLedgerId: number;
  partyName: string;
  entrySide: string;
  oppositeLedgerId: number;
  oppositePartyName: string;
  createdByUsername: string;
  updatedBy: string;
  createdAt: string;
  updatedAt: string;
  // Real insert time (createdAt is the picked voucher date at noon); older APIs omit it
  addedAt?: string;
}

const todayInputDate = () => new Date().toISOString().slice(0, 10);

const formatTimestamp = (dateVal?: string) => {
  if (!dateVal) return '-';
  try {
    const d = new Date(dateVal);
    if (isNaN(d.getTime())) return dateVal;
    const day = String(d.getDate()).padStart(2, '0');
    const month = String(d.getMonth() + 1).padStart(2, '0');
    const year = d.getFullYear();
    // Live: "12-10-2026 05:07" (DD-MM-YYYY HH:mm, 24-hour)
    const hours = String(d.getHours()).padStart(2, '0');
    const minutes = String(d.getMinutes()).padStart(2, '0');
    return `${day}-${month}-${year} ${hours}:${minutes}`;
  } catch {
    return dateVal;
  }
};

const formatDateOnly = (dateVal?: string) => {
  if (!dateVal) return '-';
  const d = new Date(dateVal);
  if (isNaN(d.getTime())) return dateVal;
  const day = String(d.getDate()).padStart(2, '0');
  const month = String(d.getMonth() + 1).padStart(2, '0');
  // Live: "11 / 10 / 2026"
  return `${day} / ${month} / ${d.getFullYear()}`;
};

export const JournalVoucherPage: React.FC = () => {
  const [list, setList] = useState<ManualVoucherItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [fromDate, setFromDate] = useState(todayInputDate());
  // Page opens with the cursor on the From date's day part; Enter then walks
  // From DD -> MM -> YYYY -> To DD -> MM -> YYYY -> Party (Up/Down steps the focused part)
  useEffect(() => {
    const id = requestAnimationFrame(() => {
      const el = document.getElementById('jv-from-dd') as HTMLInputElement | null;
      el?.focus();
      el?.select();
    });
    return () => cancelAnimationFrame(id);
  }, []);
  const [toDate, setToDate] = useState(todayInputDate());
  // Bottom-right yellow Active / Deleted switch (live): Deleted lists deleted vouchers
  const [listMode, setListMode] = useState<'ACTIVE' | 'DELETED'>('ACTIVE');
  const [search, setSearch] = useState('');
  const [showModal, setShowModal] = useState(false);
  const [editingId, setEditingId] = useState<number | null>(null);
  // Add / Edit popup Enter flow (as live): Date DD -> MM -> YYYY -> Party (pick from its list)
  // -> Cr/Dr -> Amount -> Opposite Party (pick from its list) -> Remark -> Save (Enter saves)
  const [jvPartyHi, setJvPartyHi] = useState(0);
  const [jvOppHi, setJvOppHi] = useState(0);
  const focusJv = (id: string) => {
    const el = document.getElementById(id) as HTMLInputElement | null;
    el?.focus();
    if (el instanceof HTMLInputElement) el.select();
  };
  useEffect(() => {
    if (!showModal) return;
    const id = requestAnimationFrame(() => focusJv('jv-voucher-date-dd'));
    return () => cancelAnimationFrame(id);
  }, [showModal]);

  const [parties, setParties] = useState<LedgerDto[]>([]);
  const [voucherDate, setVoucherDate] = useState(todayInputDate());
  const [partyId, setPartyId] = useState<number | null>(null);
  const [partySearch, setPartySearch] = useState('');
  const [showPartyDropdown, setShowPartyDropdown] = useState(false);
  const [entrySide, setEntrySide] = useState<'DR' | 'CR'>('CR');
  const [oppositeId, setOppositeId] = useState<number | null>(null);
  const [oppositeSearch, setOppositeSearch] = useState('');
  const [showOppositeDropdown, setShowOppositeDropdown] = useState(false);
  const [amount, setAmount] = useState('');
  const [remark, setRemark] = useState('');
  const [saving, setSaving] = useState(false);

  const fetchList = async () => {
    setLoading(true);
    try {
      const params = new URLSearchParams({ voucherType: VOUCHER_TYPE, fromDate, toDate });
      if (listMode === 'DELETED') params.set('status', 'DELETED');
      const res = await apiRequest<ManualVoucherItem[]>(`/vouchers/manual?${params.toString()}`);
      if (res.data) setList(res.data);
      // Live: no vouchers for the dates (null / empty response) -> red "Error / Record not
      // avaliable!" toast (one at a time), with the table left empty
      if (!res.data || res.data.length === 0) {
        setList([]);
        toast.error(
          <div>
            <div className="font-bold text-base">Error</div>
            <div className="text-sm mt-0.5">Record not avaliable!</div>
          </div>,
          { toastId: 'jv-empty' }
        );
      }
    } catch (err) {
      console.warn('Failed to load vouchers:', err);
    } finally {
      setLoading(false);
    }
  };

  const fetchParties = async () => {
    try {
      const res = await apiRequest<LedgerDto[]>('/ledgers');
      if (res.data) setParties(res.data);
    } catch {
      // ignore
    }
  };

  useEffect(() => {
    fetchList();
    fetchParties();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fromDate, toDate, listMode]);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'F2') {
        e.preventDefault();
        openAddModal();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, []);

  // Esc (or a click on the dimmed area outside the box) closes the Add / Edit popup, as its
  // X does. Only a press that starts AND ends on the dimmed area counts, so a drag that
  // begins inside the box (e.g. selecting text) doesn't close it.
  useEffect(() => {
    if (!showModal) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      setShowModal(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [showModal]);
  const jvBackdropDownRef = React.useRef(false);

  const filteredList = useMemo(() => {
    // Newest first (as live): voucher date, then real added time, then id - the server
    // orders by voucher date only, and every voucher of a day shares the same noon stamp.
    const ts = (x?: string) => (x ? new Date(x).getTime() || 0 : 0);
    const sorted = [...list].sort((a, b) =>
      ts(b.createdAt) - ts(a.createdAt) || ts(b.addedAt) - ts(a.addedAt) || b.id - a.id
    );
    if (!search.trim()) return sorted;
    const term = search.trim().toLowerCase();
    return sorted.filter(v =>
      v.partyName.toLowerCase().includes(term) || v.oppositePartyName.toLowerCase().includes(term)
    );
  }, [list, search]);

  const openAddModal = () => {
    setEditingId(null);
    setVoucherDate(todayInputDate());
    setPartyId(null);
    setPartySearch('');
    setOppositeId(null);
    setOppositeSearch('');
    setEntrySide('CR');
    setAmount('');
    setRemark('');
    setShowModal(true);
  };

  const openEditModal = (item: ManualVoucherItem) => {
    setEditingId(item.id);
    setVoucherDate(item.createdAt.slice(0, 10));
    setPartyId(item.partyLedgerId);
    setPartySearch(item.partyName);
    setOppositeId(item.oppositeLedgerId);
    setOppositeSearch(item.oppositePartyName);
    setEntrySide(item.entrySide === 'CR' ? 'CR' : 'DR');
    setAmount(String(item.totalAmount));
    setRemark(item.narration || '');
    setShowModal(true);
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!partyId || !oppositeId || !amount) {
      // Typing a name without picking it from the list leaves the id unset — say so rather
      // than letting Save do nothing.
      toast.error(
        <div>
          <div className="font-bold text-base">Message</div>
          <div className="text-sm mt-0.5">
            {!partyId ? 'Please select Party from the list!' : !oppositeId ? 'Please select Opposite Party from the list!' : 'Please enter Amount!'}
          </div>
        </div>,
        { toastId: 'journal-voucher-invalid' }
      );
      return;
    }
    setSaving(true);
    try {
      const payload = {
        voucherType: VOUCHER_TYPE,
        voucherDate,
        partyLedgerId: partyId,
        entrySide,
        oppositeLedgerId: oppositeId,
        amount: parseFloat(amount),
        narration: remark.trim() || undefined,
      };
      if (editingId) {
        await apiRequest(`/vouchers/${editingId}`, { method: 'PATCH', body: JSON.stringify(payload) });
      } else {
        await apiRequest('/vouchers', { method: 'POST', body: JSON.stringify(payload) });
      }
      toast.success(
        <div>
          <div className="font-bold text-base">Message</div>
          <div className="text-sm mt-0.5">
            {PAGE_TITLE} has been {editingId ? 'updated' : 'saved'} successfully!
          </div>
        </div>,
        { toastId: `journal-voucher-saved-${Date.now()}` }
      );
      setShowModal(false);
      fetchList();
    } catch (err: any) {
      alert(err.message || 'Failed to save voucher');
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (id: number) => {
    if (!window.confirm('Are you sure you want to delete this voucher?')) return;
    try {
      await apiRequest(`/vouchers/${id}`, { method: 'DELETE' });
      fetchList();
    } catch (err: any) {
      alert(err.message || 'Failed to delete voucher');
    }
  };

  // Both pickers list every party A-Z (as on the live popup); /ledgers returns them in id order.
  const sortedParties = useMemo(
    () => [...parties].sort((a, b) => a.partyName.localeCompare(b.partyName)),
    [parties]
  );

  const filteredPartyOptions = useMemo(() => {
    if (!partySearch.trim()) return sortedParties;
    return sortedParties.filter(p => p.partyName.toLowerCase().includes(partySearch.trim().toLowerCase()));
  }, [sortedParties, partySearch]);

  const filteredOppositeOptions = useMemo(() => {
    if (!oppositeSearch.trim()) return sortedParties;
    return sortedParties.filter(p => p.partyName.toLowerCase().includes(oppositeSearch.trim().toLowerCase()));
  }, [sortedParties, oppositeSearch]);

  // Live ledger running-balance isn't tracked anywhere in this system yet, so it always
  // shows 0 here, same as the reference screenshot; Limit is real data from the ledger.
  const selectedPartyLimit = parties.find(p => p.id === partyId)?.betLimit ?? 0;

  return (
    <div className="min-h-full md:h-[calc(100vh-82px)] md:max-h-[calc(100vh-82px)] md:min-h-[420px] bg-[#eaedf2] p-2 sm:p-3 flex flex-col justify-between text-slate-800 select-none font-sans text-xs md:overflow-hidden">
      <div className="bg-white rounded-xl md:rounded-md shadow-sm border border-slate-300 overflow-hidden flex flex-col md:flex-1 md:min-h-0">
        {/* Phone (below md): title, From | To, Party, Add (F2) in a grid — same fields and ids */}
        <div className="p-3 md:p-2.5 grid grid-cols-2 md:flex md:flex-wrap items-center gap-2.5 border-b border-slate-200 bg-white">
          <span className="col-span-2 font-extrabold md:font-bold text-[17px] md:text-sm text-[#152847] md:text-slate-900 tracking-tight md:mr-1">{PAGE_TITLE}</span>

          <div className="flex flex-col md:flex-row items-stretch md:items-center gap-1 md:gap-1.5 min-w-0 [&>div]:py-1.5 md:[&>div]:py-1 [&>div]:justify-center md:[&>div]:justify-start [&>div]:rounded-lg md:[&>div]:rounded">
            <span className="text-slate-600 font-semibold md:font-medium text-[11px] md:text-xs">From</span>
            {/* DD / MM / YYYY (the browser picker showed MM/DD/YYYY); Enter on the year -> To */}
            <DateDMYInput
              value={fromDate}
              onChange={setFromDate}
              idPrefix="jv-from"
              onEnterFromYear={() => (document.getElementById('jv-to-dd') as HTMLInputElement | null)?.focus()}
            />
          </div>

          <div className="flex flex-col md:flex-row items-stretch md:items-center gap-1 md:gap-1.5 min-w-0 [&>div]:py-1.5 md:[&>div]:py-1 [&>div]:justify-center md:[&>div]:justify-start [&>div]:rounded-lg md:[&>div]:rounded">
            <span className="text-slate-600 font-semibold md:font-medium text-[11px] md:text-xs">To</span>
            {/* Enter on the To year -> Party */}
            <DateDMYInput
              value={toDate}
              onChange={setToDate}
              idPrefix="jv-to"
              onEnterFromYear={() => (document.getElementById('jv-party') as HTMLInputElement | null)?.focus()}
            />
          </div>

          <div className="col-span-2 flex flex-wrap md:flex-nowrap items-center gap-1 md:gap-1.5 min-w-0">
            <span className="w-full md:w-auto text-slate-600 font-semibold md:font-medium text-[11px] md:text-xs">Party</span>
            {/* Party list (every ledger, A-Z, narrowed as you type); Up/Down fills the highlighted
                party in, Enter keeps it and reloads the vouchers (spinner while loading) */}
            <div
              className="flex-1 md:flex-none w-full md:w-56 [&_input]:py-2 md:[&_input]:py-1 [&_input]:rounded-lg md:[&_input]:rounded"
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  fetchList();
                }
              }}
            >
              <PartyNameInput
                id="jv-party"
                value={search}
                onChange={setSearch}
                names={sortedParties.map(p => p.partyName)}
                pickOnEmpty={false}
                fillOnArrow
                className="w-full px-2.5 py-1 bg-white border border-slate-300 rounded text-xs text-slate-900 uppercase focus:outline-none focus:ring-1 focus:ring-blue-500 focus:bg-[#fde68a] shadow-xs"
              />
            </div>
            {loading && (
              <span className="inline-block h-4 w-4 rounded-full border-2 border-slate-400 border-t-transparent animate-spin" title="Loading..." />
            )}
          </div>

          <button
            type="button"
            onClick={openAddModal}
            className="col-span-2 md:col-auto md:ml-auto px-5 py-2.5 md:py-1.5 bg-[#1662c6] hover:bg-[#1354ab] active:bg-[#0f4691] text-white font-bold text-[12.5px] md:text-xs rounded-xl md:rounded shadow-xs transition-colors"
          >
            Add (F2)
          </button>
        </div>

        {/* Phone: a card per voucher (Date, Party, Cr/Dr, Amount, Opposite Party, Remark, Added,
            Updated, Edit / Delete) */}
        <div className="md:hidden flex-1 bg-[#f4f6fa] p-2 flex flex-col gap-2">
          {loading ? (
            <div className="py-14 text-center text-slate-400 font-medium">Loading vouchers...</div>
          ) : filteredList.length === 0 ? (
            <div className="py-14 text-center text-slate-400 font-medium">No {PAGE_TITLE.toLowerCase()} records found.</div>
          ) : (<>
            <div className="rounded-xl bg-[#152847] text-white px-3.5 py-2 flex items-center justify-between">
              <span className="text-[11.5px] font-semibold">Vouchers: <span className="font-mono font-bold">{filteredList.length}</span></span>
              <span className="text-[11px] text-white/70">{listMode === 'DELETED' ? 'Deleted' : 'Active'}</span>
            </div>
            {filteredList.map((v, idx) => (
              <div key={v.id} className="rounded-xl border border-slate-200 bg-white shadow-sm p-3">
                <div className="flex items-start gap-2">
                  <span className="mt-px h-5 min-w-6 px-1.5 rounded-md bg-[#152847] text-white text-[10px] font-bold font-mono flex items-center justify-center">{idx + 1}</span>
                  <div className="flex-1 min-w-0">
                    <div className="font-extrabold text-[13.5px] text-slate-900 uppercase leading-tight">{v.partyName}</div>
                    <div className="font-mono text-[10.5px] text-slate-500">{formatDateOnly(v.createdAt)}</div>
                  </div>
                  <div className="text-right shrink-0">
                    <span className={`inline-block px-2 py-0.5 rounded-full text-[10.5px] font-bold ${v.entrySide === 'CR' ? 'bg-[#dcfce7] text-[#15803d]' : 'bg-[#fee2e2] text-[#b91c1c]'}`}>{v.entrySide === 'CR' ? 'Cr' : 'Dr'}</span>
                    <div className="font-mono font-extrabold text-[15px] text-slate-900 mt-0.5">{Number.isInteger(v.totalAmount) ? v.totalAmount : v.totalAmount.toFixed(2)}</div>
                  </div>
                </div>
                <div className="grid grid-cols-2 gap-1.5 mt-2.5">
                  <div className="rounded-lg px-2 py-1.5 bg-[#f1f4fa] min-w-0 col-span-2">
                    <div className="text-[9.5px] text-slate-500">Opposite Party</div>
                    <div className="font-bold text-slate-900 uppercase text-[11.5px] break-words">{v.oppositePartyName || '-'}</div>
                  </div>
                  {v.narration && (
                    <div className="rounded-lg px-2 py-1.5 bg-[#f1f4fa] min-w-0 col-span-2">
                      <div className="text-[9.5px] text-slate-500">Remark</div>
                      <div className="text-slate-700 text-[11px] break-words">{v.narration}</div>
                    </div>
                  )}
                  <div className="rounded-lg px-2 py-1.5 bg-[#f1f4fa] min-w-0">
                    <div className="text-[9.5px] text-slate-500">Added</div>
                    <div className="font-bold text-slate-900 uppercase text-[11px] truncate">{v.createdByUsername}</div>
                    <div className="font-mono text-slate-500 text-[10px]">{formatTimestamp(v.addedAt || v.createdAt)}</div>
                  </div>
                  <div className="rounded-lg px-2 py-1.5 bg-[#f1f4fa] min-w-0">
                    <div className="text-[9.5px] text-slate-500">Updated</div>
                    <div className="font-bold text-slate-900 uppercase text-[11px] truncate">{v.updatedBy}</div>
                    <div className="font-mono text-slate-500 text-[10px]">{formatTimestamp(v.updatedAt)}</div>
                  </div>
                </div>
                {listMode !== 'DELETED' && (
                  <div className="grid grid-cols-2 gap-1.5 mt-2.5 pt-2.5 border-t border-slate-200/80">
                    <button type="button" onClick={() => openEditModal(v)}
                      className="py-1.5 rounded-lg bg-[#1e4fa3] active:bg-[#173f84] text-white text-[11.5px] font-bold">Edit</button>
                    <button type="button" onClick={() => handleDelete(v.id)}
                      className="py-1.5 rounded-lg bg-[#fee2e2] active:bg-[#fecaca] text-[#b91c1c] text-[11.5px] font-bold">Delete</button>
                  </div>
                )}
              </div>
            ))}
          </>)}
        </div>

        {/* Body scrolls vertically; header and footer rows stay pinned (as live) */}
        <div className="hidden md:block flex-1 min-h-0 overflow-y-auto overflow-x-auto relative pbmax-table-scrollbar">
          <table className="w-full text-left text-xs border-separate border-spacing-0">
            <thead className="sticky top-0 z-20 bg-[#152847]">
              <tr className="bg-[#152847] text-white font-bold text-[11px] whitespace-nowrap">
                <th className="py-2.5 px-3 w-12 text-center border-r border-b border-[#223b63] sticky top-0 bg-[#152847] z-20">Sr</th>
                <th className="py-2.5 px-4 border-r border-b border-[#223b63] sticky top-0 bg-[#152847] z-20">Date</th>
                <th className="py-2.5 px-4 border-r border-b border-[#223b63] sticky top-0 bg-[#152847] z-20">Party</th>
                <th className="py-2.5 px-3 text-center border-r border-b border-[#223b63] sticky top-0 bg-[#152847] z-20">Cr/Dr</th>
                <th className="py-2.5 px-4 text-right border-r border-b border-[#223b63] sticky top-0 bg-[#152847] z-20">Amount</th>
                <th className="py-2.5 px-4 border-r border-b border-[#223b63] sticky top-0 bg-[#152847] z-20">Opposite Party</th>
                <th className="py-2.5 px-4 border-r border-b border-[#223b63] sticky top-0 bg-[#152847] z-20">Remark</th>
                <th className="py-2.5 px-4 text-center border-r border-b border-[#223b63] sticky top-0 bg-[#152847] z-20">Added</th>
                <th className="py-2.5 px-4 text-center border-r border-b border-[#223b63] sticky top-0 bg-[#152847] z-20">Updated</th>
                <th className="py-2.5 px-4 text-center w-24 border-b border-[#223b63] sticky top-0 bg-[#152847] z-20">Action</th>
              </tr>
            </thead>
            <tbody className="font-sans text-xs whitespace-nowrap [&>tr>td]:border-b [&>tr>td]:border-slate-200">
              {loading ? (
                <tr><td colSpan={10} className="py-14 text-center text-slate-400 font-medium">Loading vouchers...</td></tr>
              ) : filteredList.length === 0 ? (
                <tr><td colSpan={10} className="py-14 text-center text-slate-400 font-medium">No {PAGE_TITLE.toLowerCase()} records found.</td></tr>
              ) : (
                filteredList.map((v, idx) => (
                  <tr key={v.id} className="hover:bg-slate-50 transition-colors">
                    <td className="py-2 px-3 text-center font-mono text-slate-600 border-r border-slate-200">{idx + 1}</td>
                    <td className="py-2 px-4 font-mono text-slate-600 border-r border-slate-200">{formatDateOnly(v.createdAt)}</td>
                    <td className="py-2 px-4 font-bold text-slate-900 uppercase border-r border-slate-200">{v.partyName}</td>
                    <td className="py-2 px-4 text-center font-semibold text-slate-800 border-r border-slate-200">
                      {v.entrySide === 'CR' ? 'Cr' : 'Dr'}
                    </td>
                    <td className="py-2 px-4 text-right font-mono font-bold text-slate-900 border-r border-slate-200">
                      {Number.isInteger(v.totalAmount) ? v.totalAmount : v.totalAmount.toFixed(2)}
                    </td>
                    <td className="py-2 px-4 font-bold uppercase text-slate-900 border-r border-slate-200">{v.oppositePartyName}</td>
                    <td className="py-2 px-4 text-slate-600 border-r border-slate-200 whitespace-normal max-w-xs">{v.narration || '-'}</td>
                    <td className="py-1 px-4 border-r border-slate-200 leading-snug text-center">
                      <div className="font-bold text-slate-900 uppercase text-[11px]">{v.createdByUsername}</div>
                      <div className="font-mono text-slate-500 text-[10px]">{formatTimestamp(v.addedAt || v.createdAt)}</div>
                    </td>
                    <td className="py-1 px-4 border-r border-slate-200 leading-snug text-center">
                      <div className="font-bold text-slate-900 uppercase text-[11px]">{v.updatedBy}</div>
                      <div className="font-mono text-slate-500 text-[10px]">{formatTimestamp(v.updatedAt)}</div>
                    </td>
                    <td className="py-2 px-4 text-center">
                      {listMode === 'DELETED' ? (
                        // A deleted voucher no longer exists to edit / delete
                        <span className="text-slate-400">-</span>
                      ) : (
                        <div className="flex items-center justify-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => openEditModal(v)}
                            title="Edit"
                            className="px-2.5 py-0.5 bg-[#1662c6] hover:bg-[#1354ab] text-white font-semibold text-[11px] rounded shadow-xs transition-colors"
                          >
                            Edit
                          </button>
                          <button
                            type="button"
                            onClick={() => handleDelete(v.id)}
                            title="Delete"
                            className="px-2.5 py-0.5 bg-[#dc3545] hover:bg-[#bb2d3b] text-white font-semibold text-[11px] rounded shadow-xs transition-colors"
                          >
                            Delete
                          </button>
                        </div>
                      )}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
            {/* Footer repeats the headers; Sr shows the row count */}
            <tfoot className="sticky bottom-0 z-20 bg-[#152847]">
              <tr className="bg-[#152847] text-white font-bold text-[11px] whitespace-nowrap">
                <td className="py-2.5 px-3 text-center border-r border-t border-[#223b63] sticky bottom-0 bg-[#152847] z-20">{filteredList.length}</td>
                <td className="py-2.5 px-4 border-r border-t border-[#223b63] sticky bottom-0 bg-[#152847] z-20">Date</td>
                <td className="py-2.5 px-4 border-r border-t border-[#223b63] sticky bottom-0 bg-[#152847] z-20">Party</td>
                <td className="py-2.5 px-3 text-center border-r border-t border-[#223b63] sticky bottom-0 bg-[#152847] z-20">Cr/Dr</td>
                <td className="py-2.5 px-4 text-right border-r border-t border-[#223b63] sticky bottom-0 bg-[#152847] z-20">Amount</td>
                <td className="py-2.5 px-4 border-r border-t border-[#223b63] sticky bottom-0 bg-[#152847] z-20">Opposite Party</td>
                <td className="py-2.5 px-4 border-r border-t border-[#223b63] sticky bottom-0 bg-[#152847] z-20">Remark</td>
                <td className="py-2.5 px-4 text-center border-r border-t border-[#223b63] sticky bottom-0 bg-[#152847] z-20">Added</td>
                <td className="py-2.5 px-4 text-center border-r border-t border-[#223b63] sticky bottom-0 bg-[#152847] z-20">Updated</td>
                <td className="py-2.5 px-4 text-center border-t border-[#223b63] sticky bottom-0 bg-[#152847] z-20">Action</td>
              </tr>
            </tfoot>
          </table>
        </div>
      </div>

      {/* Bottom bar: Need Help? + yellow Active / Deleted switch (as live) */}
      <div className="mt-2 shrink-0 bg-[#1f3a63] rounded-md px-4 py-2 flex items-center justify-between">
        <span className="text-amber-400 text-xs font-medium">Need Help?</span>
        <select
          value={listMode}
          onChange={(e) => setListMode(e.target.value as 'ACTIVE' | 'DELETED')}
          className="w-24 px-2.5 py-1.5 bg-[#fde68a] border border-amber-300 rounded text-xs font-bold text-slate-900 cursor-pointer focus:outline-none"
        >
          <option value="ACTIVE">Active</option>
          <option value="DELETED">Deleted</option>
        </select>
      </div>

      {showModal && (
        <div
          onMouseDown={(e) => { jvBackdropDownRef.current = e.target === e.currentTarget; }}
          onClick={(e) => {
            if (jvBackdropDownRef.current && e.target === e.currentTarget) setShowModal(false);
            jvBackdropDownRef.current = false;
          }}
          className="fixed inset-0 bg-black/60 backdrop-blur-xs flex items-center justify-center p-3 z-50 animate-in fade-in duration-150"
        >
          {/* overflow-visible (not hidden) so the Party / Opposite Party lists can drop past the
              modal's bottom edge instead of being cut off inside it */}
          <div className="bg-white rounded-lg shadow-2xl max-w-2xl w-full overflow-visible border border-slate-300">
            <div className="bg-[#1f4277] text-white px-4 py-2.5 flex items-center justify-between rounded-t-lg">
              <h2 className="text-sm font-bold tracking-tight">{editingId ? `Edit ${PAGE_TITLE}` : `Add ${PAGE_TITLE}`}</h2>
              <button type="button" onClick={() => setShowModal(false)} className="text-white hover:text-slate-300 p-0.5">
                <X className="h-4 w-4" />
              </button>
            </div>

            <form onSubmit={handleSave} className="p-4 space-y-3 text-xs">
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                <div>
                  <label className="block text-slate-700 font-bold mb-1">Date</label>
                  {/* DD / MM / YYYY, same as the filter bar */}
                  <DateDMYInput value={voucherDate} onChange={setVoucherDate} idPrefix="jv-voucher-date" onEnterFromYear={() => focusJv('jv-m-party')} />
                </div>

                <div className="relative col-span-2 sm:col-span-1">
                  <label className="block text-slate-700 font-bold mb-1 whitespace-nowrap">
                    Party
                    <span className="font-normal text-rose-600">, Balance: 0</span>
                    <span className="font-normal text-blue-600"> &amp; Limit: {selectedPartyLimit}</span>
                  </label>
                  <input
                    id="jv-m-party"
                    type="text"
                    required
                    value={partySearch}
                    onChange={(e) => { setPartySearch(e.target.value); setPartyId(null); setShowPartyDropdown(true); setJvPartyHi(0); }}
                    onFocus={() => setShowPartyDropdown(true)}
                    onBlur={() => setTimeout(() => setShowPartyDropdown(false), 150)}
                    onKeyDown={(e) => {
                      const n = filteredPartyOptions.length;
                      if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && showPartyDropdown && n > 0) {
                        e.preventDefault();
                        setJvPartyHi(i => e.key === 'ArrowDown' ? Math.min(i + 1, n - 1) : Math.max(i - 1, 0));
                      } else if (e.key === 'Enter') {
                        // Pick the highlighted party (typed text only), then on to Cr/Dr
                        e.preventDefault();
                        const p = filteredPartyOptions[jvPartyHi];
                        if (showPartyDropdown && p && partySearch.trim()) {
                          setPartyId(p.id); setPartySearch(p.partyName);
                        }
                        setShowPartyDropdown(false);
                        focusJv('jv-m-side');
                      }
                    }}
                    placeholder="Search party..."
                    autoComplete="off"
                    className="w-full px-3 py-1.5 bg-white border border-slate-300 rounded text-xs font-semibold text-slate-900 uppercase focus:outline-none focus:bg-[#fef08a] focus:border-amber-300"
                  />
                  {showPartyDropdown && filteredPartyOptions.length > 0 && (
                    <div className="absolute left-0 right-0 mt-1 bg-white border border-slate-300 shadow-xl rounded z-50 max-h-40 overflow-y-auto">
                      {filteredPartyOptions.map((p, idx) => (
                        <div
                          key={p.id}
                          ref={idx === jvPartyHi ? (el) => el?.scrollIntoView({ block: 'nearest' }) : undefined}
                          onMouseDown={() => { setPartyId(p.id); setPartySearch(p.partyName); setShowPartyDropdown(false); }}
                          className={`px-3 py-1.5 text-xs uppercase cursor-pointer hover:bg-amber-50 font-semibold text-slate-800 ${idx === jvPartyHi && partySearch.trim() ? 'bg-[#f6c343]' : ''}`}
                        >
                          {p.partyName}
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                <div>
                  <label className="block text-slate-700 font-bold mb-1">Cr/Dr</label>
                  <select
                    id="jv-m-side"
                    value={entrySide}
                    onChange={(e) => setEntrySide(e.target.value as 'DR' | 'CR')}
                    onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); focusJv('jv-m-amount'); } }}
                    className="w-full px-3 py-1.5 bg-white border border-slate-300 rounded text-xs font-bold text-slate-800 focus:outline-none focus:bg-[#fef08a] focus:border-amber-300"
                  >
                    <option value="CR">Cr</option>
                    <option value="DR">Dr</option>
                  </select>
                </div>

                <div>
                  <label className="block text-slate-700 font-bold mb-1">Amount</label>
                  <input
                    id="jv-m-amount"
                    type="number"
                    required
                    value={amount}
                    onChange={(e) => setAmount(e.target.value)}
                    onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); focusJv('jv-m-opp'); } }}
                    className="w-full px-3 py-1.5 bg-white border border-slate-300 rounded font-mono font-bold text-slate-900 text-xs focus:outline-none focus:bg-[#fef08a] focus:border-amber-300"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="relative">
                  <label className="block text-slate-700 font-bold mb-1">Opposite Party</label>
                  <input
                    id="jv-m-opp"
                    type="text"
                    required
                    value={oppositeSearch}
                    onChange={(e) => { setOppositeSearch(e.target.value); setOppositeId(null); setShowOppositeDropdown(true); setJvOppHi(0); }}
                    onFocus={() => setShowOppositeDropdown(true)}
                    onBlur={() => setTimeout(() => setShowOppositeDropdown(false), 150)}
                    onKeyDown={(e) => {
                      const n = filteredOppositeOptions.length;
                      if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && showOppositeDropdown && n > 0) {
                        e.preventDefault();
                        setJvOppHi(i => e.key === 'ArrowDown' ? Math.min(i + 1, n - 1) : Math.max(i - 1, 0));
                      } else if (e.key === 'Enter') {
                        // Pick the highlighted party (typed text only), then on to Remark
                        e.preventDefault();
                        const p = filteredOppositeOptions[jvOppHi];
                        if (showOppositeDropdown && p && oppositeSearch.trim()) {
                          setOppositeId(p.id); setOppositeSearch(p.partyName);
                        }
                        setShowOppositeDropdown(false);
                        focusJv('jv-m-remark');
                      }
                    }}
                    placeholder="Search opposite party..."
                    autoComplete="off"
                    className="w-full px-3 py-1.5 bg-white border border-slate-300 rounded text-xs font-semibold text-slate-900 uppercase focus:outline-none focus:bg-[#fef08a] focus:border-amber-300"
                  />
                  {showOppositeDropdown && filteredOppositeOptions.length > 0 && (
                    <div className="absolute left-0 right-0 mt-1 bg-white border border-slate-300 shadow-xl rounded z-50 max-h-40 overflow-y-auto">
                      {filteredOppositeOptions.map((p, idx) => (
                        <div
                          key={p.id}
                          ref={idx === jvOppHi ? (el) => el?.scrollIntoView({ block: 'nearest' }) : undefined}
                          onMouseDown={() => { setOppositeId(p.id); setOppositeSearch(p.partyName); setShowOppositeDropdown(false); }}
                          className={`px-3 py-1.5 text-xs uppercase cursor-pointer hover:bg-amber-50 font-semibold text-slate-800 ${idx === jvOppHi && oppositeSearch.trim() ? 'bg-[#f6c343]' : ''}`}
                        >
                          {p.partyName}
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                <div>
                  <label className="block text-slate-700 font-bold mb-1">Remark</label>
                  <input
                    id="jv-m-remark"
                    type="text"
                    value={remark}
                    onChange={(e) => setRemark(e.target.value)}
                    onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); document.getElementById('jv-m-save')?.focus(); } }}
                    className="w-full px-3 py-1.5 bg-white border border-slate-300 rounded text-xs text-slate-900 focus:outline-none focus:bg-[#fef08a] focus:border-amber-300"
                  />
                </div>
              </div>

              <div className="flex justify-end pt-3 border-t border-slate-200">
                <button
                  id="jv-m-save"
                  type="submit"
                  disabled={saving}
                  className="px-6 py-1.5 bg-[#1e3a8a] hover:bg-[#172554] active:bg-[#0f172a] text-white font-bold rounded text-xs shadow-xs disabled:opacity-50 focus:outline-none focus:ring-2 focus:ring-offset-1 focus:ring-[#1e3a8a]"
                >
                  {saving ? 'Saving...' : 'Save'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
