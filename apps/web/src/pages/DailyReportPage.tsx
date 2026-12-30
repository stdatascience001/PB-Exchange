import React, { useState, useEffect, useMemo } from 'react';
import { ShiftDto } from '@pb/types';
import { apiRequest } from '../api/client.js';
import { ArrowLeft } from 'lucide-react';
import { DateDMYInput } from '../components/DateDMYInput.js';
import { toast } from 'react-toastify';
import { PartyJantriModal } from '../components/PartyJantriModal.js';
import { HissaCutsModal, HissaCut } from '../components/HissaCutsModal.js';
import { useFitToViewport } from '../utils/useFitToViewport.js';

interface DailyReportPageProps {
  shifts?: ShiftDto[];
  onNavigate?: (page: string) => void;
}

interface AgentOption {
  id: number;
  agentName: string;
}

interface DailyReportRow {
  partyId: number;
  partyName: string;
  agentName: string;
  cap: number;
  rate: string;
  sHissa: number;
  totalSale: number;
  dSale: number;
  aSale: number;
  comm: number;
  oDara: number;
  oAkhar: number;
  tpc: number;
  hissa: number;
  debit: number;
  credit: number;
  // Ledgers that receive Hissa (HP A/C …): every party cut into them
  hissaCuts?: HissaCut[];
}

interface DailyReportData {
  shiftId: number;
  shiftName: string;
  // the day the report was worked out for (YYYY-MM-DD)
  date?: string;
  // false: the shift's result isn't declared for that day (no rows)
  isDeclared?: boolean;
  // the result declared for the picked shift and date ("11"), null when none
  declaredNumber?: string | null;
  partyCount: number;
  profit: number;
  rows: DailyReportRow[];
  masterTotal: {
    totalSale: number; dSale: number; aSale: number; comm: number;
    oDara: number; oAkhar: number; tpc: number; hissa: number; debit: number; credit: number;
  };
}

// Browser-local today (toISOString() is UTC and gave yesterday before 05:30 IST).
const todayInputDate = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

// Shift-based date: a shift's report date is its current cycle's open date, not the
// calendar day — e.g. a shift still on yesterday's cycle reports on yesterday.
const shiftCycleDate = (s?: ShiftDto) => s?.openDate || todayInputDate();
const fmt = (n: number) => (n || 0).toLocaleString('en-IN');

// Daily Report → Verify / Verified per party (GET /transactions/daily-report/verifications)
interface VerificationsData {
  verified: { partyId: number; verifiedBy: string; verifiedAt: string }[];
  canVerify: boolean;
  canUnverify: boolean;
}
type VerifyFilter = 'ALL' | 'UNVERIFIED' | 'VERIFIED';
const TOTAL_KEYS = ['totalSale', 'dSale', 'aSale', 'comm', 'oDara', 'oAkhar', 'tpc', 'hissa', 'debit', 'credit'] as const;

export const DailyReportPage: React.FC<DailyReportPageProps> = ({ shifts = [], onNavigate }) => {
  const [shiftId, setShiftId] = useState<string>('');
  const [date, setDate] = useState(todayInputDate());
  const [agents, setAgents] = useState<AgentOption[]>([]);
  const [agentId, setAgentId] = useState<string>('');
  const [data, setData] = useState<DailyReportData | null>(null);
  const [loading, setLoading] = useState(false);
  // Party name click (live): that party's jantri for the report's shift and day
  const [partyJantri, setPartyJantri] = useState<{ partyId: number; partyName: string } | null>(null);
  // HP A/C (a Hissa receiver with no sale of its own) click: the list of parties cut into it
  const [cutsRow, setCutsRow] = useState<DailyReportRow | null>(null);
  // Live "-" column: Verify (amber) / Verified (green) per party, and the ALL / UN-VERIFIED /
  // VERIFIED filter at the bottom right. Only records who checked a party; figures unchanged.
  const [verifications, setVerifications] = useState<VerificationsData | null>(null);
  const [verifyFilter, setVerifyFilter] = useState<VerifyFilter>('ALL');
  const [verifyBusy, setVerifyBusy] = useState<number | null>(null);

  // Only active shifts belong in this dropdown — a disabled shift (Shift Manage's
  // Enable/Disable tab) shouldn't still be selectable here. Same guard the other shift
  // pickers use: if nothing is active, fall back to the full list rather than rendering
  // an empty dropdown.
  const availableShifts = useMemo(() => {
    const activeOnly = shifts.filter(s => s.isActive !== false);
    return activeOnly.length > 0 ? activeOnly : shifts;
  }, [shifts]);

  // First load picks the first active shift AND its cycle date together, so the report is
  // fetched once, for the right day.
  useEffect(() => {
    if (!shiftId && availableShifts.length > 0) {
      setShiftId(String(availableShifts[0].id));
      setDate(shiftCycleDate(availableShifts[0]));
    }
  }, [availableShifts]);

  // Choosing a shift moves the date to that shift's cycle date; the date box can still be
  // changed by hand afterwards to look at any other day.
  const handleShiftChange = (value: string) => {
    setShiftId(value);
    setDate(shiftCycleDate(availableShifts.find(s => String(s.id) === value)));
  };

  useEffect(() => {
    (async () => {
      try {
        const res = await apiRequest<AgentOption[]>('/agents');
        if (res.data) setAgents(res.data);
      } catch {
        // ignore
      }
    })();
  }, []);

  const fetchReport = async () => {
    if (!shiftId) return;
    setLoading(true);
    try {
      const params = new URLSearchParams({ shiftId, date });
      if (agentId) params.append('agentId', agentId);
      const res = await apiRequest<DailyReportData>(`/transactions/daily-report?${params.toString()}`);
      if (res.data) setData(res.data);
      setVerifications(null);
      if (res.data && res.data.rows.length > 0) loadVerifications(String(res.data.shiftId), res.data.date || date);
      // Live: an undeclared shift (or a declared day with nothing in it) loads no rows and says
      // "Error — Record not avaliable!"
      if (!res.data || res.data.isDeclared === false || res.data.rows.length === 0) {
        toast.error(
          <div>
            <div className="font-bold text-base">Error</div>
            <div className="text-sm mt-0.5">Record not avaliable!</div>
          </div>,
          { toastId: 'daily-report-none' }
        );
      }
    } catch (err) {
      console.warn('Failed to load daily report:', err);
    } finally {
      setLoading(false);
    }
  };

  // The report's verified parties; a failure leaves every row on Verify (the report still shows)
  const loadVerifications = async (sid: string, day: string) => {
    try {
      const params = new URLSearchParams({ shiftId: sid, date: day });
      const res = await apiRequest<VerificationsData>(`/transactions/daily-report/verifications?${params.toString()}`);
      setVerifications(res.data || null);
    } catch (err) {
      console.warn('Failed to load daily report verifications:', err);
    }
  };

  const verifiedById = useMemo(
    () => new Map((verifications?.verified || []).map(v => [v.partyId, v])),
    [verifications]
  );

  const verifyToast = (text: string) =>
    toast.error(
      <div>
        <div className="font-bold text-base">Message</div>
        <div className="text-sm mt-0.5">{text}</div>
      </div>,
      { toastId: 'daily-report-verify' }
    );

  // Verify (amber) -> Verified (green). A Super Admin can click Verified to take it back.
  const handleVerifyClick = async (r: DailyReportRow) => {
    if (!data || !r.partyId || verifyBusy) return;
    const isVerified = verifiedById.has(r.partyId);
    if (isVerified) {
      if (!verifications?.canUnverify) return;
      if (!window.confirm(`Remove verification of ${r.partyName}?`)) return;
    } else if (!verifications?.canVerify) {
      return verifyToast('Only Super Admin or Admin can verify a party!');
    }
    const day = data.date || date;
    setVerifyBusy(r.partyId);
    try {
      await apiRequest(`/transactions/daily-report/${isVerified ? 'unverify' : 'verify'}`, {
        method: 'POST',
        body: JSON.stringify({ shiftId: data.shiftId, date: day, partyId: r.partyId }),
      });
      await loadVerifications(String(data.shiftId), day);
    } catch (err: any) {
      verifyToast(err?.message || 'Could not update the verification!');
    } finally {
      setVerifyBusy(null);
    }
  };

  // Rows shown under the ALL / UN-VERIFIED / VERIFIED filter. ALL keeps the report as it was,
  // Master Total included; a filtered list totals just its own rows.
  const visibleRows = useMemo(() => {
    const rows = data?.rows || [];
    if (verifyFilter === 'ALL') return rows;
    const want = verifyFilter === 'VERIFIED';
    return rows.filter(r => verifiedById.has(r.partyId) === want);
  }, [data, verifyFilter, verifiedById]);

  const visibleTotal = useMemo(() => {
    if (!data) return null;
    if (verifyFilter === 'ALL') return data.masterTotal;
    const t = { ...data.masterTotal };
    for (const k of TOTAL_KEYS) t[k] = visibleRows.reduce((s, r) => s + (Number(r[k]) || 0), 0);
    return t;
  }, [data, verifyFilter, visibleRows]);

  // Live flow: the page opens on Shift with an empty table; Enter walks Shift -> DD -> MM ->
  // YYYY -> Agents -> Search, and the report loads on Search (Enter or click), with a spinner
  // on the button — not on every change, which also fired mid-typing as the date was filled.
  const focusById = (id: string) => {
    const el = document.getElementById(id) as HTMLInputElement | null;
    el?.focus();
    if (el instanceof HTMLInputElement) el.select();
  };
  const enterTo = (id: string) => (e: React.KeyboardEvent) => {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    focusById(id);
  };

  const handleSearch = (e: React.FormEvent) => {
    e.preventDefault();
    if (loading) return;
    fetchReport();
  };

  const handleExportExcel = () => {
    // the rows on screen (under ALL: every row, as before)
    if (!data || visibleRows.length === 0) {
      alert('No records available to export.');
      return;
    }
    const csvContent = 'data:text/csv;charset=utf-8,' +
      ['Party,Agent,Cap,Rate,S-Hissa,Total Sale,D-Sale,A-Sale,Comm,O-Dara,O-Akhar,TPC,Hissa,Debit,Credit'].concat(
        visibleRows.map(r => `"${r.partyName}","${r.agentName}",${r.cap},${r.rate},${r.sHissa},${r.totalSale},${r.dSale},${r.aSale},${r.comm},${r.oDara},${r.oAkhar},${r.tpc},${r.hissa},${r.debit},${r.credit}`)
      ).join('\n');
    const link = document.createElement('a');
    link.setAttribute('href', encodeURI(csvContent));
    link.setAttribute('download', `daily_report_${date}.csv`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  // The page fills the screen under the header and the party list scrolls inside itself (its
  // header row and Master Total stay in view), instead of the whole page scrolling
  const { ref: pageRef, height: pageHeight } = useFitToViewport<HTMLDivElement>(420);

  return (
    <div
      ref={pageRef}
      style={pageHeight ? { height: pageHeight } : undefined}
      className={`${pageHeight ? '' : 'min-h-full '}bg-[#eaedf2] p-2 sm:p-3 flex flex-col justify-between text-slate-800 select-none font-sans text-xs overflow-hidden max-md:!h-auto max-md:min-h-full max-md:overflow-visible`}
    >
      <div className="bg-white rounded-xl md:rounded-md shadow-sm border border-slate-300 overflow-hidden flex flex-col flex-1 min-h-0">
        {/* Phone (below md): Back + title, Shift | Date, Agents, Search, K / Profit + Excel — same fields and ids */}
        <form onSubmit={handleSearch} className="p-3 md:p-2.5 grid grid-cols-2 md:flex md:flex-wrap items-center gap-2.5 border-b border-slate-200 bg-white">
          <div className="col-span-2 flex items-center gap-2 md:contents">
          <button type="button" onClick={() => onNavigate && onNavigate('dashboard')} className="p-1 text-slate-800 hover:bg-slate-100 rounded">
            <ArrowLeft className="w-4 h-4" />
          </button>
          <span className="font-extrabold md:font-bold text-[17px] md:text-sm text-[#152847] md:text-slate-900 tracking-tight md:mr-1">Daily Report</span>
          {data && <span className="md:hidden ml-auto font-mono font-semibold text-[11px] text-slate-500">{visibleRows.length} part{visibleRows.length === 1 ? 'y' : 'ies'}</span>}
          </div>

          <select
            id="daily-shift"
            autoFocus
            value={shiftId}
            onChange={(e) => handleShiftChange(e.target.value)}
            onKeyDown={enterTo('daily-date-dd')}
            className="px-3 py-1 max-md:py-2 max-md:rounded-lg max-md:min-w-0 bg-[#fef08a] border border-amber-300 rounded text-xs font-bold text-slate-900 uppercase focus:outline-none focus:ring-1 focus:ring-amber-500 cursor-pointer min-w-32 shadow-xs"
          >
            {availableShifts.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
          </select>

          {/* DD-MM-YYYY (was the browser's MM/DD/YYYY picker); still sends YYYY-MM-DD */}
          <div className="md:contents min-w-0 max-md:[&>div]:py-2 max-md:[&>div]:justify-center max-md:[&>div]:rounded-lg">
          <DateDMYInput value={date} onChange={setDate} idPrefix="daily-date" separator="-" onEnterFromYear={() => focusById('daily-agent')} />
          </div>

          <div className="col-span-2 flex flex-col md:flex-row items-stretch md:items-center gap-1 md:gap-1.5">
            <span className="text-slate-600 font-semibold md:font-medium max-md:text-[11px]">Agents</span>
            <select
              id="daily-agent"
              value={agentId}
              onChange={(e) => setAgentId(e.target.value)}
              onKeyDown={enterTo('daily-search-btn')}
              className="px-2.5 py-1 max-md:py-2 max-md:rounded-lg bg-white border border-slate-300 rounded text-xs font-semibold text-slate-800 focus:outline-none focus:border-blue-500 focus:bg-[#fde68a] cursor-pointer"
            >
              <option value="">-- ALL --</option>
              {agents.map(a => <option key={a.id} value={a.id}>{a.agentName}</option>)}
            </select>
          </div>

          <button id="daily-search-btn" type="submit" disabled={loading} className="max-md:col-span-2 max-md:py-2.5 max-md:rounded-xl max-md:text-[12.5px] max-md:justify-center px-5 py-1 bg-[#00897b] hover:bg-[#00796b] active:bg-[#00695c] text-white font-bold text-xs rounded shadow-xs transition-colors focus:outline-none focus:ring-2 focus:ring-amber-400 disabled:opacity-80 inline-flex items-center gap-1.5">
            Search
            {/* Spinner while the report loads, as on live */}
            {loading && <span className="inline-block h-3 w-3 rounded-full border-2 border-white border-t-transparent animate-spin" />}
          </button>

          <div className="max-md:col-span-2 md:ml-auto flex items-center gap-2.5">
            {data && (
              <>
                <span className="px-2.5 py-1 bg-slate-100 border border-slate-300 rounded text-xs font-bold text-slate-700">
                  [K = {data.declaredNumber || '-'}]
                </span>
                <span className={`text-xs font-bold ${data.profit >= 0 ? 'text-emerald-700' : 'text-rose-700'}`}>
                  Profit: {fmt(data.profit)}
                </span>
              </>
            )}
            <button type="button" onClick={handleExportExcel} className="max-md:ml-auto max-md:py-2 max-md:rounded-xl max-md:px-5 px-4 py-1 bg-[#15803d] hover:bg-[#166534] active:bg-[#14532d] text-white font-bold text-xs rounded shadow-xs transition-colors">
              Excel
            </button>
          </div>
        </form>

        {/* Phone: Master Total bar, then a card per party (Verify, party → jantri / Hissa cuts, sale
            figures, Hissa, Debit / Credit) */}
        <div className="md:hidden bg-[#f4f6fa] p-2 flex flex-col gap-2">
          {loading ? (
            <div className="py-14 text-center text-slate-400 font-medium">Loading...</div>
          ) : !data ? (
            <div className="py-10 text-center text-slate-400 font-medium">Choose the shift and date, then Search.</div>
          ) : data.rows.length === 0 ? (
            <div className="py-14 text-center text-slate-400 font-medium">No records found for this filter.</div>
          ) : visibleRows.length === 0 ? (
            <div className="py-14 text-center text-slate-400 font-medium">No {verifyFilter === 'VERIFIED' ? 'verified' : 'un-verified'} party.</div>
          ) : (<>
            {visibleTotal && (
              <div className="rounded-xl bg-[#152847] text-white px-3.5 py-2.5 grid grid-cols-3 gap-2 text-[10.5px]">
                <div><div className="text-white/60">Master Total ({visibleRows.length})</div><div className="font-mono font-extrabold text-[13px]">{fmt(visibleTotal.totalSale)}</div></div>
                <div><div className="text-white/60">Hissa</div><div className="font-mono font-extrabold text-[13px]">{fmt(visibleTotal.hissa)}</div></div>
                <div className="text-right"><div className="text-white/60">Dr / Cr</div><div className="font-mono font-bold">{fmt(visibleTotal.debit)} / {fmt(visibleTotal.credit)}</div></div>
              </div>
            )}
            {visibleRows.map((r, idx) => {
              const v = verifiedById.get(r.partyId);
              return (
                <div key={`m-${r.partyId}-${idx}`} className="rounded-xl border border-slate-200 bg-white shadow-sm p-3">
                  <div className="flex items-start gap-2">
                    <span className="mt-px h-5 min-w-6 px-1.5 rounded-md bg-[#152847] text-white text-[10px] font-bold font-mono flex items-center justify-center">{idx + 1}</span>
                    <div className="flex-1 min-w-0">
                      <div className="font-extrabold text-[13.5px] text-slate-900 uppercase leading-tight">
                        {r.hissaCuts && r.hissaCuts.length > 0 && !r.totalSale ? (
                          <button type="button" onClick={() => setCutsRow(r)} className="font-extrabold uppercase text-[#1662c6] underline text-left">{r.partyName}</button>
                        ) : r.partyId ? (
                          <button type="button" onClick={() => setPartyJantri({ partyId: r.partyId, partyName: r.partyName })} className="font-extrabold uppercase text-[#1662c6] underline text-left">{r.partyName}</button>
                        ) : r.partyName}
                      </div>
                      <div className="text-[10.5px] text-slate-500 font-semibold uppercase">{r.agentName} · Cap {fmt(r.cap)} · Rate {r.rate} · S-Hissa {r.sHissa}</div>
                    </div>
                    {r.partyId ? (
                      <button type="button" onClick={() => handleVerifyClick(r)} disabled={verifyBusy === r.partyId}
                        title={v ? `Verified by ${v.verifiedBy} — ${new Date(v.verifiedAt).toLocaleString('en-IN')}` : 'Mark this party as verified'}
                        className={`shrink-0 px-2.5 py-1 rounded-full text-[10.5px] font-bold disabled:opacity-60 ${v ? 'bg-[#dcfce7] text-[#15803d]' : 'bg-[#fef3c7] text-[#a16207]'}`}>
                        {v ? 'Verified' : 'Verify'}
                      </button>
                    ) : null}
                  </div>
                  <div className="grid grid-cols-3 gap-1.5 mt-2.5">
                    {([['Total Sale', r.totalSale, 'font-bold text-slate-900'], ['D-Sale', r.dSale, ''], ['A-Sale', r.aSale, ''],
                       ['Comm', r.comm, 'text-rose-700'], ['O-Dara', r.oDara, ''], ['O-Akhar', r.oAkhar, ''], ['TPC', r.tpc, 'text-slate-500']] as const).map(([k, val, cls]) => (
                      <div key={k} className="rounded-lg px-2 py-1.5 bg-[#f1f4fa] min-w-0">
                        <div className="text-[9.5px] text-slate-500">{k}</div>
                        <div className={`font-mono text-[11.5px] text-slate-700 ${cls}`}>{fmt(val)}</div>
                      </div>
                    ))}
                    <div className={`rounded-lg px-2 py-1.5 min-w-0 col-span-2 ${r.hissa >= 0 ? 'bg-[#dcfce7]' : 'bg-[#fee2e2]'}`}>
                      <div className="text-[9.5px] text-slate-500">Hissa</div>
                      <div className={`font-mono font-extrabold text-[13px] ${r.hissa >= 0 ? 'text-emerald-800' : 'text-rose-800'}`}>{fmt(r.hissa)}</div>
                    </div>
                  </div>
                  {(r.debit > 0 || r.credit > 0) && (
                    <div className="flex items-center justify-end gap-2 mt-2.5 pt-2.5 border-t border-slate-200/80 text-[11px]">
                      {r.debit > 0 && <span className="px-2 py-0.5 rounded-full bg-[#fee2e2] text-[#b91c1c] font-bold">Debit {fmt(r.debit)}</span>}
                      {r.credit > 0 && <span className="px-2 py-0.5 rounded-full bg-[#dcfce7] text-[#15803d] font-bold">Credit {fmt(r.credit)}</span>}
                    </div>
                  )}
                </div>
              );
            })}
          </>)}
        </div>

        <div className="hidden md:block overflow-auto flex-1 min-h-0">
          <table className="w-full text-left text-xs border-collapse">
            <thead>
              <tr className="bg-[#152847] text-white font-bold text-[11px] whitespace-nowrap sticky top-0 z-10">
                <th className="py-2 px-2 border-r border-[#223b63] w-10 text-center">Sr</th>
                <th className="py-2 px-2 border-r border-[#223b63] text-center">-</th>
                <th className="py-2 px-3 border-r border-[#223b63]">Party</th>
                <th className="py-2 px-3 border-r border-[#223b63]">Agent</th>
                <th className="py-2 px-2 border-r border-[#223b63] text-right">Cap</th>
                <th className="py-2 px-2 border-r border-[#223b63] text-center">Rate</th>
                <th className="py-2 px-2 border-r border-[#223b63] text-right">S-Hissa</th>
                <th className="py-2 px-3 border-r border-[#223b63] text-right">Total Sale</th>
                <th className="py-2 px-3 border-r border-[#223b63] text-right">D-Sale</th>
                <th className="py-2 px-3 border-r border-[#223b63] text-right">A-Sale</th>
                <th className="py-2 px-3 border-r border-[#223b63] text-right">Comm</th>
                <th className="py-2 px-3 border-r border-[#223b63] text-right">O-Dara</th>
                <th className="py-2 px-3 border-r border-[#223b63] text-right">O-Akhar</th>
                <th className="py-2 px-3 border-r border-[#223b63] text-right">TPC</th>
                <th className="py-2 px-3 border-r border-[#223b63] text-right">Hissa</th>
                <th className="py-2 px-3 border-r border-[#223b63] text-right">Debit</th>
                <th className="py-2 px-3 text-right">Credit</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 font-sans text-xs whitespace-nowrap">
              {loading ? (
                <tr><td colSpan={17} className="py-14 text-center text-slate-400 font-medium">Loading...</td></tr>
              ) : !data ? (
                <tr><td colSpan={17} className="py-14" /></tr>
              ) : data.rows.length === 0 ? (
                <tr><td colSpan={17} className="py-14 text-center text-slate-400 font-medium">No records found for this filter.</td></tr>
              ) : (
                visibleRows.map((r, idx) => {
                  const v = verifiedById.get(r.partyId);
                  return (
                  <tr key={`${r.partyId}-${idx}`} className="hover:bg-slate-50 transition-colors">
                    <td className="py-1.5 px-2 text-center font-mono text-slate-600 border-r border-slate-200">{idx + 1}</td>
                    <td className="py-1.5 px-2 text-center border-r border-slate-200">
                      {r.partyId ? (
                        <button
                          type="button"
                          onClick={() => handleVerifyClick(r)}
                          disabled={verifyBusy === r.partyId}
                          title={v ? `Verified by ${v.verifiedBy} — ${new Date(v.verifiedAt).toLocaleString('en-IN')}` : 'Mark this party as verified'}
                          className={`px-2 py-0.5 text-white text-[10px] font-bold rounded shadow-xs disabled:opacity-60 ${
                            v ? 'bg-[#15803d] hover:bg-[#166534]' : 'bg-[#ca8a04] hover:bg-[#a16207]'
                          }`}
                        >
                          {v ? 'Verified' : 'Verify'}
                        </button>
                      ) : null}
                    </td>
                    <td className="py-1.5 px-3 font-bold text-slate-900 uppercase border-r border-slate-200">
                      {r.hissaCuts && r.hissaCuts.length > 0 && !r.totalSale ? (
                        <button
                          type="button"
                          onClick={() => setCutsRow(r)}
                          title="View the parties' Hissa cut into this ledger"
                          className="font-bold uppercase text-slate-900 hover:text-[#1662c6] hover:underline cursor-pointer text-left"
                        >
                          {r.partyName}
                        </button>
                      ) : r.partyId ? (
                        <button
                          type="button"
                          onClick={() => setPartyJantri({ partyId: r.partyId, partyName: r.partyName })}
                          title="View this party's jantri"
                          className="font-bold uppercase text-slate-900 hover:text-[#1662c6] hover:underline cursor-pointer text-left"
                        >
                          {r.partyName}
                        </button>
                      ) : r.partyName}
                    </td>
                    <td className="py-1.5 px-3 font-semibold uppercase text-slate-700 border-r border-slate-200">{r.agentName}</td>
                    <td className="py-1.5 px-2 text-right font-mono text-slate-700 border-r border-slate-200">{fmt(r.cap)}</td>
                    <td className="py-1.5 px-2 text-center font-mono text-slate-700 border-r border-slate-200">{r.rate}</td>
                    <td className="py-1.5 px-2 text-right font-mono text-slate-700 border-r border-slate-200">{r.sHissa}</td>
                    <td className="py-1.5 px-3 text-right font-mono font-bold text-slate-900 border-r border-slate-200">{fmt(r.totalSale)}</td>
                    <td className="py-1.5 px-3 text-right font-mono text-slate-700 border-r border-slate-200">{fmt(r.dSale)}</td>
                    <td className="py-1.5 px-3 text-right font-mono text-slate-700 border-r border-slate-200">{fmt(r.aSale)}</td>
                    <td className="py-1.5 px-3 text-right font-mono text-rose-700 border-r border-slate-200">{fmt(r.comm)}</td>
                    <td className="py-1.5 px-3 text-right font-mono text-slate-700 border-r border-slate-200">{fmt(r.oDara)}</td>
                    <td className="py-1.5 px-3 text-right font-mono text-slate-700 border-r border-slate-200">{fmt(r.oAkhar)}</td>
                    <td className="py-1.5 px-3 text-right font-mono text-slate-500 border-r border-slate-200">{fmt(r.tpc)}</td>
                    <td className={`py-1.5 px-3 text-right font-mono font-bold border-r border-slate-200 ${r.hissa >= 0 ? 'text-emerald-800' : 'text-rose-800'}`}>{fmt(r.hissa)}</td>
                    <td className="py-1.5 px-3 text-right font-mono text-rose-700 border-r border-slate-200">{r.debit > 0 ? fmt(r.debit) : ''}</td>
                    <td className="py-1.5 px-3 text-right font-mono text-emerald-700">{r.credit > 0 ? fmt(r.credit) : ''}</td>
                  </tr>
                  );
                })
              )}
              {!loading && data && data.rows.length > 0 && visibleRows.length === 0 && (
                <tr><td colSpan={17} className="py-14 text-center text-slate-400 font-medium">
                  No {verifyFilter === 'VERIFIED' ? 'verified' : 'un-verified'} party.
                </td></tr>
              )}
            </tbody>
            {data && visibleTotal && visibleRows.length > 0 && (
              <tfoot>
                <tr className="bg-[#152847] text-white font-bold text-[11px] sticky bottom-0">
                  <td className="py-2 px-2 text-center border-r border-[#223b63]">{visibleRows.length}</td>
                  <td className="py-2 px-2 text-center border-r border-[#223b63]">-</td>
                  <td className="py-2 px-3 border-r border-[#223b63]" colSpan={5}>Master Total</td>
                  <td className="py-2 px-3 text-right font-mono border-r border-[#223b63]">{fmt(visibleTotal.totalSale)}</td>
                  <td className="py-2 px-3 text-right font-mono border-r border-[#223b63]">{fmt(visibleTotal.dSale)}</td>
                  <td className="py-2 px-3 text-right font-mono border-r border-[#223b63]">{fmt(visibleTotal.aSale)}</td>
                  <td className="py-2 px-3 text-right font-mono border-r border-[#223b63]">{fmt(visibleTotal.comm)}</td>
                  <td className="py-2 px-3 text-right font-mono border-r border-[#223b63]">{fmt(visibleTotal.oDara)}</td>
                  <td className="py-2 px-3 text-right font-mono border-r border-[#223b63]">{fmt(visibleTotal.oAkhar)}</td>
                  <td className="py-2 px-3 text-right font-mono border-r border-[#223b63]">{fmt(visibleTotal.tpc)}</td>
                  <td className="py-2 px-3 text-right font-mono border-r border-[#223b63]">{fmt(visibleTotal.hissa)}</td>
                  <td className="py-2 px-3 text-right font-mono border-r border-[#223b63]">{fmt(visibleTotal.debit)}</td>
                  <td className="py-2 px-3 text-right font-mono">{fmt(visibleTotal.credit)}</td>
                </tr>
              </tfoot>
            )}
          </table>
        </div>
      </div>

      {/* Live: ALL / UN-VERIFIED / VERIFIED filter, bottom right */}
      <div className="flex justify-end pt-2 flex-shrink-0">
        <select
          id="daily-verify-filter"
          value={verifyFilter}
          onChange={(e) => setVerifyFilter(e.target.value as VerifyFilter)}
          className="max-md:w-full max-md:py-2 max-md:rounded-lg px-3 py-1 bg-white border border-slate-300 rounded text-xs font-bold text-slate-900 focus:outline-none focus:border-blue-500 cursor-pointer min-w-32 shadow-xs"
        >
          <option value="ALL">ALL</option>
          <option value="UNVERIFIED">UN-VERIFIED</option>
          <option value="VERIFIED">VERIFIED</option>
        </select>
      </div>

      <PartyJantriModal
        highlightPage="daily-report"
        open={!!partyJantri && !!data}
        onClose={() => setPartyJantri(null)}
        shiftId={data ? String(data.shiftId) : ''}
        date={data?.date || date}
        partyId={partyJantri?.partyId || 0}
        partyName={partyJantri?.partyName || ''}
      />
      <HissaCutsModal
        open={!!cutsRow}
        onClose={() => setCutsRow(null)}
        receiverName={cutsRow?.partyName || ''}
        shiftName={data?.shiftName || ''}
        date={data?.date || date}
        cuts={cutsRow?.hissaCuts || []}
        rowHissa={cutsRow?.hissa || 0}
      />
    </div>
  );
};
