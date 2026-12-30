import React, { useState, useEffect, useMemo } from 'react';
import { useFitToViewport } from '../utils/useFitToViewport.js';
import { ShiftDto, UserSession, PredictionDto } from '@pb/types';
import { apiRequest } from '../api/client.js';
import { toast } from 'react-toastify';
import { DateDMYInput } from '../components/DateDMYInput.js';
import { declaredCellKeys, useDeclaredNumber, hlCls } from '../utils/declaredHighlight.js';
import { ArrowLeft, ArrowUpDown } from 'lucide-react';

interface LivePredictionPageProps {
  shifts: ShiftDto[];
  user?: UserSession | null;
  onNavigate?: (page: string) => void;
  isDeclareMode?: boolean;
}

interface PartyGridData {
  grid: { number: string; totalAmount: number }[];
  haruf: { digit: string; andarAmount: number; baharAmount: number }[];
}

// Last-Win popup row: a declaration this party won, newest first (GET
// /jantri/:shiftId/prediction/last-win/:partyId)
interface LastWinRow {
  date: string; // YYYY-MM-DD (the cycle the result was declared for)
  number: string;
  sale: number;
  payout: number;
  profit: number;
}

interface DeclarationHistoryItem {
  id: number;
  shiftId: number;
  winningNumber: string;
  declaredAt: string;
  // YYYY-MM-DD: the shift day the result was declared for (declaredAt is when Declare was pressed)
  cycleDate?: string;
}

// The shift day a declared result belongs to
const rowCycleDate = (row: DeclarationHistoryItem) => row.cycleDate || row.declaredAt.slice(0, 10);

const todayIso = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

// declaredAt is the declare moment's India (IST) wall-clock time as saved in the DB — the API
// sends it with a "Z", so reading it through new Date() added another +5:30 and, after 6:30 PM,
// showed the NEXT day (a 07-10 21:03 declare read 08-10). Its own YYYY-MM-DD is the real date.
const formatDateOnly = (dateVal?: string) => {
  if (!dateVal) return '-';
  const ymd = /^(\d{4})-(\d{2})-(\d{2})/.exec(dateVal);
  if (ymd) return `${ymd[3]}-${ymd[2]}-${ymd[1]}`;
  const d = new Date(dateVal);
  if (isNaN(d.getTime())) return dateVal;
  const day = String(d.getDate()).padStart(2, '0');
  const month = String(d.getMonth() + 1).padStart(2, '0');
  return `${day}-${month}-${d.getFullYear()}`;
};

// "+ 0" normalises -0 (a rounded-down tiny negative) so it never renders as "-0".
const inr = (n: number) => (Math.round(n) + 0).toLocaleString('en-IN');

export const LivePredictionPage: React.FC<LivePredictionPageProps> = ({ shifts, onNavigate, isDeclareMode = false }) => {
  const availableShifts = useMemo(() => {
    // Only active shifts belong in this dropdown — a disabled shift (Shift Manage's
    // Enable/Disable tab) shouldn't still be selectable here. Any newly added shift (e.g.
    // "NEW SHIFT") therefore shows up here as soon as it is created and active, with no
    // per-shift special-casing anywhere on this page.
    const activeOnly = shifts.filter(s => s.isActive !== false);
    // Declare Prediction's Shift filter lists every ACTIVE shift (never a deactivated one, not
    // even as a fallback), like the live panel. Only declared data is ever shown: a shift/date
    // whose result isn't declared yet loads no slips and raises "Record not available!" —
    // that gating lives in fetchPrediction via the API's isCycleDeclared.
    if (isDeclareMode) return activeOnly;
    const base = activeOnly.length > 0 ? activeOnly : shifts;
    return base;
  }, [shifts, isDeclareMode]);

  // No shift auto-selected on load — matches the live reference's default "-- CHOOSE --" /
  // blank state; data only ever loads once the user actually picks a shift (the effect below
  // already guards on `if (shiftId)`, so leaving this empty just means nothing fires yet).
  const [shiftId, setShiftId] = useState<string>('');
  const [dateStr, setDateStr] = useState<string>(todayIso);
  const [data, setData] = useState<PredictionDto | null>(null);
  const [focusNumber, setFocusNumber] = useState('');
  const [declareInput, setDeclareInput] = useState('');
  const [history, setHistory] = useState<DeclarationHistoryItem[]>([]);
  const [selectedParties, setSelectedParties] = useState<number[]>([]);
  // Clicking a party name opens that party's own collection grid for the same shift and date
  // — the live popup is titled with the party name and shows only their numbers, at RAW
  // amounts (DK ROHIT 50% -> cell 2 = 100, DK ROHIT 20% -> cell 3 = 100, Grand Total 100
  // each), not the net P&L the row beside it carries.
  // Same popup serves both entry points: a party row (titled with the party name) and an
  // Agent Groups row (titled "GROUP : <name>", covering every party in that group — the live
  // DK ROHIT SGR popup totals 200, i.e. both its parties' 100s added).
  const [gridPopupTitle, setGridPopupTitle] = useState<string | null>(null);
  const [partyGrid, setPartyGrid] = useState<PartyGridData | null>(null);
  const [partyGridLoading, setPartyGridLoading] = useState(false);
  // Last-Win popup (live): the badge's party name as the title, and its winning days
  const [lastWinParty, setLastWinParty] = useState<string | null>(null);
  const [lastWinRows, setLastWinRows] = useState<LastWinRow[]>([]);
  const [lastWinLoading, setLastWinLoading] = useState(false);
  const [loading, setLoading] = useState(false);

  const selectedShift = shifts.find(s => String(s.id) === shiftId);
  // declared number + its Andar / Bahar haruf shown in green in the Jantri popup
  const declaredKeys = declaredCellKeys(useDeclaredNumber(shiftId, dateStr, isDeclareMode ? 'declare-prediction' : undefined));

  const fetchPrediction = async (id: string, date: string, number?: string) => {
    if (!id) return;
    setLoading(true);
    try {
      const qs = new URLSearchParams();
      if (number) qs.set('number', number);
      if (date) qs.set('date', date);
      const suffix = qs.toString() ? `?${qs.toString()}` : '';
      const res = await apiRequest<PredictionDto>(`/jantri/${id}/prediction${suffix}`);
      // Declare Prediction shows DECLARED cycles only: when the chosen date's result hasn't
      // been declared (e.g. the date was moved onto a still-open day), its slips are not shown —
      // the grid stays at zeros with no parties / agent groups, same as an empty declared day.
      const undeclaredCycle = isDeclareMode && res.data?.isCycleDeclared === false;
      // Live Prediction is for a cycle still awaiting its result: once the cycle's number is
      // declared (as live), its sales / P&L / parties / agent groups are no longer shown — the
      // number grid sits at zeros, only the declared results list stays — with the
      // "Record not avaliable!" toast below.
      const declaredCycleLive = !isDeclareMode && res.data?.isCycleDeclared === true;
      if (res.data) {
        setData(undeclaredCycle || declaredCycleLive
          ? {
              ...res.data,
              totalCollected: 0,
              netCollected: 0,
              numberPreview: res.data.numberPreview.map(n => ({ ...n, sale: 0, liability: 0, profitLoss: 0 })),
              parties: [],
              agentGroups: [],
            }
          : res.data);
      }
      // Declare Prediction: no record for that declared shift + date (no slips, or the date's
      // result isn't declared) gets the live panel's top-right "Error — Record not available!"
      // toast (the grid still shows its zeros). Only on a shift/date search, not on a number
      // click within results already loaded.
      if (isDeclareMode && !number && (!res.data || undeclaredCycle || (res.data.parties || []).length === 0)) {
        toast.error(
          <div>
            <div className="font-bold text-base">Error</div>
            <div className="text-sm mt-0.5">Record not available!</div>
          </div>,
          { toastId: 'declare-prediction-no-record' }
        );
      }
      // Live Prediction: the shift has no slips for the date (null response / no parties) ->
      // the live "Error / Record not avaliable!" toast; the grid still shows its zeros. Not on
      // a number click within results already loaded.
      if (!isDeclareMode && !number && (!res.data || declaredCycleLive || (res.data.parties || []).length === 0)) {
        toast.error(
          <div>
            <div className="font-bold text-base">Error</div>
            <div className="text-sm mt-0.5">Record not avaliable!</div>
          </div>,
          { toastId: 'live-prediction-no-record' }
        );
      }
    } catch (err) {
      console.warn('Failed to load prediction data:', err);
    } finally {
      setLoading(false);
    }
  };

  const fetchHistory = async (id: string) => {
    if (!id) return;
    try {
      const res = await apiRequest<DeclarationHistoryItem[]>(`/declarations/summary?shiftId=${id}`);
      if (res.data) setHistory(res.data.slice(0, 30));
    } catch (err) {
      console.warn('Failed to load declaration history:', err);
    }
  };

  // Picking a shift also snaps the Date filter to that shift's own live cycle date, the way
  // the live reference shows the selected shift's date rather than a stale calendar day.
  // Both state updates are batched, so the effect below still fires exactly once.
  const handleShiftChange = (nextId: string) => {
    const next = shifts.find(s => String(s.id) === nextId);
    setShiftId(nextId);
    setFocusNumber('');
    setSelectedParties([]);
    if (next?.openDate) setDateStr(next.openDate);
  };

  useEffect(() => {
    if (isDeclareMode) {
      // Declare Prediction (live flow): choosing a Shift / Date only sets the filter — data
      // loads when Search is pressed. Whatever was on screen belonged to the previous filter,
      // so it's cleared rather than left showing (and declarable) under the new shift.
      setSelectedParties([]);
      setData(null);
      setHistory([]);
      return;
    }
    if (shiftId) {
      // A different cycle means a different party list, so any ticked rows are stale.
      setSelectedParties([]);
      fetchPrediction(shiftId, dateStr, focusNumber || undefined);
      fetchHistory(shiftId);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shiftId, dateStr]);

  // Reuses the shared collection endpoint with its party filter, so the popup shows exactly
  // what the Collection page would for that one party — no second source of truth.
  const openGrid = async (title: string, partyIds: number[]) => {
    if (partyIds.length === 0) return;
    setGridPopupTitle(title);
    setPartyGrid(null);
    setPartyGridLoading(true);
    try {
      const qs = new URLSearchParams({ shiftId, date: dateStr });
      for (const id of partyIds) qs.append('partyIds', String(id));
      const res = await apiRequest<PartyGridData>(`/transactions/collection?${qs.toString()}`);
      if (res.data) setPartyGrid(res.data);
    } catch (err) {
      console.warn('Failed to load grid:', err);
    } finally {
      setPartyGridLoading(false);
    }
  };

  // Last-Win badge click: that party's winning days in this shift (date + P&L), as live
  const openLastWin = async (partyId: number, partyName: string) => {
    if (!shiftId) return;
    setLastWinParty(partyName);
    setLastWinRows([]);
    setLastWinLoading(true);
    try {
      const res = await apiRequest<LastWinRow[]>(`/jantri/${shiftId}/prediction/last-win/${partyId}`);
      setLastWinRows(res.data || []);
    } catch (err: any) {
      console.warn('Failed to load last-win days:', err);
      toast.error(err?.message || 'Failed to load last-win details');
    } finally {
      setLastWinLoading(false);
    }
  };
  const closeLastWin = () => {
    setLastWinParty(null);
    setLastWinRows([]);
  };
  // Esc closes the Last-Win popup, the same as its X / a click outside
  useEffect(() => {
    if (!lastWinParty) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') closeLastWin(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [lastWinParty]);

  const closePartyGrid = () => {
    setGridPopupTitle(null);
    setPartyGrid(null);
  };

  // Cells are keyed 1-100 on screen; the API returns "00".."99", with "00" sitting in the
  // last cell — same mapping the Collection page uses.
  const partyCell = (num: number) => {
    const key = num === 100 ? '00' : String(num).padStart(2, '0');
    return partyGrid?.grid.find(g => g.number === key)?.totalAmount || 0;
  };
  const partyHaruf = (digit: number, type: 'andar' | 'bahar') => {
    const cell = partyGrid?.haruf.find(h => h.digit === String(digit));
    return (type === 'andar' ? cell?.andarAmount : cell?.baharAmount) || 0;
  };
  const partyRowTotal = (r: number) => {
    let sum = 0;
    for (let c = 1; c <= 10; c++) sum += partyCell(r * 10 + c);
    return sum;
  };
  const partyColTotal = (c: number) => {
    let sum = 0;
    for (let r = 0; r < 10; r++) sum += partyCell(r * 10 + c);
    return sum;
  };
  const partyDaraTotal = (partyGrid?.grid || []).reduce((s, g) => s + g.totalAmount, 0);
  const partyBaharTotal = (partyGrid?.haruf || []).reduce((s, h) => s + h.baharAmount, 0);
  const partyAndarTotal = (partyGrid?.haruf || []).reduce((s, h) => s + h.andarAmount, 0);
  const partyGrandTotal = partyDaraTotal + partyBaharTotal + partyAndarTotal;

  const reload = () => fetchPrediction(shiftId, dateStr, focusNumber || undefined);

  // Live Enter flow: the page opens on Shift; Enter walks Shift -> Date DD -> MM -> YYYY ->
  // Search, and Enter on Search searches (spinner while it runs)
  const focusPred = (id: string) => {
    const el = document.getElementById(id) as HTMLInputElement | null;
    el?.focus();
    if (el instanceof HTMLInputElement) el.select();
  };
  useEffect(() => {
    const id = requestAnimationFrame(() => focusPred('pred-shift'));
    return () => cancelAnimationFrame(id);
  }, []);

  const handleSearch = (e: React.FormEvent) => {
    e.preventDefault();
    if (loading) return;
    // Live: Search on "-- CHOOSE --" -> "Message / Please choose a valid shift!"
    if (!shiftId) {
      toast.error(
        <div>
          <div className="font-bold text-base">Message</div>
          <div className="text-sm mt-0.5">Please choose a valid shift!</div>
        </div>,
        { toastId: 'prediction-no-shift' }
      );
      focusPred('pred-shift');
      return;
    }
    reload();
    // Declare Prediction loads everything on Search, including the declared-results history
    // (Result 30 Days / declare panel) that Live Prediction loads on shift change.
    if (isDeclareMode) fetchHistory(shiftId);
  };

  // Clicking a number in the left panel focuses it immediately (matching the live reference —
  // no need to also press Search), which re-fetches the party-wise P&L panel for "if this
  // number wins" while the number grid itself (already fully loaded) updates instantly.
  const handleNumberClick = (num: string) => {
    setFocusNumber(num);
    fetchPrediction(shiftId, dateStr, num);
  };

  const focusPadded = (focusNumber || '').padStart(2, '0');
  const focusPreview = focusNumber ? data?.numberPreview.find(n => n.number === focusPadded) : undefined;

  // Both the "Amt" (numbers grid) and "P & L" (party list) columns are click-to-sort in the
  // live reference (the small icon next to each header) — Amt defaults to descending (highest
  // profit first), P & L defaults to ascending (worst P&L first), matching evidenced screenshots.
  const [amtSortDir, setAmtSortDir] = useState<'asc' | 'desc'>('desc');
  const [pnlSortDir, setPnlSortDir] = useState<'asc' | 'desc'>('asc');

  // Left panel is the full 00-99 grid sorted by Amt (profit if that number wins) — not a
  // declaration-history list — matching the live reference exactly. Ties (every number nobody
  // has staked shares the same Amt) fall back to ascending number order so the grid reads
  // predictably instead of shuffling between refreshes.
  const sortedNumbers = useMemo(() => {
    const list = [...(data?.numberPreview || [])];
    list.sort((a, b) => {
      const diff = amtSortDir === 'desc' ? b.profitLoss - a.profitLoss : a.profitLoss - b.profitLoss;
      return diff !== 0 ? diff : a.number.localeCompare(b.number);
    });
    return list;
  }, [data, amtSortDir]);

  const sortedParties = useMemo(() => {
    const list = [...(data?.parties || [])];
    list.sort((a, b) => pnlSortDir === 'desc' ? b.pnl - a.pnl : a.pnl - b.pnl);
    return list;
  }, [data, pnlSortDir]);

  // "Result 30 Days" badge = how many times this number was the actual declared winner within
  // the recent history window already fetched for the right-side declaration list.
  const winCountByNumber = useMemo(() => {
    const map = new Map<string, number>();
    for (const h of history) {
      const padded = h.winningNumber.padStart(2, '0');
      map.set(padded, (map.get(padded) || 0) + 1);
    }
    return map;
  }, [history]);

  const allPartiesSelected = sortedParties.length > 0 && selectedParties.length === sortedParties.length;

  // Jantri button (under the party list): the ticked parties' combined Jantri in the grid popup,
  // titled "<first party> and N more..." as live; nothing ticked -> "Invalid" toast
  const openSelectedJantri = () => {
    const picked = (data?.parties || []).filter(p => selectedParties.includes(p.partyId));
    if (picked.length === 0) {
      toast.error(
        <div>
          <div className="font-bold text-base">Invalid</div>
          <div className="text-sm mt-0.5">Please select at least one party!</div>
        </div>,
        { toastId: 'prediction-jantri-no-party' }
      );
      return;
    }
    openGrid(`${picked[0].partyName} and ${picked.length - 1} more...`, picked.map(p => p.partyId));
  };

  const toggleParty = (partyId: number) => {
    setSelectedParties(prev => prev.includes(partyId) ? prev.filter(id => id !== partyId) : [...prev, partyId]);
  };

  const toggleAllParties = () => {
    setSelectedParties(allPartiesSelected ? [] : sortedParties.map(p => p.partyId));
  };

  const validateNumber = (raw: string): string | null => {
    const trimmed = raw.trim();
    if (!/^\d{1,2}$/.test(trimmed)) return null;
    const padded = trimmed.padStart(2, '0');
    return parseInt(padded, 10) >= 0 && parseInt(padded, 10) <= 99 ? padded : null;
  };

  // cycleDate: the shift day to declare — the Date on screen, so an old date's result lands on
  // that date's cycle and not on the shift's current open day
  const declareNumber = async (raw: string, cycleDate: string) => {
    const padded = validateNumber(raw);
    if (!padded) {
      alert('Enter a valid winning number between 00 and 99.');
      return false;
    }
    await apiRequest(`/declarations/${shiftId}`, {
      method: 'POST',
      body: JSON.stringify({ winningNumber: padded, cycleDate }),
    });
    return true;
  };

  const handleDeclare = async () => {
    if (!shiftId) {
      alert('Choose a shift first.');
      return;
    }
    if (!declareInput.trim()) return;
    if (!window.confirm(`Declare winning number "${declareInput}" for ${selectedShift?.name} (${formatDateOnly(dateStr)})?`)) return;
    try {
      if (!(await declareNumber(declareInput, dateStr))) return;
      alert('Result declared successfully.');
      setDeclareInput('');
      fetchHistory(shiftId);
      reload();
    } catch (err: any) {
      alert(err.message || 'Failed to declare result');
    }
  };

  // ReDeclare = reverse this declaration, then declare the corrected number in its place.
  // Only offered for the shift's CURRENT cycle: declaring writes the live shift row, so
  // re-declaring an older, already-rolled-over cycle would overwrite today's live state.
  const handleReDeclare = async (row: DeclarationHistoryItem) => {
    const entered = window.prompt(`Re-declare result for ${selectedShift?.name}. Enter the corrected number:`, row.winningNumber);
    if (entered === null) return;
    const padded = validateNumber(entered);
    if (!padded) {
      alert('Enter a valid winning number between 00 and 99.');
      return;
    }
    if (!window.confirm(`Replace declared number ${row.winningNumber} with ${padded}?`)) return;
    try {
      await apiRequest(`/declarations/${shiftId}/reverse`, {
        method: 'POST',
        body: JSON.stringify({ declarationId: row.id }),
      });
      await declareNumber(padded, rowCycleDate(row));
      alert('Result re-declared successfully.');
      fetchHistory(shiftId);
      reload();
    } catch (err: any) {
      alert(err.message || 'Failed to re-declare result');
    }
  };

  const handleUnDeclare = async (declarationId: number) => {
    if (!window.confirm('Undo this declaration?')) return;
    try {
      await apiRequest(`/declarations/${shiftId}/reverse`, {
        method: 'POST',
        body: JSON.stringify({ declarationId }),
      });
      fetchHistory(shiftId);
      reload();
    } catch (err: any) {
      alert(err.message || 'Failed to reverse declaration');
    }
  };

  const isCurrentCycleRow = (row: DeclarationHistoryItem) => {
    if (!selectedShift) return false;
    return rowCycleDate(row) === selectedShift.openDate;
  };

  const headRow = 'bg-[#152847] text-white font-bold text-[10px]';

  // The page root is height-bounded to the viewport (same h/max-h/min-h + overflow-hidden
  // pattern already used by Transaction List / Transaction Audit) so the panels inside can
  // actually scroll — without that bound, `flex-1 overflow-y-auto` never clips and the whole
  // document stretches into one long list instead. Every flex ancestor of a scroll area also
  // needs min-h-0, otherwise its default min-height:auto lets it grow past the bound again.
  // The page fills exactly the room under the header (re-measured on any size change), so the
  // browser never shows a page scrollbar — every panel scrolls inside itself
  const { ref: pageRef, height: pageHeight } = useFitToViewport<HTMLDivElement>(520);
  // Phone (below 768 px): natural page height, the filters in a card, and the panels stacked —
  // Numbers, Parties (cards), Agent Groups, Declare — each with its own scroll; desktop unchanged
  const [isPhone, setIsPhone] = useState(() => typeof window !== 'undefined' && window.matchMedia('(max-width: 767px)').matches);
  useEffect(() => {
    const mq = window.matchMedia('(max-width: 767px)');
    const on = () => setIsPhone(mq.matches);
    on();
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, []);
  return (
    <div
      ref={pageRef}
      style={pageHeight && !isPhone ? { height: pageHeight, maxHeight: pageHeight } : undefined}
      className={isPhone
        ? 'min-h-full bg-[#eef1f6] p-2 flex flex-col gap-2 text-slate-800 select-none font-sans text-xs'
        : 'h-[calc(100vh-82px)] max-h-[calc(100vh-82px)] min-h-[520px] bg-[#eaedf2] p-2.5 sm:p-3 flex flex-col justify-between text-slate-800 select-none font-sans text-xs overflow-hidden'}
    >
      <div className={isPhone ? 'flex flex-col gap-2' : 'bg-white rounded-md shadow-sm border border-slate-300 overflow-hidden flex flex-col flex-1 min-h-0'}>
        <form onSubmit={handleSearch} className={isPhone
          ? 'p-3 grid grid-cols-2 gap-2.5 rounded-xl border border-slate-200 bg-white shadow-sm'
          : 'p-2 sm:p-2.5 flex flex-wrap items-center gap-2.5 border-b border-slate-200 bg-white'}>
          <div className={isPhone ? 'col-span-2 flex items-center gap-2' : 'contents'}>
          <button
            type="button"
            onClick={() => onNavigate && onNavigate('dashboard')}
            className="p-1 text-slate-800 hover:bg-slate-100 rounded transition-colors"
          >
            <ArrowLeft className="w-4 h-4" />
          </button>
          <span className={isPhone ? 'font-extrabold text-[17px] text-[#152847] tracking-tight' : 'font-bold text-sm text-slate-900 tracking-tight mr-1'}>
            {isDeclareMode ? 'Declare Prediction' : 'Live Prediction'}
          </span>
          {isPhone && data && (
            <span className="ml-auto font-mono font-semibold text-[11px] text-slate-500">{sortedParties.length} part{sortedParties.length === 1 ? 'y' : 'ies'}</span>
          )}
          </div>
          <div className={isPhone ? 'flex flex-col gap-1 min-w-0' : 'flex items-center gap-1.5'}>
            <span className={isPhone ? 'text-slate-600 font-semibold text-[11px]' : 'text-slate-600 font-medium text-xs'}>Shift</span>
            <select
              id="pred-shift"
              value={shiftId}
              onChange={(e) => handleShiftChange(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); focusPred('pred-date-dd'); } }}
              className={`px-3 bg-white border border-slate-300 text-xs font-bold text-slate-900 uppercase focus:outline-none focus:bg-[#fef08a] focus:border-amber-300 cursor-pointer shadow-xs ${isPhone ? 'py-2 rounded-lg w-full min-w-0' : 'py-1 rounded min-w-32'}`}
            >
              <option value="">-- CHOOSE --</option>
              {availableShifts.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
            </select>
          </div>
          <div className={isPhone ? 'flex flex-col gap-1 min-w-0 [&>div]:py-2 [&>div]:rounded-lg [&>div]:justify-center' : 'flex items-center gap-1.5'}>
            <span className={isPhone ? 'text-slate-600 font-semibold text-[11px]' : 'text-slate-600 font-medium text-xs'}>Date</span>
            {/* DD / MM / YYYY as live */}
            <DateDMYInput value={dateStr} onChange={setDateStr} idPrefix="pred-date" onEnterFromYear={() => focusPred('pred-search-btn')} />
          </div>
          <button
            id="pred-search-btn"
            type="submit"
            disabled={loading}
            className={isPhone
              ? 'col-span-2 py-2.5 bg-[#00897b] active:bg-[#00695c] text-white font-bold text-[12.5px] rounded-xl shadow-xs focus:outline-none disabled:opacity-80 inline-flex items-center justify-center gap-1.5'
              : 'px-4 py-1 bg-[#00897b] hover:bg-[#00796b] active:bg-[#00695c] text-white font-bold text-xs rounded shadow-xs transition-colors focus:outline-none focus:ring-2 focus:ring-amber-400 disabled:opacity-80 inline-flex items-center gap-1.5'}
          >
            Search
            {/* Spinner while it loads, as on live */}
            {loading && <span className="inline-block h-3 w-3 rounded-full border-2 border-white border-t-transparent animate-spin" />}
          </button>
        </form>

        {/* Phone: the selected number / profit and Jantri at the top (the party panel's footer on desktop) */}
        {isPhone && (
          <div className="rounded-xl bg-[#152847] text-white px-3.5 py-2.5 flex items-center justify-between gap-2">
            <span className="text-[12px] font-semibold leading-tight">
              Number: <span className="font-mono font-bold">{focusNumber ? focusPadded : '-'}</span>
              <span className="block">Profit: <span className="font-mono font-extrabold text-[14px]">{inr(focusPreview ? focusPreview.profitLoss : (data?.netCollected ?? 0))}</span></span>
            </span>
            <button type="button" onClick={openSelectedJantri}
              className="px-5 py-2 bg-[#00897b] active:bg-[#00695c] text-white font-bold text-[12.5px] rounded-lg shadow-xs">Jantri</button>
          </div>
        )}

        <div className={isPhone ? 'flex flex-col gap-2' : 'flex-1 min-h-0 flex overflow-hidden'}>
          {/* 1. NUMBERS — Result 30 Days / Number / Sale / Amt */}
          <div className={isPhone
            ? 'flex flex-col rounded-xl border border-slate-200 bg-white shadow-sm overflow-hidden'
            : 'w-64 lg:w-[23rem] flex-shrink-0 flex flex-col min-h-0 border-r border-slate-300 overflow-hidden'}>
            {isPhone && <div className="px-3 py-2 font-extrabold text-[13px] text-[#152847] border-b border-slate-100">Numbers <span className="font-normal text-[10.5px] text-slate-500">(tap a number to preview it)</span></div>}
            {/* Header lives inside the scroller as a sticky thead (same approach as the party
                table below) so the scrollbar's gutter can't push the body columns out of
                alignment with a separately-rendered header table. */}
            <div className={isPhone ? 'max-h-[50vh] overflow-y-auto pbmax-table-scrollbar' : 'flex-1 min-h-0 overflow-y-scroll pbmax-table-scrollbar'}>
              <table className="w-full text-left text-xs border-collapse table-fixed">
                <colgroup><col className="w-14" /><col /><col /><col /></colgroup>
                <thead className="sticky top-0 z-10">
                  <tr className={headRow}>
                    <th className="py-2 px-2 border-r border-[#223b63] text-center">Result<br />30 Days</th>
                    <th className="py-2 px-2 border-r border-[#223b63] text-center">Number</th>
                    <th className="py-2 px-2 border-r border-[#223b63] text-right">Sale</th>
                    <th
                      className="py-2 px-2 text-right cursor-pointer select-none hover:bg-[#1c3a63]"
                      onClick={() => setAmtSortDir(d => d === 'desc' ? 'asc' : 'desc')}
                      title="Click to toggle sort order"
                    >
                      <span className="inline-flex items-center gap-1">
                        Amt <ArrowUpDown className="w-3 h-3" />
                      </span>
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {sortedNumbers.map(n => {
                    const winCount = winCountByNumber.get(n.number) || 0;
                    const isFocused = !!focusNumber && focusPadded === n.number;
                    return (
                      <tr
                        key={n.number}
                        onClick={() => handleNumberClick(n.number)}
                        className={`cursor-pointer hover:bg-amber-50 ${isFocused ? 'bg-amber-100' : ''}`}
                      >
                        <td className="py-2 px-2 text-center border-r border-slate-200">
                          {winCount > 0 ? (
                            <span className="inline-flex items-center justify-center w-6 h-5 rounded-xs bg-[#00897b] text-white text-[10px] font-bold">
                              {winCount}
                            </span>
                          ) : null}
                        </td>
                        <td className="py-2 px-2 text-center font-bold text-[13px] text-slate-700 border-r border-slate-200">{n.number}</td>
                        <td className="py-2 px-2 text-right text-[13px] font-semibold text-slate-700 border-r border-slate-200">{inr(n.sale)}</td>
                        <td className={`py-2 px-2 text-right text-[13px] font-bold ${n.profitLoss < 0 ? 'text-rose-600' : 'text-[#16a34a]'}`}>
                          {inr(n.profitLoss)}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>

          {/* 2. PARTIES — Sr / select / Party / Sale / P&L / Last-Win (phone: a card per party) */}
          {isPhone && (
            <div className="flex flex-col rounded-xl border border-slate-200 bg-white shadow-sm overflow-hidden">
              <div className="px-3 py-2 border-b border-slate-100 flex items-center gap-2">
                <span className="flex-1 font-extrabold text-[13px] text-[#152847]">Parties</span>
                <label className="flex items-center gap-1.5 text-[11px] font-semibold text-slate-600">
                  <input type="checkbox" checked={allPartiesSelected} onChange={toggleAllParties} className="w-4 h-4 cursor-pointer" /> All
                </label>
                <button type="button" onClick={() => setPnlSortDir(d => d === 'desc' ? 'asc' : 'desc')}
                  className="px-2 py-1 rounded-lg bg-[#f1f4fa] text-[10.5px] font-bold text-slate-700 inline-flex items-center gap-1">
                  P&amp;L <ArrowUpDown className="w-3 h-3" />
                </button>
              </div>
              <div className="max-h-[60vh] overflow-y-auto p-2 flex flex-col gap-2 bg-[#f4f6fa]">
                {loading ? (
                  <div className="py-8 text-center text-slate-400">Loading...</div>
                ) : !data || sortedParties.length === 0 ? (
                  <div className="py-8 text-center text-slate-400">No active parties this cycle.</div>
                ) : sortedParties.map((p, idx) => {
                  const picked = selectedParties.includes(p.partyId);
                  return (
                    <div key={p.partyId} className={`rounded-xl border shadow-sm p-3 ${picked ? 'bg-amber-50 border-amber-200' : 'bg-white border-slate-200'}`}>
                      <div className="flex items-center gap-2">
                        <input type="checkbox" checked={picked} onChange={() => toggleParty(p.partyId)} className="w-4 h-4 cursor-pointer shrink-0" />
                        <span className="h-5 min-w-6 px-1.5 rounded-md bg-[#152847] text-white text-[10px] font-bold font-mono flex items-center justify-center">{idx + 1}</span>
                        <button type="button" onClick={() => openGrid(p.partyName, [p.partyId])} title="Show this party's numbers"
                          className="flex-1 min-w-0 text-left font-extrabold text-[13.5px] text-slate-900 uppercase leading-tight underline decoration-slate-300 underline-offset-2">
                          {p.partyName}
                        </button>
                        {p.lastWin > 0 && (
                          <button type="button" onClick={() => openLastWin(p.partyId, p.partyName)} title="Show this party's winning days"
                            className={`shrink-0 px-2 h-6 rounded-full text-white text-[10.5px] font-bold ${p.lastWin === 1 ? 'bg-[#00897b]' : 'bg-[#dc2626]'}`}>
                            Win {p.lastWin}
                          </button>
                        )}
                      </div>
                      <div className="grid grid-cols-2 gap-1.5 mt-2">
                        <div className="rounded-lg px-2 py-1.5 bg-[#f1f4fa]">
                          <div className="text-[9.5px] text-slate-500">Sale</div>
                          <div className="font-mono font-bold text-[13px] text-slate-800">{inr(p.sale)}</div>
                        </div>
                        <div className="rounded-lg px-2 py-1.5 bg-[#f1f4fa]">
                          <div className="text-[9.5px] text-slate-500">P&amp;L</div>
                          <div className={`font-mono font-extrabold text-[13px] ${p.pnl >= 0 ? 'text-[#16a34a]' : 'text-rose-600'}`}>{inr(p.pnl)}</div>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
          <div className={`${isPhone ? 'hidden' : 'flex'} flex-1 min-w-0 flex-col min-h-0 overflow-hidden border-r border-slate-300`}>
            <div className="flex-1 min-h-0 overflow-y-auto pbmax-table-scrollbar">
              <table className="w-full text-left text-xs border-collapse">
                <thead className="sticky top-0 z-10">
                  <tr className={`${headRow} text-[11px]`}>
                    <th className="py-2 px-2 border-r border-[#223b63] w-10 text-center">Sr</th>
                    <th className="py-2 px-2 border-r border-[#223b63] w-8 text-center">
                      <input
                        type="checkbox"
                        checked={allPartiesSelected}
                        onChange={toggleAllParties}
                        className="cursor-pointer align-middle"
                        title="Select all parties"
                      />
                    </th>
                    <th className="py-2 px-2 border-r border-[#223b63]">Party</th>
                    <th className="py-2 px-2 border-r border-[#223b63] text-right w-24">Sale</th>
                    <th
                      className="py-2 px-2 text-right w-24 border-r border-[#223b63] cursor-pointer select-none hover:bg-[#1c3a63]"
                      onClick={() => setPnlSortDir(d => d === 'desc' ? 'asc' : 'desc')}
                      title="Click to toggle sort order"
                    >
                      <span className="inline-flex items-center gap-1">
                        P&amp;L <ArrowUpDown className="w-3 h-3" />
                      </span>
                    </th>
                    <th className="py-2 px-2 text-center w-20">Last-Win</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {loading ? (
                    <tr><td colSpan={6} className="py-8 text-center text-slate-400">Loading...</td></tr>
                  ) : !data || sortedParties.length === 0 ? (
                    <tr><td colSpan={6} className="py-8 text-center text-slate-400">No active parties this cycle.</td></tr>
                  ) : (
                    sortedParties.map((p, idx) => (
                      <tr key={p.partyId} className={`hover:bg-slate-50 ${selectedParties.includes(p.partyId) ? 'bg-amber-50' : ''}`}>
                        <td className="py-2.5 px-2 text-center text-[13px] font-semibold text-slate-600 border-r border-slate-200">{idx + 1}.</td>
                        <td className="py-2.5 px-2 text-center border-r border-slate-200">
                          <input
                            type="checkbox"
                            checked={selectedParties.includes(p.partyId)}
                            onChange={() => toggleParty(p.partyId)}
                            className="cursor-pointer align-middle"
                          />
                        </td>
                        <td className="py-2.5 px-2 border-r border-slate-200 bg-[#f4f4f4]">
                          <button
                            type="button"
                            onClick={() => openGrid(p.partyName, [p.partyId])}
                            title="Show this party's numbers"
                            className="text-[13px] font-bold text-slate-700 uppercase hover:text-[#1662c6] hover:underline cursor-pointer text-left"
                          >
                            {p.partyName}
                          </button>
                        </td>
                        <td className="py-2.5 px-2 text-right text-[13px] font-semibold text-slate-700 border-r border-slate-200">{inr(p.sale)}</td>
                        <td className={`py-2.5 px-2 text-right text-[13px] font-bold border-r border-slate-200 ${p.pnl >= 0 ? 'text-[#16a34a]' : 'text-rose-600'}`}>
                          {inr(p.pnl)}
                        </td>
                        <td className="py-2.5 px-2 text-center">
                          {p.lastWin > 0 ? (
                            <button
                              type="button"
                              onClick={() => openLastWin(p.partyId, p.partyName)}
                              title="Show this party's winning days"
                              className={`inline-flex items-center justify-center min-w-6 px-1.5 h-5 rounded-xs text-white text-[10px] font-bold cursor-pointer hover:opacity-85 ${p.lastWin === 1 ? 'bg-[#00897b]' : 'bg-[#dc2626]'}`}
                            >
                              {p.lastWin}
                            </button>
                          ) : (
                            <span className="text-slate-300">-</span>
                          )}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
            <div className="bg-[#152847] text-white text-base font-bold py-2.5 px-3 flex items-center justify-between">
              <span>
                Number: {focusNumber ? focusPadded : '-'} | Profit: {inr(focusPreview ? focusPreview.profitLoss : (data?.netCollected ?? 0))}
              </span>
              <button
                type="button"
                onClick={openSelectedJantri}
                className="px-8 py-1.5 bg-[#00897b] hover:bg-[#00796b] text-white font-bold text-sm rounded-xs shadow-xs"
              >
                Jantri
              </button>
            </div>
          </div>

          {/* 3. AGENT GROUPS */}
          {isPhone && (
            <div className="rounded-xl border border-slate-200 bg-white shadow-sm overflow-hidden">
              <div className="px-3 py-2 font-extrabold text-[13px] text-[#152847] border-b border-slate-100">Agent Groups</div>
              {(data?.agentGroups || []).length === 0 ? (
                <div className="py-5 text-center text-slate-400">No agent groups.</div>
              ) : (
                <div className="p-2 grid grid-cols-2 gap-1.5 max-h-[45vh] overflow-y-auto">
                  {(data?.agentGroups || []).map(a => (
                    <button key={a.agentName} type="button" onClick={() => openGrid(`GROUP : ${a.agentName}`, a.partyIds || [])}
                      title="Show this group's numbers"
                      className="rounded-lg bg-[#f1f4fa] active:bg-amber-50 px-2 py-1.5 text-left min-w-0">
                      <div className="font-bold text-slate-800 uppercase text-[11.5px] truncate">{a.agentName}</div>
                      <div className="font-mono font-bold text-[#16a34a] text-[12px]">{inr(a.sale)}</div>
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}
          <div className={`${isPhone ? 'hidden' : 'flex'} w-52 flex-shrink-0 flex-col min-h-0 border-r border-slate-300 overflow-hidden`}>
            <div className="flex-1 min-h-0 overflow-y-auto pbmax-table-scrollbar">
              <table className="w-full text-left text-xs border-collapse">
                <thead className="sticky top-0 z-10">
                  <tr className={`${headRow} text-[11px]`}>
                    <th className="py-2 px-2 text-center" colSpan={2}>Agent Groups</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {(data?.agentGroups || []).map(a => (
                    <tr
                      key={a.agentName}
                      onClick={() => openGrid(`GROUP : ${a.agentName}`, a.partyIds || [])}
                      title="Show this group's numbers"
                      className="cursor-pointer hover:bg-amber-50"
                    >
                      <td colSpan={2} className="py-1 px-2 text-center leading-tight">
                        <div className="font-bold text-slate-700 uppercase text-[12px]">{a.agentName}</div>
                        <div className="font-bold text-[#16a34a] text-[12px]">{inr(a.sale)}</div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          {/* 4. DECLARE + 30-day result history — Live Prediction only. The live Declare
              Prediction page has no Number / Declare / ReDeclare / UnDeclare panel; it only
              shows the declared shift's data, so the panel is left out in declare mode. */}
          {!isDeclareMode && (
          <div className={isPhone
            ? 'flex flex-col rounded-xl border border-slate-200 bg-white shadow-sm overflow-hidden'
            : 'w-72 lg:w-96 flex-shrink-0 flex flex-col min-h-0 overflow-hidden'}>
            <div className={`bg-[#152847] flex items-stretch ${isPhone ? 'p-1.5 gap-1 [&>input]:py-2 [&>button]:rounded-lg [&>button]:py-2' : ''}`}>
              <span className="text-white font-bold text-[11px] py-2 px-2 flex items-center">Number</span>
              <input
                type="text"
                maxLength={2}
                value={declareInput}
                onChange={(e) => setDeclareInput(e.target.value.replace(/\D/g, ''))}
                className="flex-1 min-w-0 my-1 mx-1 px-2 bg-white border border-slate-300 rounded text-xs font-bold text-center"
              />
              <button
                type="button"
                onClick={handleDeclare}
                className="px-4 bg-[#1662c6] hover:bg-[#1354ab] text-white font-bold text-xs"
              >
                Declare
              </button>
            </div>

            <div className={isPhone ? 'max-h-[45vh] overflow-y-auto pbmax-table-scrollbar' : 'flex-1 min-h-0 overflow-y-scroll pbmax-table-scrollbar'}>
              <table className="w-full text-left text-xs border-collapse table-fixed">
                <colgroup><col /><col className="w-24" /><col className="w-24" /></colgroup>
                <thead className="sticky top-0 z-10">
                  <tr className="bg-[#1e3a63] text-white font-bold text-[10px]">
                    <th className="py-1.5 px-2 border-r border-[#2b4c7e]">Result</th>
                    <th className="py-1.5 px-2 border-r border-[#2b4c7e] text-center">Action</th>
                    <th className="py-1.5 px-2 text-center">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {history.length === 0 ? (
                    <tr><td colSpan={3} className="py-6 text-center text-slate-400">No results declared yet.</td></tr>
                  ) : history.map(h => (
                    <tr key={h.id} className="hover:bg-slate-50">
                      <td className="py-1.5 px-2 border-r border-slate-200 text-center leading-tight">
                        <div className="font-bold text-[13px] text-slate-700">{h.winningNumber}</div>
                        <div className="text-[10px] text-slate-500">{formatDateOnly(rowCycleDate(h))}</div>
                      </td>
                      <td className="py-1.5 px-1 text-center border-r border-slate-200">
                        <button
                          type="button"
                          disabled={!isCurrentCycleRow(h)}
                          onClick={() => handleReDeclare(h)}
                          title={!isCurrentCycleRow(h) ? 'ReDeclare only supported for the current cycle' : 'Reverse and re-declare this result'}
                          className="px-2.5 py-1 bg-[#1e4f9c] hover:bg-[#173f7d] disabled:opacity-40 disabled:cursor-not-allowed text-white text-[10px] font-semibold rounded-xs"
                        >
                          ReDeclare
                        </button>
                      </td>
                      <td className="py-1.5 px-1 text-center">
                        <button
                          type="button"
                          onClick={() => handleUnDeclare(h.id)}
                          className="px-2.5 py-1 bg-[#1e4f9c] hover:bg-[#173f7d] text-white text-[10px] font-semibold rounded-xs"
                        >
                          UnDeclare
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
          )}
        </div>
      </div>

      {/* Last-Win popup (live): "<PARTY>" — DATE | PROFIT, one row per win, newest first */}
      {lastWinParty && (
        <div
          className="fixed inset-0 bg-black/60 backdrop-blur-xs flex items-center justify-center p-3 z-50 animate-in fade-in duration-150"
          onClick={closeLastWin}
        >
          <div
            className="bg-white rounded-md shadow-2xl w-full max-w-[300px] border border-slate-300 max-h-[80vh] flex flex-col overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="bg-[#24497e] text-white px-4 py-3 flex items-center justify-between flex-shrink-0">
              <h3 className="text-base font-bold tracking-tight uppercase">{lastWinParty}</h3>
              <button
                type="button"
                onClick={closeLastWin}
                className="text-white/80 hover:text-white p-0.5 cursor-pointer text-xl leading-none"
              >
                &times;
              </button>
            </div>
            <div className="p-1 overflow-y-auto pbmax-table-scrollbar">
              <table className="w-full border-collapse text-[13px]">
                <thead className="sticky top-0">
                  <tr className="bg-[#152847] text-white text-xs font-bold">
                    <th className="py-3 px-3 text-center border-r border-[#2b446f] w-1/2">DATE</th>
                    <th className="py-3 px-3 text-center w-1/2">PROFIT</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200">
                  {lastWinLoading ? (
                    <tr><td colSpan={2} className="py-6 text-center text-slate-400 text-xs">Loading...</td></tr>
                  ) : lastWinRows.length === 0 ? (
                    <tr><td colSpan={2} className="py-6 text-center text-slate-400 text-xs">Record not avaliable!</td></tr>
                  ) : (
                    lastWinRows.map((w) => (
                      <tr key={`${w.date}-${w.number}`} className="even:bg-slate-50" title={`Result ${w.number} | Sale ${inr(w.sale)} | Win ${inr(w.payout)}`}>
                        <td className="py-2.5 px-3 text-center font-semibold text-slate-700 border-r border-slate-200">
                          {w.date.split('-').reverse().join('-')}
                        </td>
                        <td className="py-2.5 px-3 text-center font-semibold text-slate-700">{Math.round(w.profit)}</td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* Party grid popup — that one party's numbers for this shift and date */}
      {gridPopupTitle && (
        <div
          className="fixed inset-0 bg-black/60 backdrop-blur-xs flex items-center justify-center p-3 z-50 animate-in fade-in duration-150"
          onClick={closePartyGrid}
        >
          <div
            className="bg-white rounded-xs shadow-2xl w-full max-w-5xl border border-slate-300 max-h-[92vh] flex flex-col"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="bg-[#24497e] text-white px-4 py-2.5 flex items-center justify-between rounded-t-xs flex-shrink-0">
              <h3 className="text-sm font-bold tracking-wide">{gridPopupTitle}</h3>
              <button
                type="button"
                onClick={closePartyGrid}
                className="text-white/80 hover:text-white p-0.5 cursor-pointer text-lg leading-none"
              >
                &times;
              </button>
            </div>

            <div className="p-2 overflow-auto pbmax-table-scrollbar">
              {partyGridLoading ? (
                <div className="py-16 text-center text-slate-400 text-xs">Loading...</div>
              ) : (
                <table className="w-full border-collapse table-fixed text-xs">
                  <thead>
                    <tr className="bg-[#152847] text-white">
                      {Array.from({ length: 10 }, (_, i) => (
                        <th key={i + 1} className="py-1.5 text-center font-bold border border-[#2b446f] w-[9.09%]">{i + 1}</th>
                      ))}
                      <th className="py-1.5 text-center font-bold border border-[#2b446f] w-[9.09%]">Total</th>
                    </tr>
                  </thead>
                  <tbody>
                    {Array.from({ length: 10 }, (_, r) => (
                      <tr key={r}>
                        {Array.from({ length: 10 }, (_, c) => {
                          const num = r * 10 + (c + 1);
                          const amt = partyCell(num);
                          return (
                            <td key={num} className={hlCls(declaredKeys, num, "relative h-8 bg-white border border-slate-300 text-right px-1 align-middle")}>
                              <span className="absolute top-0.5 left-0.5 text-[9px] font-bold px-1 rounded-xs bg-[#fef9c3] text-[#854d0e] leading-tight select-none">
                                {num}
                              </span>
                              {amt > 0 ? <span className="block w-full font-bold text-slate-900">{inr(amt)}</span> : null}
                            </td>
                          );
                        })}
                        <td className="text-center font-bold text-slate-900 bg-white border border-slate-300 font-mono">
                          {inr(partyRowTotal(r))}
                        </td>
                      </tr>
                    ))}

                    <tr className="bg-[#152847] text-white font-bold font-mono text-center">
                      {Array.from({ length: 10 }, (_, c) => (
                        <td key={c + 1} className="py-1.5 border border-[#2b446f]">{inr(partyColTotal(c + 1))}</td>
                      ))}
                      <td className="py-1.5 border border-[#2b446f]">{inr(partyDaraTotal)}</td>
                    </tr>

                    {/* Bahar Haruf (B1 - B0) */}
                    <tr>
                      {Array.from({ length: 10 }, (_, c) => {
                        const digit = c + 1 === 10 ? 0 : c + 1;
                        const amt = partyHaruf(digit, 'bahar');
                        return (
                          <td key={`b${digit}`} className={hlCls(declaredKeys, `B${digit}`, "relative h-8 bg-white border border-slate-300 text-right px-1 align-middle")}>
                            <span className="absolute top-0.5 left-0.5 text-[9px] font-bold px-1 rounded-xs bg-[#fef9c3] text-[#854d0e] leading-tight select-none">
                              B{digit}
                            </span>
                            {amt > 0 ? <span className="font-bold text-slate-900">{inr(amt)}</span> : null}
                          </td>
                        );
                      })}
                      <td className="text-center font-bold text-slate-900 bg-white border border-slate-300 font-mono">
                        {inr(partyBaharTotal)}
                      </td>
                    </tr>

                    {/* Andar Haruf (A1 - A0) */}
                    <tr>
                      {Array.from({ length: 10 }, (_, c) => {
                        const digit = c + 1 === 10 ? 0 : c + 1;
                        const amt = partyHaruf(digit, 'andar');
                        return (
                          <td key={`a${digit}`} className={hlCls(declaredKeys, `A${digit}`, "relative h-8 bg-white border border-slate-300 text-right px-1 align-middle")}>
                            <span className="absolute top-0.5 left-0.5 text-[9px] font-bold px-1 rounded-xs bg-[#fef9c3] text-[#854d0e] leading-tight select-none">
                              A{digit}
                            </span>
                            {amt > 0 ? <span className="font-bold text-slate-900">{inr(amt)}</span> : null}
                          </td>
                        );
                      })}
                      <td className="text-center font-bold text-slate-900 bg-white border border-slate-300 font-mono">
                        {inr(partyAndarTotal)}
                      </td>
                    </tr>

                    <tr className="bg-[#152847] text-white font-bold">
                      {Array.from({ length: 9 }, (_, i) => (
                        <td key={i} className="py-1.5 text-center border border-[#2b446f]">-</td>
                      ))}
                      <td className="py-1.5 text-center border border-[#2b446f] whitespace-nowrap">Grand Total</td>
                      <td className="py-1.5 text-center border border-[#2b446f] font-mono">{inr(partyGrandTotal)}</td>
                    </tr>
                  </tbody>
                </table>
              )}
            </div>
          </div>
        </div>
      )}

      <div className="mt-2.5 bg-[#152847] rounded-md px-4 py-2 flex items-center gap-3 flex-shrink-0">
        <span className="text-[#fde047] font-bold text-xs cursor-pointer hover:underline">Need Help?</span>
        <span className="text-white text-xs font-mono">[ shift + esc = Exit ]</span>
      </div>
    </div>
  );
};
