import React, { useState, useEffect, useMemo, useRef, useLayoutEffect } from 'react';
import { ShiftDto, UserSession, LedgerDto } from '@pb/types';
import { apiRequest } from '../api/client.js';
import { displayNumber } from '../utils/entryDisplay.js';
import { X, Search as SearchIcon, CheckCircle2, LayoutGrid, Users } from 'lucide-react';
import { toast } from 'react-toastify';
import { TransactionItem } from './TransactionListPage.js';
import { JantriViewModal } from '../components/JantriViewModal.js';
import { MistakeActionModal } from '../components/MistakeActionModal.js';
import { DateDMYInput } from '../components/DateDMYInput.js';
import { isTallyOperatorRole } from '../config/roleAccess.js';
import { useDeclaredNumber } from '../utils/declaredHighlight.js';

interface TransactionAuditPageProps {
  shifts?: ShiftDto[];
  user?: UserSession | null;
  onNavigate?: (page: string) => void;
  isDeclareMode?: boolean;
  // Declare Dara Audit page: Declare Trans-Audit plus the Open (O-Dara / O-Akhar) + Entry filters
  isDaraAudit?: boolean;
}

function formatAuditDateTime(dateVal: any): string {
  if (!dateVal) return '-';
  const d = new Date(dateVal);
  if (isNaN(d.getTime())) return String(dateVal);
  const day = String(d.getDate()).padStart(2, '0');
  let hours = d.getHours();
  const minutes = String(d.getMinutes()).padStart(2, '0');
  const ampm = hours >= 12 ? 'PM' : 'AM';
  hours = hours % 12 || 12;
  const hh = String(hours).padStart(2, '0');
  return `${day} - ${hh}:${minutes} ${ampm}`;
}

export const TransactionAuditPage: React.FC<TransactionAuditPageProps> = ({
  shifts = [],
  user,
  onNavigate,
  isDeclareMode = false,
  isDaraAudit = false,
}) => {
  const [list, setList] = useState<TransactionItem[]>([]);
  const [loading, setLoading] = useState(false);
  // Page opens with the cursor on the Shift dropdown
  useEffect(() => {
    const id = requestAnimationFrame(() => document.getElementById('audit-shift')?.focus());
    return () => cancelAnimationFrame(id);
  }, []);
  const [searchParty, setSearchParty] = useState('');
  const [selectedStatus, setSelectedStatus] = useState('NOT-AUDIT');
  
  // Filter shifts based on mode (Declare Trans-Audit shows declared/audited shifts; Live Trans-Audit shows open shifts)
  const availableShifts = useMemo(() => {
    // Only active shifts belong in this dropdown — a disabled shift (Shift Manage's
    // Enable/Disable tab) shouldn't still be selectable here.
    const activeOnly = shifts.filter(s => s.isActive !== false);
    const base = activeOnly.length > 0 ? activeOnly : shifts;
    if (isDeclareMode) {
      // Declare Trans-Audit lists every active shift, so an old Date can be checked for any
      // shift — once a new day opens the shifts read undeclared again, and a declared-only
      // list left the dropdown empty (live 19-11: "-- ALL SHIFT --" alone). Which slips show
      // is still limited to declared cycles (declaredShiftIds / fetchTransactions below).
      return base;
    } else {
      const live = base.filter(s => !s.declaredNumber && s.status !== 'DECLARED' && s.status !== 'AUDITED');
      return live.length > 0 ? live : base;
    }
  }, [shifts, isDeclareMode, user?.roleName]);

  // Shifts whose current cycle is declared (the old dropdown rule). TALLY OPERATOR (live) sees
  // every active shift's slips for the Date, declared or not.
  const declaredShiftIds = useMemo(() => {
    const activeOnly = shifts.filter(s => s.isActive !== false);
    const base = activeOnly.length > 0 ? activeOnly : shifts;
    const list = isTallyOperatorRole(user?.roleName)
      ? base
      : base.filter(s => !!s.declaredNumber || s.status === 'DECLARED' || s.status === 'AUDITED');
    return new Set(list.map(s => s.id));
  }, [shifts, user?.roleName]);

  // Both pages open on "-- ALL SHIFT --" (live). Declare Trans-Audit then lists every
  // declared shift's slips for its Date; a chosen shift narrows it to that one.
  const [selectedShiftId, setSelectedShiftId] = useState<string>('');
  // Declare Trans-Audit's Date (DD / MM / YYYY, today by default) — the day whose declared
  // slips are listed, the same way Live Trans-Audit pins its search to a day
  const [declareDate, setDeclareDate] = useState<string>(() => {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  });

  // Sync selectedShiftId when available shifts or mode change
  useEffect(() => {
    if (isDeclareMode) {
      // A chosen shift that is no longer declared falls back to "-- ALL SHIFT --"
      if (selectedShiftId && !availableShifts.some(s => String(s.id) === String(selectedShiftId))) {
        setSelectedShiftId('');
      }
    }
  }, [availableShifts, isDeclareMode]);

  // Selected shift details and date formatting
  const activeShiftObj = shifts.find(s => String(s.id) === String(selectedShiftId));
  const formattedDateStr = useMemo(() => {
    if (activeShiftObj?.openDate) {
      const parts = activeShiftObj.openDate.split('-');
      if (parts.length === 3) {
        return `${parts[2]} / ${parts[1]} / ${parts[0]}`;
      }
      return activeShiftObj.openDate;
    }
    const d = new Date();
    return `${String(d.getDate()).padStart(2, '0')} / ${String(d.getMonth() + 1).padStart(2, '0')} / ${d.getFullYear()}`;
  }, [activeShiftObj]);

  // Selected transaction for right-hand panel
  const [selectedTx, setSelectedTx] = useState<TransactionItem | null>(null);

  // Modals
  const [showViewModal, setShowViewModal] = useState(false);
  const [viewingTx, setViewingTx] = useState<TransactionItem | null>(null);
  const [showJantriModal, setShowJantriModal] = useState(false);
  const [showPartyWiseModal, setShowPartyWiseModal] = useState(false);
  // Mistake button opens MistakeActionModal (confirm → mistake text); OK on the text step
  // saves.
  const [mistakeTxId, setMistakeTxId] = useState<number | null>(null);
  // Declare Trans-Audit "Party Wise" rows: merged row id (its first slip's id) -> every slip id
  const groupIdsRef = useRef<Record<number, number[]>>({});

  // Live Trans-Audit reports on TODAY only. The live page carries no date control, yet its
  // request still pins the day — its form data reads ShiftId 84 / ShiftDate 2026-09-23, the
  // current date — and the rows it draws are all from that day. Without this the local page
  // was asking for the shift with no date at all and getting every cycle's slips back.
  //
  // Read at fetch time rather than held in state, so a tab left open across midnight starts
  // reporting on the new day by itself.
  const currentDateStr = () => {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  };

  // Live Trans-Audit only loads on Search (F5). The filters that search ran with are kept
  // here so a Valid/Mistake click refreshes the same result set even if the dropdowns were
  // changed afterwards without searching again.
  const appliedFiltersRef = useRef<{ shiftId: string; search: string; status: string } | null>(null);

  const fetchTransactions = async (
    filters: { shiftId: string; search: string; status: string } = {
      shiftId: selectedShiftId,
      search: searchParty,
      status: selectedStatus,
    }
  ) => {
    // Live page: with "-- ALL SHIFT --" the search returns no rows at all (the live grid
    // stays empty with a 0 total), so no request is made and the grid is cleared.
    if (!isDeclareMode) {
      appliedFiltersRef.current = filters;
      if (!filters.shiftId) {
        setList([]);
        setSelectedTx(null);
        return;
      }
    }
    setLoading(true);
    try {
      const params = new URLSearchParams();
      if (filters.shiftId) params.append('shiftId', filters.shiftId);
      // Live mode only. Declare Trans-Audit runs off the same component and is normally used
      // on already-declared cycles, which are often past days — pinning it to today would
      // empty that page, so its behaviour is left exactly as it was.
      if (!isDeclareMode) params.append('date', currentDateStr());
      // Declare Trans-Audit: the day picked in its Date box
      if (isDeclareMode && declareDate) params.append('date', declareDate);
      if (filters.search.trim()) {
        params.append('search', filters.search.trim());
        // party names starting with the typed text (live: "G" -> GUPTA RJ, GUDDU, GANDHI …)
        params.append('searchMode', 'START_WITH');
      }
      if (filters.status && filters.status !== 'ALL') params.append('auditStatus', filters.status);

      // Declare Trans-Audit with no declared shift at all: nothing to list
      if (isDeclareMode && availableShifts.length === 0) {
        setList([]);
        setSelectedTx(null);
        return;
      }

      const res = await apiRequest<TransactionItem[]>(`/transactions?${params.toString()}`);
      if (res.data) {
        // Declare Trans-Audit shows declared cycles' slips only: a past Date's cycles are
        // closed, so every shift's slips show; on today only the shifts already declared
        // (an undeclared shift's live slips are left out, as before).
        const isPastDate = !!declareDate && declareDate < currentDateStr();
        const rows = isDeclareMode && !isPastDate
          ? res.data.filter(t => declaredShiftIds.has(t.shiftId))
          : res.data;
        setList(rows);
        if (rows.length > 0) {
          // Keep current selection or default to first
          if (!selectedTx || !rows.some(t => t.id === selectedTx.id)) {
            setSelectedTx(rows[0]);
          }
        } else {
          setSelectedTx(null);
        }
      }
    } catch (err) {
      console.warn('Failed to load audit transactions:', err);
    } finally {
      setLoading(false);
    }
  };

  // Declare Trans-Audit keeps reloading as its filters change. Live Trans-Audit does not:
  // it opens empty and only loads when Search (F5) is pressed with a shift selected.
  useEffect(() => {
    if (isDeclareMode) fetchTransactions();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedShiftId, selectedStatus, isDeclareMode, declareDate, availableShifts.length, declaredShiftIds.size]);

  // Refresh after an audit action with the filters of the last search (live), or the
  // current filters (declare, which always reflects its dropdowns).
  const refreshAfterAction = () => {
    if (!isDeclareMode && appliedFiltersRef.current) {
      fetchTransactions(appliedFiltersRef.current);
    } else if (isDeclareMode) {
      fetchTransactions();
    }
  };

  // Party list for the SEARCH PARTY suggestions (Live and Declare Trans-Audit both, as live)
  // — ledger names from the DB.
  const [parties, setParties] = useState<LedgerDto[]>([]);
  const [showPartyList, setShowPartyList] = useState(false);
  const [partyHighlight, setPartyHighlight] = useState(0);
  const partyListRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    apiRequest<LedgerDto[]>('/ledgers')
      .then(res => { if (res.data) setParties(res.data); })
      .catch(err => console.warn('Failed to load parties:', err));
  }, []);

  // Live suggestions list parties whose name starts with the typed text, alphabetically.
  const partySuggestions = useMemo(() => {
    const term = searchParty.trim().toUpperCase();
    if (!term) return [];
    return parties
      .filter(p => (p.partyName || '').toUpperCase().startsWith(term))
      .sort((a, b) => a.partyName.localeCompare(b.partyName));
  }, [parties, searchParty]);

  useEffect(() => {
    setPartyHighlight(0);
  }, [searchParty]);

  // Keep the highlighted suggestion scrolled into view while arrowing through the list.
  useEffect(() => {
    const el = partyListRef.current?.children[partyHighlight] as HTMLElement | undefined;
    el?.scrollIntoView({ block: 'nearest' });
  }, [partyHighlight]);

  const pickParty = (name: string) => {
    setSearchParty(name);
    setShowPartyList(false);
  };

  // Filter bar Enter flow (as live): Shift -> Search Party -> Status -> Search (F5) highlighted,
  // whose own Enter runs the search. Up/Down change the Shift / Status as usual for a select.
  const focusAuditField = (id: string) => {
    const el = document.getElementById(id) as HTMLElement | null;
    el?.focus();
    if (el instanceof HTMLInputElement) el.select();
  };

  const handlePartyKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (!showPartyList || partySuggestions.length === 0) {
      // No suggestion list open: Enter moves on to Status
      if (e.key === 'Enter') {
        e.preventDefault();
        focusAuditField('audit-status');
      }
      return;
    }
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setPartyHighlight(h => Math.min(h + 1, partySuggestions.length - 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setPartyHighlight(h => Math.max(h - 1, 0));
    } else if (e.key === 'Enter') {
      // Enter picks the highlighted party instead of submitting the search.
      e.preventDefault();
      const p = partySuggestions[partyHighlight];
      if (p) pickParty(p.partyName);
      focusAuditField('audit-status');
    } else if (e.key === 'Escape') {
      setShowPartyList(false);
    }
  };

  // Keyboard Shortcuts: F5 -> Search Refresh, F3 -> Jantri View
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      // While the Mistake popup is up, F5/F3 must not reload the list or open Jantri behind it.
      if (mistakeTxId !== null) return;
      if (e.key === 'F5') {
        e.preventDefault();
        fetchTransactions();
      }
      if (e.key === 'F3' || e.key === 'F1') {
        e.preventDefault();
        setShowJantriModal(true);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [selectedShiftId, searchParty, selectedStatus, mistakeTxId]);

  const handleSearchSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    fetchTransactions();
  };

  const handleAuditAction = async (txId: number, status: 'VALID' | 'MISTAKE', mistakeRemark?: string) => {
    try {
      // A Party Wise row (Declare Trans-Audit) stands for all of that party's slips: audit each
      const ids = groupIdsRef.current[txId] || [txId];
      for (const id of ids) {
        await apiRequest(`/transactions/${id}/audit`, {
          method: 'PATCH',
          body: JSON.stringify({ auditStatus: status, mistakeRemark }),
        });
      }
      if (status === 'MISTAKE') {
        toast.success(
          <div>
            <div className="font-bold text-base">Message</div>
            <div className="text-sm mt-0.5">Audit (MISTAKE) has been updated successfully!</div>
          </div>,
          { toastId: `audit-mistake-${txId}` }
        );
      }
      refreshAfterAction();
    } catch (err: any) {
      alert(err.message || 'Audit action failed');
    }
  };

  // Declare Trans-Audit: each slip's O-Dara / O-Akhar — the amount it played on the shift's
  // declared result for the picked day, by the Daily Report's rule (Dara on the number, Andar
  // on its tens digit, Bahar on its units digit), so a party's slips add up to its O-Dara /
  // O-Akhar on the Daily Report for that shift and date. Blank while the day is undeclared.
  const declaredNum = useDeclaredNumber(isDeclareMode ? selectedShiftId : null, isDeclareMode ? declareDate : null);
  // Each listed shift's own declared number for the Date, so "-- ALL SHIFT --" works out O-Dara /
  // O-Akhar per slip too (one shift's number can't be used for another's slips).
  const [declaredByShift, setDeclaredByShift] = useState<Record<number, string | null>>({});
  useEffect(() => {
    if (!isDeclareMode || !declareDate) { setDeclaredByShift({}); return; }
    const ids = Array.from(new Set(list.map(t => t.shiftId))).filter(id => id && !(id in declaredByShift));
    if (ids.length === 0) return;
    let alive = true;
    Promise.all(ids.map(id =>
      apiRequest<{ declaredNumber: string | null }>(`/transactions/collection?${new URLSearchParams({ shiftId: String(id), date: declareDate, declaredOnly: 'true' }).toString()}`)
        .then(res => [id, res.data?.declaredNumber ?? null] as const)
        .catch(() => [id, null] as const)
    )).then(pairs => {
      if (!alive) return;
      setDeclaredByShift(prev => { const next = { ...prev }; for (const [id, n] of pairs) next[id] = n; return next; });
    });
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [list, isDeclareMode, declareDate]);
  // a new Date starts the per-shift numbers afresh
  useEffect(() => { setDeclaredByShift({}); }, [declareDate]);

  const openOf = (tx: TransactionItem): { oDara: number; oAkhar: number } => {
    // A Party Wise row can span shifts (each with its own result): sum its slips' own figures
    const memberIds = groupIdsRef.current[tx.id];
    if (memberIds && memberIds.length > 1) {
      return memberIds.reduce((t, id) => {
        const s = list.find(x => x.id === id);
        if (!s) return t;
        const o = slipOpenOf(s);
        return { oDara: t.oDara + o.oDara, oAkhar: t.oAkhar + o.oAkhar };
      }, { oDara: 0, oAkhar: 0 });
    }
    return slipOpenOf(tx);
  };
  // one slip's O-Dara / O-Akhar on its own shift's declared number
  const slipOpenOf = (tx: TransactionItem) => {
    let oDara = 0, oAkhar = 0;
    const num = declaredByShift[tx.shiftId] ?? (String(tx.shiftId) === String(selectedShiftId) ? declaredNum : null);
    if (!num) return { oDara, oAkhar };
    for (const e of tx.entries || []) {
      const amt = Number(e.amount) || 0;
      if (e.entryType === 'DARA') { if (e.numberValue === num) oDara += amt; }
      else if (e.entryType === 'HARUF_ANDAR') { if (e.numberValue === num[0]) oAkhar += amt; }
      else if (e.entryType === 'HARUF_BAHAR') { if (e.numberValue === num[1]) oAkhar += amt; }
    }
    return { oDara, oAkhar };
  };

  // Declare Trans-Audit's O-Dara / O-Akhar filter: "O-DARA - O-AKHAR" (default) lists only the
  // slips that played the declared result (O-Dara or O-Akhar not 0); "ALL" lists every slip as
  // before. Live Trans-Audit is never filtered.
  // Only Declare Dara Audit has these filters; Declare Trans-Audit always lists every slip
  const [openFilter, setOpenFilter] = useState<'OPEN' | 'ALL'>(isDaraAudit ? 'OPEN' : 'ALL');
  const slipRows = isDeclareMode && openFilter === 'OPEN'
    ? list.filter(tx => { const o = slipOpenOf(tx); return o.oDara !== 0 || o.oAkhar !== 0; })
    : list;
  // Declare Trans-Audit "Entry" filter: PARTY WISE (default) shows a party's several slips of a
  // shift as ONE row — O-Dara, O-Akhar, Amount and the numbers added up (as the Daily Report's
  // party line); Valid / Mistake on it audit every slip of the row. SLIP WISE lists each slip as
  // before. Live Trans-Audit is never merged.
  const [entryView, setEntryView] = useState<'PARTY' | 'SLIP'>(isDaraAudit ? 'PARTY' : 'SLIP');
  const rows = useMemo(() => {
    const ids: Record<number, number[]> = {};
    if (!isDeclareMode || entryView === 'SLIP') { groupIdsRef.current = ids; return slipRows; }
    const groups = new Map<string, TransactionItem>();
    const order: TransactionItem[] = [];
    // every slip of the party adds in (not only the ones that played the result); the O-Dara /
    // O-Akhar filter then keeps the parties whose merged row played it
    for (const tx of list) {
      // one row per party — across shifts too ("-- ALL SHIFT --")
      const key = String(tx.partyId || tx.partyName);
      const g = groups.get(key);
      if (!g) {
        const first: TransactionItem = { ...tx, entries: (tx.entries || []).map(e => ({ ...e })) };
        groups.set(key, first);
        order.push(first);
        ids[first.id] = [tx.id];
        continue;
      }
      ids[g.id].push(tx.id);
      // Shift column names every shift the party played
      if (!g.shiftName.split(', ').includes(tx.shiftName)) g.shiftName = `${g.shiftName}, ${tx.shiftName}`;
      g.totalAmount = (g.totalAmount || 0) + (tx.totalAmount || 0);
      g.isD = !!g.isD && !!tx.isD;
      g.reAudit = !!g.reAudit || !!tx.reAudit;
      g.isEdited = !!g.isEdited || !!tx.isEdited;
      g.mistakeEdited = !!g.mistakeEdited || !!tx.mistakeEdited;
      // Updated column: the latest change among the party's slips
      if (new Date(tx.updatedAt || tx.createdAt).getTime() > new Date(g.updatedAt || g.createdAt).getTime()) {
        g.updatedAt = tx.updatedAt || tx.createdAt;
        g.updatedBy = tx.updatedBy || tx.addedBy;
      }
      // same number (and type / rate) adds up into one line
      const merged = g.entries || [];
      for (const e of tx.entries || []) {
        const m = merged.find(x => x.numberValue === e.numberValue && x.entryType === e.entryType && x.rate === e.rate);
        if (m) m.amount = (Number(m.amount) || 0) + (Number(e.amount) || 0);
        else merged.push({ ...e });
      }
      g.entries = merged;
    }
    groupIdsRef.current = ids;
    return openFilter === 'OPEN'
      ? order.filter(tx => { const o = openOf(tx); return o.oDara !== 0 || o.oAkhar !== 0; })
      : order;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [slipRows, list, isDeclareMode, entryView, openFilter]);
  // the right-hand panel follows the filter: a slip filtered out hands over to the first shown
  useEffect(() => {
    if (!isDeclareMode) return;
    if (rows.length === 0) { if (selectedTx) setSelectedTx(null); return; }
    // (re-picked from the fresh rows, so a Party Wise row's panel shows its merged numbers)
    setSelectedTx(rows.find(t => t.id === selectedTx?.id) || rows[0]);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rows.map(t => `${t.id}:${t.totalAmount}:${(t.entries || []).length}`).join(','), isDeclareMode]);

  const totalSum = rows.reduce((acc, curr) => acc + (curr.totalAmount || 0), 0);
  const openTotals = isDeclareMode
    ? rows.reduce((t, tx) => { const o = openOf(tx); return { oDara: t.oDara + o.oDara, oAkhar: t.oAkhar + o.oAkhar }; }, { oDara: 0, oAkhar: 0 })
    : { oDara: 0, oAkhar: 0 };
  const tableCols = isDaraAudit ? 11 : 9;

  // Party Wise -> "Party Trans Count" popup (live): opens empty; its own Search loads every
  // slip of the chosen shift (all shifts on "-- ALL SHIFT --") for the day — whatever the
  // audit Status / Search Party filters say — and lists each party's slip COUNT and TOTAL-AMT.
  const [ptcRows, setPtcRows] = useState<{ party: string; count: number; total: number }[] | null>(null);
  const [ptcLoading, setPtcLoading] = useState(false);
  const openPartyWise = () => {
    setPtcRows(null);
    setShowPartyWiseModal(true);
    requestAnimationFrame(() => document.getElementById('ptc-search-btn')?.focus());
  };
  const handlePartyTransCountSearch = async () => {
    if (ptcLoading) return;
    setPtcLoading(true);
    try {
      const params = new URLSearchParams();
      if (selectedShiftId) params.append('shiftId', selectedShiftId);
      if (!isDeclareMode) params.append('date', currentDateStr());
      const res = await apiRequest<TransactionItem[]>(`/transactions?${params.toString()}`);
      const map = new Map<string, { party: string; count: number; total: number }>();
      for (const tx of res.data || []) {
        const name = tx.partyName || 'UNKNOWN';
        const row = map.get(name) || { party: name, count: 0, total: 0 };
        row.count += 1;
        row.total += tx.totalAmount || 0;
        map.set(name, row);
      }
      setPtcRows(Array.from(map.values()).sort((a, b) => a.party.localeCompare(b.party)));
    } catch (err) {
      console.warn('Failed to load party trans count:', err);
      setPtcRows([]);
    } finally {
      setPtcLoading(false);
    }
  };
  const handlePartyTransCountExcel = () => {
    if (!ptcRows || ptcRows.length === 0) {
      toast.error(
        <div>
          <div className="font-bold text-base">Error</div>
          <div className="text-sm mt-0.5">Record not avaliable!</div>
        </div>,
        { toastId: 'ptc-excel-empty' }
      );
      return;
    }
    const esc = (v: unknown) => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const lines = ['SR,PARTY,COUNT,TOTAL-AMT'].concat(
      ptcRows.map((r, i) => [i + 1, esc(r.party), r.count, Math.round(r.total)].join(','))
    );
    const link = document.createElement('a');
    link.setAttribute('href', 'data:text/csv;charset=utf-8,' + encodeURIComponent(lines.join('\n')));
    link.setAttribute('download', 'party_trans_count.csv');
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };
  // Esc (or a click on the dimmed area outside the box) closes the popup, as its X does
  useEffect(() => {
    if (!showPartyWiseModal) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      setShowPartyWiseModal(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [showPartyWiseModal]);
  const ptcBackdropDownRef = useRef(false);

  // Party Wise summary aggregation
  const partyWiseSummary = useMemo(() => {
    const map = new Map<string, { partyName: string; count: number; totalAmount: number }>();
    for (const tx of rows) {
      const name = tx.partyName || 'UNKNOWN';
      if (!map.has(name)) {
        map.set(name, { partyName: name, count: 0, totalAmount: 0 });
      }
      const item = map.get(name)!;
      item.count += 1;
      item.totalAmount += (tx.totalAmount || 0);
    }
    return Array.from(map.values()).sort((a, b) => b.totalAmount - a.totalAmount);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rows.map(t => t.id).join(','), list]);

  // Phone (below 768 px): stacked filters, a card per slip and the two buttons at the top —
  // same handlers; the desktop layout is unchanged
  const [isPhone, setIsPhone] = useState(() => typeof window !== 'undefined' && window.matchMedia('(max-width: 767px)').matches);
  useEffect(() => {
    const mq = window.matchMedia('(max-width: 767px)');
    const on = () => setIsPhone(mq.matches);
    on();
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, []);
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
        ? 'min-h-full bg-[#eef1f6] flex flex-col text-slate-800 select-none font-sans text-xs'
        : 'h-[calc(100vh-82px)] max-h-[calc(100vh-82px)] min-h-[520px] bg-[#eaedf2] p-2 sm:p-2.5 flex flex-col justify-between text-slate-800 select-none font-sans text-xs overflow-hidden'}
    >
      {/* Outer Card matching pbmax1.com Live Screenshot 1 & 2 */}
      <div className={isPhone ? 'flex flex-col' : 'bg-white rounded-md shadow-sm border border-slate-300 overflow-hidden flex flex-col flex-1 min-h-0'}>

        {/* Subheader Filter Bar matching Screenshot 1 (Live Trans-Audit) & Screenshot 2 (Declare Trans-Audit) */}
        {/* (phone: a card — title + count, the same filters two by two, Search (F5) full width) */}
        <form onSubmit={handleSearchSubmit} className={isPhone
          ? 'm-2 mb-0 p-3 grid grid-cols-2 gap-2.5 rounded-2xl border border-slate-200 bg-white shadow-sm [&_select]:w-full [&_select]:!py-2 [&_select]:!rounded-lg [&_select]:!bg-[#f1f4fa]'
          : 'p-2 sm:p-2.5 flex flex-wrap items-center gap-2 border-b border-slate-200 bg-white flex-shrink-0'}>
          <span className={isPhone ? 'col-span-2 flex items-center justify-between gap-2 font-extrabold text-[17px] text-[#152847] tracking-tight' : 'font-bold text-sm text-slate-900 tracking-tight mr-1'}>
            {isDaraAudit ? 'Declare Dara Audit' : isDeclareMode ? 'Declare Trans-Audit' : 'Live Trans-Audit'}
            {isPhone && <span className="font-mono font-semibold text-[11px] text-slate-500 tracking-normal">{rows.length} slip{rows.length === 1 ? '' : 's'}</span>}
          </span>

          {/* Shift selector with soft yellow background */}
          <div className={isPhone ? 'flex flex-col gap-1 min-w-0 [&>div]:py-1.5 [&>div]:rounded-lg [&>div]:justify-center' : 'flex items-center gap-1.5'}>
            <span className={isPhone ? 'text-slate-600 font-semibold text-[11px]' : 'text-slate-600 font-medium text-xs'}>Shift</span>
            <select
              id="audit-shift"
              value={selectedShiftId}
              onChange={(e) => setSelectedShiftId(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  // Declare: Shift -> Date -> Search Party; Live: Shift -> Search Party
                  focusAuditField(isDeclareMode ? 'audit-date-dd' : 'audit-search-party');
                }
              }}
              className="px-2.5 py-1 bg-white border border-slate-300 rounded text-xs font-bold text-slate-900 uppercase focus:outline-none focus:bg-[#fef08a] focus:border-amber-300 cursor-pointer min-w-36 shadow-xs"
            >
              <option value="">-- ALL SHIFT --</option>
              {availableShifts.map(s => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
          </div>

          {/* Date Box: Displayed specifically on Declare Trans-Audit matching Screenshot 2 */}
          {isDeclareMode && (
            <div className={isPhone ? 'flex flex-col gap-1 min-w-0 [&>div]:py-1.5 [&>div]:rounded-lg [&>div]:justify-center' : 'flex items-center gap-1.5'}>
              <span className={isPhone ? 'text-slate-600 font-semibold text-[11px]' : 'text-slate-600 font-medium text-xs'}>Date</span>
              {/* DD / MM / YYYY; the list follows the picked day */}
              <DateDMYInput
                value={declareDate}
                onChange={setDeclareDate}
                idPrefix="audit-date"
                onEnterFromYear={() => focusAuditField('audit-search-party')}
              />
            </div>
          )}

          {/* Search Party Input */}
          <div className={isPhone ? 'relative col-span-2' : 'relative'}>
            {isPhone && <SearchIcon className="w-4 h-4 absolute left-3 top-5 -translate-y-1/2 text-slate-500 pointer-events-none" />}
            <input
              id="audit-search-party"
              type="text"
              value={searchParty}
              onChange={(e) => {
                setSearchParty(e.target.value);
                setShowPartyList(true);
              }}
              onFocus={() => setShowPartyList(true)}
              onBlur={() => setShowPartyList(false)}
              // Enter picks the highlighted suggestion (or, with no list open, moves on to Status)
              onKeyDown={handlePartyKeyDown}
              autoComplete="off"
              placeholder="SEARCH PARTY..."
              className={isPhone
                ? 'w-full pl-9 pr-3 py-2.5 bg-[#f1f4fa] border border-slate-200 rounded-xl text-[12.5px] text-slate-900 focus:outline-none focus:border-blue-500 uppercase placeholder:text-slate-400 font-semibold'
                : 'w-36 sm:w-44 px-2.5 py-1 bg-white border border-slate-300 rounded text-xs text-slate-900 focus:outline-none focus:border-blue-500 uppercase placeholder:text-slate-400 font-semibold'}
            />
            {/* Party names from the ledger master that start with the typed text */}
            {showPartyList && partySuggestions.length > 0 && (
              <div
                ref={partyListRef}
                className={`absolute left-0 top-full mt-0.5 ${isPhone ? 'w-full' : 'w-56'} max-h-48 overflow-y-auto bg-white border border-slate-400 rounded-xs shadow-lg z-40`}
              >
                {partySuggestions.map((p, i) => (
                  <div
                    key={p.id}
                    // onMouseDown (not onClick) so the pick lands before the input's blur closes the list
                    onMouseDown={(e) => { e.preventDefault(); pickParty(p.partyName); }}
                    onMouseEnter={() => setPartyHighlight(i)}
                    className={`px-2 py-0.5 text-xs uppercase cursor-pointer ${
                      i === partyHighlight ? 'bg-[#f6c343] font-bold text-slate-900' : 'text-slate-800 hover:bg-slate-100'
                    }`}
                  >
                    {p.partyName}
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Status Dropdown (NOT-AUDIT / VALID / MISTAKE / ALL) */}
          <div className={isPhone ? 'flex flex-col gap-1 min-w-0 [&>div]:py-1.5 [&>div]:rounded-lg [&>div]:justify-center' : 'flex items-center gap-1.5'}>
            <span className={isPhone ? 'text-slate-600 font-semibold text-[11px]' : 'text-slate-600 font-medium text-xs'}>Status</span>
            <select
              id="audit-status"
              value={selectedStatus}
              onChange={(e) => setSelectedStatus(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  focusAuditField('audit-search-btn');
                }
              }}
              className="px-2 py-1 bg-white border border-slate-300 rounded text-xs font-semibold text-slate-800 focus:outline-none focus:bg-[#fef08a] focus:border-amber-300 cursor-pointer"
            >
              {/* Live Trans-Audit and Declare Trans-Audit both offer exactly NOT-AUDIT / AUDITED /
                  ALL (AUDITED = marked Valid or Mistake). A Re-Audit slip shows under NOT-AUDIT and
                  AUDITED both. */}
              <option value="NOT-AUDIT">NOT-AUDIT</option>
              <option value="AUDITED">AUDITED</option>
              <option value="ALL">ALL</option>
            </select>
          </div>

          {/* Declare Dara Audit only: O-Dara / O-Akhar filter (default O-DARA - O-AKHAR) */}
          {isDeclareMode && isDaraAudit && (
            <div className={isPhone ? 'flex flex-col gap-1 min-w-0 [&>div]:py-1.5 [&>div]:rounded-lg [&>div]:justify-center' : 'flex items-center gap-1.5'}>
              <span className={isPhone ? 'text-slate-600 font-semibold text-[11px]' : 'text-slate-600 font-medium text-xs'}>Open</span>
              <select
                id="audit-open-filter"
                value={openFilter}
                onChange={(e) => {
                  const v = e.target.value as 'OPEN' | 'ALL';
                  setOpenFilter(v);
                  // Entry follows Open: ALL lists every slip apart, O-DARA - O-AKHAR one row per party
                  setEntryView(v === 'ALL' ? 'SLIP' : 'PARTY');
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    focusAuditField('audit-entry-view');
                  }
                }}
                className="px-2 py-1 bg-white border border-slate-300 rounded text-xs font-semibold text-slate-800 focus:outline-none focus:bg-[#fef08a] focus:border-amber-300 cursor-pointer"
              >
                <option value="OPEN">O-DARA - O-AKHAR</option>
                <option value="ALL">ALL</option>
              </select>
            </div>
          )}

          {/* Declare Dara Audit only: one row per party (default) or every slip */}
          {isDeclareMode && isDaraAudit && (
            <div className={isPhone ? 'flex flex-col gap-1 min-w-0 [&>div]:py-1.5 [&>div]:rounded-lg [&>div]:justify-center' : 'flex items-center gap-1.5'}>
              <span className={isPhone ? 'text-slate-600 font-semibold text-[11px]' : 'text-slate-600 font-medium text-xs'}>Entry</span>
              <select
                id="audit-entry-view"
                value={entryView}
                onChange={(e) => setEntryView(e.target.value as 'PARTY' | 'SLIP')}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    focusAuditField('audit-search-btn');
                  }
                }}
                className="px-2 py-1 bg-white border border-slate-300 rounded text-xs font-semibold text-slate-800 focus:outline-none focus:bg-[#fef08a] focus:border-amber-300 cursor-pointer"
              >
                <option value="PARTY">PARTY WISE</option>
                <option value="SLIP">SLIP WISE</option>
              </select>
            </div>
          )}

          {/* Search (F5) Teal Button */}
          <button
            id="audit-search-btn"
            type="submit"
            className={isPhone
              ? 'col-span-2 py-2.5 bg-[#00897b] active:bg-[#00695c] text-white font-bold text-[12.5px] rounded-xl shadow-xs outline-none inline-flex items-center justify-center gap-1.5'
              : 'px-4 py-1 bg-[#00897b] hover:bg-[#00796b] active:bg-[#00695c] text-white font-bold text-xs rounded shadow-xs transition-colors cursor-pointer outline-none focus:ring-2 focus:ring-offset-2 focus:ring-[#00897b] inline-flex items-center gap-1.5'}
          >
            Search (F5)
            {/* Spinner while the search runs, as live */}
            {loading && (
              <span className="inline-block h-3 w-3 rounded-full border-2 border-white/80 border-t-transparent animate-spin" />
            )}
          </button>
          {isPhone && (
            <>
              <button type="button" onClick={openPartyWise}
                className="py-2.5 rounded-xl bg-[#d1fae5] active:bg-[#a7f3d0] text-[#065f46] font-bold text-[12.5px] flex items-center justify-center gap-1.5">
                <Users className="w-4 h-4" /> Party Wise
              </button>
              <button type="button" onClick={() => setShowJantriModal(true)}
                className="py-2.5 rounded-xl bg-[#dbe6fb] active:bg-[#c7d7f5] text-[#1e3a8a] font-bold text-[12.5px] flex items-center justify-center gap-1.5">
                <LayoutGrid className="w-4 h-4" /> Jantri (F3)
              </button>
            </>
          )}
        </form>

        {/* Phone: summary bar, then a card per slip — tap = select; View = its numbers in Jantri View;
            Valid / Mistake as on the table rows */}
        {isPhone && (
          <div className="p-2 flex flex-col gap-2">
            <div className="rounded-xl bg-[#152847] text-white px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
              <span className="text-[11.5px] font-semibold">Entries: <span className="font-mono font-bold">{rows.length}</span></span>
              {isDaraAudit && (
                <span className="text-[11px] font-semibold text-white/80">O-Dara <span className="font-mono font-bold text-white">{openTotals.oDara.toLocaleString('en-IN')}</span> · O-Akhar <span className="font-mono font-bold text-white">{openTotals.oAkhar.toLocaleString('en-IN')}</span></span>
              )}
              <span className="text-[11.5px] font-semibold">Total: <span className="font-mono font-extrabold text-[15px] ml-1">{totalSum.toLocaleString('en-IN')}</span></span>
            </div>
            {loading ? (
              <div className="py-12 text-center text-slate-400 font-medium">Loading audit transactions...</div>
            ) : rows.length === 0 ? (
              <div className="py-12 text-center text-slate-400 font-medium">No transactions pending audit for this filter.</div>
            ) : rows.map((tx, idx) => {
              const isSelected = selectedTx?.id === tx.id;
              const open = isDaraAudit ? openOf(tx) : null;
              const edited = tx.mistakeEdited || (isDeclareMode && tx.isEdited);
              return (
                <div key={tx.id} onClick={() => setSelectedTx(tx)}
                  className={`rounded-2xl border shadow-sm p-3 cursor-pointer ${isSelected ? 'bg-[#f5f8ff] border-[#93c5fd]' : 'bg-white border-slate-200'}`}>
                  <div className="flex items-center gap-2">
                    {tx.isD
                      ? <CheckCircle2 className="w-[18px] h-[18px] text-white fill-[#0284c7] shrink-0" />
                      : <span className="w-[16px] h-[16px] rounded-full border-2 border-sky-400 shrink-0" />}
                    <span className="h-5 min-w-5 px-1.5 rounded-full bg-[#152847] text-white text-[10px] font-bold font-mono flex items-center justify-center">{idx + 1}</span>
                    <div className="flex-1 min-w-0 font-extrabold text-[14px] text-slate-900 uppercase tracking-tight leading-tight">
                      {tx.partyName}
                      {tx.reAudit && (
                        <span className="ml-1.5 inline-block align-middle px-1.5 py-0.5 bg-[#c9a227] text-white text-[9px] font-semibold normal-case tracking-normal rounded-sm">Re-Audit</span>
                      )}
                    </div>
                    <span className="shrink-0 max-w-[40%] truncate px-2 py-0.5 rounded-full bg-[#dbe6fb] text-[#1e3a8a] text-[10px] font-bold uppercase">{tx.shiftName}</span>
                  </div>
                  <div className={`grid ${open ? 'grid-cols-4' : 'grid-cols-3'} gap-1.5 mt-2.5`}>
                    <div className="rounded-lg px-2 py-1.5 bg-[#f1f4fa] min-w-0">
                      <div className="text-[9.5px] text-slate-500">Rate</div>
                      <div className="font-mono text-[10.5px] text-slate-800 break-all leading-tight">{tx.rateStr || '90/10-9/10'}</div>
                    </div>
                    {open && (
                      <div className="rounded-lg px-2 py-1.5 bg-[#f1f4fa] min-w-0">
                        <div className="text-[9.5px] text-slate-500">O-Dara / O-Akhar</div>
                        <div className="font-mono text-[11px] font-bold text-slate-800 leading-tight">{open.oDara.toLocaleString('en-IN')} / {open.oAkhar.toLocaleString('en-IN')}</div>
                      </div>
                    )}
                    <div className="rounded-lg px-2 py-1.5 bg-[#f1f4fa] min-w-0">
                      <div className="text-[9.5px] text-slate-500">Amount</div>
                      <div className="font-mono font-extrabold text-[13px] text-[#1e3a8a]">{tx.totalAmount.toLocaleString('en-IN')}</div>
                    </div>
                    <div className="rounded-lg px-2 py-1.5 bg-[#f1f4fa] min-w-0">
                      <div className="text-[9.5px] text-slate-500">Added</div>
                      <div className="font-mono text-[10px] text-slate-800 leading-tight">{formatAuditDateTime(tx.createdAt)}</div>
                      <div className="text-[9px] font-bold text-slate-500 uppercase truncate">{tx.addedBy || 'SYSTEM'}</div>
                    </div>
                  </div>
                  <div className={`mt-2 font-mono text-[10.5px] ${edited ? 'text-red-600' : 'text-slate-600'}`}>
                    Updated: <span className="font-bold uppercase">{tx.updatedBy || tx.addedBy || 'SYSTEM'}</span> · {formatAuditDateTime(tx.updatedAt || tx.createdAt)}
                  </div>
                  <div className="mt-2.5 pt-2.5 border-t border-slate-200/80 grid grid-cols-3 gap-1.5">
                    <button type="button" onClick={(e) => { e.stopPropagation(); setViewingTx(tx); setSelectedTx(tx); setShowJantriModal(true); }}
                      className="py-1.5 rounded-lg bg-[#1e3a8a] active:bg-[#172f70] text-white text-[11px] font-bold">View</button>
                    <button type="button" onClick={(e) => { e.stopPropagation(); handleAuditAction(tx.id, 'VALID'); }}
                      className="py-1.5 rounded-lg bg-[#e0f2fe] active:bg-[#bae6fd] text-[#0369a1] text-[11px] font-bold">Valid</button>
                    <button type="button" onClick={(e) => { e.stopPropagation(); setMistakeTxId(tx.id); }}
                      className="py-1.5 rounded-lg bg-[#fee2e2] active:bg-[#fecaca] text-[#b91c1c] text-[11px] font-bold">Mistake</button>
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {/* Dual-Pane Section: Left 9-Column Table, Right Party Numbers Panel */}
        <div className={`${isPhone ? 'hidden' : 'flex'} flex-1 min-h-0 flex-col lg:flex-row overflow-hidden border-b border-slate-300`}>
          
          {/* LEFT: Main 9-Column Table with Vertical Scrollbar */}
          <div className="flex-1 min-h-0 overflow-y-scroll overflow-x-auto border-r border-slate-300 relative pbmax-table-scrollbar">
            <table className="w-full text-left text-xs border-separate border-spacing-0">
              <thead className="sticky top-0 z-20 bg-[#152847]">
                <tr className="bg-[#152847] text-white font-bold text-[11px] whitespace-nowrap">
                  <th className="py-2 px-2.5 border-r border-b border-[#223b63] w-10 text-center sticky top-0 bg-[#152847] z-20">Sr</th>
                  <th className="py-2 px-2 border-r border-b border-[#223b63] w-8 text-center sticky top-0 bg-[#152847] z-20">D</th>
                  <th className="py-2 px-3 border-r border-b border-[#223b63] sticky top-0 bg-[#152847] z-20">Shift</th>
                  <th className="py-2 px-3 border-r border-b border-[#223b63] sticky top-0 bg-[#152847] z-20">Party</th>
                  <th className="py-2 px-3 border-r border-b border-[#223b63] sticky top-0 bg-[#152847] z-20">Rate</th>
                  {isDaraAudit && (
                    <>
                      <th className="py-2 px-3 border-r border-b border-[#223b63] text-right sticky top-0 bg-[#152847] z-20">O-Dara</th>
                      <th className="py-2 px-3 border-r border-b border-[#223b63] text-right sticky top-0 bg-[#152847] z-20">O-Akhar</th>
                    </>
                  )}
                  <th className="py-2 px-3 border-r border-b border-[#223b63] text-right sticky top-0 bg-[#152847] z-20">Amount</th>
                  <th className="py-2 px-3 border-r border-b border-[#223b63] sticky top-0 bg-[#152847] z-20">Added</th>
                  <th className="py-2 px-3 border-r border-b border-[#223b63] sticky top-0 bg-[#152847] z-20">Updated</th>
                  <th className="py-2 px-3 text-center w-40 border-b border-[#223b63] sticky top-0 bg-[#152847] z-20">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 font-sans text-xs whitespace-nowrap bg-white">
                {loading ? (
                  <tr>
                    <td colSpan={tableCols} className="py-12 text-center text-slate-400 font-medium">
                      Loading audit transactions...
                    </td>
                  </tr>
                ) : rows.length === 0 ? (
                  <tr>
                    <td colSpan={tableCols} className="py-12 text-center text-slate-400 font-medium">
                      No transactions pending audit for this filter.
                    </td>
                  </tr>
                ) : (
                  rows.map((tx, idx) => {
                    const isSelected = selectedTx?.id === tx.id;
                    const open = isDaraAudit ? openOf(tx) : null;
                    return (
                      <tr
                        key={tx.id}
                        onClick={() => setSelectedTx(tx)}
                        className={`cursor-pointer transition-colors ${
                          isSelected ? 'bg-blue-50/80 font-semibold' : 'hover:bg-slate-50'
                        }`}
                      >
                        {/* 1. Sr */}
                        <td className="py-1.5 px-2.5 text-center font-mono text-slate-600 border-r border-b border-slate-200">
                          {idx + 1}
                        </td>

                        {/* 2. D (Checkbox Box matching Screenshot 1 & 2) */}
                        <td className="py-1.5 px-2 text-center border-r border-b border-slate-200">
                          <div className="flex items-center justify-center">
                            <span className="w-3.5 h-3.5 border border-sky-500 bg-sky-50/60 rounded-xs flex items-center justify-center text-[9px] text-sky-600 font-bold leading-none">
                              {tx.isD ? '✓' : ''}
                            </span>
                          </div>
                        </td>

                        {/* 3. Shift */}
                        <td className="py-1.5 px-3 uppercase font-semibold text-slate-800 border-r border-b border-slate-200">
                          {tx.shiftName}
                        </td>

                        {/* 4. Party */}
                        <td className="py-1.5 px-3 font-bold text-slate-900 uppercase tracking-tight border-r border-b border-slate-200">
                          {tx.partyName}
                          {/* Live: an audited slip edited by another user — shown on every Status
                              filter; also listed under NOT-AUDIT until it is audited again */}
                          {tx.reAudit && (
                            <span className="ml-1.5 inline-block align-middle px-2 py-0.5 bg-[#c9a227] text-white text-[9px] font-semibold normal-case tracking-normal rounded-sm">Re-Audit</span>
                          )}
                        </td>

                        {/* 5. Rate */}
                        <td className="py-1.5 px-3 font-mono font-medium text-slate-700 border-r border-b border-slate-200">
                          {tx.rateStr || '90/10-9/10'}
                        </td>

                        {/* Declare Trans-Audit: O-Dara / O-Akhar (played on the declared result) */}
                        {open && (
                          <>
                            <td className="py-1.5 px-3 text-right font-mono font-medium text-slate-700 border-r border-b border-slate-200">
                              {open.oDara.toLocaleString('en-IN')}
                            </td>
                            <td className="py-1.5 px-3 text-right font-mono font-medium text-slate-700 border-r border-b border-slate-200">
                              {open.oAkhar.toLocaleString('en-IN')}
                            </td>
                          </>
                        )}

                        {/* 6. Amount */}
                        <td className="py-1.5 px-3 text-right font-mono font-bold text-slate-900 border-r border-b border-slate-200">
                          {tx.totalAmount.toLocaleString('en-IN')}
                        </td>

                        {/* 7. Added (Staff code on line 1, DD - HH:MM AM/PM on line 2) */}
                        <td className="py-1 px-3 border-r border-b border-slate-200 leading-snug">
                          <div className="font-bold text-slate-900 uppercase text-[11px]">{tx.addedBy || 'SYSTEM'}</div>
                          <div className="font-mono text-slate-500 text-[10px]">{formatAuditDateTime(tx.createdAt)}</div>
                        </td>

                        {/* 8. Updated (Staff code on line 1, DD - HH:MM AM/PM on line 2) */}
                        {/* Red once a Mistake slip has been edited, as on the live Trans-Audit */}
                        <td className="py-1 px-3 border-r border-b border-slate-200 leading-snug">
                          {/* Red once the slip was edited — Declare Trans-Audit: any edit (as Live Transactions);
                              Live Trans-Audit keeps its edited-after-Mistake rule */}
                          <div className={`font-bold uppercase text-[11px] ${tx.mistakeEdited || (isDeclareMode && tx.isEdited) ? 'text-red-600' : 'text-slate-900'}`}>{tx.updatedBy || tx.addedBy || 'SYSTEM'}</div>
                          <div className={`font-mono text-[10px] ${tx.mistakeEdited || (isDeclareMode && tx.isEdited) ? 'text-red-500' : 'text-slate-500'}`}>{formatAuditDateTime(tx.updatedAt || tx.createdAt)}</div>
                        </td>

                        {/* 9. Action (View, Valid, Mistake) */}
                        <td className="py-1.5 px-2 text-center border-b border-slate-200">
                          <div className="flex items-center justify-center gap-1.5">
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                // View shows the slip's numbers in the right-side Party panel (live) —
                                // no Audit Slip popup; Valid / Mistake stay on the row's own buttons
                                setViewingTx(tx);
                                setSelectedTx(tx);
                              }}
                              className="px-2.5 py-0.5 bg-[#1662c6] hover:bg-[#1354ab] text-white text-[10px] font-bold rounded shadow-xs transition-colors cursor-pointer"
                            >
                              View
                            </button>
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                handleAuditAction(tx.id, 'VALID');
                              }}
                              className="px-2.5 py-0.5 bg-[#0284c7] hover:bg-[#0369a1] text-white text-[10px] font-bold rounded shadow-xs transition-colors cursor-pointer"
                            >
                              Valid
                            </button>
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                setMistakeTxId(tx.id);
                              }}
                              className="px-2.5 py-0.5 bg-[#dc2626] hover:bg-[#b91c1c] text-white text-[10px] font-bold rounded shadow-xs transition-colors cursor-pointer"
                            >
                              Mistake
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>

              {/* Table Footer Summary Row matching Screenshot 1 & 2 */}
              <tfoot className="sticky bottom-0 z-20 bg-[#152847]">
                <tr className="bg-[#152847] text-white font-bold text-[11px] whitespace-nowrap">
                  <td className="py-2 px-2.5 text-center border-r border-t border-[#223b63] sticky bottom-0 bg-[#152847] z-20">
                    {rows.length}
                  </td>
                  <td className="py-2 px-2 text-center border-r border-t border-[#223b63] sticky bottom-0 bg-[#152847] z-20">D</td>
                  <td className="py-2 px-3 border-r border-t border-[#223b63] sticky bottom-0 bg-[#152847] z-20">Shift</td>
                  <td className="py-2 px-3 border-r border-t border-[#223b63] sticky bottom-0 bg-[#152847] z-20">Party</td>
                  <td className="py-2 px-3 border-r border-t border-[#223b63] sticky bottom-0 bg-[#152847] z-20">Rate</td>
                  {isDaraAudit && (
                    <>
                      <td className="py-2 px-3 text-right font-mono border-r border-t border-[#223b63] sticky bottom-0 bg-[#152847] z-20">
                        {openTotals.oDara.toLocaleString('en-IN')}
                      </td>
                      <td className="py-2 px-3 text-right font-mono border-r border-t border-[#223b63] sticky bottom-0 bg-[#152847] z-20">
                        {openTotals.oAkhar.toLocaleString('en-IN')}
                      </td>
                    </>
                  )}
                  <td className="py-2 px-3 text-right font-mono border-r border-t border-[#223b63] sticky bottom-0 bg-[#152847] z-20">
                    {totalSum.toLocaleString('en-IN')}
                  </td>
                  <td className="py-2 px-3 border-r border-t border-[#223b63] sticky bottom-0 bg-[#152847] z-20">Added</td>
                  <td className="py-2 px-3 border-r border-t border-[#223b63] sticky bottom-0 bg-[#152847] z-20">Updated</td>
                  <td className="py-2 px-3 text-center border-t border-[#223b63] sticky bottom-0 bg-[#152847] z-20">Action</td>
                </tr>
              </tfoot>
            </table>
          </div>

          {/* RIGHT: Live Party Breakdown Panel matching Screenshot 1 & 2 */}
          <div className="w-full lg:w-72 bg-white flex flex-col border-t lg:border-t-0 border-slate-300 flex-shrink-0 min-h-0 overflow-hidden">
            {/* Header */}
            <div className="bg-[#152847] text-white font-bold text-[11px] py-2 px-3 border-b border-[#223b63] flex-shrink-0">
              Party: <span className="text-amber-300 font-bold">{selectedTx?.partyName || '-'}</span>
            </div>
            {/* Subheader */}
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
                    {/* number only, no ₹ (live) */}
                    <span className="text-right font-semibold">{ent.amount.toLocaleString('en-IN')}</span>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>

        {/* Bottom Action Bar matching Screenshot 1 & 2 (on phone: in the filter card) */}
        <div className={`${isPhone ? 'hidden' : 'flex'} p-2 sm:p-2.5 bg-[#eaedf2] flex-wrap items-center justify-end gap-2 border-t border-slate-300`}>
          <button
            type="button"
            onClick={openPartyWise}
            className="px-4 py-1.5 bg-[#00897b] hover:bg-[#00796b] active:bg-[#00695c] text-white font-bold text-xs rounded shadow-xs transition-colors cursor-pointer"
          >
            Party Wise
          </button>
          <button
            type="button"
            onClick={() => setShowJantriModal(true)}
            className="px-4 py-1.5 bg-[#ca8a04] hover:bg-[#b45309] active:bg-[#92400e] text-white font-bold text-xs rounded shadow-xs transition-colors cursor-pointer"
          >
            Jantri View (F3)
          </button>
        </div>
      </div>

      {/* View Slip Modal */}
      {showViewModal && viewingTx && (
        <div className="fixed inset-0 bg-black/60 backdrop-blur-xs flex items-center justify-center p-3 z-50 animate-in fade-in duration-150">
          <div className="bg-white rounded-lg shadow-2xl max-w-lg w-full overflow-hidden border border-slate-300">
            <div className="bg-[#1f4277] text-white px-4 py-2.5 flex items-center justify-between">
              <h2 className="text-sm font-bold tracking-tight">Audit Slip: {viewingTx.slipNumber}</h2>
              <button
                type="button"
                onClick={() => setShowViewModal(false)}
                className="text-white hover:text-slate-300 p-0.5 cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="p-4 space-y-3 text-xs">
              <div className="grid grid-cols-2 gap-2 bg-slate-50 p-2.5 rounded border border-slate-200">
                <div>Party: <span className="font-bold text-slate-900 uppercase">{viewingTx.partyName}</span></div>
                <div>Shift: <span className="font-bold text-slate-900 uppercase">{viewingTx.shiftName}</span></div>
                <div>Rate: <span className="font-bold font-mono text-slate-800">{viewingTx.rateStr || '90/10-9/10'}</span></div>
                <div>Status: <span className="font-bold text-slate-800 uppercase">{viewingTx.auditStatus || 'NOT-AUDIT'}</span></div>
                <div className="col-span-2">Total Amount: <span className="font-bold font-mono text-emerald-700 text-sm">₹{viewingTx.totalAmount.toLocaleString('en-IN')}</span></div>
              </div>

              <div>
                <h3 className="font-bold text-slate-800 mb-1.5">Slip Numbers Breakdown:</h3>
                <div className="border border-slate-200 rounded overflow-hidden max-h-52 overflow-y-auto">
                  <table className="w-full text-left text-xs">
                    <thead className="bg-[#152847] text-white font-bold text-[11px]">
                      <tr>
                        <th className="py-1.5 px-3">Number</th>
                        <th className="py-1.5 px-3 text-right">Amount</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 font-mono">
                      {!viewingTx.entries || viewingTx.entries.length === 0 ? (
                        <tr><td colSpan={2} className="py-4 text-center text-slate-400">No entry details available</td></tr>
                      ) : (
                        viewingTx.entries.map((e, i) => (
                          <tr key={i} className="hover:bg-slate-50">
                            <td className="py-1.5 px-3 font-bold text-blue-700">{displayNumber(e)}</td>
                            <td className="py-1.5 px-3 text-right font-semibold">₹{e.amount}</td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
              </div>

              <div className="flex justify-between items-center pt-2 border-t border-slate-200">
                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      handleAuditAction(viewingTx.id, 'VALID');
                      setShowViewModal(false);
                    }}
                    className="px-4 py-1.5 bg-[#0284c7] hover:bg-[#0369a1] text-white font-bold rounded text-xs cursor-pointer shadow-xs"
                  >
                    Mark Valid
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      handleAuditAction(viewingTx.id, 'MISTAKE');
                      setShowViewModal(false);
                    }}
                    className="px-4 py-1.5 bg-[#dc2626] hover:bg-[#b91c1c] text-white font-bold rounded text-xs cursor-pointer shadow-xs"
                  >
                    Mark Mistake
                  </button>
                </div>
                <button
                  type="button"
                  onClick={() => setShowViewModal(false)}
                  className="px-4 py-1.5 bg-slate-700 hover:bg-slate-800 text-white font-bold text-xs rounded cursor-pointer"
                >
                  Close
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Mistake confirmation popup (replaces the browser confirm/prompt dialogs) */}
      <MistakeActionModal
        txId={mistakeTxId}
        onCancel={() => setMistakeTxId(null)}
        onConfirm={(txId, remark) => {
          setMistakeTxId(null);
          handleAuditAction(txId, 'MISTAKE', remark);
        }}
      />

      {/* Jantri View (F3) popup — same grid, toggles and totals as the live page */}
      <JantriViewModal
        open={showJantriModal}
        onClose={() => setShowJantriModal(false)}
        selectedTx={selectedTx}
        list={rows}
        // Declare Trans-Audit: the declared result highlighted in its Jantri View (per the Super
        // Admin's switch); Live Trans-Audit is undeclared, so it passes nothing as before
        shiftId={isDeclareMode ? selectedShiftId : undefined}
        date={isDeclareMode ? declareDate : undefined}
        highlightPage={isDeclareMode ? 'declare-trans-audit' : undefined}
      />

      {/* Party Wise -> "Party Trans Count" popup (live): Search | Excel, then SR / PARTY /
          COUNT / TOTAL-AMT. Opens empty; Search (focused, Enter runs it) fills it. */}
      {showPartyWiseModal && (
        <div
          onMouseDown={(e) => { ptcBackdropDownRef.current = e.target === e.currentTarget; }}
          onClick={(e) => {
            if (ptcBackdropDownRef.current && e.target === e.currentTarget) setShowPartyWiseModal(false);
            ptcBackdropDownRef.current = false;
          }}
          className="fixed inset-0 bg-black/60 backdrop-blur-xs flex items-center justify-center p-3 z-50 animate-in fade-in duration-150"
        >
          <div className="bg-white rounded-lg shadow-2xl max-w-5xl w-full overflow-hidden border border-slate-300 flex flex-col h-[80vh]">
            <div className="bg-[#24497e] text-white px-4 py-3 flex items-center justify-between">
              <h2 className="text-sm font-bold tracking-tight">Party Trans Count</h2>
              <button
                type="button"
                onClick={() => setShowPartyWiseModal(false)}
                className="text-white hover:text-slate-300 p-0.5 cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="px-3 py-2.5 flex items-center justify-between gap-2">
              <button
                id="ptc-search-btn"
                type="button"
                onClick={handlePartyTransCountSearch}
                disabled={ptcLoading}
                className="px-10 py-1.5 bg-[#00897b] hover:bg-[#00796b] text-white font-bold text-xs rounded shadow-xs cursor-pointer outline-none focus:ring-2 focus:ring-offset-1 focus:ring-[#00897b] disabled:opacity-80 inline-flex items-center gap-1.5"
              >
                Search
                {ptcLoading && <span className="inline-block h-3 w-3 rounded-full border-2 border-white border-t-transparent animate-spin" />}
              </button>
              <button
                type="button"
                onClick={handlePartyTransCountExcel}
                className="px-6 py-1.5 bg-[#00897b] hover:bg-[#00796b] text-white font-bold text-xs rounded shadow-xs cursor-pointer"
              >
                Excel
              </button>
            </div>
            <div className="flex-1 min-h-0 overflow-y-auto px-1 pb-1 pbmax-table-scrollbar">
              <table className="w-full text-left text-xs border-collapse">
                <thead className="sticky top-0">
                  <tr className="bg-[#152847] text-white font-bold text-[11px] uppercase">
                    <th className="py-2.5 px-3 w-12 border-r border-[#223b63]">Sr</th>
                    <th className="py-2.5 px-3 w-96 border-r border-[#223b63]">Party</th>
                    <th className="py-2.5 px-3 w-24 text-center border-r border-[#223b63]">Count</th>
                    <th className="py-2.5 px-3 w-44 text-center border-r border-[#223b63]">Total-Amt</th>
                    <th className="py-2.5 px-3"></th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 font-sans">
                  {ptcLoading ? (
                    <tr><td colSpan={5} className="py-8 text-center text-slate-400">Loading...</td></tr>
                  ) : ptcRows === null ? null : ptcRows.length === 0 ? (
                    <tr><td colSpan={5} className="py-8 text-center text-slate-400">No transactions found.</td></tr>
                  ) : (
                    ptcRows.map((r, i) => (
                      <tr key={r.party} className="hover:bg-slate-50">
                        <td className="py-1.5 px-3 font-mono text-slate-500 border-r border-slate-100">{i + 1}</td>
                        <td className="py-1.5 px-3 font-bold text-slate-900 uppercase border-r border-slate-100">{r.party}</td>
                        <td className="py-1.5 px-3 text-center font-mono text-slate-700 border-r border-slate-100">{r.count}</td>
                        <td className="py-1.5 px-3 text-center font-mono font-bold text-slate-900 border-r border-slate-100">{Math.round(r.total)}</td>
                        <td />
                      </tr>
                    ))
                  )}
                </tbody>
                {ptcRows && ptcRows.length > 0 && (
                  <tfoot className="sticky bottom-0">
                    <tr className="bg-[#152847] text-white font-bold text-[11px]">
                      <td className="py-2 px-3 border-r border-[#223b63]">{ptcRows.length}</td>
                      <td className="py-2 px-3 border-r border-[#223b63]">PARTY</td>
                      <td className="py-2 px-3 text-center border-r border-[#223b63]">{ptcRows.reduce((t, r) => t + r.count, 0)}</td>
                      <td className="py-2 px-3 text-center border-r border-[#223b63]">{Math.round(ptcRows.reduce((t, r) => t + r.total, 0))}</td>
                      <td />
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
