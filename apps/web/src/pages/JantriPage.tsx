import React, { useState, useEffect, useMemo, useRef } from 'react';
import { ShiftDto, JantriViewDto } from '@pb/types';
import { apiRequest } from '../api/client.js';
import { toast } from 'react-toastify';
import { DateDMYInput } from '../components/DateDMYInput.js';
import { declaredCellKeys, useDeclaredNumber, hlCls } from '../utils/declaredHighlight.js';

interface JantriPageProps {
  shifts: ShiftDto[];
  activeShift: ShiftDto | null;
  onSelectShift: (shift: ShiftDto) => void;
  declareModeOnly?: boolean;
}

export const JantriPage: React.FC<JantriPageProps> = ({
  shifts,
  activeShift,
  onSelectShift,
  declareModeOnly = false,
}) => {
  const [data, setData] = useState<JantriViewDto | null>(null);
  const [loading, setLoading] = useState(false);
  // Was a hardcoded, non-editable "today" label never wired into the fetch — now a real
  // filter, matching the same fix already applied to Transaction List's date field.
  const [dateStr, setDateStr] = useState<string>(() => {
    const d = new Date();
    const year = d.getFullYear();
    const month = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${year}-${month}-${day}`;
  });

  const availableShifts = useMemo(() => {
    // Only active shifts belong in this dropdown — a disabled shift (Shift Manage's
    // Enable/Disable tab) shouldn't still be selectable here.
    const activeOnly = shifts.filter(s => s.isActive !== false);
    const base = activeOnly.length > 0 ? activeOnly : shifts;
    // Jantri (live) leaves out shifts whose result is already declared (e.g. HYDRABAD NIGHT once
    // it reads "01") — those belong on Declare Jantri
    if (!declareModeOnly) return base.filter(s => !(s.declaredNumber || s.status === 'DECLARED' || s.status === 'AUDITED'));
    // Declare Jantri lists the active shifts too (as live); a shift whose result isn't
    // declared just shows an empty grid with the "Record not avaliable!" toast (fetchJantri)
    return base;
  }, [shifts, declareModeOnly]);
  const isShiftDeclared = (s?: ShiftDto) => !!s && (!!s.declaredNumber || s.status === 'DECLARED' || s.status === 'AUDITED');

  // Declared state of the picked shift ON the picked date — the shift row only knows its
  // current cycle (the rollover worker moves a declared shift to a new, open day overnight),
  // so an earlier date asks that day's cycle history (DELHI BAZAAR 10-11, declared 07, viewed
  // on 12-11 once the row reads OPEN).
  const isDeclaredOn = async (shiftId: number, date: string): Promise<boolean> => {
    const shift = shifts.find(s => s.id === shiftId);
    if (shift && date === shift.openDate) return isShiftDeclared(shift);
    try {
      const params = new URLSearchParams({ shiftId: String(shiftId), date, declaredOnly: 'true' });
      const res = await apiRequest<{ declaredNumber: string | null }>(`/transactions/collection?${params.toString()}`);
      return !!res.data?.declaredNumber;
    } catch {
      return isShiftDeclared(shift);
    }
  };

  const fetchJantri = async (shiftId: number) => {
    // Declare Jantri: only a declared result has a declare jantri — an undeclared shift / day
    // gets the zero grid and the live "Error / Record not avaliable!" toast, without its live figures
    if (declareModeOnly && !(await isDeclaredOn(shiftId, dateStr))) {
      const shift = shifts.find(s => s.id === shiftId);
      setData({
        shiftId,
        shiftName: shift?.name || '',
        shiftDate: dateStr,
        totalCollected: 0,
        totalRisk: 0,
        grid: [],
        haruf: [],
      });
      toast.error(
        <div>
          <div className="font-bold text-base">Error</div>
          <div className="text-sm mt-0.5">Record not avaliable!</div>
        </div>,
        { toastId: 'declare-jantri-no-record' }
      );
      return;
    }
    setLoading(true);
    try {
      // Jantri page shows net (Commission/Hissa/Kat-adjusted) amounts, confirmed against live:
      // GHAZIABAD's Jantri Grand Total (28,800) exactly matches Dashboard's Commission/Hissa/Kat
      // figure for that same shift, not its raw collected total — so this hits the dedicated
      // /net endpoint rather than the raw /jantri/:shiftId used elsewhere (e.g. Company
      // Calculation), which must keep showing raw amounts.
      const res = await apiRequest<JantriViewDto>(`/jantri/${shiftId}/net?date=${dateStr}`);
      if (res.data) setData(res.data);
      // Declare Jantri: nothing for that declared shift + date (null response / no amounts) ->
      // live's red "Error / Record not avaliable!" toast, with the grid at zeros
      if (declareModeOnly) {
        const hasAmounts = !!res.data && (
          (res.data.grid || []).some(g => (g.totalAmount || 0) !== 0) ||
          (res.data.haruf || []).some(h => (h.andarAmount || 0) !== 0 || (h.baharAmount || 0) !== 0)
        );
        if (!hasAmounts) {
          toast.error(
            <div>
              <div className="font-bold text-base">Error</div>
              <div className="text-sm mt-0.5">Record not avaliable!</div>
            </div>,
            { toastId: 'declare-jantri-no-record' }
          );
        }
      }
    } catch (err: any) {
      // Before the shift's Main Jantri Time (Edit Shift > Time tab), as on live: an error
      // toast and the Jantri grid shown empty, never the previous shift's figures.
      if (err?.code === 'JANTRI_NOT_OPEN') {
        toast.error(
          <div>
            <div className="font-bold text-base">Error</div>
            <div className="text-sm mt-0.5">{err.message}</div>
          </div>,
          { toastId: 'jantri-not-open' }
        );
        const shift = shifts.find(s => s.id === shiftId);
        setData({
          shiftId,
          shiftName: shift?.name || '',
          shiftDate: dateStr,
          totalCollected: 0,
          totalRisk: 0,
          grid: [],
          haruf: [],
        });
        return;
      }
      console.warn('Failed to load Jantri view:', err);
    } finally {
      setLoading(false);
    }
  };

  // Declare Jantri: a picked shift opens on the date of its latest declared result — the
  // cycle it was declared for, not today (a late shift declared after midnight still shows
  // yesterday; a shift the rollover worker has moved on to a new, open day shows its last
  // declared day). Once each time a shift is picked — a date typed afterwards stays as typed;
  // a never-declared shift keeps the date shown. (Jantri keeps its own date handling.)
  const datedShiftRef = useRef<number | null>(null);

  useEffect(() => {
    const target = activeShift && availableShifts.some(s => s.id === activeShift.id) ? activeShift : availableShifts[0];
    if (target && declareModeOnly && datedShiftRef.current !== target.id) {
      datedShiftRef.current = target.id;
      const pickedId = target.id;
      const params = new URLSearchParams({ shiftId: String(pickedId), lastDeclared: 'true' });
      apiRequest<{ lastDeclaredDate: string | null }>(`/transactions/collection?${params.toString()}`)
        .then(res => res.data?.lastDeclaredDate || null)
        .catch(() => null)
        .then(lastDate => {
          if (datedShiftRef.current !== pickedId) return; // another shift was picked meanwhile
          if (lastDate && /^\d{4}-\d{2}-\d{2}$/.test(lastDate) && lastDate !== dateStr) {
            // the date change re-runs this effect, which then loads that day
            setDateStr(lastDate);
          } else {
            fetchJantri(pickedId);
          }
        });
      return;
    }
    if (target) fetchJantri(target.id);
    else if (declareModeOnly && shifts.length > 0) {
      // No declared shift at all: empty grid and the same "Record not avaliable!" toast
      setData(null);
      toast.error(
        <div>
          <div className="font-bold text-base">Error</div>
          <div className="text-sm mt-0.5">Record not avaliable!</div>
        </div>,
        { toastId: 'declare-jantri-no-record' }
      );
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeShift, availableShifts.length, dateStr]);

  const selectedShift = activeShift && availableShifts.some(s => s.id === activeShift.id) ? activeShift : availableShifts[0];

  // declared number + its Andar / Bahar haruf shown in green
  const declaredKeys = declaredCellKeys(useDeclaredNumber(selectedShift?.id, dateStr, declareModeOnly ? 'declare-jantri' : undefined));

  const gridByNumber = useMemo(() => {
    const map = new Map<string, { totalAmount: number; liability: number }>();
    (data?.grid || []).forEach(c => map.set(c.number, c));
    return map;
  }, [data]);

  const harufByDigit = useMemo(() => {
    const map = new Map<string, { andarAmount: number; baharAmount: number }>();
    (data?.haruf || []).forEach(h => map.set(h.digit, h));
    return map;
  }, [data]);

  const getAmountForNum = (n: number) => {
    const padded = n < 100 ? String(n).padStart(2, '0') : '00';
    return gridByNumber.get(padded)?.totalAmount || 0;
  };

  // Totals add up the rounded cell figures shown on screen, as live does (HYDRABAD NIGHT,
  // HASSAN 1,430 at 30% HP: live Grand Total 895 = sum of the rounded cells, while summing the
  // unrounded net amounts gave 901).
  const getRowTotal = (r: number) => {
    let sum = 0;
    for (let c = 1; c <= 10; c++) sum += Math.round(getAmountForNum(r * 10 + c));
    return sum;
  };

  const getColTotal = (col: number) => {
    let sum = 0;
    for (let r = 0; r < 10; r++) sum += Math.round(getAmountForNum(r * 10 + col));
    return sum;
  };

  const numbersTotal = useMemo(() => {
    let sum = 0;
    for (let i = 1; i <= 100; i++) sum += Math.round(getAmountForNum(i));
    return sum;
  }, [data]);

  const baharTotal = useMemo(() => {
    let sum = 0;
    for (let i = 0; i <= 9; i++) sum += Math.round(harufByDigit.get(String(i))?.baharAmount || 0);
    return sum;
  }, [data]);

  const andarTotal = useMemo(() => {
    let sum = 0;
    for (let i = 0; i <= 9; i++) sum += Math.round(harufByDigit.get(String(i))?.andarAmount || 0);
    return sum;
  }, [data]);

  const grandTotal = numbersTotal + baharTotal + andarTotal;

  const handleExportExcel = () => {
    if (!data) return;
    const rows: string[] = ['Number,Amount'];
    for (let i = 1; i <= 100; i++) {
      const n = i < 100 ? String(i).padStart(2, '0') : '00';
      rows.push(`${n},${getAmountForNum(i)}`);
    }
    const csvContent = 'data:text/csv;charset=utf-8,' + rows.join('\n');
    const link = document.createElement('a');
    link.setAttribute('href', encodeURI(csvContent));
    link.setAttribute('download', `jantri_${selectedShift?.name || 'shift'}.csv`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  return (
    <div className="min-h-full bg-[#eaedf2] p-2 sm:p-3 flex flex-col justify-between text-slate-800 select-none font-sans text-xs">
      <div className="bg-white rounded-md shadow-sm border border-slate-300 overflow-hidden flex flex-col flex-1">
        {/* Phone (below md): title, Shift | Date, Excel in a grid — same fields and ids */}
        <div className="p-3 md:p-2.5 grid grid-cols-2 md:flex md:flex-wrap items-center gap-2.5 border-b border-slate-200 bg-white">
          <span className="col-span-2 font-extrabold md:font-bold text-[17px] md:text-sm text-[#152847] md:text-slate-900 tracking-tight md:mr-1">
            {declareModeOnly ? 'Declare Jantri' : 'Jantri'}
          </span>

          <div className="flex flex-col md:flex-row items-stretch md:items-center gap-1 md:gap-1.5 min-w-0 [&>div]:py-2 md:[&>div]:py-1 [&>div]:justify-center md:[&>div]:justify-start [&>div]:rounded-lg md:[&>div]:rounded">
            <span className="text-slate-600 font-semibold md:font-medium text-[11px] md:text-xs">Shift</span>
            <select
              id="jantri-shift"
              autoFocus
              value={selectedShift?.id || ''}
              onChange={(e) => {
                const s = availableShifts.find(sh => sh.id === parseInt(e.target.value, 10));
                if (s) onSelectShift(s);
              }}
              // As on live: Up/Down picks the shift; Enter moves to the date's day part
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  const el = document.getElementById('jantri-date-dd') as HTMLInputElement | null;
                  el?.focus();
                  el?.select();
                }
              }}
              className="w-full md:w-auto px-3 py-2 md:py-1 bg-[#fef08a] border border-amber-300 rounded-lg md:rounded text-xs font-bold text-slate-900 uppercase focus:outline-none focus:ring-1 focus:ring-amber-500 cursor-pointer min-w-0 md:min-w-32 shadow-xs"
            >
              {availableShifts.map(s => (
                <option key={s.id} value={s.id}>{s.name}</option>
              ))}
            </select>
          </div>

          <div className="flex flex-col md:flex-row items-stretch md:items-center gap-1 md:gap-1.5 min-w-0 [&>div]:py-2 md:[&>div]:py-1 [&>div]:justify-center md:[&>div]:justify-start [&>div]:rounded-lg md:[&>div]:rounded">
            <span className="text-slate-600 font-semibold md:font-medium text-[11px] md:text-xs">Date</span>
            {/* DD-MM-YYYY; Enter steps DD -> MM -> YYYY (as live). Still sends YYYY-MM-DD. */}
            <DateDMYInput
              value={dateStr}
              onChange={setDateStr}
              idPrefix="jantri-date"
              separator="-"
            />
          </div>

          <button
            type="button"
            onClick={handleExportExcel}
            className="col-span-2 md:col-auto md:ml-auto px-4 py-2.5 md:py-1 bg-[#15803d] hover:bg-[#166534] active:bg-[#14532d] text-white font-bold text-[12.5px] md:text-xs rounded-xl md:rounded shadow-xs transition-colors"
          >
            Excel
          </button>
        </div>

        <div className="overflow-x-auto flex-1 p-1 md:p-2">
          {/* Phone: the totals at a glance above the grid */}
          {!loading && data && (
            <div className="md:hidden mb-1.5 rounded-xl bg-[#152847] text-white px-3 py-2 grid grid-cols-4 gap-1 text-center">
              <div><div className="text-[9px] text-white/60">Numbers</div><div className="font-mono font-bold text-[12px]">{numbersTotal > 0 ? Math.round(numbersTotal) : 0}</div></div>
              <div><div className="text-[9px] text-white/60">Bahar</div><div className="font-mono font-bold text-[12px]">{baharTotal > 0 ? Math.round(baharTotal) : 0}</div></div>
              <div><div className="text-[9px] text-white/60">Andar</div><div className="font-mono font-bold text-[12px]">{andarTotal > 0 ? Math.round(andarTotal) : 0}</div></div>
              <div><div className="text-[9px] text-amber-300">Grand Total</div><div className="font-mono font-extrabold text-[13px]">{grandTotal > 0 ? Math.round(grandTotal).toLocaleString('en-IN') : 0}</div></div>
            </div>
          )}
          {loading ? (
            <div className="py-16 text-center text-slate-400 font-medium">Loading Jantri...</div>
          ) : !data ? (
            <div className="py-16 text-center text-slate-400 font-medium">No data available.</div>
          ) : (
            <table className="w-full border-collapse text-[10.5px] md:text-xs font-mono select-none table-fixed">
              <thead className="bg-[#152847] text-white">
                <tr>
                  {Array.from({ length: 10 }, (_, i) => (
                    <th key={i + 1} className="py-1.5 sm:py-2 text-center text-[10.5px] md:text-xs font-bold border border-[#2b446f] w-[9.09%]">
                      {i + 1}
                    </th>
                  ))}
                  <th className="py-1.5 sm:py-2 text-center text-[9.5px] md:text-xs font-bold border border-[#2b446f] w-[9.09%]">Total</th>
                </tr>
              </thead>
              <tbody>
                {Array.from({ length: 10 }, (_, r) => {
                  const rowTotal = getRowTotal(r);
                  return (
                    <tr key={r} className="hover:bg-slate-50/70">
                      {Array.from({ length: 10 }, (_, c) => {
                        const num = r * 10 + (c + 1);
                        const amt = getAmountForNum(num);
                        return (
                          <td key={num} className={hlCls(declaredKeys, num, "relative h-8 sm:h-9 bg-white border border-slate-300 text-right px-0.5 md:px-1.5 align-top md:align-middle")}>
                            <span className="block w-fit mt-0.5 md:mt-0 md:absolute md:top-0.5 md:left-0.5 text-[8.5px] md:text-[9px] font-bold px-0.5 md:px-1 rounded-xs bg-[#fef9c3] text-[#854d0e] leading-tight select-none">
                              {num}
                            </span>
                            {amt > 0 ? (
                              <span className="block md:inline leading-tight font-bold text-[11px] md:text-[13px] text-slate-900 font-mono">
                                {Math.round(amt)}
                              </span>
                            ) : null}
                          </td>
                        );
                      })}
                      <td className="text-center font-bold text-slate-900 bg-white border border-slate-300 text-[10.5px] md:text-[13px] font-mono">
                        {rowTotal > 0 ? Math.round(rowTotal) : 0}
                      </td>
                    </tr>
                  );
                })}

                <tr className="bg-[#152847] text-white font-bold font-mono text-center text-[10.5px] md:text-[13px]">
                  {Array.from({ length: 10 }, (_, c) => {
                    const colTotal = getColTotal(c + 1);
                    return (
                      <td key={c + 1} className="py-1.5 sm:py-2 border border-[#2b446f]">
                        {colTotal > 0 ? Math.round(colTotal) : 0}
                      </td>
                    );
                  })}
                  <td className="py-1.5 sm:py-2 border border-[#2b446f]">
                    {numbersTotal > 0 ? Math.round(numbersTotal) : 0}
                  </td>
                </tr>

                <tr className="hover:bg-slate-50/70">
                  {Array.from({ length: 10 }, (_, c) => {
                    const digit = c + 1 === 10 ? 0 : c + 1;
                    const badgeLabel = `B${digit}`;
                    const bAmt = harufByDigit.get(String(digit))?.baharAmount || 0;
                    return (
                      <td key={badgeLabel} className={hlCls(declaredKeys, badgeLabel, "relative h-8 sm:h-9 bg-white border border-slate-300 text-right px-0.5 md:px-1.5 align-top md:align-middle")}>
                        <span className="block w-fit mt-0.5 md:mt-0 md:absolute md:top-0.5 md:left-0.5 text-[8.5px] md:text-[9px] font-bold px-0.5 md:px-1 rounded-xs bg-[#fef9c3] text-[#854d0e] leading-tight select-none">
                          {badgeLabel}
                        </span>
                        {bAmt > 0 ? (
                          <span className="block md:inline leading-tight font-bold text-[11px] md:text-[13px] text-slate-900 font-mono">
                            {Math.round(bAmt)}
                          </span>
                        ) : null}
                      </td>
                    );
                  })}
                  <td className="text-center font-bold text-slate-900 bg-white border border-slate-300 text-[10.5px] md:text-[13px] font-mono">
                    {baharTotal > 0 ? Math.round(baharTotal) : 0}
                  </td>
                </tr>

                <tr className="hover:bg-slate-50/70">
                  {Array.from({ length: 10 }, (_, c) => {
                    const digit = c + 1 === 10 ? 0 : c + 1;
                    const badgeLabel = `A${digit}`;
                    const aAmt = harufByDigit.get(String(digit))?.andarAmount || 0;
                    return (
                      <td key={badgeLabel} className={hlCls(declaredKeys, badgeLabel, "relative h-8 sm:h-9 bg-white border border-slate-300 text-right px-0.5 md:px-1.5 align-top md:align-middle")}>
                        <span className="block w-fit mt-0.5 md:mt-0 md:absolute md:top-0.5 md:left-0.5 text-[8.5px] md:text-[9px] font-bold px-0.5 md:px-1 rounded-xs bg-[#fef9c3] text-[#854d0e] leading-tight select-none">
                          {badgeLabel}
                        </span>
                        {aAmt > 0 ? (
                          <span className="block md:inline leading-tight font-bold text-[11px] md:text-[13px] text-slate-900 font-mono">
                            {Math.round(aAmt)}
                          </span>
                        ) : null}
                      </td>
                    );
                  })}
                  <td className="text-center font-bold text-slate-900 bg-white border border-slate-300 text-[10.5px] md:text-[13px] font-mono">
                    {andarTotal > 0 ? Math.round(andarTotal) : 0}
                  </td>
                </tr>

                <tr className="bg-[#152847] text-white font-bold text-[10.5px] md:text-[13px]">
                  {Array.from({ length: 9 }, (_, i) => (
                    <td key={i} className="py-1.5 sm:py-2 text-center border border-[#2b446f]">-</td>
                  ))}
                  <td className="py-1 md:py-2 text-center border border-[#2b446f] font-bold text-[8px] md:text-[13px] leading-tight whitespace-normal md:whitespace-nowrap">Grand Total</td>
                  <td className="py-1.5 sm:py-2 text-center border border-[#2b446f] font-mono font-bold">
                    {grandTotal > 0 ? Math.round(grandTotal).toLocaleString('en-IN') : 0}
                  </td>
                </tr>
              </tbody>
            </table>
          )}
        </div>
      </div>
    </div>
  );
};
