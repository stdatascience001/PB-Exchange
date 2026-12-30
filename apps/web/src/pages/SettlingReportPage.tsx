import React, { useState, useEffect, useMemo, useRef } from 'react';
import { LedgerDto } from '@pb/types';
import { apiRequest } from '../api/client.js';
import { ArrowLeft, X } from 'lucide-react';
import { toast } from 'react-toastify';
import { PartyPicker } from '../components/PartyPicker.js';
import { DateDMYInput } from '../components/DateDMYInput.js';
import { PartyJantriModal } from '../components/PartyJantriModal.js';

interface SettlingReportPageProps {
  onNavigate?: (page: string) => void;
}

interface SettlingRow {
  date: string;
  opBal: number;
  totalSale: number;
  dSale: number;
  aSale: number;
  comm: number;
  dOpen: number;
  aOpen: number;
  hissa: number;
  tpc: number;
  hpAmt: number;
  rbt: number;
  pnl: number;
  payment: number;
  balance: number;
}

// Date popup: the day split by shift (GET /transactions/settling-report/day)
interface SettlingDayShift {
  shiftId: number;
  shiftName: string;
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
}

interface SettlingData {
  partyId: number;
  partyName: string;
  agentName: string;
  rate: string;
  limit: number;
  balance: number;
  rows: SettlingRow[];
}

// Browser-local today (toISOString() is UTC and gave yesterday before 05:30 IST).
const todayInputDate = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
// Signed whole numbers, as the live report prints them (-579067, -17165, 3303).
const fmt = (n: number) => String(Math.round(n || 0));
// Balance badges: positive = Dr (party owes), negative = Cr — "Balance: 592278 Cr".
const crDr = (n: number) => `${Math.abs(Math.round(n || 0))} ${n < 0 ? 'Cr' : 'Dr'}`;

const notify = (kind: 'success' | 'error', text: string, toastId?: string) =>
  toast[kind](
    <div>
      <div className="font-bold text-base">{kind === 'error' ? 'Error' : 'Message'}</div>
      <div className="text-sm mt-0.5">{text}</div>
    </div>,
    toastId ? { toastId } : undefined
  );

export const SettlingReportPage: React.FC<SettlingReportPageProps> = ({ onNavigate }) => {
  const [fromDate, setFromDate] = useState(todayInputDate());
  const [toDate, setToDate] = useState(todayInputDate());
  const [ledgers, setLedgers] = useState<LedgerDto[]>([]);
  const [partySearch, setPartySearch] = useState('');
  const [selectedParty, setSelectedParty] = useState<LedgerDto | null>(null);
  const [data, setData] = useState<SettlingData | null>(null);
  const [loading, setLoading] = useState(false);

  // Payment form (bottom bar) — its own Party box and that party's balance.
  const [saveDate, setSaveDate] = useState(todayInputDate());
  const [payPartySearch, setPayPartySearch] = useState('');
  const [payParty, setPayParty] = useState<LedgerDto | null>(null);
  const [payBalance, setPayBalance] = useState<number | null>(null);
  const [saveType, setSaveType] = useState<'Credit' | 'Debit'>('Credit');
  const [saveAmount, setSaveAmount] = useState('');
  const [saveRemark, setSaveRemark] = useState('');
  const [saving, setSaving] = useState(false);
  const payFormRef = useRef<HTMLFormElement>(null);
  const reportPartyRef = useRef<HTMLInputElement>(null);
  const payPartyRef = useRef<HTMLInputElement>(null);

  // Date popup ("ABDUL | 25-10-2026") and, from its Party column, that shift's jantri
  const [dayDate, setDayDate] = useState<string | null>(null);
  const [dayRows, setDayRows] = useState<SettlingDayShift[]>([]);
  const [dayLoading, setDayLoading] = useState(false);
  const [dayShift, setDayShift] = useState<SettlingDayShift | null>(null);
  const dayReqRef = useRef(0);
  const dayBackdropDownRef = useRef(false);

  useEffect(() => {
    (async () => {
      try {
        const res = await apiRequest<LedgerDto[]>('/ledgers');
        if (res.data) setLedgers(res.data);
      } catch {
        // ignore
      }
    })();
  }, []);

  const loadSettling = async (partyId: number, from: string, to: string) => {
    const params = new URLSearchParams({ partyId: String(partyId), fromDate: from, toDate: to });
    const res = await apiRequest<SettlingData>(`/transactions/settling-report?${params.toString()}`);
    return res.data || null;
  };

  // Latest request wins: a slow reply for a party that has since been cleared/changed must
  // not refill the table.
  const reportReqRef = useRef(0);

  const fetchReport = async (partyId: number) => {
    if (!fromDate || !toDate) return notify('error', 'Please select both Dates!', 'settling-date');
    if (fromDate > toDate) return notify('error', 'From Date cannot be after To Date!', 'settling-date');
    const reqId = ++reportReqRef.current;
    setLoading(true);
    try {
      const result = await loadSettling(partyId, fromDate, toDate);
      if (reqId === reportReqRef.current) setData(result);
    } catch (err: any) {
      console.warn('Failed to load settling report:', err);
      setData(null);
      notify('error', err.message || 'Failed to load settling report', 'settling-load');
    } finally {
      setLoading(false);
    }
  };

  const handleSelectParty = (p: LedgerDto) => {
    setSelectedParty(p);
    setPartySearch(p.partyName);
    fetchReport(p.id);
  };

  useEffect(() => {
    if (selectedParty) fetchReport(selectedParty.id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fromDate, toDate]);

  // Payment form's "Party & Balance": that party's balance up to the payment date.
  const loadPayBalance = async (p: LedgerDto, date: string) => {
    try {
      const d = await loadSettling(p.id, date, date);
      setPayBalance(d ? d.balance : null);
    } catch {
      setPayBalance(null);
    }
  };

  const handlePickPayParty = (p: LedgerDto) => {
    setPayParty(p);
    setPayPartySearch(p.partyName);
    loadPayBalance(p, saveDate || todayInputDate());
  };

  useEffect(() => {
    if (payParty && saveDate) loadPayBalance(payParty, saveDate);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [saveDate]);

  const handleSaveSettlement = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (saving) return;
    if (!payParty || payParty.partyName.toUpperCase() !== payPartySearch.trim().toUpperCase()) {
      notify('error', 'Please enter a valid party!', 'settling-pay-party');
      return;
    }
    if (!saveDate) {
      notify('error', 'Please select Date!', 'settling-pay-date');
      return;
    }
    const amt = parseFloat(saveAmount);
    if (!amt || amt <= 0) {
      notify('error', 'Please enter a valid amount!', 'settling-pay-amt');
      return;
    }
    setSaving(true);
    try {
      await apiRequest('/vouchers/settlement', {
        method: 'POST',
        body: JSON.stringify({
          partyLedgerId: payParty.id,
          entrySide: saveType === 'Credit' ? 'CR' : 'DR',
          amount: amt,
          narration: saveRemark.trim() || undefined,
          voucherDate: saveDate,
        }),
      });
      notify('success', 'Payment has been saved successfully!', `settling-saved-${Date.now()}`);
      setSaveAmount('');
      setSaveRemark('');
      loadPayBalance(payParty, saveDate);
      if (selectedParty) fetchReport(selectedParty.id);
    } catch (err: any) {
      notify('error', err.message || 'Failed to save settlement entry');
    } finally {
      setSaving(false);
    }
  };

  const openDay = async (date: string) => {
    if (!data) return;
    const reqId = ++dayReqRef.current;
    setDayDate(date);
    setDayRows([]);
    setDayShift(null);
    setDayLoading(true);
    try {
      const params = new URLSearchParams({ partyId: String(data.partyId), date });
      const res = await apiRequest<{ rows: SettlingDayShift[] }>(`/transactions/settling-report/day?${params.toString()}`);
      if (reqId === dayReqRef.current) setDayRows(res.data?.rows || []);
    } catch (err: any) {
      if (reqId === dayReqRef.current) notify('error', err.message || 'Failed to load the day detail', 'settling-day');
    } finally {
      if (reqId === dayReqRef.current) setDayLoading(false);
    }
  };
  const closeDay = () => {
    dayReqRef.current++;
    setDayDate(null);
    setDayShift(null);
    setDayLoading(false);
  };

  // Esc closes the date popup; with a shift's jantri open on top, that one closes first.
  useEffect(() => {
    if (!dayDate || dayShift) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') closeDay(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dayDate, dayShift]);

  // Live keyboard flow: the page opens with the cursor on From's day; Enter walks From DD ->
  // MM -> YYYY -> To DD -> MM -> YYYY -> Party, where typing lists the parties and Enter picks
  // one and loads its report (the Party box's own behaviour).
  const focusDatePart = (id: string) => {
    const el = document.getElementById(id) as HTMLInputElement | null;
    el?.focus();
    el?.select();
  };
  useEffect(() => {
    focusDatePart('settling-fromDate-dd');
  }, []);

  // F2 = Save the payment form, as the button says.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'F2') {
        e.preventDefault();
        payFormRef.current?.requestSubmit();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const badge = 'px-4 py-1 text-white rounded-full text-[13px] font-semibold whitespace-nowrap';
  const th = 'py-2 px-3 border-r border-[#223b63]';
  const td = 'py-2 px-3 text-right font-semibold text-slate-700 border-r border-slate-200';

  return (
    <div className="min-h-full bg-[#eaedf2] p-2 sm:p-3 flex flex-col gap-2.5 text-slate-800 select-none font-sans text-xs">
      {/* Phone (below md): title, From | To and Party two by two, the four badges in a grid */}
      <div className="bg-white rounded-xl md:rounded-md shadow-sm border border-slate-300 p-3 md:p-2.5 flex flex-wrap items-start gap-3 md:gap-4">
        <button type="button" onClick={() => onNavigate && onNavigate('dashboard')} className="p-1 mt-1 text-slate-800 hover:bg-slate-100 rounded">
          <ArrowLeft className="w-4 h-4" />
        </button>
        <span className="font-extrabold md:font-bold text-[17px] md:text-sm text-[#152847] md:text-slate-900 tracking-tight mt-0.5 md:mt-1.5 mr-auto">Settling Report</span>

        <div className="max-md:w-full grid grid-cols-[auto_1fr] md:grid-cols-[auto_1fr_auto_1fr] items-center gap-x-2.5 gap-y-2 md:gap-y-1.5 max-md:[&>div]:py-1.5 max-md:[&_input]:py-1 max-md:[&>div]:rounded-lg">
          <span className="text-slate-700 font-bold text-[13px] text-right">From</span>
          <DateDMYInput value={fromDate} onChange={setFromDate} idPrefix="settling-fromDate" separator="-" onEnterFromYear={() => focusDatePart('settling-toDate-dd')} />
          <span className="text-slate-700 font-bold text-[13px]">To</span>
          <DateDMYInput value={toDate} onChange={setToDate} idPrefix="settling-toDate" separator="-" onEnterFromYear={() => reportPartyRef.current?.focus()} />
          <span className="text-slate-700 font-bold text-[13px] text-right">Party</span>
          <div className="md:col-span-3">
            <PartyPicker
              parties={ledgers}
              value={partySearch}
              onChange={(t) => {
                setPartySearch(t);
                // Clearing or retyping the party drops the old report: empty table and the
                // badges back to Agent - / Rate 0/0 | 0/0 / Balance 0 / Limit 0, as live.
                if (selectedParty && t.trim().toUpperCase() !== selectedParty.partyName.toUpperCase()) {
                  reportReqRef.current++;
                  setSelectedParty(null);
                  setData(null);
                  setLoading(false);
                } else if (!selectedParty) {
                  setData(null);
                }
              }}
              onPick={handleSelectParty}
              onInvalid={() => notify('error', 'Please enter a valid party!', 'settling-party')}
              onInvalidName={() => {
                notify('error', 'Please enter a valid party name!', 'settling-party-name');
                reportReqRef.current++;
                setPartySearch('');
                setSelectedParty(null);
                setData(null);
                setLoading(false);
                setTimeout(() => reportPartyRef.current?.focus(), 0);
              }}
              inputRef={reportPartyRef}
              className="w-full px-2.5 py-1 bg-white border border-slate-300 rounded-xs text-xs font-bold text-slate-900 uppercase focus:outline-none focus:bg-[#fde68a]"
            />
          </div>
        </div>

        <div className="max-md:w-full md:ml-auto flex flex-col items-stretch md:items-end gap-1.5 max-md:[&>div]:grid max-md:[&>div]:grid-cols-2 max-md:[&_span]:text-center max-md:[&_span]:px-2 max-md:[&_span]:text-[11.5px] max-md:[&_span]:truncate">
          <div className="flex gap-2">
            <span className={`${badge} bg-[#f0936f]`}>Agent: {data?.agentName ?? '-'}</span>
            <span className={`${badge} bg-[#f0936f]`}>Rate: {data?.rate ?? '0/0 | 0/0'}</span>
          </div>
          <div className="flex gap-2">
            <span className={`${badge} bg-[#ee6a6a]`}>Balance: {data ? crDr(data.balance) : 0}</span>
            <span className={`${badge} bg-[#ee6a6a]`}>Limit: {data ? crDr(data.limit) : 0}</span>
          </div>
        </div>
      </div>

      <div className="bg-white rounded-xl md:rounded-md shadow-sm border border-slate-300 overflow-hidden flex-1 flex flex-col">
        {/* Phone: a card per day — date → that day's shifts, sale figures, P&L, Payment, Balance, ? check */}
        <div className="md:hidden bg-[#f4f6fa] p-2 flex flex-col gap-2">
          {loading ? (
            <div className="py-14 text-center text-slate-400 font-medium">Loading...</div>
          ) : !data ? (
            <div className="py-10 text-center text-slate-400 font-medium">Pick the dates and a party to see the report.</div>
          ) : data.rows.length === 0 ? (
            <div className="py-14 text-center text-slate-400 font-medium">No records found for this date range.</div>
          ) : data.rows.map((r, idx) => (
            <div key={`m-${r.date}`} className="rounded-xl border border-slate-200 bg-white shadow-sm p-3">
              <div className="flex items-center gap-2">
                <span className="h-5 min-w-6 px-1.5 rounded-md bg-[#152847] text-white text-[10px] font-bold font-mono flex items-center justify-center">{idx + 1}</span>
                <button type="button" onClick={() => openDay(r.date)} className="flex-1 text-left font-extrabold text-[13.5px] text-[#1662c6] underline font-mono">
                  {r.date.split('-').reverse().join('-')}
                </button>
                <span className={`px-2 py-0.5 rounded-full text-[10.5px] font-bold ${r.pnl >= 0 ? 'bg-[#dcfce7] text-[#15803d]' : 'bg-[#fee2e2] text-[#b91c1c]'}`}>P&amp;L {fmt(r.pnl)}</span>
              </div>
              <div className="grid grid-cols-3 gap-1.5 mt-2.5">
                {([['OP-Bal', fmt(r.opBal)], ['Total Sale', fmt(r.totalSale)], ['Dara Sale', fmt(r.dSale)], ['Akhar Sale', fmt(r.aSale)],
                   ['Comm', fmt(r.comm)], ['D/A-Open', `${fmt(r.dOpen)}/${fmt(r.aOpen)}`], ['Hissa', fmt(r.hissa)], ['TPC', fmt(r.tpc)],
                   ['HP-Amt', fmt(r.hpAmt)], ['RBT', fmt(r.rbt)]] as const).map(([k, val]) => (
                  <div key={k} className="rounded-lg px-2 py-1.5 bg-[#f1f4fa] min-w-0">
                    <div className="text-[9.5px] text-slate-500">{k}</div>
                    <div className="font-mono text-[11.5px] font-semibold text-slate-800">{val}</div>
                  </div>
                ))}
              </div>
              <div className="flex items-center gap-2 mt-2.5 pt-2.5 border-t border-slate-200/80 text-[11px]">
                <span className="text-slate-500">Payment</span><span className="font-mono font-bold text-slate-900">{fmt(r.payment)}</span>
                <span className="text-slate-500 ml-2">Balance</span><span className="font-mono font-bold text-slate-900">{fmt(r.balance)}</span>
                <button
                  type="button"
                  onClick={() => notify('success', `OP-Bal ${fmt(r.opBal)} + P&L ${fmt(r.pnl)} + Payment ${fmt(r.payment)} = Balance ${fmt(r.balance)} (${crDr(r.balance)})`, `settling-check-${r.date}`)}
                  className="ml-auto w-8 h-7 bg-[#1e3a8a] text-white text-[11px] font-bold rounded-lg"
                  title="How this balance adds up"
                >?</button>
              </div>
            </div>
          ))}
        </div>

        <div className="hidden md:block overflow-auto flex-1">
          <table className="w-full text-left text-xs border-collapse">
            <thead>
              <tr className="bg-[#152847] text-white font-bold text-[12px] whitespace-nowrap sticky top-0 z-10">
                <th className={th}>Date</th>
                <th className={`${th} text-right`}>OP-Bal</th>
                <th className={`${th} text-right`}>Total Sale</th>
                <th className={`${th} text-right`}>Dara Sale</th>
                <th className={`${th} text-right`}>Akhar Sale</th>
                <th className={`${th} text-right`}>Comm</th>
                <th className={`${th} text-center`}>D/A-Open</th>
                <th className={`${th} text-right`}>Hissa</th>
                <th className={`${th} text-right`}>TPC</th>
                <th className={`${th} text-right`}>HP-Amt</th>
                <th className={`${th} text-right`}>RBT</th>
                <th className={`${th} text-right`}>P&amp;L</th>
                <th className={`${th} text-center`}>Payment</th>
                <th className={`${th} text-center`}>Balance</th>
                <th className="py-2 px-3 text-center w-16">Check</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 font-sans text-xs whitespace-nowrap">
              {loading ? (
                <tr><td colSpan={15} className="py-14 text-center text-slate-400 font-medium">Loading...</td></tr>
              ) : !data ? null : data.rows.length === 0 ? (
                <tr><td colSpan={15} className="py-14 text-center text-slate-400 font-medium">No records found for this date range.</td></tr>
              ) : (
                data.rows.map(r => (
                  <tr key={r.date} className="hover:bg-slate-50 transition-colors">
                    <td className="py-2 px-3 font-semibold text-slate-700 border-r border-slate-200 bg-[#f1f1f1]">
                      <button type="button" onClick={() => openDay(r.date)} className="font-semibold hover:text-[#1662c6] hover:underline" title="Show this day's shifts">
                        {r.date.split('-').reverse().join('-')}
                      </button>
                    </td>
                    <td className={td}>{fmt(r.opBal)}</td>
                    <td className={td}>{fmt(r.totalSale)}</td>
                    <td className={td}>{fmt(r.dSale)}</td>
                    <td className={td}>{fmt(r.aSale)}</td>
                    <td className={td}>{fmt(r.comm)}</td>
                    <td className={`${td} !text-center`}>{fmt(r.dOpen)}/{fmt(r.aOpen)}</td>
                    <td className={td}>{fmt(r.hissa)}</td>
                    <td className={td}>{fmt(r.tpc)}</td>
                    <td className={td}>{fmt(r.hpAmt)}</td>
                    <td className={td}>{fmt(r.rbt)}</td>
                    <td className={td}>{fmt(r.pnl)}</td>
                    <td className={`${td} bg-[#f1f1f1]`}>{fmt(r.payment)}</td>
                    <td className={td}>{fmt(r.balance)}</td>
                    <td className="py-2 px-3 text-center">
                      <button
                        type="button"
                        onClick={() => notify('success', `OP-Bal ${fmt(r.opBal)} + P&L ${fmt(r.pnl)} + Payment ${fmt(r.payment)} = Balance ${fmt(r.balance)} (${crDr(r.balance)})`, `settling-check-${r.date}`)}
                        className="w-6 h-5 bg-[#1e3a8a] hover:bg-[#172554] text-white text-[10px] font-bold rounded-xs"
                        title="How this balance adds up"
                      >
                        ?
                      </button>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>

        {/* Payment form */}
        <form ref={payFormRef} onSubmit={handleSaveSettlement} className="border-t-2 border-[#152847] p-3 md:p-2.5 grid grid-cols-2 md:flex md:flex-wrap items-end gap-2.5 md:gap-5 bg-white max-md:[&_input]:py-2 max-md:[&_input]:rounded-lg max-md:[&_select]:py-2 max-md:[&_select]:rounded-lg">
          <div className="col-span-2 md:col-auto max-md:[&>div]:py-1.5 max-md:[&>div]:justify-center max-md:[&>div]:rounded-lg">
            <label className="block text-slate-600 mb-1 text-[10px]">Date</label>
            <DateDMYInput value={saveDate} onChange={setSaveDate} idPrefix="settling-saveDate" separator="-" />
          </div>
          <div className="col-span-2 md:col-auto md:w-64">
            <label className="block text-slate-600 mb-1 text-[10px]">
              Party &amp; Balance: <span className="text-rose-600">{payBalance !== null ? crDr(payBalance) : 0}</span>
            </label>
            <PartyPicker
              parties={ledgers}
              value={payPartySearch}
              onChange={(t) => { setPayPartySearch(t); setPayParty(null); setPayBalance(null); }}
              onPick={handlePickPayParty}
              onInvalid={() => notify('error', 'Please enter a valid party!', 'settling-pay-party')}
              onInvalidName={() => {
                notify('error', 'Please enter a valid party name!', 'settling-pay-party-name');
                setPayPartySearch('');
                setPayParty(null);
                setPayBalance(null);
                setTimeout(() => payPartyRef.current?.focus(), 0);
              }}
              inputRef={payPartyRef}
              className="w-full px-2 py-1.5 bg-white border border-slate-300 rounded-xs text-xs font-bold uppercase text-slate-900 focus:outline-none focus:bg-[#fde68a]"
            />
          </div>
          <div>
            <label className="block text-slate-600 mb-1 text-[10px]">Type</label>
            <select value={saveType} onChange={(e) => setSaveType(e.target.value as 'Credit' | 'Debit')} className="w-full md:w-28 px-2 py-1.5 bg-white border border-slate-300 rounded-xs text-xs font-bold focus:outline-none focus:bg-[#fde68a]">
              <option value="Credit">Credit</option>
              <option value="Debit">Debit</option>
            </select>
          </div>
          <div>
            <label className="block text-slate-600 mb-1 text-[10px]">Amount</label>
            <input type="number" min="0" step="any" value={saveAmount} onChange={(e) => setSaveAmount(e.target.value)} className="w-full md:w-32 px-2 py-1.5 bg-white border border-slate-300 rounded-xs text-xs font-bold focus:outline-none focus:bg-[#fde68a]" />
          </div>
          <div className="col-span-2 md:col-auto md:w-56">
            <label className="block text-slate-600 mb-1 text-[10px]">Remark</label>
            <input type="text" value={saveRemark} onChange={(e) => setSaveRemark(e.target.value)} className="w-full px-2 py-1.5 bg-white border border-slate-300 rounded-xs text-xs focus:outline-none focus:bg-[#fde68a]" />
          </div>
          <button
            type="submit"
            disabled={saving}
            className="col-span-2 md:col-auto px-9 py-2.5 md:py-2 bg-[#1662c6] hover:bg-[#1354ab] text-white font-bold text-[12.5px] md:text-xs rounded-xl md:rounded-xs shadow-xs disabled:opacity-50"
          >
            {saving ? 'Saving...' : <>Save <span className="text-[10px] font-semibold">(F2)</span></>}
          </button>
        </form>
      </div>

      {/* Date popup (live "ABDUL | 25-10-2026"): one row per shift the party played that day */}
      {dayDate && data && (() => {
        const sum = (k: keyof SettlingDayShift) => dayRows.reduce((a, r) => a + (r[k] as number), 0);
        const dh = 'py-2.5 px-3 border-r border-[#223b63] text-[12px] font-bold whitespace-nowrap';
        const dd = 'py-2.5 px-3 border-r border-slate-200 text-right font-semibold text-slate-700';
        const amt = (n: number) => (n ? fmt(n) : '');
        return (
          <div
            onMouseDown={(e) => { dayBackdropDownRef.current = e.target === e.currentTarget; }}
            onClick={(e) => {
              if (dayBackdropDownRef.current && e.target === e.currentTarget) closeDay();
              dayBackdropDownRef.current = false;
            }}
            className="fixed inset-0 bg-black/60 flex items-center justify-center p-2 sm:p-4 z-50"
          >
            <div className="bg-white rounded-md shadow-2xl w-full max-w-[1140px] overflow-hidden max-h-[90vh] flex flex-col">
              <div className="bg-[#24497e] text-white px-4 py-3 flex items-center justify-between">
                <h2 className="text-base font-bold tracking-tight uppercase">{data.partyName} | {dayDate.split('-').reverse().join('-')}</h2>
                <button type="button" onClick={closeDay} className="text-white hover:text-slate-200 p-0.5" title="Close (Esc)">
                  <X className="h-4 w-4" />
                </button>
              </div>
              <div className="overflow-auto p-1">
                <table className="w-full text-xs border-collapse">
                  <thead>
                    <tr className="bg-[#152847] text-white">
                      <th className={`${dh} text-left w-10`}>Sr.</th>
                      <th className={`${dh} text-left`}>Party</th>
                      <th className={`${dh} text-center`}>Rate</th>
                      <th className={`${dh} text-center`}>S-Hissa</th>
                      <th className={`${dh} text-center`}>T-Sale</th>
                      <th className={`${dh} text-center`}>D-Sale</th>
                      <th className={`${dh} text-center`}>A-Sale</th>
                      <th className={`${dh} text-center`}>Comm</th>
                      <th className={`${dh} text-center`}>O-Dara</th>
                      <th className={`${dh} text-center`}>O-Akhar</th>
                      <th className={`${dh} text-center`}>TPC</th>
                      <th className={`${dh} text-center`}>Hissa</th>
                      <th className={`${dh} text-center`}>Debit</th>
                      <th className={`${dh} text-center !border-r-0`}>Credit</th>
                    </tr>
                  </thead>
                  <tbody className="whitespace-nowrap">
                    {dayLoading ? (
                      <tr><td colSpan={14} className="py-10 text-center text-slate-400 font-medium">Loading...</td></tr>
                    ) : dayRows.length === 0 ? (
                      <tr><td colSpan={14} className="py-10 text-center text-slate-400 font-medium">Record not avaliable!</td></tr>
                    ) : dayRows.map((r, i) => (
                      <tr key={r.shiftId} className={`border-b border-slate-200 ${i % 2 ? 'bg-[#f4f7fb]' : 'bg-white'}`}>
                        <td className="py-2.5 px-3 border-r border-slate-200 font-semibold text-slate-700">{i + 1}</td>
                        <td className="py-2.5 px-3 border-r border-slate-200 font-semibold text-slate-700">
                          <button type="button" onClick={() => setDayShift(r)} className="font-semibold hover:text-[#1662c6] hover:underline uppercase" title="Show this shift's jantri">
                            {r.shiftName}
                          </button>
                        </td>
                        <td className={`${dd} !text-center`}>{r.rate}</td>
                        <td className={`${dd} !text-center`}>{fmt(r.sHissa)}</td>
                        <td className={dd}>{fmt(r.totalSale)}</td>
                        <td className={dd}>{fmt(r.dSale)}</td>
                        <td className={dd}>{fmt(r.aSale)}</td>
                        <td className={dd}>{fmt(r.comm)}</td>
                        <td className={dd}>{fmt(r.oDara)}</td>
                        <td className={dd}>{fmt(r.oAkhar)}</td>
                        <td className={dd}>{fmt(r.tpc)}</td>
                        <td className={dd}>{fmt(r.hissa)}</td>
                        <td className={dd}>{amt(r.debit)}</td>
                        <td className={`${dd} !border-r-0`}>{amt(r.credit)}</td>
                      </tr>
                    ))}
                  </tbody>
                  {!dayLoading && dayRows.length > 0 && (
                    <tfoot>
                      <tr className="bg-[#152847] text-white font-bold whitespace-nowrap">
                        <td className="py-2.5 px-3 border-r border-[#223b63]">{dayRows.length}</td>
                        <td className="py-2.5 px-3 border-r border-[#223b63]">Master Total</td>
                        <td className="py-2.5 px-3 border-r border-[#223b63] text-center">Rate</td>
                        <td className="py-2.5 px-3 border-r border-[#223b63] text-center">S-Hissa</td>
                        {(['totalSale', 'dSale', 'aSale', 'comm', 'oDara', 'oAkhar', 'tpc', 'hissa', 'debit'] as const).map(k => (
                          <td key={k} className="py-2.5 px-3 border-r border-[#223b63] text-right">{fmt(sum(k))}</td>
                        ))}
                        <td className="py-2.5 px-3 text-right">{fmt(sum('credit'))}</td>
                      </tr>
                    </tfoot>
                  )}
                </table>
              </div>
            </div>
          </div>
        );
      })()}

      {/* Party (shift) in the date popup -> "ABDUL | DELHI BAZAAR { K-67 }": the party's jantri for that shift + day */}
      <PartyJantriModal
        open={!!dayShift && !!dayDate && !!data}
        onClose={() => setDayShift(null)}
        shiftId={dayShift ? String(dayShift.shiftId) : ''}
        date={dayDate || ''}
        partyId={data?.partyId || 0}
        partyName={data?.partyName || ''}
        title={dayShift && data ? `${data.partyName} | ${dayShift.shiftName}` : undefined}
      />
    </div>
  );
};
