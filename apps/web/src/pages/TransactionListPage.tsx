import React, { useState, useEffect, useRef, useMemo, useLayoutEffect } from 'react';
import { ShiftDto, UserSession } from '@pb/types';
import { apiRequest } from '../api/client.js';
import { toast } from 'react-toastify';
import { displayNumber, harufOf } from '../utils/entryDisplay.js';
import { isOwnDataOnlyRole } from '../config/roleAccess.js';
import { X, Search as SearchIcon, Eye, Copy, Trash2, Plus, Edit, PlusCircle, CheckCircle2, LayoutGrid } from 'lucide-react';
import { CopyTransactionsModal } from '../components/CopyTransactionsModal.js';
import { HplJantriModal } from '../components/HplJantriModal.js';
import { onTransactionsChanged } from '../utils/txSync.js';
import { useCutFactors, cutFactorOf, roundHalfEven, bookAmount } from '../utils/cutConsolidate.js';

export interface TransactionItem {
  id: number;
  slipNumber: string;
  shiftId: number;
  shiftName: string;
  partyId: number;
  partyName: string;
  totalAmount: number;
  status: string;
  rateStr?: string;
  ujType?: string;
  addedBy?: string;
  updatedBy?: string;
  isD?: boolean;
  auditStatus?: string;
  mistakeRemark?: string | null;
  // Slip was edited after the auditor marked it MISTAKE — Updated column shows in red
  mistakeEdited?: boolean;
  // Trans-Audit: an audited slip edited by another user — the "Re-Audit" message
  reAudit?: boolean;
  // Slip was edited after it was entered — Updated column shows in red (live list)
  isEdited?: boolean;
  // Added / updated by a DEVELOPER / SUPER ADMIN / ADMIN user — a DATA ENTRY OPERATOR gets no
  // Edit / Delete on it (the server refuses them too)
  adminLocked?: boolean;
  isAudited?: boolean;
  createdAt: string;
  updatedAt: string;
  entries?: { numberValue: string; amount: number; rate?: number; entryType?: string }[];
}

interface TransactionListPageProps {
  shifts?: ShiftDto[];
  user?: UserSession | null;
  onNavigate?: (page: string) => void;
  // From /transaction_list/:shiftId (e.g. the slip entry page's back arrow): open on that shift
  initialShiftId?: string;
}

export const TransactionListPage: React.FC<TransactionListPageProps> = ({ shifts = [], user, onNavigate, initialShiftId }) => {
  const [list, setList] = useState<TransactionItem[]>([]);
  const [loading, setLoading] = useState(false);
  // Opens on "-- CHOOSE --" with an empty list; slips show once a shift is picked (live).
  // (It used to default to id 3 while the dropdown showed "-- ALL SHIFTS --".)
  const [selectedShiftId, setSelectedShiftId] = useState<string>(initialShiftId || '');
  // Was a hardcoded, non-editable stale date (never wired into the fetch at all) — now a real
  // filter defaulting to today, matching the same "today" convention used elsewhere in the app.
  const [dateStr, setDateStr] = useState<string>(() => {
    const d = new Date();
    const year = d.getFullYear();
    const month = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${year}-${month}-${day}`;
  });

  // Date box shown as DD / MM / YYYY (three read-only parts, as live). dateStr (YYYY-MM-DD,
  // what the API gets) is set from the chosen shift's date and the parts follow it.
  const [dd, setDd] = useState(() => dateStr.slice(8, 10));
  const [mm, setMm] = useState(() => dateStr.slice(5, 7));
  const [yyyy, setYyyy] = useState(() => dateStr.slice(0, 4));
  // A part keeps what was typed when it is the same number (3 stays "3", not "03"; a 0 only if
  // typed), and an emptied part stays empty while typing; a real change still shows
  useEffect(() => {
    const keepTyped = (typed: string, next: string) =>
      typed !== '' && parseInt(typed, 10) === parseInt(next, 10) ? typed : next;
    setDd(prev => keepTyped(prev, dateStr.slice(8, 10)));
    setMm(prev => keepTyped(prev, dateStr.slice(5, 7)));
    setYyyy(prev => keepTyped(prev, dateStr.slice(0, 4)));
  }, [dateStr]);
  const focusTxField = (id: string) => {
    const el = document.getElementById(id) as HTMLInputElement | HTMLSelectElement | null;
    el?.focus();
    if (el instanceof HTMLInputElement) el.select();
  };
  // The date filter is read-only: it always shows the selected shift's own open_date from the
  // Shift API (its live cycle — e.g. an undeclared HYDRABAD NIGHT still on 23-09 while the
  // calendar says 24-09), and follows it when a shift refresh moves that date (rollover).
  // With no shift chosen it stays on today.
  const selectedShiftOpenDate = shifts.find(s => String(s.id) === selectedShiftId)?.openDate;
  useEffect(() => {
    if (selectedShiftOpenDate && /^\d{4}-\d{2}-\d{2}$/.test(selectedShiftOpenDate)) {
      setDateStr(selectedShiftOpenDate);
    }
  }, [selectedShiftId, selectedShiftOpenDate]);
  const [searchParty, setSearchParty] = useState('');
  // A DATA ENTRY OPERATOR's Live Transactions bar on the live reference has neither the
  // "-- ALL STAFF --" nor the status dropdown — the list is already narrowed to their own
  // active slips by the API, so both filters would be no-ops. SUPER ADMIN's bar keeps both.
  const ownDataOnly = isOwnDataOnlyRole(user?.roleName);
  // "-- ALL STAFF --" shows only for DEVELOPER / SUPER ADMIN / ADMIN; every other role has it
  // hidden (left on all staff, so their list is unchanged)
  const showStaffFilter = !ownDataOnly && ['DEVELOPER', 'SUPER ADMIN', 'ADMIN'].includes(user?.roleName || '');
  // Phone (below 768 px): filters stacked, a card per slip (its numbers open inside the chosen card)
  // and the bottom buttons in a grid — the same handlers; the desktop layout is unchanged
  const [isPhone, setIsPhone] = useState(() => typeof window !== 'undefined' && window.matchMedia('(max-width: 767px)').matches);
  useEffect(() => {
    const mq = window.matchMedia('(max-width: 767px)');
    const on = () => setIsPhone(mq.matches);
    on();
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, []);
  const [selectedStaff, setSelectedStaff] = useState('');
  // Staff filter as of the last Search (F5) / reload — rows are narrowed to slips that staff
  // member added. The dropdown alone doesn't filter until Search is pressed.
  const [appliedStaff, setAppliedStaff] = useState('');
  const [selectedStatus, setSelectedStatus] = useState('ALL');
  // Bottom-bar Active / Deleted switch (live): Active = live slips, Deleted = slips someone
  // deleted (kept as VOIDED; Updated shows who and when).
  const [listMode, setListMode] = useState<'ACTIVE' | 'DELETED'>('ACTIVE');
  
  // Selected transaction for right-hand panel live preview
  const [selectedTx, setSelectedTx] = useState<TransactionItem | null>(null);

  // Search Party filters as you type: the list reloads for the typed text a moment after the
  // last keystroke (Enter / Search (F5) still reload straight away)
  const searchTypedRef = useRef(false);
  useEffect(() => {
    if (!searchTypedRef.current) {
      searchTypedRef.current = true;
      return;
    }
    const t = setTimeout(() => fetchTransactions(), 300);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchParty]);

  // Page opens with the cursor on the Shift dropdown
  useEffect(() => {
    const id = requestAnimationFrame(() => document.getElementById('txlist-shift')?.focus());
    return () => cancelAnimationFrame(id);
  }, []);

  // Modals (View modal removed - clicking View shows details directly in right-hand panel)
  const [showAddModal, setShowAddModal] = useState(false);
  const [showEditModal, setShowEditModal] = useState(false);
  const [editingTx, setEditingTx] = useState<TransactionItem | null>(null);
  const [editAmount, setEditAmount] = useState<number>(0);
  const [showJantriModal, setShowJantriModal] = useState(false);
  const [isConsolidated, setIsConsolidated] = useState(false);
  const [isCutConsolidated, setIsCutConsolidated] = useState(false);
  const [showKwadaModal, setShowKwadaModal] = useState(false);
  const [showAbsPartyModal, setShowAbsPartyModal] = useState(false);
  const [showDistributorModal, setShowDistributorModal] = useState(false);
  const [showHPLModal, setShowHPLModal] = useState(false);
  // Main Jantri (F7) — live opens the MAIN JANTRI popup here (not the Jantri page)
  const [showMainJantri, setShowMainJantri] = useState(false);

  // Esc (or a click on the dimmed area outside the box) closes whichever popup is open —
  // Add, Edit, Jantri View, Kwada Trans, Abs Party, Jantri Distributor, HPL-Jantri — the
  // same as its own Close / X button.
  const anyModalOpen = showAddModal || showEditModal || showJantriModal || showKwadaModal
    || showAbsPartyModal || showDistributorModal || showHPLModal || showMainJantri;
  const closeOpenModal = () => {
    setShowAddModal(false);
    setShowEditModal(false);
    setShowJantriModal(false);
    setShowKwadaModal(false);
    setShowAbsPartyModal(false);
    setShowDistributorModal(false);
    setShowHPLModal(false);
    setShowMainJantri(false);
  };
  useEffect(() => {
    if (!anyModalOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      closeOpenModal();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [anyModalOpen]);
  // Only a press that starts AND ends on the dimmed area closes it, so a drag that begins
  // inside the box (e.g. selecting text) doesn't
  const backdropDownRef = useRef(false);
  const backdropProps = {
    onMouseDown: (e: React.MouseEvent) => { backdropDownRef.current = e.target === e.currentTarget; },
    onClick: (e: React.MouseEvent) => {
      if (backdropDownRef.current && e.target === e.currentTarget) closeOpenModal();
      backdropDownRef.current = false;
    },
  };

  // Kwada Transaction popup: find parties who hit an exact Amount an exact Count of times
  const [kwadaAmount, setKwadaAmount] = useState('');
  const [kwadaCount, setKwadaCount] = useState('');
  const [kwadaResults, setKwadaResults] = useState<{ sr: number; partyId: number; party: string; amount: number }[]>([]);
  const [kwadaLoading, setKwadaLoading] = useState(false);
  const [kwadaSearched, setKwadaSearched] = useState(false);

  // Abs Party (Party Not Working) popup
  const [absentParties, setAbsentParties] = useState<{ sr: number; id: number; party: string; mobile: string; work: number }[]>([]);
  const [absentPartiesLoading, setAbsentPartiesLoading] = useState(false);

  // Jantri Distributor popup
  const [selectedDistributorId, setSelectedDistributorId] = useState<number | ''>('');
  const [distributorJantri, setDistributorJantri] = useState<{
    grid: { number: string; totalAmount: number }[];
    haruf: { digit: string; andarAmount: number; baharAmount: number }[];
  } | null>(null);
  const [distributorJantriLoading, setDistributorJantriLoading] = useState(false);

  // Add Slip Form State
  const [addParty, setAddParty] = useState('');
  const [addShift, setAddShift] = useState<number>(3);
  const [addNumber, setAddNumber] = useState('');
  const [addAmount, setAddAmount] = useState('');
  const [partiesList, setPartiesList] = useState<{ id: number; partyName: string; mobile?: string; groupName?: string }[]>([]);

  // Format timestamp helper to produce "10 - 06:33 PM" format matching pbmax1.com reference
  const formatTimestamp = (dateVal?: string) => {
    if (!dateVal) return '10 - 06:33 PM';
    try {
      const d = new Date(dateVal);
      if (isNaN(d.getTime())) return dateVal;
      const day = String(d.getDate()).padStart(2, '0');
      let hours = d.getHours();
      const minutes = String(d.getMinutes()).padStart(2, '0');
      const ampm = hours >= 12 ? 'PM' : 'AM';
      hours = hours % 12;
      hours = hours ? hours : 12;
      const strHours = String(hours).padStart(2, '0');
      return `${day} - ${strHours}:${minutes} ${ampm}`;
    } catch {
      return dateVal;
    }
  };

  // View transaction handler: selects the transaction for the right-side panel and loads entries if needed
  const handleViewTransaction = async (tx: TransactionItem) => {
    setSelectedTx(tx);
    if (!tx.entries || tx.entries.length === 0) {
      try {
        const res = await apiRequest<{ numberValue: string; amount: number; rate?: number }[]>(`/transactions/${tx.id}/entries`);
        if (res.data) {
          const updated = { ...tx, entries: res.data };
          setSelectedTx(updated);
          setList(prev => prev.map(t => t.id === tx.id ? updated : t));
        }
      } catch (err) {
        console.warn('Failed to fetch entries for transaction:', err);
      }
    }
  };

  // Open Add Slip (F2) in a new window/tab with selected shift ID
  // Live: with Shift left on "-- CHOOSE --", Add (F2) / Jantri View (F3) / Kwada Trans /
  // Abs Party / Jantri Distributor (F4) / HPL-Jantri / Main Jantri (F7) only say
  // "Message — Please choose a valid shift!"
  const shiftNotChosenToast = () => {
    toast.error(
      <div>
        <div className="font-bold text-base">Message</div>
        <div className="text-sm mt-0.5">Please choose a valid shift!</div>
      </div>,
      { toastId: 'txl-no-shift' }
    );
  };

  const handleOpenAddSlipPage = (shiftIdParam?: string | number) => {
    if (!shiftIdParam && !selectedShiftId) return shiftNotChosenToast();
    const targetShiftId = shiftIdParam || selectedShiftId || (shifts[0]?.id) || (list[0]?.shiftId) || 3;
    const targetUrl = `/transaction_add/${targetShiftId}`;
    window.open(targetUrl, '_blank');
  };

  // F2 (Add Slip) is handled with the other shortcuts below — a second listener here opened
  // two tabs on one key press.

  // Open Jantri View Modal (F3): loads entries if not cached and opens modal
  const handleOpenJantriView = async (tx?: TransactionItem) => {
    if (!tx && !selectedShiftId) return shiftNotChosenToast();
    const target = tx || selectedTx || (list.length > 0 ? list[0] : null);
    if (target) {
      if (!target.entries || target.entries.length === 0) {
        try {
          const res = await apiRequest<{ numberValue: string; amount: number; rate?: number }[]>(`/transactions/${target.id}/entries`);
          if (res.data) {
            const updated = { ...target, entries: res.data };
            setSelectedTx(updated);
            setList(prev => prev.map(t => t.id === target.id ? updated : t));
          }
        } catch (err) {
          console.warn('Failed to load entries for Jantri view:', err);
        }
      } else if (!selectedTx || selectedTx.id !== target.id) {
        setSelectedTx(target);
      }
    }
    setShowJantriModal(true);
  };

  // Kwada Transaction: find parties who hit the given exact Amount an exact number of times
  // Live checks before Find: Amount, then Count, must be filled with a number above 0 — else a
  // red "Message" toast and the cursor back on that box
  const kwadaToast = (text: string, id: string, focusId: string) => {
    toast.error(
      <div>
        <div className="font-bold text-base">Message</div>
        <div className="text-sm mt-0.5">{text}</div>
      </div>,
      { toastId: id }
    );
    const el = document.getElementById(focusId) as HTMLInputElement | null;
    el?.focus();
    el?.select();
  };
  const handleKwadaFind = async () => {
    if (kwadaLoading) return;
    if (!(parseFloat(kwadaAmount) > 0)) return kwadaToast('Please enter a valid amount!', 'kwada-amount', 'txl-kwada-amount');
    if (!(parseInt(kwadaCount, 10) > 0)) return kwadaToast('Please enter a valid Count!', 'kwada-count', 'txl-kwada-count');
    setKwadaLoading(true);
    setKwadaSearched(true);
    try {
      const params = new URLSearchParams();
      if (selectedShiftId) params.append('shiftId', selectedShiftId);
      if (dateStr) params.append('date', dateStr);
      params.append('amount', kwadaAmount.trim());
      if (kwadaCount.trim()) params.append('count', kwadaCount.trim());
      const res = await apiRequest<{ sr: number; partyId: number; party: string; amount: number }[]>(
        `/transactions/kwada?${params.toString()}`
      );
      setKwadaResults(res.data || []);
    } catch (err) {
      console.warn('Failed to load Kwada transactions:', err);
      setKwadaResults([]);
    } finally {
      setKwadaLoading(false);
    }
  };

  useEffect(() => {
    if (!showKwadaModal) return;
    setKwadaResults([]);
    setKwadaSearched(false);
    const id = requestAnimationFrame(() => document.getElementById('txl-kwada-amount')?.focus());
    return () => cancelAnimationFrame(id);
  }, [showKwadaModal]);

  // Abs Party (Party Not Working): parties normally active in this shift who are absent today
  const fetchAbsentParties = async () => {
    if (!selectedShiftId) return;
    setAbsentPartiesLoading(true);
    try {
      const params = new URLSearchParams();
      params.append('shiftId', selectedShiftId);
      params.append('date', dateStr);
      const res = await apiRequest<{ sr: number; id: number; party: string; mobile: string; work: number }[]>(
        `/transactions/absent-parties?${params.toString()}`
      );
      setAbsentParties(res.data || []);
    } catch (err) {
      console.warn('Failed to load absent parties:', err);
      setAbsentParties([]);
    } finally {
      setAbsentPartiesLoading(false);
    }
  };

  useEffect(() => {
    if (showAbsPartyModal) {
      fetchAbsentParties();
    }
  }, [showAbsPartyModal]);

  // Jantri Distributor: fetches the same-shape Jantri grid scoped to that distributor's parties
  // notify (Submit): live says "Message — Record not avaliable!" when that distributor's
  // parties have nothing in this shift/day (the grid still shows, all 0).
  const fetchDistributorJantri = async (distributorId: number, notify = false) => {
    if (!selectedShiftId || !distributorId) return;
    setDistributorJantriLoading(true);
    try {
      const params = new URLSearchParams();
      if (dateStr) params.append('date', dateStr);
      const res = await apiRequest<{
        grid: { number: string; totalAmount: number }[];
        haruf: { digit: string; andarAmount: number; baharAmount: number }[];
      }>(`/jantri/${selectedShiftId}/distributor/${distributorId}?${params.toString()}`);
      setDistributorJantri(res.data || null);
      const total = res.data
        ? res.data.grid.reduce((a, g) => a + (g.totalAmount || 0), 0)
          + res.data.haruf.reduce((a, h) => a + (h.andarAmount || 0) + (h.baharAmount || 0), 0)
        : 0;
      if (notify && total <= 0) distributorToast('Record not avaliable!');
    } catch (err) {
      console.warn('Failed to load distributor Jantri:', err);
      setDistributorJantri(null);
      if (notify) distributorToast('Record not avaliable!');
    } finally {
      setDistributorJantriLoading(false);
    }
  };

  const distributorToast = (text: string) => {
    toast.error(
      <div>
        <div className="font-bold text-base">Message</div>
        <div className="text-sm mt-0.5">{text}</div>
      </div>,
      { toastId: 'txl-distributor' }
    );
  };

  const handleSubmitDistributorJantri = () => {
    if (distributorJantriLoading) return;
    if (!selectedDistributorId) return distributorToast('Please select a valid distributor!');
    fetchDistributorJantri(selectedDistributorId, true);
  };

  // Every ledger in the Distributor group (Deactive ones too, as live lists them), in the
  // order they were created — live's list runs by ledger, not A-Z
  const distributorOptions = partiesList
    .filter(p => p.groupName === 'Distributor')
    .sort((a, b) => a.id - b.id);

  // Matches the live reference: opening the popup already has the first Distributor picked
  // and its Jantri loaded, rather than starting blank until Submit is clicked.
  useEffect(() => {
    if (showDistributorModal && distributorOptions.length > 0) {
      const firstId = distributorOptions[0].id;
      setSelectedDistributorId(firstId);
      fetchDistributorJantri(firstId);
    } else if (showDistributorModal) {
      setSelectedDistributorId('');
      setDistributorJantri(null);
    }
    if (showDistributorModal) {
      requestAnimationFrame(() => document.getElementById('txl-distributor-select')?.focus());
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [showDistributorModal]);

  const getDistributorAmountForNum = (n: number) => {
    const numStr = n === 100 ? '00' : String(n).padStart(2, '0');
    return distributorJantri?.grid.find(g => g.number === numStr)?.totalAmount || 0;
  };
  const getDistributorHaruf = (digit: number) => {
    const dStr = String(digit % 10);
    const cell = distributorJantri?.haruf.find(h => h.digit === dStr);
    return { andar: cell?.andarAmount || 0, bahar: cell?.baharAmount || 0 };
  };
  const distributorGrandTotal = distributorJantri
    ? distributorJantri.grid.reduce((s, g) => s + g.totalAmount, 0) +
      distributorJantri.haruf.reduce((s, h) => s + h.andarAmount + h.baharAmount, 0)
    : 0;

  // Active entries for Jantri modal based on consolidation toggle
  // each entry carries its slip's party, so Cut Consolidate can take that party's own cut
  const jantriEntries = useMemo(() => {
    const withParty = (t: TransactionItem) => (t.entries || []).map(e => ({ ...e, partyId: t.partyId }));
    if (isConsolidated) {
      if (selectedTx?.partyName) {
        return list
          .filter(t => t.partyName.toLowerCase() === selectedTx.partyName.toLowerCase())
          .flatMap(withParty);
      }
      return list.flatMap(withParty);
    }
    return selectedTx ? withParty(selectedTx) : [];
  }, [isConsolidated, selectedTx, list]);

  // Cut Consolidate Jantri (live): the popup party's book CONSOLIDATED — every loaded slip of
  // that party, whichever slip was opened and with Consolidate off too — each amount at the
  // party's Commission + Hissa net, the cell then rounded. Live AGARTALA EXPRESS (one slip)
  // 200 -> 90, 210 -> 94; CHHABRA APH 50/50 DELHI BAZAAR 09-11 (several slips, 0.25): its
  // other slips show up — cell 85 20 -> 30, the slip's empty cell 28 -> 5.
  const cellEntries = useMemo(() => {
    if (!isCutConsolidated || !selectedTx?.partyName) return jantriEntries;
    return list
      .filter(t => t.partyName.toLowerCase() === selectedTx.partyName.toLowerCase())
      .flatMap(t => (t.entries || []).map(e => ({ ...e, partyId: t.partyId })));
  }, [isCutConsolidated, selectedTx, list, jantriEntries]);
  const cutFactors = useCutFactors(isCutConsolidated, cellEntries.map(e => e.partyId));
  // A party's own book (a slip opened): a Company slip's amounts as typed (see bookAmount) —
  // live X DB 3 on 1..15 -> 45. "ALL PARTIES" (no slip opened) keeps the signed amounts.
  const amtOf = (e: { amount: unknown }) => (selectedTx ? bookAmount(e.amount) : (Number(e.amount) || 0));
  const sumCell = (matches: typeof cellEntries) => {
    if (!isCutConsolidated) return matches.reduce((sum, e) => sum + amtOf(e), 0);
    // Cut Consolidate keeps the signed amounts: a Company ledger's book (stored minus) has no
    // cut and shows empty, Grand Total 0 — live X DB (HYDRABAD NIGHT 02-12).
    return roundHalfEven(matches.reduce((sum, e) => sum + (Number(e.amount) || 0) * cutFactorOf(cutFactors, e.partyId), 0));
  };

  const getAmountForNum = (n: number) => {
    const numStr = String(n);
    const numPadded = n < 100 ? String(n).padStart(2, '0') : '00';
    const matches = cellEntries.filter(e => {
      // Haruf (stored as one digit) never counts as a number.
      if (harufOf(e)) return false;
      const val = (e.numberValue || '').trim();
      return val === numStr || val === numPadded || (n === 100 && (val === '100' || val === '00'));
    });
    return sumCell(matches);
  };

  const getAmountForBahar = (digit: number) => {
    const dStr = String(digit % 10);
    const matches = cellEntries.filter(e => {
      const h = harufOf(e);
      if (h) return h.side === 'B' && h.digit === dStr;
      const val = (e.numberValue || '').trim().toUpperCase();
      return (
        val === `B${dStr}` ||
        val === `BH${dStr}` ||
        val === `B-${dStr}` ||
        val === `B0${dStr}` ||
        (val.startsWith('B') && val.endsWith(dStr))
      );
    });
    return sumCell(matches);
  };

  const getAmountForAndar = (digit: number) => {
    const dStr = String(digit % 10);
    const matches = cellEntries.filter(e => {
      const h = harufOf(e);
      if (h) return h.side === 'A' && h.digit === dStr;
      const val = (e.numberValue || '').trim().toUpperCase();
      return (
        val === `A${dStr}` ||
        val === `AH${dStr}` ||
        val === `A-${dStr}` ||
        val === `A0${dStr}` ||
        (val.startsWith('A') && val.endsWith(dStr))
      );
    });
    return sumCell(matches);
  };

  const getRowTotal = (r: number) => {
    let sum = 0;
    for (let c = 1; c <= 10; c++) {
      sum += getAmountForNum(r * 10 + c);
    }
    return sum;
  };

  const getColTotal = (col: number) => {
    let sum = 0;
    for (let r = 0; r < 10; r++) {
      sum += getAmountForNum(r * 10 + col);
    }
    return sum;
  };

  const numbersTotal = useMemo(() => {
    let sum = 0;
    for (let i = 1; i <= 100; i++) {
      sum += getAmountForNum(i);
    }
    return sum;
  }, [cellEntries, isCutConsolidated, cutFactors]);

  const baharTotal = useMemo(() => {
    let sum = 0;
    for (let i = 0; i <= 9; i++) {
      sum += getAmountForBahar(i);
    }
    return sum;
  }, [cellEntries, isCutConsolidated, cutFactors]);

  const andarTotal = useMemo(() => {
    let sum = 0;
    for (let i = 0; i <= 9; i++) {
      sum += getAmountForAndar(i);
    }
    return sum;
  }, [cellEntries, isCutConsolidated, cutFactors]);

  const grandTotal = numbersTotal + baharTotal + andarTotal;

  const fetchTransactions = async () => {
    setAppliedStaff(selectedStaff);
    // No shift chosen: nothing to list (no more all-shifts view)
    if (!selectedShiftId) {
      setList([]);
      setSelectedTx(null);
      return;
    }
    setLoading(true);
    try {
      const params = new URLSearchParams();
      if (selectedShiftId) params.append('shiftId', selectedShiftId);
      if (searchParty.trim()) {
        params.append('search', searchParty.trim());
        // party names starting with the typed text (live: "N" -> NISHA only)
        params.append('searchMode', 'START_WITH');
      }
      // MISTAKE (live filter): slips the auditor marked Mistake; ACTIVE / VOIDED as before
      if (selectedStatus === 'MISTAKE') params.append('auditStatus', 'MISTAKE');
      else if (selectedStatus && selectedStatus !== 'ALL') params.append('status', selectedStatus);
      if (dateStr) params.append('date', dateStr);
      params.append('listMode', listMode);

      const res = await apiRequest<TransactionItem[]>(`/transactions?${params.toString()}`);
      if (res.data) {
        setList(res.data);
        const shown = selectedStaff
          ? res.data.filter(t => (t.addedBy || '').toUpperCase() === selectedStaff.toUpperCase())
          : res.data;
        if (shown.length > 0) {
          // If no selectedTx or selectedTx is not in current list, select first
          if (!selectedTx || !shown.some(t => t.id === selectedTx.id)) {
            handleViewTransaction(shown[0]);
          }
        } else {
          // Nothing matches the filter: the right-hand panel mustn't keep an old slip's numbers
          setSelectedTx(null);
        }
      }
    } catch (err) {
      console.warn('Failed to load live transactions:', err);
    } finally {
      setLoading(false);
    }
  };

  // A slip saved / edited in the Add (F2) or Edit tab, or that tab closed with its back arrow:
  // reload this shift's list (as Search (F5) does) so the new slip shows at once
  const fetchTransactionsRef = useRef(fetchTransactions);
  fetchTransactionsRef.current = fetchTransactions;
  useEffect(() => onTransactionsChanged((shiftIds) => {
    if (shiftIds.length === 0 || shiftIds.includes(selectedShiftId)) fetchTransactionsRef.current();
  }), [selectedShiftId]);

  const fetchParties = async () => {
    try {
      const res = await apiRequest<{ id: number; partyName: string; mobile?: string; groupName?: string }[]>('/ledgers');
      if (res.data) {
        setPartiesList(res.data);
        if (res.data.length > 0 && !addParty) {
          setAddParty(res.data[0].partyName);
        }
      }
    } catch (err) {}
  };

  useEffect(() => {
    fetchTransactions();
    fetchParties();
  }, [selectedShiftId, selectedStatus, dateStr, listMode]);

  // Keyboard Shortcuts: F2 -> Add Slip, F3 -> Jantri View, F4 -> Distributor, F5 -> Search, F7 -> Main Jantri
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'F2') {
        e.preventDefault();
        handleOpenAddSlipPage();
      }
      if (e.key === 'F3') {
        e.preventDefault();
        handleOpenJantriView();
      }
      if (e.key === 'F4') {
        e.preventDefault();
        if (!selectedShiftId) shiftNotChosenToast();
        else setShowDistributorModal(true);
      }
      if (e.key === 'F5') {
        e.preventDefault();
        fetchTransactions();
      }
      if (e.key === 'F7') {
        e.preventDefault();
        if (!selectedShiftId) shiftNotChosenToast();
        else setShowMainJantri(true);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [selectedShiftId, searchParty, selectedStatus, listMode, onNavigate, shifts, list, selectedTx]);

  const handleSearchSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    fetchTransactions();
  };

  const handleCopySlip = async (tx: TransactionItem) => {
    try {
      await apiRequest(`/transactions/${tx.id}/copy-next-shift`, {
        method: 'POST',
        body: JSON.stringify({ targetShiftId: tx.shiftId }),
      });
      alert(`Slip ${tx.slipNumber} copied successfully!`);
      fetchTransactions();
    } catch (err: any) {
      alert(err.message || 'Copy failed');
    }
  };

  // Copy button: the live "Copy Transactions" popup (components/CopyTransactionsModal)
  const [copyTx, setCopyTx] = useState<TransactionItem | null>(null);
  const openCopyPopup = (tx: TransactionItem) => setCopyTx(tx);

  const handleDeleteSlip = async (tx: TransactionItem) => {
    if (!window.confirm(`Are you sure you want to delete slip ${tx.slipNumber} for ${tx.partyName}?`)) return;
    try {
      await apiRequest(`/transactions/${tx.id}`, { method: 'DELETE' });
      fetchTransactions();
    } catch (err: any) {
      alert(err.message || 'Delete failed');
    }
  };

  const handleSaveEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingTx) return;
    try {
      await apiRequest(`/transactions/${editingTx.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ totalAmount: editAmount }),
      });
      setShowEditModal(false);
      fetchTransactions();
    } catch (err: any) {
      alert(err.message || 'Edit failed');
    }
  };

  const handleCreateSlip = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!addNumber.trim() || !addAmount.trim()) return;
    const targetParty = partiesList.find(p => p.partyName === addParty) || partiesList[0];
    const targetShift = addShift || (shifts.length > 0 ? shifts[0].id : 3);

    try {
      await apiRequest('/transactions', {
        method: 'POST',
        body: JSON.stringify({
          shiftId: targetShift,
          partyId: targetParty?.id || 1,
          entries: [
            {
              entryType: addNumber.length <= 2 ? 'DARA' : 'HARUF_ANDAR',
              numberValue: addNumber.padStart(2, '0'),
              amount: parseFloat(addAmount),
            }
          ]
        }),
      });
      setShowAddModal(false);
      setAddNumber('');
      setAddAmount('');
      fetchTransactions();
    } catch (err: any) {
      alert(err.message || 'Failed to create transaction slip');
    }
  };

  // Rows on screen: the fetched slips narrowed by the applied staff filter
  const visibleList = appliedStaff
    ? list.filter(t => (t.addedBy || '').toUpperCase() === appliedStaff.toUpperCase())
    : list;
  // Staff switched: the right-hand panel follows the rows now on screen
  useEffect(() => {
    if (selectedTx && visibleList.some(t => t.id === selectedTx.id)) return;
    if (visibleList.length > 0) handleViewTransaction(visibleList[0]);
    else if (selectedTx) setSelectedTx(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [appliedStaff]);
  // Staff dropdown: whoever added the slips loaded for this shift / date (not a fixed list)
  const staffOptions = Array.from(new Set(list.map(t => (t.addedBy || '').trim()).filter(Boolean)))
    .sort((a, b) => a.localeCompare(b));
  // Amount as entered (live / Productivity Report): a Company party's slip (X DB) is stored
  // negative for the books, but the list shows and totals it as the operator entered it — 51850, not
  // -51850. Display only; the stored amount is unchanged.
  const totalSum = visibleList.reduce((acc, curr) => acc + Math.abs(curr.totalAmount || 0), 0);
  // Full-screen list: the page is exactly as tall as the room left under the header (measured, so
  // a taller / shorter header never pushes it past the screen) — the list then fills it all
  const pageRef = useRef<HTMLDivElement>(null);
  const [pageHeight, setPageHeight] = useState<number | null>(null);
  useLayoutEffect(() => {
    const measure = () => {
      const el = pageRef.current;
      if (!el) return;
      const top = el.getBoundingClientRect().top + (el.parentElement?.scrollTop || 0);
      const h = Math.max(520, Math.floor(window.innerHeight - top));
      setPageHeight(prev => (prev === h ? prev : h));
    };
    measure();
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, []);

  return (
    <div
      ref={pageRef}
      style={pageHeight && !isPhone ? { height: pageHeight, maxHeight: pageHeight } : undefined}
      className={isPhone
        ? 'min-h-full bg-[#eef1f6] p-0 flex flex-col text-slate-800 select-none font-sans text-xs'
        : 'h-[calc(100vh-82px)] max-h-[calc(100vh-82px)] min-h-[520px] bg-[#eaedf2] p-2 sm:p-2.5 flex flex-col justify-between text-slate-800 select-none font-sans text-xs overflow-hidden'}
    >
      {/* Outer Card matching pbmax1.com Screenshot 1 & 2 */}
      <div className={isPhone ? 'flex flex-col' : 'bg-white rounded-md shadow-sm border border-slate-300 overflow-hidden flex flex-col flex-1 min-h-0'}>
        {isPhone ? (
          /* Phone header card: title + Active/Deleted pill, Shift | Date, Search Party (Enter or the
             search button = Search (F5)), Staff | Type, then Add (F2) and Jantri (F3) */
          <form onSubmit={handleSearchSubmit} className="m-2 mb-0 p-3 flex flex-col gap-2.5 rounded-2xl border border-slate-200 bg-white shadow-sm">
            <div className="flex items-center gap-2">
              <span className="font-extrabold text-[17px] text-[#152847] tracking-tight">Live Transactions</span>
              <button type="button" title="Tap: show Active / Deleted slips"
                onClick={() => setListMode(listMode === 'ACTIVE' ? 'DELETED' : 'ACTIVE')}
                className={`px-2.5 py-0.5 rounded-full text-[11px] font-bold ${listMode === 'ACTIVE' ? 'bg-[#dcfce7] text-[#15803d]' : 'bg-[#fee2e2] text-[#b91c1c]'}`}>
                {listMode === 'ACTIVE' ? 'Active' : 'Deleted'}
              </button>
            </div>
            <div className="grid grid-cols-2 gap-2">
              <label className="flex flex-col gap-1 min-w-0">
                <span className="text-[11px] font-semibold text-slate-600">Shift</span>
                <select
                  value={selectedShiftId}
                  id="txlist-shift"
                  onChange={(e) => setSelectedShiftId(e.target.value)}
                  className="w-full min-w-0 px-2.5 py-2 bg-[#f1f4fa] border border-slate-200 rounded-lg text-[12px] font-bold text-slate-900 uppercase focus:outline-none focus:ring-2 focus:ring-blue-200"
                >
                  <option value="">-- CHOOSE SHIFT --</option>
                  {shifts.filter(s => s.isActive !== false && !s.declaredNumber).map(s => (
                    <option key={s.id} value={s.id}>{s.name}</option>
                  ))}
                  {shifts.length === 0 && <option value="3">FARIDABAD</option>}
                </select>
              </label>
              <label className="flex flex-col gap-1 min-w-0">
                <span className="text-[11px] font-semibold text-slate-600">Date</span>
                <span title="Shift date (read-only)" className="px-2.5 py-2 rounded-lg bg-[#f1f4fa] border border-slate-200 font-mono text-[12px] font-semibold text-slate-700 whitespace-nowrap">
                  {dd} / {mm} / {yyyy}
                </span>
              </label>
            </div>
            <div className="relative">
              <SearchIcon className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-slate-500 pointer-events-none" />
              <input
                id="txlist-search-party"
                type="text"
                value={searchParty}
                onChange={(e) => setSearchParty(e.target.value)}
                placeholder="SEARCH PARTY..."
                className="w-full pl-9 pr-24 py-2.5 bg-[#f1f4fa] border border-slate-200 rounded-xl text-[12.5px] font-semibold text-slate-900 uppercase placeholder:text-slate-400 placeholder:font-normal focus:outline-none focus:ring-2 focus:ring-blue-200 focus:border-blue-400"
              />
              <button type="submit" title="Search (F5)"
                className="absolute right-1 top-1/2 -translate-y-1/2 px-3 py-1.5 rounded-lg bg-[#00897b] active:bg-[#00695c] text-white font-bold text-[11px]">Search</button>
            </div>
            {(showStaffFilter || !ownDataOnly) && (
              <div className="grid grid-cols-2 gap-2">
                {showStaffFilter && (
                  <label className={`flex flex-col gap-1 min-w-0 ${ownDataOnly ? 'col-span-2' : ''}`}>
                    <span className="text-[11px] font-semibold text-slate-600">Staff</span>
                    <select
                      id="txlist-staff"
                      value={selectedStaff}
                      onChange={(e) => { setSelectedStaff(e.target.value); setAppliedStaff(e.target.value); }}
                      className="w-full px-2.5 py-2 bg-[#f1f4fa] border border-slate-200 rounded-lg text-[11.5px] font-semibold text-slate-800 focus:outline-none focus:border-blue-500"
                    >
                      <option value="">-- ALL STAFF --</option>
                      {staffOptions.map(name => (<option key={name} value={name}>{name}</option>))}
                      {selectedStaff && !staffOptions.includes(selectedStaff) && (<option value={selectedStaff}>{selectedStaff}</option>)}
                    </select>
                  </label>
                )}
                {!ownDataOnly && (
                  <label className={`flex flex-col gap-1 min-w-0 ${showStaffFilter ? '' : 'col-span-2'}`}>
                    <span className="text-[11px] font-semibold text-slate-600">Type</span>
                    <select
                      id="txlist-status"
                      value={selectedStatus}
                      onChange={(e) => setSelectedStatus(e.target.value)}
                      className="w-full px-2.5 py-2 bg-[#f1f4fa] border border-slate-200 rounded-lg text-[11.5px] font-semibold text-slate-800 focus:outline-none focus:border-blue-500"
                    >
                      <option value="ALL">ALL</option>
                      <option value="MISTAKE">MISTAKE</option>
                      <option value="ACTIVE">ACTIVE</option>
                      <option value="VOIDED">VOIDED</option>
                    </select>
                  </label>
                )}
              </div>
            )}
            <div className="grid grid-cols-2 gap-2">
              <button type="button" id="txlist-add-btn" onClick={() => handleOpenAddSlipPage()}
                className="py-2.5 rounded-xl bg-gradient-to-b from-[#1f6fd6] to-[#1352ad] text-white font-bold text-[12.5px] flex items-center justify-center gap-1.5 shadow-sm">
                <PlusCircle className="w-4 h-4" /> Add (F2)
              </button>
              <button type="button" onClick={() => handleOpenJantriView()}
                className="py-2.5 rounded-xl bg-[#dbe6fb] active:bg-[#c7d7f5] text-[#1e3a8a] font-bold text-[12.5px] flex items-center justify-center gap-1.5">
                <LayoutGrid className="w-4 h-4" /> Jantri (F3)
              </button>
            </div>
          </form>
        ) : (
        /* Subheader Filter Bar matching Screenshot 1 */
        <form onSubmit={handleSearchSubmit} className="p-2 sm:p-2.5 flex flex-wrap items-center gap-2 border-b border-slate-200 bg-white flex-shrink-0">
          <span className="font-bold text-sm text-slate-900 tracking-tight mr-1">
            Live Transactions
          </span>

          {/* Shift selector with soft yellow background matching Screenshot 1 */}
          <div className="flex items-center gap-1.5">
            <span className="text-slate-600 font-medium text-xs">Shift</span>
            <select
              value={selectedShiftId}
              id="txlist-shift"
              onChange={(e) => setSelectedShiftId(e.target.value)}
              // ↑/↓ changes the shift (and its slips load); Enter moves on to Search Party
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  // the date is read-only, so Enter goes straight on to Search Party
                  focusTxField('txlist-search-party');
                }
              }}
              className="px-2.5 py-1 bg-[#fef08a] border border-amber-300 rounded text-xs font-bold text-slate-900 uppercase focus:outline-none focus:ring-1 focus:ring-amber-500 cursor-pointer min-w-36 shadow-xs"
            >
              <option value="">-- CHOOSE --</option>
              {/* Only active shifts that haven't declared their result number yet — a shift
                  drops out once it declares or is disabled, matching the live reference. */}
              {shifts.filter(s => s.isActive !== false && !s.declaredNumber).map(s => (
                <option key={s.id} value={s.id}>{s.name}</option>
              ))}
              {shifts.length === 0 && <option value="3">FARIDABAD</option>}
            </select>
          </div>

          {/* Date — read-only, always the selected shift's open_date from the Shift API */}
          <div
            title="Shift date (read-only)"
            className="flex items-center gap-1 px-2 py-1 bg-slate-100 border border-slate-300 rounded text-xs tracking-wider cursor-not-allowed"
          >
            <input
              id="txlist-date-dd"
              type="text"
              readOnly
              tabIndex={-1}
              maxLength={2}
              value={dd}
              className="w-7 text-center bg-transparent outline-none font-semibold text-slate-700 rounded-xs cursor-not-allowed"
            />
            <span className="text-slate-500">/</span>
            <input
              id="txlist-date-mm"
              type="text"
              readOnly
              tabIndex={-1}
              maxLength={2}
              value={mm}
              className="w-7 text-center bg-transparent outline-none font-semibold text-slate-700 rounded-xs cursor-not-allowed"
            />
            <span className="text-slate-500">/</span>
            <input
              id="txlist-date-yyyy"
              type="text"
              readOnly
              tabIndex={-1}
              maxLength={4}
              value={yyyy}
              className="w-10 text-center bg-transparent outline-none font-semibold text-slate-700 rounded-xs cursor-not-allowed"
            />
          </div>

          {/* Search Party Input */}
          <div className="relative">
            <input
              id="txlist-search-party"
              type="text"
              value={searchParty}
              onChange={(e) => setSearchParty(e.target.value)}
              // Enter still runs the Search (form submit), then the cursor moves to the staff filter
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  requestAnimationFrame(() => (document.getElementById('txlist-staff') || document.getElementById('txlist-status'))?.focus());
                }
              }}
              placeholder="SEARCH PARTY..."
              className="w-36 sm:w-44 px-2.5 py-1 bg-white border border-slate-300 rounded text-xs text-slate-900 focus:outline-none focus:border-blue-500 uppercase placeholder:text-slate-400 font-semibold"
            />
          </div>

          {/* Search (F5) Teal Button */}
          <button
            type="submit"
            className="px-4 py-1 bg-[#00897b] hover:bg-[#00796b] active:bg-[#00695c] text-white font-bold text-xs rounded shadow-xs transition-colors cursor-pointer"
          >
            Search (F5)
          </button>

          {/* All Staff dropdown — DEVELOPER / SUPER ADMIN / ADMIN only */}
          {showStaffFilter && (
          <select
            id="txlist-staff"
            value={selectedStaff}
            // ↑/↓ (or a pick) switches the staff and the list follows at once
            onChange={(e) => {
              setSelectedStaff(e.target.value);
              setAppliedStaff(e.target.value);
            }}
            // Enter moves on to the status filter (ALL / MISTAKE)
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                document.getElementById('txlist-status')?.focus();
              }
            }}
            className="px-2 py-1 bg-white border border-slate-300 rounded text-xs font-semibold text-slate-800 focus:outline-none focus:border-blue-500 cursor-pointer"
          >
            <option value="">-- ALL STAFF --</option>
            {staffOptions.map(name => (
              <option key={name} value={name}>{name}</option>
            ))}
            {selectedStaff && !staffOptions.includes(selectedStaff) && (
              <option value={selectedStaff}>{selectedStaff}</option>
            )}
          </select>
          )}

          {/* Status dropdown — hidden for own-data roles */}
          {!ownDataOnly && (
          <select
            id="txlist-status"
            value={selectedStatus}
            // ↑/↓ switches ALL / MISTAKE / ... and the list reloads for it; Enter highlights
            // Add (F2), whose own Enter then opens it
            onChange={(e) => setSelectedStatus(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                document.getElementById('txlist-add-btn')?.focus();
              }
            }}
            className="px-2 py-1 bg-white border border-slate-300 rounded text-xs font-semibold text-slate-800 focus:outline-none focus:border-blue-500 cursor-pointer"
          >
            <option value="ALL">ALL</option>
            <option value="MISTAKE">MISTAKE</option>
            <option value="ACTIVE">ACTIVE</option>
            <option value="VOIDED">VOIDED</option>
          </select>
          )}
        </form>
        )}

        {/* Phone: summary bar, then one card per slip — tap = select it; View opens its Jantri;
            Copy / Edit / Delete as on the table rows */}
        {isPhone && (
          <div className="p-2 flex flex-col gap-2">
            <div className="rounded-xl bg-[#152847] text-white px-3.5 py-2.5 flex items-center justify-between">
              <span className="text-[11.5px] font-semibold">Entries: <span className="font-mono font-bold">{visibleList.length}</span></span>
              <span className="text-[11.5px] font-semibold">Total Amount: <span className="font-mono font-extrabold text-[15px] ml-1">{Math.round(totalSum).toLocaleString('en-IN')}</span></span>
            </div>
            {loading ? (
              <div className="py-12 text-center text-slate-400 font-medium">Loading live transactions...</div>
            ) : visibleList.length === 0 ? (
              <div className="py-12 text-center text-slate-400 font-medium">No live transactions recorded for this filter.</div>
            ) : visibleList.map((tx, idx) => {
              const isSelected = selectedTx?.id === tx.id;
              const edited = tx.isEdited || tx.mistakeEdited || tx.status === 'VOIDED';
              return (
                <div key={tx.id} onClick={() => handleViewTransaction(tx)}
                  className={`rounded-2xl border shadow-sm p-3 cursor-pointer ${
                    tx.status === 'VOIDED' ? 'bg-[#fff1f2] border-[#fecdd3]' : isSelected ? 'bg-[#f5f8ff] border-[#93c5fd]' : 'bg-white border-slate-200'}`}>
                  <div className="flex items-center gap-2">
                    <CheckCircle2 className="w-[18px] h-[18px] text-white fill-[#1e4fa3] shrink-0" />
                    <span className="h-5 min-w-5 px-1.5 rounded-full bg-[#152847] text-white text-[10px] font-bold font-mono flex items-center justify-center">{idx + 1}</span>
                    <div className={`flex-1 min-w-0 font-extrabold text-[14px] uppercase tracking-tight leading-tight ${tx.auditStatus === 'MISTAKE' ? 'text-red-600' : 'text-slate-900'}`}>
                      {tx.partyName}
                      {tx.auditStatus === 'MISTAKE' && (
                        <span title={tx.mistakeRemark || 'Mistake'} className="ml-1.5 inline-block px-1.5 py-0.5 bg-[#dc2626] text-white text-[9px] font-bold normal-case tracking-normal rounded align-middle">Mistake</span>
                      )}
                    </div>
                    <span className="shrink-0 px-2 py-0.5 rounded-full bg-[#dbe6fb] text-[#1e3a8a] text-[10.5px] font-bold">U/J: {tx.ujType || 'U'}</span>
                  </div>
                  <div className="grid grid-cols-3 gap-1.5 mt-2.5">
                    <div className="rounded-lg px-2 py-1.5 bg-[#f1f4fa] min-w-0">
                      <div className="text-[9.5px] text-slate-500">Rate</div>
                      <div className="font-mono text-[10.5px] text-slate-800 break-all leading-tight">{tx.rateStr || '90/10-9/10'}</div>
                    </div>
                    <div className="rounded-lg px-2 py-1.5 bg-[#f1f4fa] min-w-0">
                      <div className="text-[9.5px] text-slate-500">Amount</div>
                      <div className="font-mono font-extrabold text-[13px] text-[#1e3a8a]">{Math.round(Math.abs(tx.totalAmount)).toLocaleString('en-IN')}</div>
                    </div>
                    <div className="rounded-lg px-2 py-1.5 bg-[#f1f4fa] min-w-0">
                      <div className="text-[9.5px] text-slate-500">Added</div>
                      <div className="font-mono text-[10px] text-slate-800 leading-tight">{formatTimestamp(tx.createdAt)}</div>
                      <div className="text-[9px] font-bold text-slate-500 uppercase truncate">{tx.addedBy || 'SYSTEM'}</div>
                    </div>
                  </div>
                  <div className={`mt-2 font-mono text-[10.5px] ${edited ? 'text-red-600' : 'text-slate-600'}`}>
                    Updated: <span className="font-bold uppercase">{tx.updatedBy || 'SYSTEM'}</span> · {formatTimestamp(tx.updatedAt)}
                  </div>
                  <div className="mt-2.5 pt-2.5 border-t border-slate-200/80">
                    {tx.status === 'VOIDED' ? (
                      <div className="text-right text-[11px] font-semibold text-red-600">(Deleted)</div>
                    ) : (
                      <div className="grid grid-cols-4 gap-1.5">
                        <button type="button" onClick={(e) => { e.stopPropagation(); openCopyPopup(tx); }}
                          className="py-1.5 rounded-lg bg-[#dbe6fb] active:bg-[#c7d7f5] text-[#1e3a8a] text-[11px] font-bold">Copy</button>
                        {/* phone: View selects the slip and opens its numbers in the Jantri popup */}
                        <button type="button" onClick={(e) => { e.stopPropagation(); handleOpenJantriView(tx); }}
                          className="py-1.5 rounded-lg bg-[#1e3a8a] active:bg-[#172f70] text-white text-[11px] font-bold">View</button>
                        {!(ownDataOnly && tx.adminLocked) && (<>
                          <button type="button" onClick={(e) => { e.stopPropagation(); window.open(`/transaction_edit/${tx.shiftId}/${tx.id}`, '_blank'); }}
                            className="py-1.5 rounded-lg bg-[#eef0f4] active:bg-[#e2e6ec] text-slate-800 text-[11px] font-bold">Edit</button>
                          <button type="button" onClick={(e) => { e.stopPropagation(); handleDeleteSlip(tx); }}
                            className="py-1.5 rounded-lg bg-[#fee2e2] active:bg-[#fecaca] text-[#b91c1c] text-[11px] font-bold">Delete</button>
                        </>)}
                      </div>
                    )}
                  </div>
                </div>
              );
            })}

            {/* Quick Jantri & Tools (the desktop bottom bar's other buttons) */}
            <div className="rounded-2xl border border-slate-200 bg-white shadow-sm p-3">
              <div className="text-[10.5px] font-bold text-slate-600 tracking-wide mb-2">QUICK JANTRI &amp; TOOLS</div>
              <div className="flex flex-wrap gap-2">
                <button type="button" onClick={() => (selectedShiftId ? setShowKwadaModal(true) : shiftNotChosenToast())}
                  className="px-3 py-2 rounded-lg bg-[#d1fae5] active:bg-[#a7f3d0] text-[#065f46] text-[11.5px] font-bold">Kwada Trans</button>
                <button type="button" onClick={() => (selectedShiftId ? setShowAbsPartyModal(true) : shiftNotChosenToast())}
                  className="px-3 py-2 rounded-lg bg-[#d1fae5] active:bg-[#a7f3d0] text-[#065f46] text-[11.5px] font-bold">Abs Party</button>
                <button type="button" onClick={() => (selectedShiftId ? setShowDistributorModal(true) : shiftNotChosenToast())}
                  className="px-3 py-2 rounded-lg bg-[#dbe6fb] active:bg-[#c7d7f5] text-[#1e3a8a] text-[11.5px] font-bold">Jantri Distributor (F4)</button>
                <button type="button" onClick={() => (selectedShiftId ? setShowHPLModal(true) : shiftNotChosenToast())}
                  className="px-3 py-2 rounded-lg bg-[#dbe6fb] active:bg-[#c7d7f5] text-[#1e3a8a] text-[11.5px] font-bold">HPL-Jantri</button>
                <button type="button" onClick={() => (selectedShiftId ? setShowMainJantri(true) : shiftNotChosenToast())}
                  className="px-3 py-2 rounded-lg bg-[#dbe6fb] active:bg-[#c7d7f5] text-[#1e3a8a] text-[11.5px] font-bold">Main Jantri (F7)</button>
              </div>
            </div>
          </div>
        )}

        {/* Dual-Pane Section: Left 9-Column Table with Vertical Scrollbar, Right Party Numbers Panel */}
        <div className={`${isPhone ? 'hidden' : 'flex'} flex-1 min-h-0 flex-col lg:flex-row overflow-hidden border-b border-slate-300`}>
          {/* LEFT: Main 9-Column Table Container with Prominent Vertical Scrollbar */}
          <div className="flex-1 min-h-0 overflow-y-scroll overflow-x-auto border-r border-slate-300 relative pbmax-table-scrollbar">
            <table className="w-full text-left text-xs border-separate border-spacing-0">
              <thead className="sticky top-0 z-20 bg-[#152847]">
                <tr className="bg-[#152847] text-white font-bold text-[11px] whitespace-nowrap">
                  <th className="py-2 px-2.5 border-r border-b border-[#223b63] w-10 text-center sticky top-0 bg-[#152847] z-20">Sr</th>
                  <th className="py-2 px-2 border-r border-b border-[#223b63] w-8 text-center sticky top-0 bg-[#152847] z-20">D</th>
                  <th className="py-2 px-2.5 border-r border-b border-[#223b63] w-10 text-center sticky top-0 bg-[#152847] z-20">U/J</th>
                  <th className="py-2 px-3 border-r border-b border-[#223b63] sticky top-0 bg-[#152847] z-20">Party</th>
                  <th className="py-2 px-3 border-r border-b border-[#223b63] sticky top-0 bg-[#152847] z-20">Rate</th>
                  <th className="py-2 px-3 border-r border-b border-[#223b63] text-right sticky top-0 bg-[#152847] z-20">Amount</th>
                  <th className="py-2 px-3 border-r border-b border-[#223b63] sticky top-0 bg-[#152847] z-20">Added</th>
                  <th className="py-2 px-3 border-r border-b border-[#223b63] sticky top-0 bg-[#152847] z-20">Updated</th>
                  <th className="py-2 px-3 text-center w-52 border-b border-[#223b63] sticky top-0 bg-[#152847] z-20">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 font-sans text-xs whitespace-nowrap bg-white">
                {loading ? (
                  <tr>
                    <td colSpan={9} className="py-12 text-center text-slate-400 font-medium">
                      Loading live transactions...
                    </td>
                  </tr>
                ) : visibleList.length === 0 ? (
                  <tr>
                    <td colSpan={9} className="py-12 text-center text-slate-400 font-medium">
                      No live transactions recorded for this filter.
                    </td>
                  </tr>
                ) : (
                  visibleList.map((tx, idx) => {
                    const isSelected = selectedTx?.id === tx.id;
                    return (
                      <tr
                        key={tx.id}
                        onClick={() => handleViewTransaction(tx)}
                        className={`cursor-pointer transition-colors ${
                          isSelected ? 'bg-blue-50/80 font-semibold' : 'hover:bg-slate-50'
                        }`}
                      >
                        {/* Sr */}
                        <td className="py-1.5 px-2.5 text-center font-mono text-slate-600 border-r border-b border-slate-200">
                          {idx + 1}
                        </td>
                        {/* D checkbox square matching Screenshot 1 */}
                        <td className="py-1.5 px-2 text-center border-r border-b border-slate-200">
                          <div className="w-3.5 h-3.5 border border-blue-400 bg-white rounded-xs flex items-center justify-center mx-auto text-[9px] text-blue-600 font-bold shadow-xs">
                            ✓
                          </div>
                        </td>
                        {/* U/J */}
                        <td className="py-1.5 px-2.5 text-center font-bold text-slate-800 border-r border-b border-slate-200">
                          {tx.ujType || 'U'}
                        </td>
                        {/* Party */}
                        {/* A slip marked Mistake on Trans-Audit shows its party in red with a
                            red "Mistake" badge, as on the live list; hover shows the auditor's text. */}
                        <td className={`py-1.5 px-3 font-bold uppercase tracking-tight border-r border-b border-slate-200 ${
                          tx.auditStatus === 'MISTAKE' ? 'text-red-600' : 'text-slate-900'
                        }`}>
                          {tx.partyName}
                          {tx.auditStatus === 'MISTAKE' && (
                            <span
                              title={tx.mistakeRemark || 'Mistake'}
                              className="ml-1.5 inline-block px-2 py-0.5 bg-[#dc2626] text-white text-[10px] font-bold normal-case tracking-normal rounded-xs align-middle cursor-help"
                            >
                              Mistake
                            </span>
                          )}
                        </td>
                        {/* Rate */}
                        <td className="py-1.5 px-3 font-mono font-medium text-slate-700 border-r border-b border-slate-200">
                          {tx.rateStr || '90/10-9/10'}
                        </td>
                        {/* Amount */}
                        <td className="py-1.5 px-3 text-right font-mono font-bold text-slate-900 border-r border-b border-slate-200">
                          {Math.round(Math.abs(tx.totalAmount))}
                        </td>
                        {/* Added */}
                        <td className="py-1 px-3 border-r border-b border-slate-200 leading-snug">
                          <div className="font-bold text-slate-900 uppercase text-[11px]">{tx.addedBy || 'SYSTEM'}</div>
                          <div className="font-mono text-slate-500 text-[10px]">{formatTimestamp(tx.createdAt)}</div>
                        </td>
                        {/* Updated — red once the slip has been edited (or a Mistake slip edited, or
                            deleted), as on the live list */}
                        <td className="py-1 px-3 border-r border-b border-slate-200 leading-snug">
                          <div className={`font-bold uppercase text-[11px] ${tx.isEdited || tx.mistakeEdited || tx.status === 'VOIDED' ? 'text-red-600' : 'text-slate-900'}`}>{tx.updatedBy || 'SYSTEM'}</div>
                          <div className={`font-mono text-[10px] ${tx.isEdited || tx.mistakeEdited || tx.status === 'VOIDED' ? 'text-red-500' : 'text-slate-500'}`}>{formatTimestamp(tx.updatedAt)}</div>
                        </td>
                        {/* 4 Action Buttons matching Screenshot 1: Copy, View, Edit, Delete */}
                        <td className="py-1.5 px-2 text-center border-b border-slate-200">
                          {tx.status === 'VOIDED' ? (
                            <span className="text-[10px] font-semibold text-red-600">(Deleted)</span>
                          ) : (
                          <div className="flex items-center justify-center gap-1.5">
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                openCopyPopup(tx);
                              }}
                              title="Copy Transaction Slip"
                              className="px-2 py-0.5 bg-[#d97706] hover:bg-[#b45309] text-white text-[10px] font-bold rounded shadow-xs transition-colors cursor-pointer"
                            >
                              Copy
                            </button>
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                handleViewTransaction(tx);
                              }}
                              title="View Details in Right Panel"
                              className="px-2 py-0.5 bg-[#1662c6] hover:bg-[#1354ab] active:bg-[#0f4691] text-white text-[10px] font-bold rounded shadow-xs transition-colors cursor-pointer"
                            >
                              View
                            </button>
                            {/* DATA ENTRY OPERATOR: no Edit / Delete on a slip an Admin-level user added / updated */}
                            {!(ownDataOnly && tx.adminLocked) && (<>
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                window.open(`/transaction_edit/${tx.shiftId}/${tx.id}`, '_blank');
                              }}
                              title="Edit Slip"
                              className="px-2 py-0.5 bg-[#1e40af] hover:bg-[#1e3a8a] text-white text-[10px] font-bold rounded shadow-xs transition-colors cursor-pointer"
                            >
                              Edit
                            </button>
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                handleDeleteSlip(tx);
                              }}
                              title="Delete Slip"
                              className="px-2 py-0.5 bg-[#dc2626] hover:bg-[#b91c1c] text-white text-[10px] font-bold rounded shadow-xs transition-colors cursor-pointer"
                            >
                              Delete
                            </button>
                            </>)}
                          </div>
                          )}
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
              <tfoot className="sticky bottom-0 z-20 bg-[#152847]">
                {/* Summary Row matching Screenshot 1 & 2 */}
                <tr className="bg-[#152847] text-white font-bold text-[11px] whitespace-nowrap">
                  <td className="py-2 px-2.5 text-center border-r border-t border-[#223b63] sticky bottom-0 bg-[#152847] z-20">
                    {visibleList.length}
                  </td>
                  <td className="py-2 px-2 text-center border-r border-t border-[#223b63] sticky bottom-0 bg-[#152847] z-20">D</td>
                  <td className="py-2 px-2.5 text-center border-r border-t border-[#223b63] sticky bottom-0 bg-[#152847] z-20">U/J</td>
                  <td className="py-2 px-3 border-r border-t border-[#223b63] sticky bottom-0 bg-[#152847] z-20">Party</td>
                  <td className="py-2 px-3 border-r border-t border-[#223b63] sticky bottom-0 bg-[#152847] z-20">Rate</td>
                  <td className="py-2 px-3 text-right font-mono border-r border-t border-[#223b63] sticky bottom-0 bg-[#152847] z-20">
                    {Math.round(totalSum)}
                  </td>
                  <td className="py-2 px-3 border-r border-t border-[#223b63] sticky bottom-0 bg-[#152847] z-20">Added</td>
                  <td className="py-2 px-3 border-r border-t border-[#223b63] sticky bottom-0 bg-[#152847] z-20">Updated</td>
                  <td className="py-2 px-3 text-center border-t border-[#223b63] sticky bottom-0 bg-[#152847] z-20">Action</td>
                </tr>
              </tfoot>
            </table>
          </div>

          {/* RIGHT: Live Party Breakdown Panel matching Screenshot 1, 2 & 3 */}
          <div className="w-full lg:w-72 bg-white flex flex-col border-t lg:border-t-0 border-slate-300 flex-shrink-0 min-h-0 overflow-hidden">
            {/* Header matching Screenshot 1 & 3: Displays clicked party name with Add (F2) & Jantri View (F3) */}
            <div className="bg-[#152847] text-white font-bold text-[11px] py-2 px-3 border-b border-[#223b63] flex items-center justify-between flex-shrink-0">
              <span className="uppercase truncate tracking-wide">{selectedTx?.partyName || 'Party'}</span>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => handleOpenAddSlipPage(selectedTx?.shiftId || undefined)}
                  title="Open Add Slip in New Window (F2)"
                  className="px-2 py-0.5 bg-[#1662c6] hover:bg-[#1354ab] active:bg-[#0f4691] text-white text-[10px] font-bold rounded shadow-xs cursor-pointer transition-colors"
                >
                  Add (F2)
                </button>
                <button
                  type="button"
                  onClick={() => handleOpenJantriView(selectedTx || undefined)}
                  title="Open Jantri View (F3)"
                  className="px-2 py-0.5 bg-[#d97706] hover:bg-[#b45309] text-white text-[10px] font-bold rounded shadow-xs cursor-pointer transition-colors"
                >
                  Jantri View (F3)
                </button>
              </div>
            </div>
            {/* Sub-header matching Screenshot 1 & 3 */}
            <div className="bg-[#1e3a63] text-white font-semibold text-[11px] grid grid-cols-2 divide-x divide-[#2b4c7e] py-1.5 px-3 flex-shrink-0">
              <div>Number</div>
              <div className="text-right">Amount</div>
            </div>

            {/* Entries Body with Scrollbar */}
            <div className="flex-1 min-h-0 overflow-y-auto divide-y divide-slate-200 pbmax-table-scrollbar">
              {!selectedTx || !selectedTx.entries || selectedTx.entries.length === 0 ? (
                <div className="py-8 text-center text-slate-400 font-medium text-xs">
                  Select a transaction to view slip numbers
                </div>
              ) : (
                selectedTx.entries.map((ent, i) => (
                  <div key={i} className="grid grid-cols-2 py-1.5 px-3 hover:bg-slate-50 font-mono text-xs text-slate-800">
                    <span className="font-bold text-blue-700">{displayNumber(ent)}</span>
                    <span className="text-right font-semibold">{Math.round(bookAmount(ent.amount))}</span>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>

        {/* Bottom Action Bar matching Screenshot 1 & 2 */}
        {/* (on phone these buttons sit in the header card and the Quick Jantri & Tools card) */}
        {!isPhone && (
        <div className={'p-2 sm:p-2.5 bg-[#eaedf2] flex flex-wrap items-center justify-between gap-2 border-t border-slate-300 flex-shrink-0'}>
          {/* Left Buttons */}
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => (selectedShiftId ? setShowKwadaModal(true) : shiftNotChosenToast())}
              className="px-4 py-1.5 bg-[#00897b] hover:bg-[#00796b] text-white font-bold text-xs rounded shadow-xs transition-colors cursor-pointer"
            >
              Kwada Trans
            </button>
            <button
              type="button"
              onClick={() => (selectedShiftId ? setShowAbsPartyModal(true) : shiftNotChosenToast())}
              className="px-4 py-1.5 bg-[#00897b] hover:bg-[#00796b] text-white font-bold text-xs rounded shadow-xs transition-colors cursor-pointer"
            >
              Abs Party
            </button>
          </div>

          {/* Right Buttons */}
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              id="txlist-add-btn"
              onClick={() => handleOpenAddSlipPage()}
              className="px-4 py-1.5 bg-[#1662c6] hover:bg-[#1354ab] active:bg-[#0f4691] text-white font-bold text-xs rounded shadow-xs transition-colors cursor-pointer outline-none focus:ring-2 focus:ring-offset-2 focus:ring-[#1662c6]"
            >
              Add (F2)
            </button>
            <button
              type="button"
              onClick={() => handleOpenJantriView()}
              className="px-4 py-1.5 bg-[#d97706] hover:bg-[#b45309] text-white font-bold text-xs rounded shadow-xs transition-colors cursor-pointer"
            >
              Jantri View (F3)
            </button>
            <button
              type="button"
              onClick={() => (selectedShiftId ? setShowDistributorModal(true) : shiftNotChosenToast())}
              className="px-4 py-1.5 bg-[#00897b] hover:bg-[#00796b] text-white font-bold text-xs rounded shadow-xs transition-colors cursor-pointer"
            >
              Jantri Distributor (F4)
            </button>
            <button
              type="button"
              onClick={() => (selectedShiftId ? setShowHPLModal(true) : shiftNotChosenToast())}
              className="px-4 py-1.5 bg-[#00897b] hover:bg-[#00796b] text-white font-bold text-xs rounded shadow-xs transition-colors cursor-pointer"
            >
              HPL-Jantri
            </button>
            <button
              type="button"
              onClick={() => (selectedShiftId ? setShowMainJantri(true) : shiftNotChosenToast())}
              className="px-4 py-1.5 bg-[#00897b] hover:bg-[#00796b] text-white font-bold text-xs rounded shadow-xs transition-colors cursor-pointer"
            >
              Main Jantri (F7)
            </button>
            <select
              value={listMode}
              onChange={(e) => setListMode(e.target.value as 'ACTIVE' | 'DELETED')}
              className="w-24 px-2.5 py-1.5 bg-[#fde68a] border border-amber-300 rounded text-xs font-bold text-slate-900 cursor-pointer focus:outline-none"
            >
              <option value="ACTIVE">Active</option>
              <option value="DELETED">Deleted</option>
            </select>
          </div>
        </div>
        )}
      </div>

      {/* Modal 1: Add Slip Modal (F2) */}
      {showAddModal && (
        <div {...backdropProps} className="fixed inset-0 bg-black/60 backdrop-blur-xs flex items-center justify-center p-3 z-50 animate-in fade-in duration-150">
          <div className="bg-white rounded-lg shadow-2xl max-w-md w-full overflow-hidden border border-slate-300">
            <div className="bg-[#1f4277] text-white px-4 py-2.5 flex items-center justify-between">
              <h2 className="text-sm font-bold tracking-tight">Add Live Transaction Slip</h2>
              <button
                type="button"
                onClick={() => setShowAddModal(false)}
                className="text-white hover:text-slate-300 transition-colors p-0.5"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <form onSubmit={handleCreateSlip} className="p-4 space-y-3 text-xs">
              <div>
                <label className="block text-slate-700 font-bold mb-1">Party Name</label>
                <select
                  value={addParty}
                  onChange={(e) => setAddParty(e.target.value)}
                  className="w-full px-3 py-1.5 bg-white border border-slate-300 rounded text-xs font-semibold text-slate-900 uppercase focus:outline-none focus:border-blue-500"
                >
                  {partiesList.map(p => (
                    <option key={p.id} value={p.partyName}>{p.partyName}</option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-slate-700 font-bold mb-1">Market Shift</label>
                <select
                  value={addShift}
                  onChange={(e) => setAddShift(parseInt(e.target.value, 10))}
                  className="w-full px-3 py-1.5 bg-white border border-slate-300 rounded text-xs font-semibold text-slate-900 uppercase focus:outline-none focus:border-blue-500"
                >
                  {shifts.map(s => (
                    <option key={s.id} value={s.id}>{s.name} ({s.status})</option>
                  ))}
                </select>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-slate-700 font-bold mb-1">Number (Dara 00-99)</label>
                  <input
                    type="text"
                    required
                    value={addNumber}
                    onChange={(e) => setAddNumber(e.target.value)}
                    placeholder="e.g. 24"
                    maxLength={2}
                    className="w-full px-3 py-1.5 bg-white border border-slate-300 rounded font-mono font-bold text-slate-900 text-xs focus:outline-none focus:border-blue-500"
                  />
                </div>
                <div>
                  <label className="block text-slate-700 font-bold mb-1">Amount (₹)</label>
                  <input
                    type="number"
                    required
                    value={addAmount}
                    onChange={(e) => setAddAmount(e.target.value)}
                    placeholder="e.g. 500"
                    className="w-full px-3 py-1.5 bg-white border border-slate-300 rounded font-mono font-bold text-slate-900 text-xs focus:outline-none focus:border-blue-500"
                  />
                </div>
              </div>

              <div className="flex justify-end gap-2 pt-3 border-t border-slate-200">
                <button
                  type="button"
                  onClick={() => setShowAddModal(false)}
                  className="px-4 py-1.5 text-slate-600 hover:text-slate-900 font-bold text-xs"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="px-6 py-1.5 bg-[#00897b] hover:bg-[#00796b] text-white font-bold rounded text-xs shadow-xs"
                >
                  Save Slip
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Modal 2: Edit Slip Total Modal */}
      {showEditModal && editingTx && (
        <div {...backdropProps} className="fixed inset-0 bg-black/60 backdrop-blur-xs flex items-center justify-center p-3 z-50 animate-in fade-in duration-150">
          <div className="bg-white rounded-lg shadow-2xl max-w-sm w-full overflow-hidden border border-slate-300">
            <div className="bg-[#1f4277] text-white px-4 py-2.5 flex items-center justify-between">
              <h2 className="text-sm font-bold tracking-tight">Edit Total: {editingTx.slipNumber}</h2>
              <button
                type="button"
                onClick={() => setShowEditModal(false)}
                className="text-white hover:text-slate-300 p-0.5"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <form onSubmit={handleSaveEdit} className="p-4 space-y-3 text-xs">
              <div>
                <label className="block text-slate-700 font-bold mb-1">Party</label>
                <input
                  type="text"
                  disabled
                  value={editingTx.partyName}
                  className="w-full px-3 py-1.5 bg-slate-100 border border-slate-300 rounded font-bold text-slate-700 uppercase text-xs"
                />
              </div>
              <div>
                <label className="block text-slate-700 font-bold mb-1">Total Amount (₹)</label>
                <input
                  type="number"
                  required
                  value={editAmount}
                  onChange={(e) => setEditAmount(parseFloat(e.target.value) || 0)}
                  className="w-full px-3 py-1.5 bg-white border border-slate-300 rounded font-mono font-bold text-slate-900 text-xs focus:outline-none focus:border-blue-500"
                />
              </div>
              <div className="flex justify-end gap-2 pt-2 border-t border-slate-200">
                <button
                  type="button"
                  onClick={() => setShowEditModal(false)}
                  className="px-4 py-1.5 text-slate-600 font-bold text-xs"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="px-5 py-1.5 bg-[#1e40af] hover:bg-[#1e3a8a] text-white font-bold text-xs rounded"
                >
                  Save Changes
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Modal 4: Jantri View Modal (F3) matching Screenshot 2 */}
      {showJantriModal && (
        <div {...backdropProps} className="fixed inset-0 bg-black/60 backdrop-blur-xs flex items-center justify-center p-2 sm:p-4 z-50 animate-in fade-in duration-150">
          <div className="bg-[#1b3258] rounded-lg shadow-2xl w-full max-w-5xl overflow-hidden border border-slate-500">
            {/* Header Bar matching Screenshot 2 */}
            <div className="bg-[#1b3258] px-4 py-2.5 flex items-center justify-between border-b border-[#2a4a7a]">
              {/* Left Side: Party Name and Toggles */}
              <div className="flex flex-wrap items-center gap-4 sm:gap-6">
                <h2 className="text-sm sm:text-base font-bold text-white tracking-wide uppercase">
                  {isConsolidated
                    ? selectedTx?.partyName
                      ? `${selectedTx.partyName.toUpperCase()} (CONSOLIDATED)`
                      : 'ALL PARTIES (CONSOLIDATED)'
                    : selectedTx?.partyName?.toUpperCase() || 'DEEPAK GADSANA'}
                </h2>

                <div className="flex items-center gap-4 sm:gap-6">
                  {/* Consolidate Jantri Toggle Switch */}
                  <label className="flex items-center gap-2 cursor-pointer select-none">
                    <button
                      type="button"
                      role="switch"
                      aria-checked={isConsolidated}
                      onClick={() => setIsConsolidated(!isConsolidated)}
                      className={`w-9 h-5 rounded-full p-0.5 transition-colors cursor-pointer flex items-center ${
                        isConsolidated ? 'bg-emerald-500' : 'bg-slate-300'
                      }`}
                    >
                      <div
                        className={`w-4 h-4 bg-white rounded-full shadow-xs transform transition-transform duration-200 ${
                          isConsolidated ? 'translate-x-4' : 'translate-x-0'
                        }`}
                      />
                    </button>
                    <span className="text-xs text-white font-semibold">Consolidate Jantri</span>
                  </label>

                  {/* Cut Consolidate Jantri Toggle Switch */}
                  <label className="flex items-center gap-2 cursor-pointer select-none">
                    <button
                      type="button"
                      role="switch"
                      aria-checked={isCutConsolidated}
                      onClick={() => setIsCutConsolidated(!isCutConsolidated)}
                      className={`w-9 h-5 rounded-full p-0.5 transition-colors cursor-pointer flex items-center ${
                        isCutConsolidated ? 'bg-emerald-500' : 'bg-slate-300'
                      }`}
                    >
                      <div
                        className={`w-4 h-4 bg-white rounded-full shadow-xs transform transition-transform duration-200 ${
                          isCutConsolidated ? 'translate-x-4' : 'translate-x-0'
                        }`}
                      />
                    </button>
                    <span className="text-xs text-white font-semibold">Cut Consolidate Jantri</span>
                  </label>
                </div>
              </div>

              {/* Close Button */}
              <button
                type="button"
                onClick={() => setShowJantriModal(false)}
                className="text-slate-300 hover:text-white transition-colors p-1 cursor-pointer"
                title="Close (Esc)"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            {/* Matrix Table matching Screenshot 2 */}
            <div className="bg-white p-2 sm:p-3 overflow-x-auto">
              <table className="w-full border-collapse text-xs font-mono select-none table-fixed">
                <thead className="bg-[#152847] text-white">
                  <tr>
                    {Array.from({ length: 10 }, (_, i) => (
                      <th
                        key={i + 1}
                        className="py-1.5 sm:py-2 text-center text-xs font-bold border border-[#2b446f] w-[9.09%]"
                      >
                        {i + 1}
                      </th>
                    ))}
                    <th className="py-1.5 sm:py-2 text-center text-xs font-bold border border-[#2b446f] w-[9.09%]">
                      Total
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {/* 10 Number Rows (1 - 100) */}
                  {Array.from({ length: 10 }, (_, r) => {
                    const rowTotal = getRowTotal(r);
                    return (
                      <tr key={r} className="hover:bg-slate-50/70">
                        {Array.from({ length: 10 }, (_, c) => {
                          const num = r * 10 + (c + 1);
                          const amt = getAmountForNum(num);
                          return (
                            <td
                              key={num}
                              className="relative h-8 sm:h-9 bg-white border border-slate-300 text-right px-0.5 sm:px-1.5 align-top sm:align-middle"
                            >
                              <span className="block w-fit mt-0.5 sm:mt-0 sm:absolute sm:top-0.5 sm:left-0.5 text-[9px] font-bold px-1 rounded-xs bg-[#fef9c3] text-[#854d0e] leading-tight select-none">
                                {num}
                              </span>
                              {amt > 0 ? (
                                <span className="block sm:inline leading-tight font-bold text-[11px] sm:text-[13px] text-slate-900 font-mono">
                                  {amt.toLocaleString('en-IN')}
                                </span>
                              ) : null}
                            </td>
                          );
                        })}
                        {/* Row Total */}
                        <td className="text-center font-bold text-slate-900 bg-white border border-slate-300 text-xs sm:text-[13px] font-mono">
                          {rowTotal > 0 ? rowTotal.toLocaleString('en-IN') : 0}
                        </td>
                      </tr>
                    );
                  })}

                  {/* Row 11: Column Totals Row */}
                  <tr className="bg-[#152847] text-white font-bold font-mono text-center text-xs sm:text-[13px]">
                    {Array.from({ length: 10 }, (_, c) => {
                      const colTotal = getColTotal(c + 1);
                      return (
                        <td key={c + 1} className="py-1.5 sm:py-2 border border-[#2b446f]">
                          {colTotal > 0 ? colTotal.toLocaleString('en-IN') : 0}
                        </td>
                      );
                    })}
                    {/* Sum of all numbers */}
                    <td className="py-1.5 sm:py-2 border border-[#2b446f]">
                      {numbersTotal > 0 ? numbersTotal.toLocaleString('en-IN') : 0}
                    </td>
                  </tr>

                  {/* Row 12: Bahar Haruf (B1 - B0) */}
                  <tr className="hover:bg-slate-50/70">
                    {Array.from({ length: 10 }, (_, c) => {
                      const digit = c + 1 === 10 ? 0 : c + 1;
                      const badgeLabel = `B${digit}`;
                      const bAmt = getAmountForBahar(digit);
                      return (
                        <td
                          key={badgeLabel}
                          className="relative h-8 sm:h-9 bg-white border border-slate-300 text-right px-0.5 sm:px-1.5 align-top sm:align-middle"
                        >
                          <span className="block w-fit mt-0.5 sm:mt-0 sm:absolute sm:top-0.5 sm:left-0.5 text-[9px] font-bold px-1 rounded-xs bg-[#fef9c3] text-[#854d0e] leading-tight select-none">
                            {badgeLabel}
                          </span>
                          {bAmt > 0 ? (
                            <span className="block sm:inline leading-tight font-bold text-[11px] sm:text-[13px] text-slate-900 font-mono">
                              {bAmt.toLocaleString('en-IN')}
                            </span>
                          ) : null}
                        </td>
                      );
                    })}
                    {/* Bahar Haruf Total */}
                    <td className="text-center font-bold text-slate-900 bg-white border border-slate-300 text-xs sm:text-[13px] font-mono">
                      {baharTotal > 0 ? baharTotal.toLocaleString('en-IN') : 0}
                    </td>
                  </tr>

                  {/* Row 13: Andar Haruf (A1 - A0) */}
                  <tr className="hover:bg-slate-50/70">
                    {Array.from({ length: 10 }, (_, c) => {
                      const digit = c + 1 === 10 ? 0 : c + 1;
                      const badgeLabel = `A${digit}`;
                      const aAmt = getAmountForAndar(digit);
                      return (
                        <td
                          key={badgeLabel}
                          className="relative h-8 sm:h-9 bg-white border border-slate-300 text-right px-0.5 sm:px-1.5 align-top sm:align-middle"
                        >
                          <span className="block w-fit mt-0.5 sm:mt-0 sm:absolute sm:top-0.5 sm:left-0.5 text-[9px] font-bold px-1 rounded-xs bg-[#fef9c3] text-[#854d0e] leading-tight select-none">
                            {badgeLabel}
                          </span>
                          {aAmt > 0 ? (
                            <span className="block sm:inline leading-tight font-bold text-[11px] sm:text-[13px] text-slate-900 font-mono">
                              {aAmt.toLocaleString('en-IN')}
                            </span>
                          ) : null}
                        </td>
                      );
                    })}
                    {/* Andar Haruf Total */}
                    <td className="text-center font-bold text-slate-900 bg-white border border-slate-300 text-xs sm:text-[13px] font-mono">
                      {andarTotal > 0 ? andarTotal.toLocaleString('en-IN') : 0}
                    </td>
                  </tr>

                  {/* Row 14: Grand Total Row */}
                  <tr className="bg-[#152847] text-white font-bold text-xs sm:text-[13px]">
                    {Array.from({ length: 9 }, (_, i) => (
                      <td key={i} className="py-1.5 sm:py-2 text-center border border-[#2b446f]">
                        -
                      </td>
                    ))}
                    <td className="py-1 sm:py-2 text-center border border-[#2b446f] font-bold text-[8.5px] sm:text-[13px] leading-tight whitespace-normal sm:whitespace-nowrap">
                      Grand Total
                    </td>
                    <td className="py-1.5 sm:py-2 text-center border border-[#2b446f] font-mono font-bold">
                      {grandTotal > 0 ? grandTotal.toLocaleString('en-IN') : 0}
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* Modal 5: Kwada Transaction — live layout: Amount / Count / Find in one row, then
          Sr | Party | Amount (the party's sale). Opens on Amount; Enter: Amount -> Count -> Find. */}
      {showKwadaModal && (
        <div {...backdropProps} className="fixed inset-0 bg-black/60 backdrop-blur-xs flex items-center justify-center p-3 z-50 animate-in fade-in duration-150">
          <div className="bg-white rounded-lg shadow-2xl max-w-lg w-full overflow-hidden border border-slate-300 flex flex-col max-h-[85vh]">
            <div className="bg-[#24497e] text-white px-4 py-3 flex items-center justify-between">
              <h2 className="text-sm font-bold tracking-tight">Kwada Transaction</h2>
              <button
                type="button"
                onClick={() => setShowKwadaModal(false)}
                className="text-white hover:text-slate-200 p-0.5"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <form
              onSubmit={(e) => { e.preventDefault(); handleKwadaFind(); }}
              className="px-3 py-2.5 flex flex-wrap items-center gap-3 text-xs border-b border-slate-200"
            >
              <span className="text-slate-700 font-semibold">Amount</span>
              <input
                id="txl-kwada-amount"
                type="number"
                value={kwadaAmount}
                onChange={(e) => setKwadaAmount(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key !== 'Enter') return;
                  e.preventDefault();
                  const el = document.getElementById('txl-kwada-count') as HTMLInputElement | null;
                  el?.focus();
                  el?.select();
                }}
                placeholder="AMOUNT"
                className="w-28 px-2.5 py-1.5 bg-white border border-slate-300 rounded text-xs font-semibold text-slate-900 placeholder:text-slate-300 focus:outline-none focus:bg-[#fef08a] focus:border-amber-300"
              />
              <span className="text-slate-700 font-semibold">Count</span>
              <input
                id="txl-kwada-count"
                type="number"
                value={kwadaCount}
                onChange={(e) => setKwadaCount(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key !== 'Enter') return;
                  e.preventDefault();
                  document.getElementById('txl-kwada-find')?.focus();
                }}
                placeholder="COUNT"
                className="w-16 px-2 py-1.5 bg-white border border-slate-300 rounded text-xs font-semibold text-slate-900 placeholder:text-slate-300 focus:outline-none focus:bg-[#fef08a] focus:border-amber-300"
              />
              <button
                id="txl-kwada-find"
                type="submit"
                disabled={kwadaLoading}
                className="px-5 py-1.5 bg-[#1662c6] hover:bg-[#1354ab] active:bg-[#0f4691] text-white font-bold text-xs rounded shadow-xs transition-colors disabled:opacity-60 cursor-pointer focus:outline-none focus:ring-2 focus:ring-offset-1 focus:ring-[#1662c6] inline-flex items-center gap-1.5"
              >
                Find
                {kwadaLoading && <span className="inline-block h-3 w-3 rounded-full border-2 border-white border-t-transparent animate-spin" />}
              </button>
            </form>
            <div className="overflow-y-auto min-h-[420px] p-1 pbmax-table-scrollbar">
              <table className="w-full text-left text-xs border-collapse">
                <thead className="sticky top-0">
                  <tr className="bg-[#152847] text-white font-bold text-[11px]">
                    <th className="py-2.5 px-3 w-12 border-r border-[#223b63]">Sr</th>
                    <th className="py-2.5 px-3 border-r border-[#223b63]">Party</th>
                    <th className="py-2.5 px-3 w-20 text-right">Amount</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {kwadaResults.map((r) => (
                    <tr key={r.partyId} className="hover:bg-slate-50 even:bg-slate-50/60">
                      <td className="py-1.5 px-3 font-semibold text-slate-600 border-r border-slate-100">{r.sr}</td>
                      <td className="py-1.5 px-3 font-bold uppercase text-slate-700 border-r border-slate-100">{r.party}</td>
                      <td className="py-1.5 px-3 text-right font-bold text-slate-700">{Math.round(r.amount)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* Modal 6: Party Not Working (Abs Party) Modal — matching live reference */}
      {showAbsPartyModal && (
        <div {...backdropProps} className="fixed inset-0 bg-black/60 backdrop-blur-xs flex items-center justify-center p-3 z-50 animate-in fade-in duration-150">
          <div className="bg-white rounded-lg shadow-2xl max-w-lg w-full overflow-hidden border border-slate-300">
            <div className="bg-[#24497e] text-white px-4 py-3 flex items-center justify-between">
              <h2 className="text-sm sm:text-base font-bold tracking-tight">Party Not Working</h2>
              <button
                type="button"
                onClick={() => setShowAbsPartyModal(false)}
                className="text-white hover:text-slate-200 p-0.5"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="p-1 text-xs">
              <div className="overflow-y-auto h-[555px] max-h-[75vh] pbmax-table-scrollbar">
                <table className="w-full text-left text-xs border-collapse">
                  <thead className="sticky top-0">
                    <tr className="bg-[#152847] text-white font-bold text-xs">
                      <th className="py-3 px-3 w-12 border-r border-[#223b63]">Sr</th>
                      <th className="py-3 px-3 border-r border-[#223b63]">Party</th>
                      <th className="py-3 px-3 w-24 text-center border-r border-[#223b63]">Mobile</th>
                      <th className="py-3 px-3 w-20 text-center">Work</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {absentPartiesLoading ? (
                      <tr>
                        <td colSpan={4} className="py-6 text-center text-slate-400">Loading...</td>
                      </tr>
                    ) : absentParties.length === 0 ? (
                      <tr>
                        <td colSpan={4} className="py-6 text-center text-slate-400">Record not avaliable!</td>
                      </tr>
                    ) : (
                      absentParties.map((p) => (
                        <tr key={p.id} className="hover:bg-slate-50 even:bg-slate-50/60">
                          <td className="py-2.5 px-3 font-semibold text-slate-700 border-r border-slate-100">{p.sr}</td>
                          <td className="py-2.5 px-3 font-bold uppercase text-slate-700 border-r border-slate-100">{p.party}</td>
                          <td className="py-2.5 px-3 text-center font-semibold text-slate-700 border-r border-slate-100">{p.mobile}</td>
                          <td className="py-2.5 px-3 text-center font-semibold text-slate-700">{p.work}</td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Modal 7: Distributor Wise Jantri (F4) — live layout: Distributor dropdown (every
          Distributor-group ledger, first one picked and loaded on open) + Submit, and the
          jantri grid always shown (0s when empty). Submit with nothing for that distributor's
          parties: "Message — Record not avaliable!". Enter on the dropdown submits. */}
      {showDistributorModal && (() => {
        const head = 'bg-[#152847] text-white font-bold text-xs sm:text-sm border border-[#223b63]';
        const cellBox = 'relative h-8 bg-white border border-slate-300 text-right px-1.5 align-middle';
        const badge = 'absolute top-0.5 left-0.5 text-[9px] font-bold px-1 rounded-xs bg-[#fde68a] text-[#713f12] leading-tight select-none';
        const amt = (v: number) => (v > 0 ? <span className="font-bold text-[13px] text-slate-900 font-mono">{Math.round(v)}</span> : null);
        const numbersTotal = Array.from({ length: 100 }, (_, i) => getDistributorAmountForNum(i + 1)).reduce((a, b) => a + b, 0);
        const sideTotal = (side: 'andar' | 'bahar') => Array.from({ length: 10 }, (_, d) => getDistributorHaruf(d)[side]).reduce((a, b) => a + b, 0);
        const harufRow = (side: 'A' | 'B') => (
          <tr>
            {Array.from({ length: 10 }, (_, c) => {
              const digit = c + 1 === 10 ? 0 : c + 1;
              const h = getDistributorHaruf(digit);
              return (
                <td key={digit} className={cellBox}>
                  <span className={badge}>{side}{digit}</span>
                  {amt(side === 'A' ? h.andar : h.bahar)}
                </td>
              );
            })}
            <td className={`${head} text-right px-2`}>{Math.round(sideTotal(side === 'A' ? 'andar' : 'bahar'))}</td>
          </tr>
        );
        return (
          <div {...backdropProps} className="fixed inset-0 bg-black/60 backdrop-blur-xs flex items-center justify-center p-2 sm:p-4 z-50 animate-in fade-in duration-150">
            <div className="bg-white rounded-lg shadow-2xl w-full max-w-5xl overflow-hidden border border-slate-300 max-h-[95vh] flex flex-col">
              <div className="bg-[#24497e] text-white px-4 py-3 flex items-center justify-between">
                <h2 className="text-sm sm:text-base font-bold tracking-tight">Distributor Wise Jantri</h2>
                <button
                  type="button"
                  onClick={() => setShowDistributorModal(false)}
                  className="text-white hover:text-slate-200 p-0.5"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
              <form
                onSubmit={(e) => { e.preventDefault(); handleSubmitDistributorJantri(); }}
                className="px-3 py-2 flex flex-wrap items-center gap-4 text-xs"
              >
                <span className="text-slate-600 font-semibold w-28">Distributor</span>
                <select
                  id="txl-distributor-select"
                  value={selectedDistributorId}
                  onChange={(e) => setSelectedDistributorId(e.target.value ? parseInt(e.target.value, 10) : '')}
                  onKeyDown={(e) => {
                    if (e.key !== 'Enter') return;
                    e.preventDefault();
                    handleSubmitDistributorJantri();
                  }}
                  className="w-44 px-2.5 py-1.5 bg-white border border-slate-300 rounded text-xs font-bold text-slate-800 uppercase focus:outline-none focus:bg-[#fde68a] focus:border-amber-300"
                >
                  {distributorOptions.length === 0 && <option value="">-- NO DISTRIBUTOR --</option>}
                  {distributorOptions.map((d) => (
                    <option key={d.id} value={d.id}>{d.partyName}</option>
                  ))}
                </select>
                <button
                  type="submit"
                  disabled={distributorJantriLoading}
                  className="px-4 py-1.5 bg-[#1662c6] hover:bg-[#1354ab] text-white font-bold text-xs rounded shadow-xs disabled:opacity-70 focus:outline-none focus:ring-2 focus:ring-offset-1 focus:ring-[#1662c6] inline-flex items-center gap-1.5"
                >
                  Submit
                  {distributorJantriLoading && <span className="inline-block h-3 w-3 rounded-full border-2 border-white border-t-transparent animate-spin" />}
                </button>
              </form>
              <div className="overflow-auto px-1 pb-1">
                <table className="w-full border-collapse table-fixed">
                  <thead>
                    <tr>
                      {Array.from({ length: 10 }, (_, c) => (
                        <th key={c} className={`${head} py-1.5`}>{c + 1}</th>
                      ))}
                      <th className={`${head} py-1.5 w-28`}>Total</th>
                    </tr>
                  </thead>
                  <tbody>
                    {Array.from({ length: 10 }, (_, r) => {
                      const rowTotal = Array.from({ length: 10 }, (_, c) => getDistributorAmountForNum(r * 10 + c + 1)).reduce((a, b) => a + b, 0);
                      return (
                        <tr key={r}>
                          {Array.from({ length: 10 }, (_, c) => {
                            const n = r * 10 + c + 1;
                            return (
                              <td key={n} className={cellBox}>
                                <span className={badge}>{n}</span>
                                {amt(getDistributorAmountForNum(n))}
                              </td>
                            );
                          })}
                          <td className={`${head} text-right px-2`}>{Math.round(rowTotal)}</td>
                        </tr>
                      );
                    })}
                    <tr>
                      {Array.from({ length: 10 }, (_, c) => {
                        const colTotal = Array.from({ length: 10 }, (_, r) => getDistributorAmountForNum(r * 10 + c + 1)).reduce((a, b) => a + b, 0);
                        return <td key={c} className={`${head} text-right px-2 py-1`}>{Math.round(colTotal)}</td>;
                      })}
                      <td className={`${head} text-right px-2`}>{Math.round(numbersTotal)}</td>
                    </tr>
                    {harufRow('B')}
                    {harufRow('A')}
                    <tr>
                      {Array.from({ length: 9 }, (_, c) => (
                        <td key={c} className={`${head} text-right px-2 py-1`}>-</td>
                      ))}
                      <td className={`${head} text-right px-2`}>Grand Total</td>
                      <td className={`${head} text-right px-2`}>{Math.round(distributorGrandTotal).toLocaleString('en-IN')}</td>
                    </tr>
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        );
      })()}

      {/* Modal 8: HPL - JANTRI (live): the shift's jantri at each party's rate, with Party /
          Amount Less / Less %age filters applied on Submit */}
      <HplJantriModal
        open={showHPLModal}
        onClose={() => setShowHPLModal(false)}
        shiftId={selectedShiftId}
        shiftName={shifts.find(sh => String(sh.id) === selectedShiftId)?.name || ''}
        date={dateStr}
        parties={partiesList}
      />
      {/* Modal 9: MAIN JANTRI (F7) — Commission + Hissa off, rounded to 50, loads on open */}
      <HplJantriModal
        variant="main"
        open={showMainJantri}
        onClose={() => setShowMainJantri(false)}
        shiftId={selectedShiftId}
        shiftName={shifts.find(sh => String(sh.id) === selectedShiftId)?.name || ''}
        date={dateStr}
        parties={partiesList}
      />
      <CopyTransactionsModal
        tx={copyTx}
        shifts={shifts}
        onClose={() => setCopyTx(null)}
        onCopied={fetchTransactions}
      />
    </div>
  );
};
