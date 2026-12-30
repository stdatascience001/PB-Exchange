import React, { useState, useEffect, useRef, useMemo, useCallback, useDeferredValue } from 'react';
import { apiRequest } from '../api/client.js';
import { Send, X, Search, PlusCircle, Lock, LockOpen } from 'lucide-react';
import { PartyNameInput } from '../components/PartyNameInput.js';
import { toast } from 'react-toastify';
import { useFitToViewport } from '../utils/useFitToViewport.js';

interface LedgerItem {
  id: number;
  partyName: string;
  realName?: string;
  userName?: string;
  groupName?: string;
  agentId?: number;
  agentName?: string;
  telegram?: string;
  mobile?: string;
  daraRate: number;
  akharRate: number;
  commissionRate: number;
  hissaPercentage: number;
  betLimit: number;
  capping: number;
  hasLimit: boolean;
  vapsiTpr: string;
  // Ledgers list only: the party's Rebate and whether it has a 3rd Party Rebate (TPV) link
  rebate?: number;
  hasTpr?: boolean;
  isLocked: boolean;
  isRisky: boolean;
  // Account tab: Is Hide (Hidden list) and Login Status (false = Deactive, row shown orange)
  isHidden?: boolean;
  loginActive?: boolean;
  // Account tab Account Status (false = Deactive: out of Transaction Add's party search)
  accountActive?: boolean;
  updatedBy: string;
  updatedAt: string;
  deletedAt?: string | null;
  // Live "AddedBy" / "AddedDate": who created the party and when (null addedBy = not on record)
  addedBy?: string | null;
  createdAt?: string;
}

// Ledger list rate figures without float noise or needless decimals (9.5, 80, 20)
const fmtRate = (n: number) => String(Math.round((Number(n) || 0) * 100) / 100);

interface AgentOption {
  id: number;
  agentName: string;
}

interface LedgerDetail extends LedgerItem {
  distributorId?: number | null;
  retailerId?: number | null;
  refLedgerId?: number | null;
  hpLedgerId?: number | null;
  distributorName?: string | null;
  retailerName?: string | null;
  refLedgerName?: string | null;
  hpLedgerName?: string | null;
  address?: string;
  grantor?: string;
  dealing?: string;
  rebate?: number;
  dibba?: boolean;
  dAmt?: number;
  password?: string;
  isHidden?: boolean;
  masterLedgerConfig?: boolean;
  isTransactionAllow?: boolean;
}

// Company ledgers (group "Company": X DB, X RK KHANNA …) — their Update popup is shown as live
const isCompanyGroup = (groupName?: string | null) => (groupName || '').trim().toUpperCase() === 'COMPANY';

interface ThirdPartyLink {
  id: number;
  ledgerId: number;
  linkType: 'HISSA' | 'TPC' | 'TPV';
  partyName: string;
  percent: number;
  dComm: number;
  aComm: number;
}

interface LinkedStats {
  inVoucher: number;
  totalDr: number;
  totalCr: number;
  inHissa: number;
  inTpc: number;
  inTpv: number;
  inHpLedger: number;
  linkedParties: string[];
}

const UPDATE_TABS = ['Info', 'Re-Name', 'Re-Config', 'Linked', 'Password', 'Account'] as const;
type UpdateTab = typeof UPDATE_TABS[number];

const GROUPS = [
  'Company',
  'Distributor',
  'Fanter',
  'Cash Agent',
  'Direct Expense',
  'Indirect Expense',
  'Profit & Loss',
];

// Percent/comm fields come back as DB numeric strings ("10.00") — the live reference shows
// them as plain numbers ("10"), so trailing decimal zeros are stripped for display only.
const numOnly = (v: any): string => {
  const n = parseFloat(v);
  return isNaN(n) ? String(v ?? '') : n.toString();
};

const formatDateTime = (dateStr?: string) => {
  if (!dateStr) return '01-07-2026 05:13 PM';
  const d = new Date(dateStr);
  if (isNaN(d.getTime())) return '01-07-2026 05:13 PM';

  const day = String(d.getDate()).padStart(2, '0');
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const year = d.getFullYear();

  let hours = d.getHours();
  const minutes = String(d.getMinutes()).padStart(2, '0');
  const ampm = hours >= 12 ? 'PM' : 'AM';
  hours = hours % 12;
  hours = hours ? hours : 12;
  const strHours = String(hours).padStart(2, '0');

  return `${day}-${month}-${year} ${strHours}:${minutes} ${ampm}`;
};

// One Ledgers-list row. Memoized so a row only re-renders when its own party (or its
// selection) changes — typing in the Add / Update popups, the search box or clicking another
// row no longer rebuilds every one of the ~4000 rows. The handlers passed in are stable.
interface LedgerRowProps {
  l: LedgerItem;
  idx: number;
  isSelected: boolean;
  onSelect: (id: number) => void;
  onToggleLimit: (l: LedgerItem) => void;
  onToggleLock: (l: LedgerItem) => void;
  onOpenUpdate: (l: LedgerItem) => void;
  // Super Admin / Developer only: the row's Delete button (not on an already deleted party)
  canDelete?: boolean;
  onDelete?: (l: LedgerItem) => void;
}

const LedgerRow = React.memo(function LedgerRow({ l, idx, isSelected, onSelect, onToggleLimit, onToggleLock, onOpenUpdate, canDelete, onDelete }: LedgerRowProps) {
  return (
    <tr
      key={l.id}
      onClick={() => onSelect(l.id)}
      className={`transition-colors cursor-pointer ${
        l.accountActive === false
          // Account Status Deactive (Ledger Update > Account): the whole row in red, its text a
          // darker red, as live
          ? 'bg-[#f43f5e] [&>td]:!text-[#881337]'
          : l.loginActive === false
          // Login Status Deactive: the whole row in orange, as live
          ? 'bg-[#f4a460] text-slate-900'
          : isSelected
          ? 'bg-blue-50/80 text-slate-900'
          : 'hover:bg-slate-50 text-slate-800'
      }`}
    >
      {/* Sr */}
      <td className="py-1.5 px-2.5 text-center font-mono border-r border-slate-200 text-slate-600">
        {idx + 1}
      </td>

      {/* Telegram */}
      <td className="py-1.5 px-2.5 text-center border-r border-slate-200 text-sky-600">
        <Send className="h-3.5 w-3.5 mx-auto opacity-90 cursor-pointer hover:scale-110 transition-transform" />
      </td>

      {/* Party Name */}
      <td className="py-1.5 px-3.5 font-bold uppercase tracking-tight border-r border-slate-200 text-slate-900">
        {l.partyName}
        {/* (Deleted) / (Hidden) tag after the name, as the live Deleted / Hidden lists show */}
        {l.deletedAt ? (
          <span className="ml-1 text-[9px] font-medium normal-case text-[#dc2626]">(Deleted)</span>
        ) : l.isHidden ? (
          <span className="ml-1 text-[9px] font-medium normal-case text-[#f97316]">(Hidden)</span>
        ) : null}
      </td>

      {/* UserName */}
      <td className="py-1.5 px-3 text-center font-mono border-r border-slate-200 text-slate-600">
        {l.userName || '00154263'}
      </td>

      {/* Group */}
      <td className="py-1.5 px-3 font-medium border-r border-slate-200 text-slate-700">
        {l.groupName || 'Fanter'}
      </td>

      {/* Agent */}
      <td className="py-1.5 px-3 font-medium uppercase border-r border-slate-200 text-slate-700">
        {l.agentName || '-NA-'}
      </td>

      {/* Dara */}
      <td className="py-1.5 px-2.5 text-center font-mono border-r border-slate-200 text-slate-800">
        {/* Rate / Commission, same pairing as the Update popup's Rate box:
            Dara commission = 100 - rate (80 -> 80/20, 100 -> 100/0) */}
        {`${fmtRate(l.daraRate)}/${fmtRate(100 - l.daraRate)}`}
      </td>

      {/* Akhar */}
      <td className="py-1.5 px-2.5 text-center font-mono border-r border-slate-200 text-slate-800">
        {/* Akhar commission = 100 - rate x 10 (9 -> 9/10, 10 -> 10/0, 8 -> 8/20) */}
        {`${fmtRate(l.akharRate)}/${fmtRate(100 - l.akharRate * 10)}`}
      </td>

      {/* Limit — double-click flips YES / NO */}
      <td
        className="py-1.5 px-2.5 text-center border-r border-slate-200 cursor-pointer select-none"
        title="Double-click to change Limit"
        onDoubleClick={() => onToggleLimit(l)}
      >
        <span
          className={`inline-block min-w-10 px-2 py-0.5 rounded text-[10px] font-bold uppercase ${
            l.hasLimit
              ? 'bg-[#00897b] text-white'
              : 'bg-[#d32f2f] text-white'
          }`}
        >
          {l.hasLimit ? 'YES' : 'No'}
        </span>
      </td>

      {/* Vapsi | TPR */}
      <td className="py-1.5 px-2.5 text-center font-mono border-r border-slate-200 text-slate-700">
        {/* Rebate | TPR (YES when a 3rd Party Rebate is set), as live; the
            stored vapsiTpr text is the fallback for an older API */}
        {typeof l.rebate === 'number'
          ? `${Math.round(l.rebate * 100) / 100} | ${l.hasTpr ? 'YES' : 'NO'}`
          : l.vapsiTpr}
      </td>

      {/* Capping */}
      <td className="py-1.5 px-2.5 text-center font-mono border-r border-slate-200 text-slate-700">
        {l.capping}
      </td>

      {/* Risky */}
      <td className="py-1.5 px-2.5 text-center border-r border-slate-200">
        <span
          className={`inline-block min-w-10 px-2 py-0.5 rounded text-[10px] font-bold uppercase ${
            l.isRisky
              ? 'bg-[#d32f2f] text-white'
              : 'bg-[#00897b] text-white'
          }`}
        >
          {l.isRisky ? 'YES' : 'NO'}
        </span>
      </td>

      {/* Locked */}
      <td className="py-1.5 px-2.5 text-center border-r border-slate-200">
        <span
          onClick={(e) => {
            e.stopPropagation();
            onToggleLock(l);
          }}
          className={`inline-block min-w-12 px-2 py-0.5 rounded text-[10px] font-bold uppercase cursor-pointer transition-transform active:scale-95 ${
            l.isLocked
              ? 'bg-[#d32f2f] text-white'
              : 'bg-[#00897b] text-white'
          }`}
        >
          {l.isLocked ? 'LOCKED' : 'NO'}
        </span>
      </td>

      {/* Updated */}
      <td
        className="py-1 px-3.5 text-center border-r border-slate-200 text-[10px]"
        title={l.createdAt ? `Added by ${l.addedBy || '-'} on ${formatDateTime(l.createdAt)}` : undefined}
      >
        <div className="font-semibold text-rose-600 tracking-wider">
          {l.updatedBy || 'A100'}
        </div>
        <div className="text-[9px] text-slate-500 font-mono">
          {formatDateTime(l.updatedAt)}
        </div>
      </td>

      {/* Action */}
      <td className="py-1.5 px-2.5 text-center">
        <button
          onClick={(e) => {
            e.stopPropagation();
            onOpenUpdate(l);
          }}
          className="px-2.5 py-1 bg-[#1662c6] hover:bg-[#1354ab] text-white rounded text-[10px] font-bold shadow-xs transition-colors"
        >
          Action
        </button>
        {canDelete && !l.deletedAt && onDelete && (
          <button
            onClick={(e) => {
              e.stopPropagation();
              onDelete(l);
            }}
            title="Delete party"
            className="ml-1 px-2.5 py-1 bg-[#dc2626] hover:bg-[#b91c1c] text-white rounded text-[10px] font-bold shadow-xs transition-colors"
          >
            Delete
          </button>
        )}
      </td>
    </tr>
  );
});

// Phone (below 768 px): one card per party instead of the wide table — the same data, colours and
// actions as LedgerRow (tap = select, Limit double-tap flips YES / NO, Locked tap, Action, Delete).
const LedgerCard = React.memo(function LedgerCard({ l, idx, isSelected, onSelect, onToggleLimit, onToggleLock, onOpenUpdate, canDelete, onDelete }: LedgerRowProps) {
  const deactive = l.accountActive === false;
  const loginOff = !deactive && l.loginActive === false;
  const tone = deactive
    ? 'bg-[#fff1f2] border-[#fda4af]'
    : loginOff
    ? 'bg-[#fff7ed] border-[#fdba74]'
    : isSelected ? 'bg-[#f5f8ff] border-[#93c5fd]' : 'bg-white border-slate-200';
  const box = `rounded-lg px-2 py-1.5 min-w-0 ${deactive ? 'bg-white/70' : 'bg-[#f1f4fa]'}`;
  const soft = (bad: boolean) => (bad ? 'bg-[#fee2e2] text-[#b91c1c]' : 'bg-[#dcfce7] text-[#15803d]');
  return (
    <div onClick={() => onSelect(l.id)} className={`rounded-xl border shadow-sm p-3 text-xs cursor-pointer ${tone}`}>
      {/* Sr · party name · Locked (tap to lock / unlock) */}
      <div className="flex items-start gap-2">
        <span className={`mt-px h-5 min-w-8 px-1.5 rounded-md text-white text-[10px] font-bold font-mono flex items-center justify-center ${deactive ? 'bg-[#be123c]' : 'bg-[#152847]'}`}>{idx + 1}</span>
        <div className="flex-1 min-w-0">
          <div className={`font-extrabold text-[13.5px] uppercase tracking-tight leading-tight ${deactive ? 'text-[#881337]' : 'text-slate-900'}`}>
            {l.partyName}
            {l.deletedAt ? (
              <span className="ml-1 text-[9px] font-medium normal-case text-[#dc2626]">(Deleted)</span>
            ) : l.isHidden ? (
              <span className="ml-1 text-[9px] font-medium normal-case text-[#f97316]">(Hidden)</span>
            ) : null}
          </div>
          <div className="mt-0.5 text-[10.5px] text-slate-500 leading-snug">
            <span className="font-mono text-slate-600">{l.userName || '00154263'}</span> · {l.groupName || 'Fanter'} · <span className="uppercase">{l.agentName || '-NA-'}</span>
          </div>
        </div>
        <span onClick={(e) => { e.stopPropagation(); onToggleLock(l); }} title={l.isLocked ? 'Tap to unlock' : 'Tap to lock'}
          className={`shrink-0 inline-flex items-center gap-1 px-2 py-1 rounded-md border text-[10px] font-bold uppercase cursor-pointer active:scale-95 ${
            l.isLocked
              ? (deactive ? 'bg-[#be123c] border-[#be123c] text-white' : 'bg-[#fff1f2] border-[#fecdd3] text-[#be123c]')
              : 'bg-[#f0fdf4] border-[#bbf7d0] text-[#15803d]'}`}>
          {l.isLocked ? <Lock className="w-3 h-3" /> : <LockOpen className="w-3 h-3" />}
          {l.isLocked ? 'Locked' : 'Unlocked'}
        </span>
      </div>

      {/* Dara / Akhar · Vapsi | TPR · Capping */}
      <div className="grid grid-cols-3 gap-1.5 mt-2.5">
        <div className={box}>
          <div className="text-[9.5px] text-slate-500">Dara / Akhar</div>
          <div className="font-mono font-semibold text-slate-800 leading-tight">
            {`${fmtRate(l.daraRate)}/${fmtRate(100 - l.daraRate)}`}<span className="text-slate-400"> · </span>{`${fmtRate(l.akharRate)}/${fmtRate(100 - l.akharRate * 10)}`}
          </div>
        </div>
        <div className={box}>
          <div className="text-[9.5px] text-slate-500">Vapsi | TPR</div>
          <div className="font-mono font-semibold text-slate-800 truncate">
            {typeof l.rebate === 'number'
              ? <>{Math.round(l.rebate * 100) / 100} | <span className="text-[#1d4ed8] font-bold">{l.hasTpr ? 'YES' : 'NO'}</span></>
              : l.vapsiTpr}
          </div>
        </div>
        <div className={box}>
          <div className="text-[9.5px] text-slate-500">Capping</div>
          <div className="font-mono font-semibold text-slate-800 truncate">{l.capping}</div>
        </div>
      </div>

      {/* Limit (double-tap flips YES / NO) · Risky · Telegram */}
      <div className="flex items-center gap-1.5 mt-2.5">
        <span title="Double-tap to change Limit" onDoubleClick={() => onToggleLimit(l)}
          className={`px-2 py-0.5 rounded-md text-[10.5px] font-bold select-none ${soft(!l.hasLimit)}`}>
          Limit: {l.hasLimit ? 'YES' : 'NO'}
        </span>
        <span className={`px-2 py-0.5 rounded-md text-[10.5px] font-bold ${soft(!!l.isRisky)}`}>
          Risky: {l.isRisky ? 'YES' : 'NO'}
        </span>
        <span className="flex-1" />
        <span className="h-7 w-7 rounded-full bg-[#eef2fb] text-sky-600 flex items-center justify-center">
          <Send className="h-3.5 w-3.5" />
        </span>
      </div>

      {/* Updated by · time · Action · Delete */}
      <div className="flex items-center gap-1.5 mt-2.5 pt-2.5 border-t border-slate-200/80">
        <div className="flex-1 min-w-0 text-[10px] font-mono text-slate-500 truncate"
          title={l.createdAt ? `Added by ${l.addedBy || '-'} on ${formatDateTime(l.createdAt)}` : undefined}>
          <span className="font-semibold text-slate-700">{l.updatedBy || 'A100'}</span> · {formatDateTime(l.updatedAt)}
        </div>
        <button onClick={(e) => { e.stopPropagation(); onOpenUpdate(l); }}
          className="px-3.5 py-1.5 bg-[#1e4fa3] hover:bg-[#173f84] text-white rounded-lg text-[11px] font-bold shadow-xs">
          Action
        </button>
        {canDelete && !l.deletedAt && onDelete && (
          <button onClick={(e) => { e.stopPropagation(); onDelete(l); }} title="Delete party"
            className={`px-3 py-1.5 rounded-lg text-[11px] font-bold ${deactive ? 'bg-[#be123c] hover:bg-[#9f1239] text-white' : 'bg-[#fee2e2] hover:bg-[#fecaca] text-[#b91c1c]'}`}>
            Delete
          </button>
        )}
      </div>
    </div>
  );
});

// true below 768 px (the phone layout); follows window resizes / rotation
function useIsPhone() {
  const q = '(max-width: 767px)';
  const [phone, setPhone] = useState(() => typeof window !== 'undefined' && window.matchMedia(q).matches);
  useEffect(() => {
    const mq = window.matchMedia(q);
    const on = () => setPhone(mq.matches);
    on();
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, []);
  return phone;
}

// Rows are put on the page in batches — the first batch at once, the rest a batch per frame —
// so opening the page with thousands of parties no longer freezes the tab while one huge
// table is built. Every row still ends up on the page (scroll / Ctrl+F work as before).
const FIRST_ROW_BATCH = 150;
const ROW_BATCH = 300;

// Party Name A-Z (case-insensitive, numbers in names compared as numbers) — one collator
// shared by every compare instead of localeCompare building its options each time.
const partyNameCollator = new Intl.Collator(undefined, { sensitivity: 'base', numeric: true });

// addOnly: only the Add (New Ledger) popup, opened at once — WhatsApp → New Users' "Add Party"
// uses it so a new party is made with exactly this popup, its checks and its Save. addInitial
// fills Ledger Name / Mobile, addInfo shows a line above the form, onAddCreated gets the party
// just made, onAddClose runs when the popup closes. Without these props the page is unchanged.
export interface LedgersPageProps {
  addOnly?: boolean;
  addInitial?: { partyName?: string; mobile?: string };
  addInfo?: React.ReactNode;
  onAddCreated?: (ledger: { id: number; partyName: string }) => void;
  onAddClose?: () => void;
}

export const LedgersPage: React.FC<LedgersPageProps> = ({ addOnly = false, addInitial, addInfo, onAddCreated, onAddClose } = {}) => {
  // The page is as tall as the window leaves under the header, so the table scrolls inside its
  // own box and the filters, footer row and bottom bar always stay on screen
  const { ref: fitRef, height: fitHeight } = useFitToViewport<HTMLDivElement>(520);
  const [ledgers, setLedgers] = useState<LedgerItem[]>([]);
  const [agents, setAgents] = useState<AgentOption[]>([]);
  const [loading, setLoading] = useState(false);
  const [showModal, setShowModal] = useState(false);
  // Add popup opens with the cursor in Ledger Name
  useEffect(() => {
    if (!showModal) return;
    const id = requestAnimationFrame(() => addLedgerNameRef.current?.focus());
    return () => cancelAnimationFrame(id);
  }, [showModal]);

  // Filters matching pbmax1.com
  const [searchTerm, setSearchTerm] = useState('');
  const [cashAgentFilter, setCashAgentFilter] = useState('-- ALL --');
  const [agentFilter, setAgentFilter] = useState('-- ALL --');
  const [cappingFilter, setCappingFilter] = useState('ALL');
  const [statusFilter, setStatusFilter] = useState('Active');
  const [selectedRowId, setSelectedRowId] = useState<number | null>(null);

  // Modal Form State (matching screenshots 3, 4, 5)
  const [partyName, setPartyName] = useState('');
  const [realName, setRealName] = useState('');
  const [userName, setUserName] = useState('');
  const [groupName, setGroupName] = useState('Fanter');
  const [distributor, setDistributor] = useState('');
  const [daraRate, setDaraRate] = useState('90');
  const [daraComm, setDaraComm] = useState('10');
  const [akharRate, setAkharRate] = useState('9');
  const [akharComm, setAkharComm] = useState('10');
  const [tpComm, setTpComm] = useState('NO');
  const [rebate, setRebate] = useState('10');
  const [tpR, setTpR] = useState('NO');
  const [hissa, setHissa] = useState('NO');
  const [limitType, setLimitType] = useState('Yes');
  const [agentName, setAgentName] = useState('');
  const [refLedger, setRefLedger] = useState('');
  const [addDibba, setAddDibba] = useState<'YES' | 'NO'>('NO');
  const [addDibbaAmount, setAddDibbaAmount] = useState('');
  const [grantor, setGrantor] = useState('');
  const [mobile, setMobile] = useState('');
  const [address, setAddress] = useState('');
  const [vapsiTpr, setVapsiTpr] = useState('10 | NO');
  const [capping, setCapping] = useState(0);
  const [isRisky, setIsRisky] = useState(false);
  const [isLocked, setIsLocked] = useState(false);

  // Add (F2) popup validation — matches the live site's own error banners/fields exactly.
  const [addFormError, setAddFormError] = useState<{ title: string; message: string } | null>(null);
  const [addErrorField, setAddErrorField] = useState<
    'daraRate' | 'akharRate' | 'mobile' | 'distributor' | 'agent' | null
  >(null);

  // Add New Ledger popup — which fields show depends on the selected Group, matching the live
  // reference exactly: Company/Distributor/Fanter get the rate box, only Distributor/Fanter
  // additionally get the Limit/Agent/Ref Ledger/Dibba row, and only Fanter also gets its own
  // "Distributor" (parent) field. Cash Agent/Direct Expense/Indirect Expense/Profit & Loss get
  // none of these — just the basic Ledger Name/Real Name/Group/Grantor/Mobile/Address fields.
  const addGroupHasRateBox = groupName === 'Company' || groupName === 'Distributor' || groupName === 'Fanter';
  const addGroupHasLimitRow = groupName === 'Distributor' || groupName === 'Fanter';
  const addGroupHasDistributorField = groupName === 'Fanter';
  // Real, dynamic distributor list (plus the virtual "SELF" option) — used both for the
  // Distributor field's suggestions and to validate it actually exists.
  const distributorOptions = useMemo(
    () => ['SELF', ...ledgers.filter((l) => l.groupName === 'Distributor').map((l) => l.partyName)],
    [ledgers]
  );

  // Add popup keyboard flow: Ledger Name gets the cursor on open; Enter walks field to field
  // (Save last, where Enter saves); the Distributor box shows its list on focus, ↑/↓ moves
  // through it and Enter picks the highlighted one.
  const addLedgerNameRef = useRef<HTMLInputElement>(null);
  const [distListOpen, setDistListOpen] = useState(false);
  const [distActiveIdx, setDistActiveIdx] = useState(0);
  const distFiltered = distributorOptions.filter((d) =>
    !distributor.trim() || d.toUpperCase().includes(distributor.trim().toUpperCase())
  );
  const handleAddFormKeyDown = (e: React.KeyboardEvent<HTMLFormElement>) => {
    if (e.key !== 'Enter') return;
    const target = e.target as HTMLElement;
    // Enter on Save submits as before; a textarea keeps its own Enter
    if (target.tagName === 'TEXTAREA' || (target as HTMLButtonElement).type === 'submit') return;
    e.preventDefault();
    const fields = Array.from(
      e.currentTarget.querySelectorAll<HTMLElement>('input, select, textarea, button')
    ).filter((el) => {
      const input = el as HTMLInputElement;
      if (input.disabled || input.readOnly || input.type === 'hidden') return false;
      if (el.tagName === 'BUTTON' && (el as HTMLButtonElement).type !== 'submit' && !el.closest('[data-enter-nav]')) return false;
      return el.offsetParent !== null;
    });
    const idx = fields.indexOf(target);
    const next = fields[idx + 1];
    if (next) {
      next.focus();
      if (next instanceof HTMLInputElement) next.select();
    }
  };

  // Ledger Update popup state (Action button) — separate from the Add (F2) modal above.
  const [showUpdateModal, setShowUpdateModal] = useState(false);
  const [updateTab, setUpdateTab] = useState<UpdateTab>('Info');
  const [updateLoading, setUpdateLoading] = useState(false);
  const [updateSaving, setUpdateSaving] = useState(false);
  const [updateLedgerDetail, setUpdateLedgerDetail] = useState<LedgerDetail | null>(null);
  const [updDistributorId, setUpdDistributorId] = useState<number | ''>('');
  const [updRetailerId, setUpdRetailerId] = useState<number | ''>('');
  const [updDaraRate, setUpdDaraRate] = useState('100');
  const [updAkharRate, setUpdAkharRate] = useState('10');
  const [updRebate, setUpdRebate] = useState('0');
  // '' = blank / "-" (a Company ledger's Info tab, as live)
  const [updHasLimit, setUpdHasLimit] = useState<'' | 'Yes' | 'No'>('Yes');
  const [updDibba, setUpdDibba] = useState<'' | 'YES' | 'NO'>('NO');
  const [updDAmt, setUpdDAmt] = useState('0');
  const [updAgentName, setUpdAgentName] = useState('');
  const [updHpLedgerId, setUpdHpLedgerId] = useState<number | ''>('');
  const [updRefLedgerId, setUpdRefLedgerId] = useState<number | ''>('');
  // HP Ledger / Ref-Ledger typed + searched by party name (like Agent, as on live); resolved to
  // the ledger id on Save
  const [updHpLedgerName, setUpdHpLedgerName] = useState('');
  const [updRefLedgerName, setUpdRefLedgerName] = useState('');
  const [updRealName, setUpdRealName] = useState('');
  const [updGrantor, setUpdGrantor] = useState('');
  const [updDealing, setUpdDealing] = useState('DAILY');
  const [updMobile, setUpdMobile] = useState('');
  const [updAddress, setUpdAddress] = useState('');

  // Re-Name tab
  const [renameValue, setRenameValue] = useState('');
  const [renameSaving, setRenameSaving] = useState(false);

  // Re-Config tab
  const [rcDaraRate, setRcDaraRate] = useState('0');
  const [rcDaraComm, setRcDaraComm] = useState('0');
  const [rcAkharRate, setRcAkharRate] = useState('0');
  const [rcAkharComm, setRcAkharComm] = useState('0');
  // Re-Config's Commission boxes follow the rates the same way as the New Ledger popup:
  // Dara Commission = 100 - Dara Rate (90 -> 10), Akhar Commission = 100 - Akhar Rate x 10
  // (9 -> 10, 10 -> 0). The stored commissionRate is only replaced when Dara Rate is changed.
  // Re-Config number boxes take digits only (plus one decimal point) — letters / symbols typed
  // or pasted are dropped as they come in
  const rcNum = (v: string) => {
    const cleaned = v.replace(/[^\d.]/g, '');
    const dot = cleaned.indexOf('.');
    return dot === -1 ? cleaned : cleaned.slice(0, dot + 1) + cleaned.slice(dot + 1).replace(/\./g, '');
  };
  // Rate boxes only take a value in range: Dara Rate 1-100, Akhar Rate 1-10 (so both
  // Commissions stay within 0-100). A keystroke that would go past the limit, or a leading 0,
  // is simply not taken — the box keeps what it had.
  const rcRateOk = (v: string, max: number) =>
    v === '' || (!/^0/.test(v) && (parseFloat(v) || 0) <= max);
  const rcCommFromDara = (v: string) => (v.trim() === '' || isNaN(parseFloat(v)) ? '' : String(100 - parseFloat(v)));
  const rcCommFromAkhar = (v: string) => (v.trim() === '' || isNaN(parseFloat(v)) ? '' : String(100 - parseFloat(v) * 10));
  const rcLoadedRef = useRef<{ daraRate: string; commissionRate: number }>({ daraRate: '0', commissionRate: 0 });
  const [rcSelfHissa, setRcSelfHissa] = useState('0');
  const [rcCappingAmt, setRcCappingAmt] = useState('0');
  const [rcMasterLedgerConfig, setRcMasterLedgerConfig] = useState(false);
  const [rcIsTransactionAllow, setRcIsTransactionAllow] = useState(true);
  const [rcSaving, setRcSaving] = useState(false);
  const [hissaLinks, setHissaLinks] = useState<ThirdPartyLink[]>([]);
  const [newHissaParty, setNewHissaParty] = useState('');
  const [newHissaPercent, setNewHissaPercent] = useState('');
  const [tpcLinks, setTpcLinks] = useState<ThirdPartyLink[]>([]);
  const [newTpcParty, setNewTpcParty] = useState('');
  const [newTpcDComm, setNewTpcDComm] = useState('');
  const [newTpcAComm, setNewTpcAComm] = useState('');
  const [tpvLinks, setTpvLinks] = useState<ThirdPartyLink[]>([]);
  const [newTpvParty, setNewTpvParty] = useState('');
  const [newTpvPercent, setNewTpvPercent] = useState('');

  // Linked tab
  const [linkedStats, setLinkedStats] = useState<LinkedStats | null>(null);
  const [linkedLoading, setLinkedLoading] = useState(false);

  // Password tab
  const [pwValue, setPwValue] = useState('');
  const [pwSaving, setPwSaving] = useState(false);

  // Account tab
  const [acctSaving, setAcctSaving] = useState<string | null>(null);

  // Party names for the Re-Config tab's Hissa / 3rd Party Comm / 3rd Party Rebate pickers —
  // always every active party, independent of the list's own status filter (which can be
  // showing Deleted parties only).
  const [pickerPartyNames, setPickerPartyNames] = useState<{ id: number; name: string }[]>([]);
  const fetchPickerParties = async () => {
    try {
      const res = await apiRequest<LedgerItem[]>('/ledgers');
      if (res.data) setPickerPartyNames(res.data.map(l => ({ id: l.id, name: l.partyName })));
    } catch (err) {
      console.warn('Failed to load party names:', err);
    }
  };
  // The pickers are filled from the list's own load whenever it shows active parties (see
  // fetchLedgers), so they only need their own /ledgers call when it opens on Deleted —
  // otherwise opening the page downloaded the whole ledger list twice.
  useEffect(() => {
    if (statusFilter === 'Deleted') fetchPickerParties();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // Every active party — the ledger being edited included (e.g. a Hissa link back to itself).
  const reConfigPartyNames = pickerPartyNames.map(p => p.name);
  // Hissa Party also offers the system "HP A/C" account (Hawa Patti) — it isn't a party in
  // the Ledger list, but a Hissa link to it is what puts a party on Auto Hawa Patti.
  // 3rd Party Comm and 3rd Party Rebate search the same list, so HP A/C can be picked there too.
  const hissaPartyNames = ['HP A/C', ...reConfigPartyNames.filter(n => n.toUpperCase() !== 'HP A/C')];

  const fetchLedgers = async () => {
    setLoading(true);
    try {
      const url = statusFilter === 'Deleted' ? '/ledgers?status=Deleted' : '/ledgers';
      const res = await apiRequest<LedgerItem[]>(url);
      if (res.data) {
        setLedgers(res.data);
        // An active-list reload (party added / renamed) refreshes the pickers too.
        if (statusFilter !== 'Deleted') setPickerPartyNames(res.data.map(l => ({ id: l.id, name: l.partyName })));
      }
    } catch (err) {
      console.warn('Failed to load ledgers:', err);
    } finally {
      setLoading(false);
    }
  };

  const fetchAgents = async () => {
    try {
      const res = await apiRequest<AgentOption[]>('/agents');
      if (res.data) {
        setAgents(res.data);
      }
    } catch (err) {
      console.warn('Failed to load agents:', err);
    }
  };

  useEffect(() => {
    fetchLedgers();
    fetchAgents();
  }, [statusFilter]);

  // addOnly: the Add popup opens at once, filled from addInitial; closing it tells the caller
  const addOnlyOpenedRef = useRef(false);
  // Phone layout (below 768 px): cards instead of the wide table
  const isPhone = useIsPhone();
  useEffect(() => {
    if (!addOnly) return;
    if (addInitial?.partyName) setPartyName(addInitial.partyName);
    if (addInitial?.mobile) setMobile(addInitial.mobile);
    setShowModal(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    if (!addOnly) return;
    if (showModal) addOnlyOpenedRef.current = true;
    else if (addOnlyOpenedRef.current) onAddClose?.();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [showModal]);

  // Clear any leftover validation banner/highlight whenever the Add (F2) popup opens or closes.
  useEffect(() => {
    setAddFormError(null);
    setAddErrorField(null);
  }, [showModal]);

  // F5 = ReLoad Ledgers: the list (for the status now chosen — Active / Hidden / Deleted) and
  // the Agent filter's list. Read through a ref so the key handler below always reloads with
  // the current status, not the one the page opened on.
  const reloadLedgersRef = useRef<() => void>(() => {});
  reloadLedgersRef.current = () => {
    fetchLedgers();
    fetchAgents();
  };

  // Keyboard shortcuts: F2 opens Add modal, F5 reloads, Escape closes
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      // addOnly (the popup on another page): F2 / F5 belong to that page, not to Ledgers
      if (addOnly && (e.key === 'F2' || e.key === 'F5')) return;
      if (e.key === 'F2') {
        e.preventDefault();
        setShowModal(true);
      }
      if (e.key === 'F5') {
        // Stops the browser's own page refresh; holding F5 reloads once, not on every repeat
        e.preventDefault();
        if (!e.repeat) reloadLedgersRef.current();
      }
      if (e.key === 'Escape' && showModal) {
        e.preventDefault();
        setShowModal(false);
      } else if (e.key === 'Escape' && showUpdateModal) {
        // Ledger Update popup: Esc closes it too (as its X does)
        e.preventDefault();
        setShowUpdateModal(false);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [showModal, showUpdateModal]);

  // A click on the dimmed area outside the box closes the New Ledger / Ledger Update popup
  // (as Esc / X do). Only a press that starts AND ends there counts, so a drag that begins
  // inside the box (e.g. selecting text) doesn't close it.
  const backdropDownRef = useRef(false);
  const backdropProps = (close: () => void) => ({
    onMouseDown: (e: React.MouseEvent) => { backdropDownRef.current = e.target === e.currentTarget; },
    onClick: (e: React.MouseEvent) => {
      if (backdropDownRef.current && e.target === e.currentTarget) close();
      backdropDownRef.current = false;
    },
  });

  const resetForm = () => {
    setPartyName('');
    setRealName('');
    setUserName('');
    setGroupName('Fanter');
    setDistributor('');
    setDaraRate('90');
    setDaraComm('10');
    setAkharRate('9');
    setAkharComm('10');
    setTpComm('NO');
    setRebate('10');
    setTpR('NO');
    setHissa('NO');
    setLimitType('Yes');
    setAgentName('');
    setRefLedger('');
    setAddDibba('NO');
    setAddDibbaAmount('');
    setGrantor('');
    setMobile('');
    setAddress('');
    setVapsiTpr('10 | NO');
    setCapping(0);
    setIsRisky(false);
    setIsLocked(false);
  };

  const handleCreateLedger = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!partyName.trim()) return;

    if (!window.confirm('Are you sure?')) return;

    const daraNum = parseFloat(daraRate.toString().split('/')[0]);
    const akharNum = parseFloat(akharRate.toString().split('/')[0]);
    // Dara Commission (= 100 - Dara Rate) is capped at 50 — i.e. Dara Rate itself must be
    // 50 or higher — the same rule the live site enforces before anything else.
    const daraCommResult = daraRate === '' || isNaN(daraNum) ? NaN : 100 - daraNum;
    if (addGroupHasRateBox && (daraRate === '' || isNaN(daraNum) || isNaN(daraCommResult) || daraCommResult > 50)) {
      setAddErrorField('daraRate');
      setAddFormError({ title: 'Invalid', message: 'Please enter all valid Dara Rate max 50!' });
      return;
    }

    if (!mobile.trim() || (addGroupHasRateBox && (akharRate === '' || isNaN(akharNum)))) {
      setAddErrorField(!mobile.trim() ? 'mobile' : 'akharRate');
      setAddFormError({ title: 'Invalid', message: 'Please enter all valid fields!' });
      return;
    }

    if (addGroupHasDistributorField) {
      const distValid =
        distributor.trim().toUpperCase() === 'SELF' ||
        ledgers.some(
          (l) => l.groupName === 'Distributor' && l.partyName.trim().toUpperCase() === distributor.trim().toUpperCase()
        );
      if (!distValid) {
        setAddErrorField('distributor');
        setAddFormError({ title: 'Message', message: 'Distributor is not exist!' });
        return;
      }
    }

    if (addGroupHasLimitRow) {
      const agentValid = agents.some((a) => a.agentName.trim().toUpperCase() === agentName.trim().toUpperCase());
      if (!agentValid) {
        setAddErrorField('agent');
        setAddFormError({ title: 'Message', message: 'Please Enter valid Agent!' });
        return;
      }
    }

    setAddFormError(null);
    setAddErrorField(null);

    try {
      const commNum = parseFloat(daraComm.toString()) || 0;

      const createdRes = await apiRequest<any>('/ledgers', {
        method: 'POST',
        body: JSON.stringify({
          partyName: partyName.trim().toUpperCase(),
          realName: realName.trim() || undefined,
          userName: userName || Math.floor(10000000 + Math.random() * 90000000).toString(),
          groupName,
          agentName: agentName.trim() || undefined,
          mobile: mobile.trim() || undefined,
          address: address.trim() || undefined,
          grantor: grantor.trim() || undefined,
          refLedger: refLedger.trim() || undefined,
          daraRate: isNaN(daraNum) ? 90 : daraNum,
          akharRate: isNaN(akharNum) ? 9 : akharNum,
          commissionRate: commNum,
          hasLimit: limitType === 'Yes',
          dibba: addGroupHasLimitRow ? addDibba === 'YES' : undefined,
          dAmt: addGroupHasLimitRow ? parseFloat(addDibbaAmount) || 0 : undefined,
          vapsiTpr,
          capping,
          isRisky,
          isLocked,
        }),
      });

      // addOnly: the caller gets the party just made (e.g. to link a WhatsApp number to it)
      if (addOnly && createdRes?.data?.id) {
        onAddCreated?.({ id: createdRes.data.id, partyName: createdRes.data.partyName || partyName.trim().toUpperCase() });
      }
      setShowModal(false);
      resetForm();
      if (!addOnly) fetchLedgers();
    } catch (err: any) {
      alert(err.message || 'Failed to create ledger');
    }
  };

  // Locked column (live): LOCKED -> unlocks the party ("Ledger info (TransactionLock) has been
  // updated successfully!"); NO can't be locked by hand — a party is locked only by the daily
  // auto lock (14 days without an entry) -> "Invalid — Please enter all valid fields!".
  const handleToggleLock = async (l: LedgerItem) => {
    if (!l.isLocked) {
      toast.error(
        <div>
          <div className="font-bold text-base">Invalid</div>
          <div className="text-sm mt-0.5">Please enter all valid fields!</div>
        </div>,
        { toastId: 'ledger-lock-invalid' }
      );
      return;
    }
    try {
      await apiRequest(`/ledgers/${l.id}`, {
        method: 'PUT',
        body: JSON.stringify({ isLocked: false }),
      });
      fetchLedgers();
      toast.success(
        <div>
          <div className="font-bold text-base">Success</div>
          <div className="text-sm mt-0.5">Ledger info (TransactionLock) has been updated successfully!</div>
        </div>,
        { toastId: `ledger-unlock-${l.id}` }
      );
    } catch (err: any) {
      alert(err.message || 'Failed to update ledger lock status');
    }
  };

  // "Action" button -> Ledger Update popup (Info tab fully wired; Re-Name/Re-Config/Linked/
  // Password/Account have no reference screenshot yet, so they render as placeholder tabs
  // rather than fabricated fields).
  const handleOpenUpdateModal = async (l: LedgerItem) => {
    setUpdateTab('Info');
    setShowUpdateModal(true);
    setUpdateLoading(true);
    try {
      const res = await apiRequest<LedgerDetail>(`/ledgers/${l.id}`);
      if (res.data) {
        const d = res.data;
        setUpdateLedgerDetail(d);
        setUpdDistributorId(d.distributorId || '');
        setUpdRetailerId(d.retailerId || '');
        setUpdDaraRate(String(d.daraRate ?? 100));
        setUpdAkharRate(String(d.akharRate ?? 10));
        setUpdRebate(String(d.rebate ?? 0));
        setUpdHasLimit(d.hasLimit ? 'Yes' : 'No');
        setUpdDibba(d.dibba ? 'YES' : 'NO');
        setUpdDAmt(String(d.dAmt ?? 0));
        setUpdAgentName(d.agentName || '');
        setUpdHpLedgerId(d.hpLedgerId || '');
        setUpdRefLedgerId(d.refLedgerId || '');
        setUpdHpLedgerName(d.hpLedgerName || ledgers.find(l => l.id === d.hpLedgerId)?.partyName || '');
        setUpdRefLedgerName(d.refLedgerName || ledgers.find(l => l.id === d.refLedgerId)?.partyName || '');
        setUpdRealName(d.realName || '');
        setUpdGrantor(d.grantor || '');
        setUpdDealing(d.dealing || 'DAILY');
        setUpdMobile(d.mobile || '');
        setUpdAddress(d.address || '');

        setRenameValue(d.partyName || '');

        // Company ledger (X DB …): live opens Info with every field blank / "-" and Re-Name
        // empty; its rates / Self Hissa are kept and edited on Re-Config. Info's Save then
        // only sends what was typed in (see handleSaveUpdate), so the blanks change nothing.
        if (isCompanyGroup(d.groupName)) {
          setUpdDaraRate('');
          setUpdAkharRate('');
          setUpdRebate('');
          setUpdHasLimit('');
          setUpdDibba('');
          setUpdDAmt('');
          setUpdAgentName('');
          setUpdHpLedgerName('');
          setUpdRefLedgerName('');
          setUpdRealName('');
          setUpdGrantor('');
          setUpdDealing('');
          setUpdMobile('');
          setUpdAddress('');
          setRenameValue('');
        }

        setRcDaraRate(String(d.daraRate ?? 0));
        setRcDaraComm(rcCommFromDara(String(d.daraRate ?? 0)));
        setRcAkharRate(String(d.akharRate ?? 0));
        setRcAkharComm(rcCommFromAkhar(String(d.akharRate ?? 0)));
        rcLoadedRef.current = { daraRate: String(d.daraRate ?? 0), commissionRate: Number(d.commissionRate ?? 0) };
        // Self Hissa 0 = an empty box (live), the same as after its row's x
        setRcSelfHissa(Number(d.hissaPercentage) > 0 ? numOnly(d.hissaPercentage) : '');
        setRcCappingAmt(String(d.capping ?? 0));
        setRcMasterLedgerConfig(!!d.masterLedgerConfig);
        setRcIsTransactionAllow(d.isTransactionAllow !== false);

        // Masked placeholder only — the real password is never sent to or shown in the UI.
        // Saving it unchanged fails the strong-password check, so it can't overwrite anything.
        setPwValue('123456');

        setLinkedStats(null);
        setHissaLinks([]);
        setTpcLinks([]);
        setTpvLinks([]);

        // Info tab's 3rd Party Commission/Rebate/Hissa summary fields need the real linked
        // rows right away (Info is the tab shown by default) — fetched here rather than lazily
        // on Re-Config-tab-open like before, since they were previously always hardcoded to
        // '-' and never reflected any real saved data at all.
        apiRequest<ThirdPartyLink[]>(`/ledgers/${d.id}/links`).then(linkRes => {
          const all = linkRes.data || [];
          const hissa = all.filter(l => l.linkType === 'HISSA');
          setHissaLinks(hissa);
          setTpcLinks(all.filter(l => l.linkType === 'TPC'));
          setTpvLinks(all.filter(l => l.linkType === 'TPV'));
          // A Hissa Party row naming the party itself IS its Self Hissa (reports take the larger
          // of the two): with the box empty, it shows that row's percent, so both match
          const own = (d.partyName || '').trim().toUpperCase();
          const selfLinkPct = hissa
            .filter(l => (l.partyName || '').trim().toUpperCase() === own)
            .reduce((sum, l) => sum + (parseFloat(String(l.percent)) || 0), 0);
          if (!(Number(d.hissaPercentage) > 0) && selfLinkPct > 0) setRcSelfHissa(numOnly(selfLinkPct));
        }).catch(() => {});
      }
    } catch (err: any) {
      alert(err.message || 'Failed to load ledger detail');
      setShowUpdateModal(false);
    } finally {
      setUpdateLoading(false);
    }
  };

  // Linked tab's stats are still fetched lazily (only once that tab is actually opened) since
  // it's a heavier aggregate computation, unlike the link lists above which Info needs upfront.
  useEffect(() => {
    if (!showUpdateModal || !updateLedgerDetail) return;
    const ledgerId = updateLedgerDetail.id;

    if (updateTab === 'Linked' && !linkedStats) {
      setLinkedLoading(true);
      apiRequest<LinkedStats>(`/ledgers/${ledgerId}/linked`).then(res => {
        if (res.data) setLinkedStats(res.data);
      }).catch(() => {}).finally(() => setLinkedLoading(false));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [updateTab, showUpdateModal, updateLedgerDetail?.id]);

  const handleRename = async () => {
    if (!updateLedgerDetail || !renameValue.trim()) return;
    setRenameSaving(true);
    try {
      await apiRequest(`/ledgers/${updateLedgerDetail.id}`, {
        method: 'PUT',
        body: JSON.stringify({ partyName: renameValue.trim() }),
      });
      setUpdateLedgerDetail({ ...updateLedgerDetail, partyName: renameValue.trim().toUpperCase() });
      fetchLedgers();
    } catch (err: any) {
      alert(err.message || 'Failed to rename ledger');
    } finally {
      setRenameSaving(false);
    }
  };

  // true once saved (the Re-Config Enter flow closes the popup on success)
  const handleSaveReconfig = async (): Promise<boolean> => {
    if (!updateLedgerDetail) return false;
    if (selfHissaExceeded()) return false;
    setRcSaving(true);
    try {
      await apiRequest(`/ledgers/${updateLedgerDetail.id}`, {
        method: 'PUT',
        body: JSON.stringify({
          daraRate: parseFloat(rcDaraRate) || 0,
          akharRate: parseFloat(rcAkharRate) || 0,
          // Dara Rate changed here -> its derived commission (as New Ledger saves it);
          // otherwise the ledger's stored commission stays exactly as it was
          commissionRate: rcDaraRate.trim() !== rcLoadedRef.current.daraRate
            ? (parseFloat(rcDaraComm) || 0)
            : rcLoadedRef.current.commissionRate,
          hissaPercentage: parseFloat(rcSelfHissa) || 0,
          capping: parseFloat(rcCappingAmt) || 0,
        }),
      });
      fetchLedgers();
      toast.success(
        <div>
          <div className="font-bold text-base">Success</div>
          <div className="text-sm mt-0.5">Ledger info (Reconfig) has been updated successfully!</div>
        </div>,
        { toastId: 'reconfig-saved' }
      );
      return true;
    } catch (err: any) {
      alert(err.message || 'Failed to save reconfig');
      return false;
    } finally {
      setRcSaving(false);
    }
  };

  const handleSaveReconfigCheckboxes = async (field: 'masterLedgerConfig' | 'isTransactionAllow', value: boolean) => {
    if (!updateLedgerDetail) return;
    try {
      await apiRequest(`/ledgers/${updateLedgerDetail.id}`, {
        method: 'PUT',
        body: JSON.stringify({ [field]: value }),
      });
    } catch (err: any) {
      alert(err.message || 'Failed to save');
    }
  };

  // Returns true once the row is added. A blank party or a missing / non-positive percent
  // stops with the live "valid party or Percent" message. For 3rd Party Comm the D-Comm is the
  // required one (live: D-Comm 1 + blank A-Comm saves; blank D-Comm + A-Comm 1 is refused).
  const handleAddLink = async (linkType: 'HISSA' | 'TPC' | 'TPV', payload: any): Promise<boolean> => {
    if (!updateLedgerDetail) return false;
    const partyOk = typeof payload.partyName === 'string' && payload.partyName.trim() !== '';
    const pctOk = linkType === 'TPC'
      ? payload.dComm > 0
      : payload.percent > 0;
    if (!partyOk || !pctOk) {
      toast.error(
        <div>
          <div className="font-bold text-base">Message</div>
          <div className="text-sm mt-0.5">Please enter a valid party or Percent.</div>
        </div>,
        { toastId: 'reconfig-invalid-link' }
      );
      return false;
    }
    try {
      const res = await apiRequest<ThirdPartyLink>(`/ledgers/${updateLedgerDetail.id}/links`, {
        method: 'POST',
        body: JSON.stringify({ linkType, ...payload }),
      });
      if (res.data) {
        if (linkType === 'HISSA') { setHissaLinks(prev => [...prev, res.data]); setNewHissaParty(''); setNewHissaPercent(''); }
        else if (linkType === 'TPC') { setTpcLinks(prev => [...prev, res.data]); setNewTpcParty(''); setNewTpcDComm(''); setNewTpcAComm(''); }
        else { setTpvLinks(prev => [...prev, res.data]); setNewTpvParty(''); setNewTpvPercent(''); }
        return true;
      }
      return false;
    } catch (err: any) {
      alert(err.message || 'Failed to add');
      return false;
    }
  };

  // Re-Config tab Enter flow: rates row field to field, then Save Reconfig; Hissa Party ->
  // Percent -> adds the row and returns to Hissa Party for the next one; 3rd Party Comm ->
  // D-Comm -> A-Comm and 3rd Party Rebate -> Percent work the same way. Enter through an
  // empty row shows the usual message and moves on to the next section.
  const focusRc = (id: string) => {
    const el = document.getElementById(id) as HTMLInputElement | null;
    el?.focus();
    if (el instanceof HTMLInputElement) el.select();
  };
  // Hissa Party's Percent tops out at 99. Live: "Transfer hissa has been exceeded max limit: 99",
  // the row stays as typed and the cursor goes back to Hissa Party (text selected).
  const HISSA_MAX = 99;
  // All Hissa Party rows together (the ones already added + the one being added) top out at 90.
  // Live: rows 10 + 80 = 90, adding 30 -> "Transfer hissa has been exceeded max limit: 90", the
  // row stays as typed and the cursor goes back to Hissa Party (text selected), same as above.
  const HISSA_TOTAL_MAX = 90;
  const hissaPctExceeded = (): boolean => {
    const pct = parseFloat(newHissaPercent);
    if (isNaN(pct)) return false;
    const total = hissaLinks.reduce((s, l) => s + (parseFloat(String(l.percent)) || 0), 0) + pct;
    const limit = pct > HISSA_MAX ? HISSA_MAX : total > HISSA_TOTAL_MAX ? HISSA_TOTAL_MAX : null;
    if (limit === null) return false;
    toast.error(
      <div>
        <div className="font-bold text-base">Message</div>
        <div className="text-sm mt-0.5">Transfer hissa has been exceeded max limit: {limit}</div>
      </div>,
      { toastId: 'reconfig-hissa-max' }
    );
    focusRc('rc-hissa-party');
    return true;
  };
  // Self Hissa tops out at 99 too. Live: "Please enter total valid hissa max 99% !" with the
  // cursor back on Self Hissa (value selected); nothing is saved.
  const selfHissaExceeded = (): boolean => {
    const pct = parseFloat(rcSelfHissa);
    if (isNaN(pct) || pct <= HISSA_MAX) return false;
    toast.error(
      <div>
        <div className="font-bold text-base">Message</div>
        <div className="text-sm mt-0.5">Please enter total valid hissa max {HISSA_MAX}% !</div>
      </div>,
      { toastId: 'reconfig-self-hissa-max' }
    );
    focusRc('rc-self-hissa');
    return true;
  };
  // The party's own name typed as a Hissa Party is its Self Hissa (live: the row under its own
  // name and the Self Hissa box are one figure): it is saved as Self Hissa, not as a second row
  const isOwnParty = (name: string) =>
    !!updateLedgerDetail && name.trim().toUpperCase() === (updateLedgerDetail.partyName || '').trim().toUpperCase();
  const addHissaLink = async (): Promise<boolean> => {
    const pct = parseFloat(newHissaPercent) || 0;
    if (updateLedgerDetail && isOwnParty(newHissaParty) && pct > 0) {
      if (pct > HISSA_MAX) return false;
      try {
        await apiRequest(`/ledgers/${updateLedgerDetail.id}`, { method: 'PUT', body: JSON.stringify({ hissaPercentage: pct }) });
        setRcSelfHissa(numOnly(pct));
        setNewHissaParty(''); setNewHissaPercent('');
        fetchLedgers();
        return true;
      } catch (err: any) {
        alert(err.message || 'Failed to add');
        return false;
      }
    }
    return handleAddLink('HISSA', { partyName: newHissaParty, percent: pct });
  };
  // 3rd Party Comm's D-Comm can't pass this ledger's own Dara Commission (100 - Dara Rate,
  // e.g. Dara 90 -> max 10, Dara 80 -> max 20). Live: "Transfer Dara Percent has been
  // exceeded. Max Allow: 10" with the cursor back on D-Comm, the typed value selected.
  const tpcDCommExceeded = (): boolean => {
    const daraNum = parseFloat(rcDaraRate);
    const d = parseFloat(newTpcDComm);
    if (isNaN(daraNum) || isNaN(d)) return false;
    const maxAllow = 100 - daraNum;
    if (d <= maxAllow) return false;
    toast.error(
      <div>
        <div className="font-bold text-base">Message</div>
        <div className="text-sm mt-0.5">Transfer Dara Percent has been exceeded. Max Allow: {maxAllow}</div>
      </div>,
      { toastId: 'reconfig-tpc-dara-max' }
    );
    focusRc('rc-tpc-d');
    return true;
  };
  const addTpcLink = () => handleAddLink('TPC', { partyName: newTpcParty, dComm: parseFloat(newTpcDComm) || 0, aComm: parseFloat(newTpcAComm) || 0 });
  const addTpvLink = () => handleAddLink('TPV', { partyName: newTpvParty, percent: parseFloat(newTpvPercent) || 0 });
  const handleReconfigKeyDown = async (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== 'Enter') return;
    const id = (e.target as HTMLElement).id;
    const nextOf: Record<string, string> = {
      'rc-dara': 'rc-dara-comm',
      'rc-dara-comm': 'rc-akhar',
      'rc-akhar': 'rc-akhar-comm',
      'rc-akhar-comm': 'rc-self-hissa',
      // Self Hissa -> Save Reconfig (Capping Amt still steps to Save too)
      'rc-capping': 'rc-save',
      'rc-hissa-party': 'rc-hissa-pct',
      'rc-tpc-party': 'rc-tpc-d',
      'rc-tpv-party': 'rc-tpv-pct',
    };
    if (nextOf[id]) {
      e.preventDefault();
      focusRc(nextOf[id]);
    } else if (id === 'rc-self-hissa') {
      // Self Hissa -> Save Reconfig, unless it's over 99 (message, cursor stays)
      e.preventDefault();
      if (!selfHissaExceeded()) focusRc('rc-save');
    } else if (id === 'rc-tpc-d') {
      // D-Comm -> A-Comm, unless it's over the Dara Commission (message, cursor stays)
      e.preventDefault();
      if (!tpcDCommExceeded()) focusRc('rc-tpc-a');
    } else if (id === 'rc-save') {
      // Enter on Save Reconfig saves and closes the popup (a mouse click does the same)
      e.preventDefault();
      if (await handleSaveReconfig()) setShowUpdateModal(false);
    } else if (id === 'rc-hissa-pct') {
      // Filled: add the row and come back to Hissa Party for the next one.
      // Left empty: the add shows its "valid party or Percent" message, then the cursor moves
      // on to 3rd Party Comm. Half-filled / invalid (e.g. a party picked, no Percent): message,
      // then the row is cleared and the cursor goes back to an empty Hissa Party.
      e.preventDefault();
      const empty = !newHissaParty.trim() && !newHissaPercent.trim();
      if (hissaPctExceeded()) return;
      const added = await addHissaLink();
      if (added) focusRc('rc-hissa-party');
      else if (empty) focusRc('rc-tpc-party');
      else {
        setNewHissaParty('');
        setNewHissaPercent('');
        focusRc('rc-hissa-party');
      }
    } else if (id === 'rc-tpc-a') {
      // Filled: add the row and come back to 3rd Party Comm for the next one.
      // All three left empty (Enter x3 through a blank row): straight on to Update Hissa/TPC.
      // Invalid (a party picked but no D-Comm): message, then the picked party and the A-Comm
      // are cleared and the cursor goes back to an empty 3rd Party Comm.
      e.preventDefault();
      const empty = !newTpcParty.trim() && !newTpcDComm.trim() && !newTpcAComm.trim();
      if (empty) {
        focusRc('rc-update-hissa');
        return;
      }
      if (tpcDCommExceeded()) return;
      const added = await addTpcLink();
      if (added) focusRc('rc-tpc-party');
      else {
        setNewTpcParty('');
        setNewTpcDComm('');
        setNewTpcAComm('');
        focusRc('rc-tpc-party');
      }
    } else if (id === 'rc-update-hissa') {
      // Enter on Update Hissa/TPC saves (same save as Save Reconfig, with its Success message)
      // and closes the popup; a mouse click on the button is unchanged.
      e.preventDefault();
      if (await handleSaveReconfig()) setShowUpdateModal(false);
    } else if (id === 'rc-tpv-pct') {
      // Filled: add the row and come back to 3rd Party Rebate for the next one.
      // Left empty (Enter through a blank row): straight on to Update TPV.
      // Half-filled / invalid (e.g. a party picked, no Percent): message, then the row is
      // cleared and the cursor goes back to an empty 3rd Party Rebate.
      e.preventDefault();
      const empty = !newTpvParty.trim() && !newTpvPercent.trim();
      if (empty) {
        focusRc('rc-update-tpv');
        return;
      }
      const added = await addTpvLink();
      if (added) focusRc('rc-tpv-party');
      else {
        setNewTpvParty('');
        setNewTpvPercent('');
        focusRc('rc-tpv-party');
      }
    } else if (id === 'rc-update-tpv') {
      // Enter on Update TPV saves (same save as Save Reconfig, with its Success message) and
      // closes the popup; a mouse click on the button is unchanged.
      e.preventDefault();
      if (await handleSaveReconfig()) setShowUpdateModal(false);
    }
  };

  // Self Hissa row's x: Self Hissa -> 0, saved on its own (rates / capping untouched); the
  // Self Hissa box is left empty, as live
  const handleDeleteSelfHissa = async () => {
    if (!updateLedgerDetail) return;
    const before = rcSelfHissa;
    setRcSelfHissa('');
    try {
      await apiRequest(`/ledgers/${updateLedgerDetail.id}`, {
        method: 'PUT',
        body: JSON.stringify({ hissaPercentage: 0 }),
      });
      fetchLedgers();
    } catch (err: any) {
      setRcSelfHissa(before);
      alert(err.message || 'Failed to remove');
    }
  };

  const handleDeleteLink = async (linkType: 'HISSA' | 'TPC' | 'TPV', linkId: number) => {
    try {
      await apiRequest(`/ledgers/links/${linkId}`, { method: 'DELETE' });
      // A row under the party's own name is its Self Hissa: removing it clears Self Hissa too
      const selfRow = linkType === 'HISSA' && hissaLinks.some(l => l.id === linkId && isOwnParty(l.partyName || ''));
      if (selfRow && updateLedgerDetail) {
        await apiRequest(`/ledgers/${updateLedgerDetail.id}`, { method: 'PUT', body: JSON.stringify({ hissaPercentage: 0 }) });
        setRcSelfHissa('');
        fetchLedgers();
      }
      if (linkType === 'HISSA') setHissaLinks(prev => prev.filter(l => l.id !== linkId));
      else if (linkType === 'TPC') setTpcLinks(prev => prev.filter(l => l.id !== linkId));
      else setTpvLinks(prev => prev.filter(l => l.id !== linkId));
    } catch (err: any) {
      alert(err.message || 'Failed to remove');
    }
  };

  const handleSavePassword = async () => {
    if (!updateLedgerDetail) return;
    // Strong password, as live: at least 8 characters with at least one number and one letter.
    // Anything short of that (blank included) shows the rule list and nothing is sent.
    const pw = pwValue.trim();
    if (pw.length < 8 || !/\d/.test(pw) || !/[A-Za-z]/.test(pw)) {
      toast.error(
        <div>
          <div className="font-bold text-base">Message</div>
          <div className="text-sm mt-0.5">Please enter a valid new password!</div>
          <div className="text-sm">• Must be a minimum of 8 characters.</div>
          <div className="text-sm">• Must contain at least 1 number.</div>
          <div className="text-sm">• Must contain at least 1 alphabet character.</div>
        </div>,
        { toastId: 'ledger-password-invalid' }
      );
      return;
    }
    setPwSaving(true);
    try {
      await apiRequest(`/ledgers/${updateLedgerDetail.id}`, {
        method: 'PUT',
        body: JSON.stringify({ password: pwValue.trim() }),
      });
      toast.success(
        <div>
          <div className="font-bold text-base">Success</div>
          <div className="text-sm mt-0.5">Ledger info (Password) has been updated successfully!</div>
        </div>,
        { toastId: 'ledger-password-saved' }
      );
      // Saved: close the Ledger Update popup (the toast stays on screen)
      setShowUpdateModal(false);
    } catch (err: any) {
      alert(err.message || 'Failed to change password');
    } finally {
      setPwSaving(false);
    }
  };

  const handleAccountToggle = async (field: 'isLocked' | 'isHidden', value: boolean) => {
    if (!updateLedgerDetail) return;
    setAcctSaving(field);
    try {
      await apiRequest(`/ledgers/${updateLedgerDetail.id}`, {
        method: 'PUT',
        body: JSON.stringify({ [field]: value }),
      });
      setUpdateLedgerDetail({ ...updateLedgerDetail, [field]: value });
      fetchLedgers();
    } catch (err: any) {
      alert(err.message || 'Failed to update');
    } finally {
      setAcctSaving(null);
    }
  };

  // Account tab Login Status (double-click): Active <-> Deactive, with the live Success message
  const handleToggleLoginStatus = async () => {
    if (!updateLedgerDetail || acctSaving === 'loginActive') return;
    const next = updateLedgerDetail.loginActive === false;
    setAcctSaving('loginActive');
    try {
      await apiRequest(`/ledgers/${updateLedgerDetail.id}`, {
        method: 'PUT',
        body: JSON.stringify({ loginActive: next }),
      });
      setUpdateLedgerDetail({ ...updateLedgerDetail, loginActive: next });
      fetchLedgers();
      toast.success(
        <div>
          <div className="font-bold text-base">Success</div>
          <div className="text-sm mt-0.5">Ledger info (LoginStatus) has been updated successfully!</div>
        </div>,
        { toastId: 'ledger-login-status' }
      );
    } catch (err: any) {
      alert(err.message || 'Failed to update');
    } finally {
      setAcctSaving(null);
    }
  };

  // Account tab Account Status (double-click): Active <-> Deactive, with the Success message
  const handleToggleAccountStatus = async () => {
    if (!updateLedgerDetail || acctSaving === 'accountActive') return;
    const next = updateLedgerDetail.accountActive === false;
    setAcctSaving('accountActive');
    try {
      await apiRequest(`/ledgers/${updateLedgerDetail.id}`, {
        method: 'PUT',
        body: JSON.stringify({ accountActive: next }),
      });
      setUpdateLedgerDetail({ ...updateLedgerDetail, accountActive: next });
      fetchLedgers();
      toast.success(
        <div>
          <div className="font-bold text-base">Success</div>
          <div className="text-sm mt-0.5">Ledger info (AccountStatus) has been updated successfully!</div>
        </div>,
        { toastId: 'ledger-account-status' }
      );
    } catch (err: any) {
      alert(err.message || 'Failed to update');
    } finally {
      setAcctSaving(null);
    }
  };

  const handleDeleteRestore = async () => {
    if (!updateLedgerDetail) return;
    const isCurrentlyActive = !updateLedgerDetail.deletedAt;
    if (!window.confirm(isCurrentlyActive ? 'Delete this ledger?' : 'Restore this ledger?')) return;
    setAcctSaving('delete-restore');
    try {
      if (isCurrentlyActive) {
        await apiRequest(`/ledgers/${updateLedgerDetail.id}`, { method: 'DELETE' });
        setUpdateLedgerDetail({ ...updateLedgerDetail, deletedAt: new Date().toISOString() });
      } else {
        await apiRequest(`/ledgers/${updateLedgerDetail.id}/restore`, { method: 'PATCH' });
        setUpdateLedgerDetail({ ...updateLedgerDetail, deletedAt: null });
      }
      fetchLedgers();
    } catch (err: any) {
      alert(err.message || 'Failed to update account status');
    } finally {
      setAcctSaving(null);
    }
  };

  // Info tab keyboard flow, as on live: the popup opens with the cursor in Real Name; Enter goes
  // Real Name -> Grantor/Rmk -> Mobile -> Address -> Save, and Enter on Save saves (the form's
  // own submit). Every other Info field keeps its Enter as before.
  const INFO_ENTER_NEXT: Record<string, string> = {
    'upd-real-name': 'upd-grantor',
    'upd-grantor': 'upd-mobile',
    'upd-mobile': 'upd-address',
    'upd-address': 'upd-save',
  };
  const handleInfoKeyDown = (e: React.KeyboardEvent<HTMLFormElement>) => {
    if (e.key !== 'Enter') return;
    const nextId = INFO_ENTER_NEXT[(e.target as HTMLElement).id];
    if (!nextId) return;
    e.preventDefault();
    const el = document.getElementById(nextId) as HTMLInputElement | null;
    el?.focus();
    if (el instanceof HTMLInputElement) el.select();
  };
  const updateDetailLoadedId = updateLedgerDetail?.id;
  useEffect(() => {
    if (!showUpdateModal || updateTab !== 'Info' || !updateDetailLoadedId) return;
    const id = requestAnimationFrame(() => (document.getElementById('upd-real-name') as HTMLInputElement | null)?.focus());
    return () => cancelAnimationFrame(id);
  }, [showUpdateModal, updateTab, updateDetailLoadedId]);

  const handleSaveUpdate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!updateLedgerDetail) return;
    setUpdateSaving(true);
    try {
      let agentId: number | null = updateLedgerDetail.agentId ?? null;
      const cleanAgentName = updAgentName.trim().toUpperCase();
      if (cleanAgentName) {
        const matched = agents.find(a => a.agentName.toUpperCase() === cleanAgentName);
        agentId = matched ? matched.id : agentId;
      } else {
        agentId = null;
      }
      // Same as Agent: blank clears it, a known party name sets it, anything else keeps the old one
      const resolveLedger = (name: string, prev: number | ''): number | null => {
        const clean = name.trim().toUpperCase();
        if (!clean) return null;
        const matched = ledgers.find(l => l.id !== updateLedgerDetail.id && (l.partyName || '').trim().toUpperCase() === clean);
        return matched ? matched.id : (prev || null);
      };
      const hpLedgerId = resolveLedger(updHpLedgerName, updHpLedgerId);
      const refLedgerId = resolveLedger(updRefLedgerName, updRefLedgerId);

      // Company ledger: Info opened blank (as live), so only the fields typed in are saved —
      // its rates, Limit, Dibba, Agent … stay as they are.
      const companyBody = () => {
        const b: Record<string, unknown> = {
          distributorId: updDistributorId || null,
          retailerId: updRetailerId || null,
        };
        if (updRebate.trim()) b.rebate = parseFloat(updRebate) || 0;
        if (updHasLimit) b.hasLimit = updHasLimit === 'Yes';
        if (updDibba) b.dibba = updDibba === 'YES';
        if (updDAmt.trim()) b.dAmt = parseFloat(updDAmt) || 0;
        if (cleanAgentName) b.agentId = agentId;
        if (updHpLedgerName.trim()) b.hpLedgerId = hpLedgerId;
        if (updRefLedgerName.trim()) b.refLedgerId = refLedgerId;
        if (updRealName.trim()) b.realName = updRealName.trim();
        if (updGrantor.trim()) b.grantor = updGrantor.trim();
        if (updDealing) b.dealing = updDealing;
        if (updMobile.trim()) b.mobile = updMobile.trim();
        if (updAddress.trim()) b.address = updAddress.trim();
        return b;
      };

      await apiRequest(`/ledgers/${updateLedgerDetail.id}`, {
        method: 'PUT',
        body: JSON.stringify(isCompanyGroup(updateLedgerDetail.groupName) ? companyBody() : {
          distributorId: updDistributorId || null,
          retailerId: updRetailerId || null,
          daraRate: parseFloat(updDaraRate) || 0,
          akharRate: parseFloat(updAkharRate) || 0,
          rebate: parseFloat(updRebate) || 0,
          hasLimit: updHasLimit === 'Yes',
          dibba: updDibba === 'YES',
          dAmt: parseFloat(updDAmt) || 0,
          agentId,
          hpLedgerId,
          refLedgerId,
          realName: updRealName.trim() || undefined,
          grantor: updGrantor.trim(),
          dealing: updDealing,
          mobile: updMobile.trim() || undefined,
          address: updAddress.trim(),
        }),
      });
      toast.success(
        <div>
          <div className="font-bold text-base">Success</div>
          <div className="text-sm mt-0.5">Ledger info (Info) has been updated successfully!</div>
        </div>,
        { toastId: 'info-saved' }
      );
      setShowUpdateModal(false);
      fetchLedgers();
    } catch (err: any) {
      alert(err.message || 'Failed to update ledger');
    } finally {
      setUpdateSaving(false);
    }
  };

  // Limit column double-click: flip the party's Limit YES <-> NO. The row changes at once and
  // the list is re-read after the save; a failed save puts the old value back.
  const [limitSavingId, setLimitSavingId] = useState<number | null>(null);
  const handleToggleLimit = async (l: LedgerItem) => {
    if (limitSavingId === l.id) return;
    const next = !l.hasLimit;
    setLimitSavingId(l.id);
    setLedgers(prev => prev.map(x => (x.id === l.id ? { ...x, hasLimit: next } : x)));
    try {
      await apiRequest(`/ledgers/${l.id}`, {
        method: 'PUT',
        body: JSON.stringify({ hasLimit: next }),
      });
      fetchLedgers();
    } catch (err: any) {
      setLedgers(prev => prev.map(x => (x.id === l.id ? { ...x, hasLimit: l.hasLimit } : x)));
      alert(err.message || 'Failed to update Limit');
    } finally {
      setLimitSavingId(null);
    }
  };

  // Dynamic filter logic matching pbmax1.com controls. Memoized (re-run only when the list or a
  // filter changes, not on every keystroke in a popup); the search box filters on a deferred
  // copy of its text so typing stays smooth while the list catches up.
  const deferredSearchTerm = useDeferredValue(searchTerm);
  const filteredLedgers = useMemo(() => ledgers.filter(l => {
    const searchLower = deferredSearchTerm.trim().toLowerCase();
    const matchesSearch =
      !searchLower ||
      l.partyName.toLowerCase().includes(searchLower) ||
      (l.userName && l.userName.includes(searchLower)) ||
      (l.agentName && l.agentName.toLowerCase().includes(searchLower)) ||
      (l.realName && l.realName.toLowerCase().includes(searchLower));

    const matchesCashAgent =
      cashAgentFilter === '-- ALL --' ||
      (cashAgentFilter === 'Cash Agent' && l.groupName === 'Cash Agent');

    const matchesAgent =
      agentFilter === '-- ALL --' ||
      !agentFilter ||
      (l.agentName && l.agentName.toLowerCase() === agentFilter.toLowerCase());

    const matchesCapping =
      cappingFilter === 'ALL' ||
      (cappingFilter === '0' && l.capping === 0) ||
      (cappingFilter === '1000+' && l.capping > 0);

    const matchesStatus =
      statusFilter === 'ALL' ||
      // Active / Hidden follow the Account tab's "Is Hide"; a Locked party still lists as Active
      (statusFilter === 'Active' && !l.isHidden) ||
      (statusFilter === 'Hidden' && !!l.isHidden) ||
      (statusFilter === 'Deleted' && !!l.deletedAt);

    return matchesSearch && matchesCashAgent && matchesAgent && matchesCapping && matchesStatus;
  })
    // Listed A-Z by Party Name (case-insensitive, numbers in names compared as numbers)
    .sort((a, b) => partyNameCollator.compare(a.partyName, b.partyName)),
  [ledgers, deferredSearchTerm, cashAgentFilter, agentFilter, cappingFilter, statusFilter]);

  // Row actions handed to the memoized rows: stable functions that always call the latest
  // handler, so the rows don't re-render just because this component did.
  const rowHandlersRef = useRef({ handleToggleLimit, handleToggleLock, handleOpenUpdateModal });
  rowHandlersRef.current = { handleToggleLimit, handleToggleLock, handleOpenUpdateModal };
  const onRowToggleLimit = useCallback((l: LedgerItem) => rowHandlersRef.current.handleToggleLimit(l), []);
  const onRowToggleLock = useCallback((l: LedgerItem) => rowHandlersRef.current.handleToggleLock(l), []);
  const onRowOpenUpdate = useCallback((l: LedgerItem) => rowHandlersRef.current.handleOpenUpdateModal(l), []);

  // Party Delete (Super Admin / Developer only — the API's DELETE /ledgers/:id refuses every
  // other role too). The row's Delete opens a Yes / No popup; Yes deletes the party (the same
  // delete as Ledger Update → Account → "Delete Now!"), No just closes it.
  const canDeleteParty = (() => {
    try {
      const u = JSON.parse(sessionStorage.getItem('pb_user') || 'null');
      const r = String(u?.roleName || '').toUpperCase().replace(/_/g, ' ');
      return r === 'SUPER ADMIN' || r === 'DEVELOPER';
    } catch {
      return false;
    }
  })();
  const [deleteTarget, setDeleteTarget] = useState<LedgerItem | null>(null);
  const [deletingParty, setDeletingParty] = useState(false);
  const onRowDelete = useCallback((l: LedgerItem) => setDeleteTarget(l), []);
  const confirmDeleteParty = async () => {
    if (!deleteTarget || deletingParty) return;
    setDeletingParty(true);
    try {
      await apiRequest(`/ledgers/${deleteTarget.id}`, { method: 'DELETE' });
      toast.success(`${deleteTarget.partyName} deleted`);
      setDeleteTarget(null);
      fetchLedgers();
    } catch (err: any) {
      toast.error(err?.message || 'Delete failed', { toastId: 'ledger-delete' });
    } finally {
      setDeletingParty(false);
    }
  };
  useEffect(() => {
    if (!deleteTarget) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setDeleteTarget(null); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [deleteTarget]);

  // How many rows are on the page so far (see FIRST_ROW_BATCH). Only ever grows, so a list
  // reload after a save never makes rows below the fold vanish and the page jump.
  const [renderedRowCount, setRenderedRowCount] = useState(FIRST_ROW_BATCH);
  useEffect(() => {
    if (renderedRowCount >= filteredLedgers.length) return;
    const id = requestAnimationFrame(() => setRenderedRowCount(c => c + ROW_BATCH));
    return () => cancelAnimationFrame(id);
  }, [renderedRowCount, filteredLedgers.length]);

  // Update popup's party pickers (Distributor / Retailer / HP Ledger / Ref-Ledger and the
  // ledger-names datalist): every other party, built once per list / party rather than four
  // thousand-option lists rebuilt on every keystroke in the popup.
  const updateDetailId = updateLedgerDetail?.id;
  const otherLedgerIdOptions = useMemo(
    () => ledgers.filter(o => o.id !== updateDetailId).map(o => (
      <option key={o.id} value={o.id}>{o.partyName}</option>
    )),
    [ledgers, updateDetailId]
  );
  const otherLedgerNameOptions = useMemo(
    () => ledgers.filter(o => o.id !== updateDetailId).map(o => (
      <option key={o.id} value={o.partyName} />
    )),
    [ledgers, updateDetailId]
  );

  // The Add (New Ledger) popup — on the page, or alone in addOnly mode
  const addModal = showModal && (
        <div {...backdropProps(() => setShowModal(false))} className="fixed inset-0 bg-black/60 backdrop-blur-xs flex items-center justify-center p-3 z-50 overflow-y-auto">
          {/* Validation banner — matches the live site's "Invalid"/"Message" error popups exactly */}
          {addFormError && (
            <div className="fixed top-3 right-3 z-[60] w-full max-w-sm rounded shadow-2xl border border-red-800 bg-red-600 text-white animate-in fade-in slide-in-from-top-2 duration-150">
              <div className="flex items-start justify-between px-4 pt-3 pb-1">
                <h3 className="font-bold text-sm">{addFormError.title}</h3>
                <button
                  type="button"
                  onClick={() => setAddFormError(null)}
                  className="text-white/80 hover:text-white -mt-1 -mr-1 p-1"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
              <div className="px-4 pb-3 text-xs">{addFormError.message}</div>
            </div>
          )}
          <div className="bg-white rounded shadow-2xl max-w-4xl w-full overflow-hidden border border-slate-300 my-auto animate-in fade-in zoom-in-95 duration-150">
            {/* Modal Header */}
            <div className="bg-[#152847] text-white px-4 py-2.5 flex items-center justify-between">
              <h2 className="text-sm font-bold tracking-wide">Ledger</h2>
              <button
                type="button"
                onClick={() => setShowModal(false)}
                className="text-white hover:text-slate-300 transition-colors p-0.5"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {addInfo && <div className="px-4 pt-3 text-xs">{addInfo}</div>}
            <form onSubmit={handleCreateLedger} onKeyDown={handleAddFormKeyDown}>
              {/* Modal Body: 2 Columns */}
              <div className="p-4 flex flex-col md:flex-row gap-4 text-xs">
                {/* Left Column (Inputs) */}
                <div className="w-full md:w-[63%] space-y-3">
                  {/* Row 1: Ledger Name, Real Name, Group */}
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                    <div>
                      <label className="block text-slate-700 font-medium mb-1">Ledger Name</label>
                      <input
                        ref={addLedgerNameRef}
                        type="text"
                        required
                        autoFocus
                        value={partyName}
                        onChange={(e) => setPartyName(e.target.value)}
                        className="w-full px-2.5 py-1.5 bg-[#fef08a] border border-amber-300 rounded text-xs font-semibold text-slate-900 uppercase focus:outline-none focus:ring-1 focus:ring-amber-500"
                      />
                    </div>
                    <div>
                      <label className="block text-slate-700 font-medium mb-1">Real Name</label>
                      <input
                        type="text"
                        value={realName}
                        onChange={(e) => setRealName(e.target.value)}
                        className="w-full px-2.5 py-1.5 bg-white border border-slate-300 rounded text-xs text-slate-800 focus:outline-none focus:border-blue-500"
                      />
                    </div>
                    <div>
                      <label className="block text-slate-700 font-medium mb-1">Group</label>
                      <select
                        value={groupName}
                        onChange={(e) => setGroupName(e.target.value)}
                        className="w-full px-2 py-1.5 bg-white border border-slate-300 rounded text-xs text-slate-800 font-medium focus:outline-none focus:border-blue-500"
                      >
                        {GROUPS.map((g) => (
                          <option key={g} value={g}>
                            {g}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>

                  {/* Row 2: Distributor — only for the Fanter group (links to its parent distributor) */}
                  {addGroupHasDistributorField && (
                    <div className="w-full sm:w-1/2 relative">
                      <label className="block text-slate-700 font-medium mb-1">Distributor</label>
                      <input
                        type="text"
                        autoComplete="off"
                        value={distributor}
                        onFocus={() => { setDistListOpen(true); setDistActiveIdx(0); }}
                        onBlur={() => setDistListOpen(false)}
                        onChange={(e) => {
                          setDistributor(e.target.value);
                          setDistListOpen(true);
                          setDistActiveIdx(0);
                          if (addErrorField === 'distributor') {
                            setAddErrorField(null);
                            setAddFormError(null);
                          }
                        }}
                        onKeyDown={(e) => {
                          if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                            e.preventDefault();
                            if (!distListOpen) { setDistListOpen(true); return; }
                            const n = distFiltered.length;
                            if (n === 0) return;
                            setDistActiveIdx((i) => (e.key === 'ArrowDown' ? (i + 1) % n : (i - 1 + n) % n));
                          } else if (e.key === 'Enter') {
                            // Pick the highlighted distributor; the form's Enter handler then
                            // moves on to the next field
                            if (distListOpen && distFiltered[distActiveIdx]) setDistributor(distFiltered[distActiveIdx]);
                            setDistListOpen(false);
                          } else if (e.key === 'Escape' && distListOpen) {
                            e.stopPropagation();
                            setDistListOpen(false);
                          }
                        }}
                        className={`w-full px-2.5 py-1.5 bg-white border rounded text-xs text-slate-800 focus:outline-none focus:border-blue-500 ${
                          addErrorField === 'distributor' ? 'border-red-500 ring-1 ring-red-400' : 'border-slate-300'
                        }`}
                      />
                      {distListOpen && distFiltered.length > 0 && (
                        <ul className="absolute z-20 left-0 right-0 mt-0.5 max-h-44 overflow-y-auto bg-white border border-slate-300 rounded shadow-lg text-xs">
                          {distFiltered.map((d, i) => (
                            <li
                              key={d}
                              // mousedown (not click) so the input's blur doesn't close the list first
                              onMouseDown={(ev) => {
                                ev.preventDefault();
                                setDistributor(d);
                                setDistListOpen(false);
                              }}
                              ref={(el) => { if (el && i === distActiveIdx) el.scrollIntoView({ block: 'nearest' }); }}
                              className={`px-2.5 py-1.5 cursor-pointer uppercase ${
                                i === distActiveIdx ? 'bg-[#152847] text-white' : 'text-slate-800 hover:bg-slate-100'
                              }`}
                            >
                              {d}
                            </li>
                          ))}
                        </ul>
                      )}
                    </div>
                  )}

                  {/* Row 3: Rates Grid — only for Company/Distributor/Fanter; hidden entirely for
                      Cash Agent/Direct Expense/Indirect Expense/Profit & Loss */}
                  {addGroupHasRateBox && (
                    <div>
                      {/* 8-column rate table as shown in Image 3 */}
                      <div className="border border-[#152847] rounded overflow-hidden">
                        <div className="grid grid-cols-8 bg-[#152847] text-white text-[10px] font-bold text-center py-1">
                          <div className="border-r border-[#223b63]">Dara Rate</div>
                          <div className="border-r border-[#223b63]">Commission</div>
                          <div className="border-r border-[#223b63]">Akhar Rate</div>
                          <div className="border-r border-[#223b63]">Commission</div>
                          <div className="border-r border-[#223b63]">TP Comm</div>
                          <div className="border-r border-[#223b63]">Rebate</div>
                          <div className="border-r border-[#223b63]">TP-R</div>
                          <div>Hissa</div>
                        </div>
                        <div data-enter-nav className="grid grid-cols-8 bg-white p-1 gap-1 text-center items-center">
                          <input
                            type="number"
                            value={daraRate}
                            onChange={(e) => {
                              const val = e.target.value;
                              setDaraRate(val);
                              // Dara Commission = 100 - Dara Rate (e.g. 90 -> 10, 1 -> 99) —
                              // matches the "90/10" rate/commission pairing shown everywhere
                              // else in the app, derived live from the screenshots' own
                              // rate->commission transitions rather than hardcoded.
                              setDaraComm(val === '' ? '' : String(100 - (parseFloat(val) || 0)));
                              if (addErrorField === 'daraRate') {
                                setAddErrorField(null);
                                setAddFormError(null);
                              }
                            }}
                            className={`w-full px-1 py-1 text-center font-mono font-semibold text-[11px] border rounded ${
                              addErrorField === 'daraRate' ? 'border-red-500 ring-1 ring-red-400' : 'border-slate-300'
                            }`}
                          />
                          <input
                            type="text"
                            readOnly
                            value={daraComm}
                            className="w-full px-1 py-1 text-center font-mono font-semibold text-[11px] border border-slate-300 rounded bg-slate-50 text-slate-600 cursor-not-allowed"
                          />
                          <input
                            type="number"
                            value={akharRate}
                            onChange={(e) => {
                              const val = e.target.value;
                              setAkharRate(val);
                              // Akhar Commission = 100 - (Akhar Rate x 10) (e.g. 9 -> 10, 1 -> 90,
                              // 10 -> 0) — Akhar rates run on a 0-10 scale (vs Dara's 0-100), so
                              // the x10 keeps the commission on the same 0-100 scale.
                              setAkharComm(val === '' ? '' : String(100 - (parseFloat(val) || 0) * 10));
                              if (addErrorField === 'akharRate') {
                                setAddErrorField(null);
                                setAddFormError(null);
                              }
                            }}
                            className={`w-full px-1 py-1 text-center font-mono font-semibold text-[11px] border rounded ${
                              addErrorField === 'akharRate' ? 'border-red-500 ring-1 ring-red-400' : 'border-slate-300'
                            }`}
                          />
                          <input
                            type="text"
                            readOnly
                            value={akharComm}
                            className="w-full px-1 py-1 text-center font-mono font-semibold text-[11px] border border-slate-300 rounded bg-slate-50 text-slate-600 cursor-not-allowed"
                          />
                          <button
                            type="button"
                            onClick={() => setTpComm(tpComm === 'YES' ? 'NO' : 'YES')}
                            className="w-full py-1 text-center font-bold text-[10px] border border-slate-300 rounded bg-slate-50 hover:bg-slate-100 text-slate-700"
                          >
                            {tpComm}
                          </button>
                          <input
                            type="text"
                            value={rebate}
                            onChange={(e) => setRebate(e.target.value)}
                            className="w-full px-1 py-1 text-center font-mono font-semibold text-[11px] border border-slate-300 rounded"
                          />
                          <button
                            type="button"
                            onClick={() => setTpR(tpR === 'YES' ? 'NO' : 'YES')}
                            className="w-full py-1 text-center font-bold text-[10px] border border-slate-300 rounded bg-slate-50 hover:bg-slate-100 text-slate-700"
                          >
                            {tpR}
                          </button>
                          <button
                            type="button"
                            onClick={() => setHissa(hissa === 'YES' ? 'NO' : 'YES')}
                            className="w-full py-1 text-center font-bold text-[10px] border border-slate-300 rounded bg-slate-50 hover:bg-slate-100 text-slate-700"
                          >
                            {hissa}
                          </button>
                        </div>
                      </div>
                    </div>
                  )}

                  {/* Row 4: Limit Type, Agent, Ref Ledger, Dibba, Dibba Amount — only for
                      Distributor/Fanter (Image 5) */}
                  {addGroupHasLimitRow && (
                  <div className="grid grid-cols-1 sm:grid-cols-3 lg:grid-cols-5 gap-2.5">
                    <div>
                      <label className="block text-slate-700 font-medium mb-1">Limit Type</label>
                      <select
                        value={limitType}
                        onChange={(e) => setLimitType(e.target.value)}
                        className="w-full px-2 py-1.5 bg-[#fef08a] border border-amber-300 rounded text-xs text-slate-800 font-medium focus:outline-none focus:ring-1 focus:ring-amber-500"
                      >
                        <option value="Yes">Yes</option>
                        <option value="No">No</option>
                      </select>
                    </div>
                    <div>
                      <label className="block text-slate-700 font-medium mb-1">Agent</label>
                      <input
                        list="modal-agents"
                        type="text"
                        value={agentName}
                        onChange={(e) => {
                          setAgentName(e.target.value);
                          if (addErrorField === 'agent') {
                            setAddErrorField(null);
                            setAddFormError(null);
                          }
                        }}
                        className={`w-full px-2.5 py-1.5 bg-white border rounded text-xs text-slate-800 uppercase focus:outline-none focus:border-blue-500 ${
                          addErrorField === 'agent' ? 'border-red-500 ring-1 ring-red-400' : 'border-slate-300'
                        }`}
                      />
                      <datalist id="modal-agents">
                        {agents.map((a) => (
                          <option key={a.id} value={a.agentName} />
                        ))}
                      </datalist>
                    </div>
                    <div>
                      <label className="block text-slate-700 font-medium mb-1">Ref Ledger</label>
                      <input
                        type="text"
                        value={refLedger}
                        onChange={(e) => setRefLedger(e.target.value)}
                        className="w-full px-2.5 py-1.5 bg-white border border-slate-300 rounded text-xs text-slate-800 focus:outline-none focus:border-blue-500"
                      />
                    </div>
                    <div>
                      <label className="block text-slate-700 font-medium mb-1">Dibba</label>
                      <select
                        value={addDibba}
                        onChange={(e) => setAddDibba(e.target.value as 'YES' | 'NO')}
                        className="w-full px-2 py-1.5 bg-white border border-slate-300 rounded text-xs text-slate-800 font-medium focus:outline-none focus:border-blue-500"
                      >
                        <option value="NO">NO</option>
                        <option value="YES">YES</option>
                      </select>
                    </div>
                    <div>
                      <label className="block text-slate-700 font-medium mb-1">Dibba Amount</label>
                      <input
                        type="text"
                        value={addDibbaAmount}
                        onChange={(e) => setAddDibbaAmount(e.target.value)}
                        className="w-full px-2.5 py-1.5 bg-white border border-slate-300 rounded text-xs text-slate-800 focus:outline-none focus:border-blue-500"
                      />
                    </div>
                  </div>
                  )}

                  {/* Row 5: Grantor/Rmk */}
                  <div className="w-full sm:w-2/3">
                    <label className="block text-slate-700 font-medium mb-1">Grantor/Rmk</label>
                    <input
                      type="text"
                      value={grantor}
                      onChange={(e) => setGrantor(e.target.value)}
                      className="w-full px-2.5 py-1.5 bg-white border border-slate-300 rounded text-xs text-slate-800 focus:outline-none focus:border-blue-500"
                    />
                  </div>

                  {/* Row 6: Mobile and Address */}
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                    <div>
                      <label className="block text-slate-700 font-medium mb-1">Mobile</label>
                      <input
                        type="text"
                        inputMode="numeric"
                        maxLength={10}
                        value={mobile}
                        onChange={(e) => {
                          // Digits only, at most 10 (typed or pasted)
                          setMobile(e.target.value.replace(/\D/g, '').slice(0, 10));
                          if (addErrorField === 'mobile') {
                            setAddErrorField(null);
                            setAddFormError(null);
                          }
                        }}
                        placeholder="MOBILE"
                        className={`w-full px-2.5 py-1.5 bg-white border rounded text-xs text-slate-800 placeholder:text-slate-300 placeholder:font-bold focus:outline-none focus:border-blue-500 uppercase ${
                          addErrorField === 'mobile' ? 'border-red-500 ring-1 ring-red-400' : 'border-slate-300'
                        }`}
                      />
                    </div>
                    <div>
                      <label className="block text-slate-700 font-medium mb-1">Address</label>
                      <input
                        type="text"
                        value={address}
                        onChange={(e) => setAddress(e.target.value)}
                        placeholder="ADDRESSS"
                        className="w-full px-2.5 py-1.5 bg-white border border-slate-300 rounded text-xs text-slate-800 placeholder:text-slate-300 placeholder:font-bold focus:outline-none focus:border-blue-500 uppercase"
                      />
                    </div>
                  </div>
                </div>

                {/* Right Column (3 Tables matching Screenshots 3, 4) */}
                <div className="w-full md:w-[37%] space-y-3 flex flex-col justify-start">
                  {/* Table 1: 3rd Party | D-Comm | A-Comm */}
                  <div className="border border-[#152847] rounded overflow-hidden shadow-2xs">
                    <div className="bg-[#152847] text-white text-[10px] font-bold px-2 py-1 flex items-center justify-between">
                      <span>3rd Party</span>
                      <div className="flex gap-4">
                        <span>D-Comm</span>
                        <span>A-Comm</span>
                      </div>
                    </div>
                    <div className="h-16 bg-white overflow-y-auto p-1.5 text-center text-slate-300 text-[11px] flex items-center justify-center">
                      No 3rd party entries
                    </div>
                  </div>

                  {/* Table 2: 3rd Party | Rebate */}
                  <div className="border border-[#152847] rounded overflow-hidden shadow-2xs">
                    <div className="bg-[#152847] text-white text-[10px] font-bold px-2 py-1 flex items-center justify-between">
                      <span>3rd Party</span>
                      <span>Rebate</span>
                    </div>
                    <div className="h-16 bg-white overflow-y-auto p-1.5 text-center text-slate-300 text-[11px] flex items-center justify-center">
                      No rebate entries
                    </div>
                  </div>

                  {/* Table 3: Party | Hissa */}
                  <div className="border border-[#152847] rounded overflow-hidden shadow-2xs">
                    <div className="bg-[#152847] text-white text-[10px] font-bold px-2 py-1 flex items-center justify-between">
                      <span>Party</span>
                      <span>Hissa</span>
                    </div>
                    <div className="h-16 bg-white overflow-y-auto p-1.5 text-center text-slate-300 text-[11px] flex items-center justify-center">
                      No hissa entries
                    </div>
                  </div>
                </div>
              </div>

              {/* Modal Footer matching Screenshot 3 */}
              <div className="p-3 bg-white border-t border-slate-200 flex justify-end items-center gap-3">
                <button
                  type="submit"
                  className="px-6 py-1.5 bg-[#152847] hover:bg-[#1e3a68] active:bg-[#0f1d33] text-white font-bold rounded text-xs transition-colors shadow-xs"
                >
                  Save
                </button>
                <button
                  type="button"
                  onClick={() => setShowModal(false)}
                  className="px-3 py-1.5 text-slate-700 hover:text-slate-900 font-semibold text-xs transition-colors"
                >
                  Close
                </button>
              </div>
            </form>
          </div>
        </div>
      );

  if (addOnly) return <>{addModal}</>;

  // Phone: the card list and the phone filter bar instead of the table (one of the two is built)

  return (
    // Fills the window's height: the card stretches to it and the table box takes whatever the
    // filters and the bottom bar leave, scrolling inside itself (both ways). On a very short
    // window the page keeps a minimum height (520) and the page scrolls instead.
    <div ref={fitRef} style={fitHeight ? { height: fitHeight } : undefined} className="min-h-[520px] bg-[#eaedf2] p-2 sm:p-4 flex flex-col justify-between text-slate-800 select-none">
      {/* Outer Card */}
      <div className="flex-1 min-h-0 flex flex-col bg-white rounded-md shadow-sm border border-slate-300 overflow-hidden">
        {/* Phone: title + count, a rounded search box, the three filters and a full-width Add —
            the same search, filters and Add as the bar below (shown from 768 px up) */}
        {isPhone && (
          <div className="shrink-0 p-2.5 flex flex-col gap-2 border-b border-slate-200 bg-gradient-to-b from-white to-[#f7f9fc] text-xs">
            <div className="flex items-center justify-between">
              <span className="flex items-center gap-2">
                <span className="font-extrabold text-[17px] text-[#152847] tracking-tight">Ledger</span>
                {/* the list shown (Active / Hidden / Deleted — changed at the bottom) */}
                <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                  statusFilter === 'Deleted' ? 'bg-[#fee2e2] text-[#b91c1c]' : statusFilter === 'Hidden' ? 'bg-[#ffedd5] text-[#c2410c]' : 'bg-[#dcfce7] text-[#15803d]'}`}>
                  {statusFilter}
                </span>
              </span>
              <span className="font-mono text-[11px] text-slate-500">
                {filteredLedgers.length.toLocaleString('en-IN')} of {ledgers.length.toLocaleString('en-IN')}
              </span>
            </div>
            <div className="relative">
              <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-slate-500 pointer-events-none" />
              <input
                type="text"
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                placeholder="Search party, username, or agent..."
                className="w-full pl-9 pr-3 py-2.5 bg-[#f1f4fa] border border-slate-200 rounded-xl text-[13px] font-semibold text-slate-900 placeholder:text-slate-400 placeholder:font-normal placeholder:normal-case uppercase focus:outline-none focus:ring-2 focus:ring-blue-200 focus:border-blue-400"
              />
            </div>
            <div className="grid grid-cols-3 gap-2">
              <label className="flex flex-col gap-0.5 min-w-0">
                <span className="text-[10px] text-slate-500 font-semibold">Cash Agent</span>
                <select value={cashAgentFilter} onChange={(e) => setCashAgentFilter(e.target.value)}
                  className="w-full px-2 py-2 bg-white border border-slate-200 rounded-lg text-[11px] text-slate-800 font-medium focus:outline-none focus:border-blue-500">
                  <option value="-- ALL --">-- ALL --</option>
                  <option value="Cash Agent">Cash Agent</option>
                </select>
              </label>
              <label className="flex flex-col gap-0.5 min-w-0">
                <span className="text-[10px] text-slate-500 font-semibold">Agent</span>
                <select value={agentFilter} onChange={(e) => setAgentFilter(e.target.value)}
                  className="w-full px-2 py-2 bg-white border border-slate-200 rounded-lg text-[11px] text-slate-800 font-medium focus:outline-none focus:border-blue-500">
                  <option value="-- ALL --">-- ALL --</option>
                  {agents.map((a) => (
                    <option key={a.id} value={a.agentName}>{a.agentName}</option>
                  ))}
                </select>
              </label>
              <label className="flex flex-col gap-0.5 min-w-0">
                <span className="text-[10px] text-slate-500 font-semibold">Capping</span>
                <select value={cappingFilter} onChange={(e) => setCappingFilter(e.target.value)}
                  className="w-full px-2 py-2 bg-white border border-slate-200 rounded-lg text-[11px] text-slate-800 font-medium focus:outline-none focus:border-blue-500">
                  <option value="ALL">ALL</option>
                  <option value="0">0</option>
                  <option value="1000+">1000+</option>
                </select>
              </label>
            </div>
            <button
              type="button"
              onClick={() => { resetForm(); setShowModal(true); }}
              className="w-full py-3 rounded-xl bg-gradient-to-b from-[#1f6fd6] to-[#1352ad] active:from-[#1354ab] active:to-[#0f4691] text-white font-bold text-[13px] shadow-md shadow-blue-900/20 flex items-center justify-center gap-2"
            >
              <PlusCircle className="w-4 h-4" />
              <span>Add (F2)</span>
            </button>
          </div>
        )}

        {/* Subheader Controls & Filters matching pbmax1.com */}
        <div className={`${isPhone ? 'hidden' : 'flex'} shrink-0 p-2.5 sm:p-3 flex-wrap items-center justify-between gap-3 border-b border-slate-200`}>
          <div className="flex flex-wrap items-center gap-3 text-xs">
            <span className="font-bold text-sm text-slate-900 tracking-tight mr-1">Ledger</span>

            {/* Search Input */}
            <div className="flex items-center gap-2">
              <span className="text-slate-600 font-semibold text-xs">Search</span>
              <input
                type="text"
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                placeholder="SEARCH PARTY..."
                className="w-40 sm:w-56 px-2.5 py-1 bg-white border border-slate-300 rounded text-xs font-semibold text-slate-900 placeholder:text-slate-400 placeholder:font-normal focus:outline-none focus:border-blue-500 uppercase"
              />
            </div>

            {/* Cash Agent Filter */}
            <div className="flex items-center gap-2">
              <span className="text-slate-600 font-semibold text-xs">Cash Agent</span>
              <select
                value={cashAgentFilter}
                onChange={(e) => setCashAgentFilter(e.target.value)}
                className="px-2 py-1 bg-white border border-slate-300 rounded text-xs text-slate-800 font-medium focus:outline-none focus:border-blue-500"
              >
                <option value="-- ALL --">-- ALL --</option>
                <option value="Cash Agent">Cash Agent</option>
              </select>
            </div>

            {/* Agent Filter */}
            <div className="flex items-center gap-2">
              <span className="text-slate-600 font-semibold text-xs">Agent</span>
              <select
                value={agentFilter}
                onChange={(e) => setAgentFilter(e.target.value)}
                className="min-w-28 px-2 py-1 bg-white border border-slate-300 rounded text-xs text-slate-800 font-medium focus:outline-none focus:border-blue-500"
              >
                <option value="-- ALL --">-- ALL --</option>
                {agents.map((a) => (
                  <option key={a.id} value={a.agentName}>
                    {a.agentName}
                  </option>
                ))}
              </select>
            </div>

            {/* Capping Filter */}
            <div className="flex items-center gap-2">
              <span className="text-slate-600 font-semibold text-xs">Capping</span>
              <select
                value={cappingFilter}
                onChange={(e) => setCappingFilter(e.target.value)}
                className="px-2 py-1 bg-white border border-slate-300 rounded text-xs text-slate-800 font-medium focus:outline-none focus:border-blue-500"
              >
                <option value="ALL">ALL</option>
                <option value="0">0</option>
                <option value="1000+">1000+</option>
              </select>
            </div>
          </div>

          {/* Add (F2) Button */}
          <button
            onClick={() => {
              resetForm();
              setShowModal(true);
            }}
            className="px-5 py-1.5 bg-[#1662c6] hover:bg-[#1354ab] active:bg-[#0f4691] text-white font-bold text-xs rounded shadow-xs transition-colors flex items-center justify-center gap-1.5 shrink-0"
          >
            <span>Add (F2)</span>
          </button>
        </div>

        {/* Main Ledgers Table matching pbmax1.com — scrolls inside its own box (both ways), with
            the header row pinned at the top and the footer row at the bottom, as on live. Its
            height follows the window (flex-1), and both scrollbars are always drawn visibly. */}
        {isPhone ? (
          <div className="flex-1 min-h-[240px] overflow-y-auto bg-[#f4f6fa] p-2 flex flex-col gap-2">
            {filteredLedgers.length === 0 ? (
              <div className="py-8 text-center text-slate-400 text-xs">No ledgers found matching your filters.</div>
            ) : (
              filteredLedgers.slice(0, renderedRowCount).map((l, idx) => (
                <LedgerCard
                  key={l.id}
                  l={l}
                  idx={idx}
                  isSelected={selectedRowId === l.id}
                  onSelect={setSelectedRowId}
                  onToggleLimit={onRowToggleLimit}
                  onToggleLock={onRowToggleLock}
                  onOpenUpdate={onRowOpenUpdate}
                  canDelete={canDeleteParty}
                  onDelete={onRowDelete}
                />
              ))
            )}
          </div>
        ) : (
        <div className="flex-1 min-h-[240px] overflow-auto pbmax-table-scrollbar">
          <table className="w-full text-left text-xs border-collapse">
            <thead className="sticky top-0 z-10">
              <tr className="bg-[#152847] text-white font-bold text-[11px] whitespace-nowrap">
                <th className="py-2 px-2.5 border-r border-[#223b63] text-center w-12">Sr</th>
                <th className="py-2 px-2.5 border-r border-[#223b63] text-center w-14">Telegram</th>
                <th className="py-2 px-3.5 border-r border-[#223b63]">Party Name</th>
                <th className="py-2 px-3 border-r border-[#223b63] text-center">UserName</th>
                <th className="py-2 px-3 border-r border-[#223b63]">Group</th>
                <th className="py-2 px-3 border-r border-[#223b63]">Agent</th>
                <th className="py-2 px-2.5 border-r border-[#223b63] text-center">Dara</th>
                <th className="py-2 px-2.5 border-r border-[#223b63] text-center">Akhar</th>
                <th className="py-2 px-2.5 border-r border-[#223b63] text-center">Limit</th>
                <th className="py-2 px-2.5 border-r border-[#223b63] text-center">Vapsi | TPR</th>
                <th className="py-2 px-2.5 border-r border-[#223b63] text-center">Capping</th>
                <th className="py-2 px-2.5 border-r border-[#223b63] text-center">Risky</th>
                <th className="py-2 px-2.5 border-r border-[#223b63] text-center">Locked</th>
                <th className="py-2 px-3.5 border-r border-[#223b63] text-center">Updated</th>
                <th className="py-2 px-2.5 text-center w-20">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 font-sans text-xs whitespace-nowrap">
              {filteredLedgers.length === 0 ? (
                <tr>
                  <td colSpan={15} className="py-8 text-center text-slate-400">
                    No ledgers found matching your filters.
                  </td>
                </tr>
              ) : (
                filteredLedgers.slice(0, renderedRowCount).map((l, idx) => (
                  <LedgerRow
                    key={l.id}
                    l={l}
                    idx={idx}
                    isSelected={selectedRowId === l.id}
                    onSelect={setSelectedRowId}
                    onToggleLimit={onRowToggleLimit}
                    onToggleLock={onRowToggleLock}
                    onOpenUpdate={onRowOpenUpdate}
                    canDelete={canDeleteParty}
                    onDelete={onRowDelete}
                  />
                ))
              )}
            </tbody>

            {/* Table Footer matching pbmax1.com */}
            <tfoot className="sticky bottom-0 z-10">
              <tr className="bg-[#152847] text-white font-bold text-[11px] whitespace-nowrap">
                <th className="py-2 px-2.5 border-r border-[#223b63] text-center font-mono">
                  {/* Real count of the parties listed (follows Search and the filters) */}
                  {filteredLedgers.length}
                </th>
                <th className="py-2 px-2.5 border-r border-[#223b63] text-center">Telegram</th>
                <th className="py-2 px-3.5 border-r border-[#223b63]">Party Name</th>
                <th className="py-2 px-3 border-r border-[#223b63] text-center">UserName</th>
                <th className="py-2 px-3 border-r border-[#223b63]">Group</th>
                <th className="py-2 px-3 border-r border-[#223b63]">Agent</th>
                <th className="py-2 px-2.5 border-r border-[#223b63] text-center">Dara</th>
                <th className="py-2 px-2.5 border-r border-[#223b63] text-center">Akhar</th>
                <th className="py-2 px-2.5 border-r border-[#223b63] text-center">Limit</th>
                <th className="py-2 px-2.5 border-r border-[#223b63] text-center">Vapsi | TPR</th>
                <th className="py-2 px-2.5 border-r border-[#223b63] text-center">Capping</th>
                <th className="py-2 px-2.5 border-r border-[#223b63] text-center">Risky</th>
                <th className="py-2 px-2.5 border-r border-[#223b63] text-center">Locked</th>
                <th className="py-2 px-3.5 border-r border-[#223b63] text-center">Updated</th>
                <th className="py-2 px-2.5 text-center">Action</th>
              </tr>
            </tfoot>
          </table>
        </div>
        )}

        {/* Bottom Help & Status Bar matching pbmax1.com */}
        <div className="shrink-0 p-2.5 bg-[#f8fafc] border-t border-slate-200 flex flex-wrap items-center justify-between gap-2 text-xs font-semibold text-slate-600">
          <div className="text-slate-500 hover:text-slate-700 cursor-pointer">Need Help?</div>
          {/* Also clickable; shows the reload while it runs */}
          <button
            type="button"
            onClick={() => reloadLedgersRef.current()}
            disabled={loading}
            title="Reload Ledgers (F5)"
            className="font-mono text-slate-500 tracking-wider hover:text-slate-800 disabled:cursor-wait"
          >
            {loading ? '[ ReLoading Ledgers... ]' : '[ F5 = ReLoad Ledgers ]'}
          </button>
          <div>
            <select
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              className="px-3 py-1 bg-[#fef08a] border border-amber-300 rounded text-xs font-bold text-slate-800 focus:outline-none focus:ring-1 focus:ring-amber-400"
            >
              <option value="Active">Active</option>
              <option value="Hidden">Hidden</option>
              <option value="Deleted">Deleted</option>
            </select>
          </div>
        </div>
      </div>

      {/* Party Delete confirmation (Yes / No) */}
      {deleteTarget && (
        <div
          onClick={(e) => { if (e.target === e.currentTarget) setDeleteTarget(null); }}
          className="fixed inset-0 bg-black/60 backdrop-blur-xs flex items-center justify-center p-3 z-50"
        >
          <div className="bg-white rounded shadow-2xl max-w-sm w-full overflow-hidden border border-slate-300 animate-in fade-in zoom-in-95 duration-150">
            <div className="bg-[#152847] text-white px-4 py-2.5 flex items-center justify-between">
              <h2 className="text-sm font-bold tracking-wide">Delete Party</h2>
              <button type="button" onClick={() => setDeleteTarget(null)} className="text-white hover:text-slate-300 p-0.5">
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="px-4 py-5 text-sm text-slate-700">
              Are you sure you want to delete party{' '}
              <span className="font-bold text-slate-900 uppercase">{deleteTarget.partyName}</span>?
            </div>
            <div className="px-4 pb-4 flex justify-end gap-2">
              <button
                type="button"
                autoFocus
                onClick={confirmDeleteParty}
                disabled={deletingParty}
                className="px-5 py-1.5 bg-[#dc2626] hover:bg-[#b91c1c] disabled:opacity-60 text-white font-bold text-xs rounded"
              >
                {deletingParty ? 'Deleting...' : 'Yes'}
              </button>
              <button
                type="button"
                onClick={() => setDeleteTarget(null)}
                disabled={deletingParty}
                className="px-5 py-1.5 bg-slate-200 hover:bg-slate-300 text-slate-800 font-bold text-xs rounded"
              >
                No
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Add "New User Ledger" Modal matching Screenshots 3, 4, 5 */}
      {addModal}

      {/* Ledger Update Modal (Action button) matching the pbmax1.com "Ledger Update" popup */}
      {showUpdateModal && (
        <div {...backdropProps(() => setShowUpdateModal(false))} className="fixed inset-0 bg-black/60 backdrop-blur-xs flex items-center justify-center p-3 z-50 overflow-y-auto">
          <div className="bg-white rounded shadow-2xl max-w-3xl w-full overflow-hidden border border-slate-300 my-auto animate-in fade-in zoom-in-95 duration-150">
            {/* Modal Header */}
            <div className="bg-[#1f4277] text-white px-4 py-2.5 flex items-center justify-between">
              <h2 className="text-sm font-bold tracking-wide">
                Ledger Update {updateLedgerDetail ? `| ${updateLedgerDetail.partyName}` : ''}
              </h2>
              <button
                type="button"
                onClick={() => setShowUpdateModal(false)}
                className="text-white hover:text-slate-300 transition-colors p-0.5"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {/* Tab bar */}
            <div className="flex border-b border-slate-200 bg-slate-50 text-xs font-semibold">
              {UPDATE_TABS.map(tab => (
                <button
                  key={tab}
                  type="button"
                  onClick={() => setUpdateTab(tab)}
                  className={`px-4 py-2 border-b-2 transition-colors ${
                    updateTab === tab
                      ? 'border-[#1f4277] text-[#1f4277] bg-white'
                      : 'border-transparent text-slate-500 hover:text-slate-700'
                  }`}
                >
                  {tab}
                </button>
              ))}
            </div>

            {updateLoading ? (
              <div className="py-16 text-center text-slate-400 text-xs font-medium">Loading ledger detail...</div>
            ) : updateTab === 'Re-Name' ? (
              <div className="p-4 max-w-sm text-xs">
                <label className="block text-slate-700 font-medium mb-1">Ledger Name</label>
                <input
                  type="text"
                  value={renameValue}
                  onChange={(e) => setRenameValue(e.target.value)}
                  className="w-full px-2.5 py-1.5 bg-white border border-slate-300 rounded text-xs text-slate-800 uppercase focus:outline-none focus:border-blue-500 mb-3"
                />
                <button
                  type="button"
                  disabled={renameSaving}
                  onClick={handleRename}
                  className="w-full px-6 py-1.5 bg-[#00897b] hover:bg-[#00796b] text-white font-bold rounded text-xs transition-colors shadow-xs disabled:opacity-50"
                >
                  {renameSaving ? 'Renaming...' : 'Re-Name'}
                </button>
              </div>
            ) : updateTab === 'Re-Config' ? (
              <div className="p-4 space-y-4 text-xs" onKeyDown={handleReconfigKeyDown}>
                {/* Rates row */}
                <div className="grid grid-cols-2 sm:grid-cols-6 gap-2.5 items-end">
                  <div>
                    <label className="block text-slate-700 font-medium mb-1">Dara Rate</label>
                    <input id="rc-dara" type="text" value={rcDaraRate} inputMode="decimal" onChange={(e) => { const v = rcNum(e.target.value); if (!rcRateOk(v, 100)) return; setRcDaraRate(v); setRcDaraComm(rcCommFromDara(v)); }} className="w-full px-2 py-1.5 bg-white border border-slate-300 rounded text-xs font-mono text-center focus:outline-none focus:bg-[#fde68a]" />
                  </div>
                  <div>
                    <label className="block text-slate-700 font-medium mb-1">Commission</label>
                    <input id="rc-dara-comm" type="text" readOnly value={rcDaraComm} className="w-full px-2 py-1.5 bg-slate-50 border border-slate-300 rounded text-xs font-mono text-center text-slate-600 cursor-not-allowed focus:outline-none focus:bg-[#fde68a]" />
                  </div>
                  <div>
                    <label className="block text-slate-700 font-medium mb-1">Akhar Rate</label>
                    <input id="rc-akhar" type="text" value={rcAkharRate} inputMode="decimal" onChange={(e) => { const v = rcNum(e.target.value); if (!rcRateOk(v, 10)) return; setRcAkharRate(v); setRcAkharComm(rcCommFromAkhar(v)); }} className="w-full px-2 py-1.5 bg-white border border-slate-300 rounded text-xs font-mono text-center focus:outline-none focus:bg-[#fde68a]" />
                  </div>
                  <div>
                    <label className="block text-slate-700 font-medium mb-1">Commission</label>
                    <input id="rc-akhar-comm" type="text" readOnly value={rcAkharComm} className="w-full px-2 py-1.5 bg-slate-50 border border-slate-300 rounded text-xs font-mono text-center text-slate-600 cursor-not-allowed focus:outline-none focus:bg-[#fde68a]" />
                  </div>
                  <div>
                    <label className="block text-slate-700 font-medium mb-1">Self Hissa</label>
                    <input id="rc-self-hissa" type="text" value={rcSelfHissa} inputMode="decimal" onChange={(e) => setRcSelfHissa(rcNum(e.target.value))} className="w-full px-2 py-1.5 bg-white border border-slate-300 rounded text-xs font-mono text-center focus:outline-none focus:bg-[#fde68a]" />
                  </div>
                  <button
                    id="rc-save"
                    type="button"
                    disabled={rcSaving}
                    // Saves, then closes the popup once the save went through (as Enter does)
                    onClick={async () => { if (await handleSaveReconfig()) setShowUpdateModal(false); }}
                    className="px-4 py-1.5 bg-[#00897b] hover:bg-[#00796b] text-white font-bold rounded text-xs transition-colors shadow-xs disabled:opacity-50 outline-none focus:ring-2 focus:ring-offset-1 focus:ring-[#00897b]"
                  >
                    {rcSaving ? 'Saving...' : 'Save Reconfig'}
                  </button>
                  <div>
                    <label className="block text-slate-700 font-medium mb-1">Capping Amt</label>
                    <input id="rc-capping" type="text" value={rcCappingAmt} inputMode="decimal" onChange={(e) => setRcCappingAmt(rcNum(e.target.value))} className="w-full px-2 py-1.5 bg-white border border-slate-300 rounded text-xs font-mono text-center focus:outline-none focus:bg-[#fde68a]" />
                  </div>
                </div>

                {/* Hissa Party + 3rd Party Comm */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div>
                    <div className="border border-[#152847] rounded overflow-hidden">
                      <div className="grid grid-cols-[1fr_70px_36px] bg-[#152847] text-white text-[10px] font-bold text-center py-1.5">
                        <div>Hissa Party</div>
                        <div>Percent</div>
                        <div>+</div>
                      </div>
                      <div className="grid grid-cols-[1fr_70px_36px] bg-white p-1 gap-1">
                        <PartyNameInput id="rc-hissa-party" fillOnArrow value={newHissaParty} onChange={setNewHissaParty} names={hissaPartyNames} placeholder="PARTY NAME" className="px-1.5 py-1 text-xs border border-slate-300 rounded uppercase focus:outline-none focus:bg-[#fde68a]" />
                        <input id="rc-hissa-pct" type="text" value={newHissaPercent} inputMode="decimal" onChange={(e) => setNewHissaPercent(rcNum(e.target.value))} placeholder="%" className="px-1 py-1 text-xs border border-slate-300 rounded text-center focus:outline-none focus:bg-[#fde68a]" />
                        <button type="button" onClick={async () => { if (hissaPctExceeded()) return; if (await addHissaLink()) focusRc('rc-hissa-party'); }} className="bg-[#00897b] hover:bg-[#00796b] text-white font-bold rounded text-sm">+</button>
                      </div>
                      {/* Self Hissa shows as a baseline row under the party's own name. It is the
                          ledger's own Self Hissa setting, not a link row — its x sets Self Hissa to 0
                          and saves just that (the Self Hissa box above still edits it too). */}
                      {parseFloat(rcSelfHissa) > 0 && !hissaLinks.some(l => isOwnParty(l.partyName || '')) && (
                        <div className="grid grid-cols-[1fr_70px_36px] border-t border-slate-100 items-center px-1.5 py-1 text-xs bg-slate-50">
                          <div className="font-semibold text-slate-800">{updateLedgerDetail?.partyName}</div>
                          <div className="text-center font-mono">{numOnly(rcSelfHissa)}</div>
                          <button type="button" onClick={handleDeleteSelfHissa} title="Remove Self Hissa" className="text-rose-600 hover:text-rose-800 font-bold">x</button>
                        </div>
                      )}
                      {hissaLinks.map(l => (
                        <div key={l.id} className="grid grid-cols-[1fr_70px_36px] border-t border-slate-100 items-center px-1.5 py-1 text-xs">
                          <div className="font-semibold text-slate-800">{l.partyName}</div>
                          <div className="text-center font-mono">{numOnly(l.percent)}</div>
                          <button type="button" onClick={() => handleDeleteLink('HISSA', l.id)} className="text-rose-600 hover:text-rose-800 font-bold">x</button>
                        </div>
                      ))}
                    </div>
                  </div>
                  <div>
                    <div className="border border-[#152847] rounded overflow-hidden">
                      <div className="grid grid-cols-[1fr_55px_55px_36px] bg-[#152847] text-white text-[10px] font-bold text-center py-1.5">
                        <div>3rd Party Comm</div>
                        <div>D-Comm</div>
                        <div>A-Comm</div>
                        <div>+</div>
                      </div>
                      <div className="grid grid-cols-[1fr_55px_55px_36px] bg-white p-1 gap-1">
                        <PartyNameInput id="rc-tpc-party" pickOnEmpty={false} fillOnArrow value={newTpcParty} onChange={setNewTpcParty} names={hissaPartyNames} placeholder="PARTY NAME" className="px-1.5 py-1 text-xs border border-slate-300 rounded uppercase focus:outline-none focus:bg-[#fde68a]" />
                        <input id="rc-tpc-d" type="text" value={newTpcDComm} inputMode="decimal" onChange={(e) => setNewTpcDComm(rcNum(e.target.value))} className="px-1 py-1 text-xs border border-slate-300 rounded text-center focus:outline-none focus:bg-[#fde68a]" />
                        <input id="rc-tpc-a" type="text" value={newTpcAComm} inputMode="decimal" onChange={(e) => setNewTpcAComm(rcNum(e.target.value))} className="px-1 py-1 text-xs border border-slate-300 rounded text-center focus:outline-none focus:bg-[#fde68a]" />
                        <button type="button" onClick={() => { if (!tpcDCommExceeded()) addTpcLink(); }} className="bg-[#00897b] hover:bg-[#00796b] text-white font-bold rounded text-sm">+</button>
                      </div>
                      {tpcLinks.map(l => (
                        <div key={l.id} className="grid grid-cols-[1fr_55px_55px_36px] border-t border-slate-100 items-center px-1.5 py-1 text-xs">
                          <div className="font-semibold text-slate-800">{l.partyName}</div>
                          <div className="text-center font-mono">{parseFloat(String(l.dComm)) ? numOnly(l.dComm) : ''}</div>
                          <div className="text-center font-mono">{/* 0 shows blank, as live */}{parseFloat(String(l.aComm)) ? numOnly(l.aComm) : ''}</div>
                          <button type="button" onClick={() => handleDeleteLink('TPC', l.id)} className="text-rose-600 hover:text-rose-800 font-bold">x</button>
                        </div>
                      ))}
                    </div>
                  </div>
                </div>
                <button
                  id="rc-update-hissa"
                  type="button"
                  disabled={rcSaving}
                  // Saves (same save as Save Reconfig, with its Success message), then closes
                  onClick={async () => { if (await handleSaveReconfig()) setShowUpdateModal(false); }}
                  className="px-6 py-1.5 bg-[#00897b] hover:bg-[#00796b] text-white font-bold rounded text-xs transition-colors shadow-xs outline-none focus:ring-2 focus:ring-offset-1 focus:ring-[#00897b]"
                >
                  Update Hissa/TPC
                </button>

                {/* 3rd Party Rebate */}
                <div className="max-w-md">
                  <div className="border border-[#152847] rounded overflow-hidden">
                    <div className="grid grid-cols-[1fr_70px_36px] bg-[#152847] text-white text-[10px] font-bold text-center py-1.5">
                      <div>3rd Party Rebate</div>
                      <div>Percent</div>
                      <div>+</div>
                    </div>
                    <div className="grid grid-cols-[1fr_70px_36px] bg-white p-1 gap-1">
                      <PartyNameInput id="rc-tpv-party" fillOnArrow value={newTpvParty} onChange={setNewTpvParty} names={hissaPartyNames} placeholder="PARTY NAME" className="px-1.5 py-1 text-xs border border-slate-300 rounded uppercase focus:outline-none focus:bg-[#fde68a]" />
                      <input id="rc-tpv-pct" type="text" value={newTpvPercent} inputMode="decimal" onChange={(e) => setNewTpvPercent(rcNum(e.target.value))} placeholder="%" className="px-1 py-1 text-xs border border-slate-300 rounded text-center focus:outline-none focus:bg-[#fde68a]" />
                      <button type="button" onClick={() => { addTpvLink(); }} className="bg-[#00897b] hover:bg-[#00796b] text-white font-bold rounded text-sm">+</button>
                    </div>
                    {tpvLinks.map(l => (
                      <div key={l.id} className="grid grid-cols-[1fr_70px_36px] border-t border-slate-100 items-center px-1.5 py-1 text-xs">
                        <div className="font-semibold text-slate-800">{l.partyName}</div>
                        <div className="text-center font-mono">{numOnly(l.percent)}</div>
                        <button type="button" onClick={() => handleDeleteLink('TPV', l.id)} className="text-rose-600 hover:text-rose-800 font-bold">x</button>
                      </div>
                    ))}
                  </div>
                </div>
                <button
                  id="rc-update-tpv"
                  type="button"
                  disabled={rcSaving}
                  // Saves (same save as Save Reconfig, with its Success message), then closes
                  onClick={async () => { if (await handleSaveReconfig()) setShowUpdateModal(false); }}
                  className="px-6 py-1.5 bg-[#00897b] hover:bg-[#00796b] text-white font-bold rounded text-xs transition-colors shadow-xs outline-none focus:ring-2 focus:ring-offset-1 focus:ring-[#00897b]"
                >
                  Update TPV
                </button>

                {/* ledger-names datalist kept for any other input still pointing at it */}
                <datalist id="ledger-names">
                  {otherLedgerNameOptions}
                </datalist>

                <div className="pt-2 border-t border-slate-200 flex items-center gap-6">
                  <label className="flex items-center gap-2 font-semibold text-slate-700 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={rcMasterLedgerConfig}
                      onChange={(e) => { setRcMasterLedgerConfig(e.target.checked); handleSaveReconfigCheckboxes('masterLedgerConfig', e.target.checked); }}
                    />
                    Master Ledger Config
                  </label>
                  <label className="flex items-center gap-2 font-semibold text-slate-700 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={rcIsTransactionAllow}
                      onChange={(e) => { setRcIsTransactionAllow(e.target.checked); handleSaveReconfigCheckboxes('isTransactionAllow', e.target.checked); }}
                    />
                    Is Transaction Allow
                  </label>
                </div>
              </div>
            ) : updateTab === 'Linked' ? (
              <div className="p-4 text-xs">
                {linkedLoading || !linkedStats ? (
                  <div className="py-16 text-center text-slate-400 font-medium">Loading linked data...</div>
                ) : (
                  <>
                    {/* Company: live shows just the LinkedIn Party table, no totals */}
                    {!isCompanyGroup(updateLedgerDetail?.groupName) && (
                    <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5 mb-4">
                      <div className="bg-[#00897b] text-white font-bold text-center py-2 rounded text-xs">InVoucher: {linkedStats.inVoucher}</div>
                      <div className="bg-[#00897b] text-white font-bold text-center py-2 rounded text-xs">TotalDr: {linkedStats.totalDr.toLocaleString('en-IN')}</div>
                      <div className="bg-[#00897b] text-white font-bold text-center py-2 rounded text-xs">TotalCr: {linkedStats.totalCr.toLocaleString('en-IN')}</div>
                      <div className="bg-[#00897b] text-white font-bold text-center py-2 rounded text-xs">InHissa: {linkedStats.inHissa}</div>
                      <div className="bg-[#00897b] text-white font-bold text-center py-2 rounded text-xs">InTPC: {linkedStats.inTpc}</div>
                      <div className="bg-[#00897b] text-white font-bold text-center py-2 rounded text-xs">InTPV: {linkedStats.inTpv}</div>
                      <div className="bg-[#00897b] text-white font-bold text-center py-2 rounded text-xs">InHPLedger: {linkedStats.inHpLedger}</div>
                    </div>
                    )}
                    <table className="w-full text-left border-collapse">
                      <thead>
                        <tr className="bg-[#1e3a63] text-white font-bold text-[10px]">
                          <th className="py-1.5 px-2 border-r border-[#2b4c7e] w-12">Sr</th>
                          <th className="py-1.5 px-2">LinkedIn Party</th>
                        </tr>
                      </thead>
                      <tbody>
                        {linkedStats.linkedParties.length === 0 ? (
                          isCompanyGroup(updateLedgerDetail?.groupName) ? null : (
                            <tr><td colSpan={2} className="py-4 text-center text-slate-400">No linked parties.</td></tr>
                          )
                        ) : (
                          linkedStats.linkedParties.map((p, idx) => (
                            <tr key={p} className="border-b border-slate-100">
                              <td className="py-1.5 px-2 text-slate-600">{idx + 1}</td>
                              <td className="py-1.5 px-2 font-semibold text-slate-800">{p}</td>
                            </tr>
                          ))
                        )}
                      </tbody>
                    </table>
                  </>
                )}
              </div>
            ) : updateTab === 'Password' ? (
              <div className="p-4 max-w-sm text-xs">
                <label className="block text-slate-700 font-medium mb-1">Password</label>
                <input
                  type="text"
                  value={pwValue}
                  onChange={(e) => setPwValue(e.target.value)}
                  className="w-full px-2.5 py-1.5 bg-white border border-slate-300 rounded text-xs font-mono text-slate-800 focus:outline-none focus:border-blue-500 mb-3"
                />
                <button
                  type="button"
                  disabled={pwSaving}
                  onClick={handleSavePassword}
                  className="w-full px-6 py-1.5 bg-[#00897b] hover:bg-[#00796b] text-white font-bold rounded text-xs transition-colors shadow-xs disabled:opacity-50"
                >
                  {pwSaving ? 'Changing...' : 'Change'}
                </button>
              </div>
            ) : updateTab === 'Account' ? (
              <div className="p-4 text-xs space-y-4">
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 max-w-lg">
                  <div>
                    <label className="block text-slate-700 font-medium mb-1">Login Status</label>
                    {/* Double-click flips Active <-> Deactive (the party's login). Locked is its own
                        switch — the list's Locked column. */}
                    <button
                      type="button"
                      disabled={acctSaving === 'loginActive'}
                      onDoubleClick={handleToggleLoginStatus}
                      title="Double-click to change Login Status"
                      className={`w-full py-1.5 rounded font-bold text-xs text-white transition-colors select-none ${updateLedgerDetail?.loginActive === false ? 'bg-[#dc2626] hover:bg-[#b91c1c]' : 'bg-[#00897b] hover:bg-[#00796b]'}`}
                    >
                      {updateLedgerDetail?.loginActive === false ? 'Deactive' : 'Active'}
                    </button>
                  </div>
                  <div>
                    <label className="block text-slate-700 font-medium mb-1">Account Status</label>
                    {/* A deleted ledger still just reads "Deleted" (Delete / Restore below).
                        Otherwise double-click flips Active <-> Deactive. */}
                    {updateLedgerDetail?.deletedAt ? (
                      <div className="w-full py-1.5 rounded font-bold text-xs text-white text-center bg-[#dc2626]">
                        Deleted
                      </div>
                    ) : (
                      <button
                        type="button"
                        disabled={acctSaving === 'accountActive'}
                        onDoubleClick={handleToggleAccountStatus}
                        title="Double-click to change Account Status"
                        className={`w-full py-1.5 rounded font-bold text-xs text-white transition-colors select-none ${updateLedgerDetail?.accountActive === false ? 'bg-[#dc2626] hover:bg-[#b91c1c]' : 'bg-[#00897b] hover:bg-[#00796b]'}`}
                      >
                        {updateLedgerDetail?.accountActive === false ? 'Deactive' : 'Active'}
                      </button>
                    )}
                  </div>
                  <div>
                    <label className="block text-slate-700 font-medium mb-1">Is Hide</label>
                    <button
                      type="button"
                      disabled={acctSaving === 'isHidden'}
                      onClick={() => handleAccountToggle('isHidden', !updateLedgerDetail?.isHidden)}
                      className={`w-full py-1.5 rounded font-bold text-xs text-white transition-colors ${updateLedgerDetail?.isHidden ? 'bg-[#dc2626] hover:bg-[#b91c1c]' : 'bg-slate-400 hover:bg-slate-500'}`}
                    >
                      {updateLedgerDetail?.isHidden ? 'Yes' : 'No'}
                    </button>
                  </div>
                </div>

                <div>
                  <label className="block text-slate-700 font-medium mb-1">Delete / Restore</label>
                  <button
                    type="button"
                    disabled={acctSaving === 'delete-restore'}
                    onClick={handleDeleteRestore}
                    className="px-6 py-1.5 bg-[#00897b] hover:bg-[#00796b] text-white font-bold rounded text-xs transition-colors shadow-xs disabled:opacity-50"
                  >
                    {updateLedgerDetail?.deletedAt ? 'Its Deleted! Restore Now!' : 'Its Active! Delete Now!'}
                  </button>
                  <p className="text-slate-500 text-[11px] mt-2 max-w-md">
                    अगर आप अकाउंट रिस्टोर कर रहे है तो अकाउंट के 3rd Party-Comm/Rebate and Hissa को पुनः चेक कर लें! धन्यवाद
                  </p>
                </div>
              </div>
            ) : (
              <form onSubmit={handleSaveUpdate} onKeyDown={handleInfoKeyDown} className="p-4 flex flex-col md:flex-row gap-4 text-xs">
                {/* Left column: main inputs */}
                <div className="w-full md:w-[63%] space-y-3">
                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <label className="block text-slate-700 font-medium mb-1">Distributor</label>
                      <select
                        value={updDistributorId}
                        onChange={(e) => setUpdDistributorId(e.target.value ? parseInt(e.target.value, 10) : '')}
                        className="w-full px-2.5 py-1.5 bg-white border border-slate-300 rounded text-xs text-slate-800 font-medium focus:outline-none focus:border-blue-500"
                      >
                        <option value="">-Direct-</option>
                        {otherLedgerIdOptions}
                      </select>
                    </div>
                    <div>
                      <label className="block text-slate-700 font-medium mb-1">Retailer</label>
                      <select
                        value={updRetailerId}
                        onChange={(e) => setUpdRetailerId(e.target.value ? parseInt(e.target.value, 10) : '')}
                        className="w-full px-2.5 py-1.5 bg-white border border-slate-300 rounded text-xs text-slate-800 font-medium focus:outline-none focus:border-blue-500"
                      >
                        <option value="">-Direct-</option>
                        {otherLedgerIdOptions}
                      </select>
                    </div>
                  </div>

                  <div className="grid grid-cols-4 gap-2.5">
                    <div>
                      <label className="block text-slate-700 font-medium mb-1">Rate</label>
                      {/* Company: "-" as live (its rates are set on Re-Config) */}
                      {isCompanyGroup(updateLedgerDetail?.groupName) ? (
                        <input type="text" readOnly value="-" className="w-full px-2.5 py-1.5 bg-white border border-slate-300 rounded text-xs font-mono text-slate-800 focus:outline-none" />
                      ) : (
                      <div className="flex items-center justify-center gap-0.5 border border-slate-300 rounded px-1 py-1 bg-white overflow-hidden">
                        <input
                          type="text"
                          inputMode="decimal"
                          value={updDaraRate}
                          onChange={(e) => setUpdDaraRate(e.target.value)}
                          className="w-5 min-w-0 text-center font-mono text-[11px] focus:outline-none"
                        />
                        {/* Commission isn't its own stored field — same 100-minus-rate
                            relationship as the Add popup, computed live from the real
                            Dara/Akhar rate here rather than left blank or hardcoded. */}
                        <span className="text-slate-400 text-[11px]">/</span>
                        <span className="w-5 text-center font-mono text-[11px] text-slate-500">
                          {updDaraRate === '' ? '' : 100 - (parseFloat(updDaraRate) || 0)}
                        </span>
                        <span className="text-slate-400 text-[11px]">-</span>
                        <input
                          type="text"
                          inputMode="decimal"
                          value={updAkharRate}
                          onChange={(e) => setUpdAkharRate(e.target.value)}
                          className="w-4 min-w-0 text-center font-mono text-[11px] focus:outline-none"
                        />
                        <span className="text-slate-400 text-[11px]">/</span>
                        <span className="w-5 text-center font-mono text-[11px] text-slate-500">
                          {updAkharRate === '' ? '' : 100 - (parseFloat(updAkharRate) || 0) * 10}
                        </span>
                      </div>
                      )}
                    </div>
                    <div>
                      <label className="block text-slate-700 font-medium mb-1">Rebate</label>
                      <input
                        type="text"
                        value={updRebate}
                        onChange={(e) => setUpdRebate(e.target.value)}
                        className="w-full px-2.5 py-1.5 bg-white border border-slate-300 rounded text-xs font-mono text-slate-800 focus:outline-none focus:border-blue-500"
                      />
                    </div>
                    <div>
                      <label className="block text-slate-700 font-medium mb-1">Limit</label>
                      <select
                        value={updHasLimit}
                        onChange={(e) => setUpdHasLimit(e.target.value as '' | 'Yes' | 'No')}
                        className="w-full px-2 py-1.5 bg-white border border-slate-300 rounded text-xs text-slate-800 font-medium focus:outline-none focus:border-blue-500"
                      >
                        {isCompanyGroup(updateLedgerDetail?.groupName) && <option value="">-</option>}
                        <option value="Yes">Yes</option>
                        <option value="No">No</option>
                      </select>
                    </div>
                    <div>
                      <label className="block text-slate-700 font-medium mb-1">Dibba</label>
                      <select
                        value={updDibba}
                        onChange={(e) => setUpdDibba(e.target.value as '' | 'YES' | 'NO')}
                        className="w-full px-2 py-1.5 bg-white border border-slate-300 rounded text-xs text-slate-800 font-medium focus:outline-none focus:border-blue-500"
                      >
                        {isCompanyGroup(updateLedgerDetail?.groupName) && <option value=""></option>}
                        <option value="NO">NO</option>
                        <option value="YES">YES</option>
                      </select>
                    </div>
                  </div>

                  <div className="w-1/4 pr-1.5">
                    <label className="block text-slate-700 font-medium mb-1">D-Amt</label>
                    <input
                      type="text"
                      value={updDAmt}
                      onChange={(e) => setUpdDAmt(e.target.value)}
                      className="w-full px-2.5 py-1.5 bg-white border border-slate-300 rounded text-xs font-mono text-slate-800 focus:outline-none focus:border-blue-500"
                    />
                  </div>

                  <div className="grid grid-cols-3 gap-2.5">
                    <div>
                      <label className="block text-slate-700 font-medium mb-1">Agent</label>
                      <input
                        list="update-agents"
                        type="text"
                        value={updAgentName}
                        onChange={(e) => setUpdAgentName(e.target.value)}
                        className="w-full px-2.5 py-1.5 bg-white border border-slate-300 rounded text-xs text-slate-800 uppercase focus:outline-none focus:border-blue-500"
                      />
                      <datalist id="update-agents">
                        {agents.map((a) => <option key={a.id} value={a.agentName} />)}
                      </datalist>
                    </div>
                    <div>
                      <label className="block text-slate-700 font-medium mb-1">HP Ledger</label>
                      <input
                        list="update-other-ledgers"
                        type="text"
                        value={updHpLedgerName}
                        onChange={(e) => setUpdHpLedgerName(e.target.value)}
                        placeholder={isCompanyGroup(updateLedgerDetail?.groupName) ? '-' : undefined}
                        className="w-full px-2.5 py-1.5 bg-white border border-slate-300 rounded text-xs text-slate-800 uppercase focus:outline-none focus:border-blue-500"
                      />
                    </div>
                    <div>
                      <label className="block text-slate-700 font-medium mb-1">Ref-Ledger</label>
                      <input
                        list="update-other-ledgers"
                        type="text"
                        value={updRefLedgerName}
                        onChange={(e) => setUpdRefLedgerName(e.target.value)}
                        placeholder={isCompanyGroup(updateLedgerDetail?.groupName) ? '-' : undefined}
                        className="w-full px-2.5 py-1.5 bg-white border border-slate-300 rounded text-xs text-slate-800 uppercase focus:outline-none focus:border-blue-500"
                      />
                      {/* every other party, searched by name (HP Ledger / Ref-Ledger) */}
                      <datalist id="update-other-ledgers">
                        {otherLedgerNameOptions}
                      </datalist>
                    </div>
                  </div>

                  <div className="grid grid-cols-3 gap-2.5">
                    <div>
                      <label className="block text-slate-700 font-medium mb-1">Real Name</label>
                      <input
                        id="upd-real-name"
                        type="text"
                        value={updRealName}
                        onChange={(e) => setUpdRealName(e.target.value)}
                        className="w-full px-2.5 py-1.5 bg-[#fef08a] border border-amber-300 rounded text-xs text-slate-900 focus:outline-none focus:ring-1 focus:ring-amber-500"
                      />
                    </div>
                    <div>
                      <label className="block text-slate-700 font-medium mb-1">Grantor/Rmk</label>
                      <input
                        id="upd-grantor"
                        type="text"
                        value={updGrantor}
                        onChange={(e) => setUpdGrantor(e.target.value)}
                        className="w-full px-2.5 py-1.5 bg-white border border-slate-300 rounded text-xs text-slate-800 focus:outline-none focus:border-blue-500 focus:bg-[#fde68a]"
                      />
                    </div>
                    <div>
                      <label className="block text-slate-700 font-medium mb-1">Dealing</label>
                      <select
                        value={updDealing}
                        onChange={(e) => setUpdDealing(e.target.value)}
                        className="w-full px-2 py-1.5 bg-white border border-slate-300 rounded text-xs text-slate-800 font-medium focus:outline-none focus:border-blue-500"
                      >
                        {isCompanyGroup(updateLedgerDetail?.groupName) && <option value=""></option>}
                        <option value="DAILY">DAILY</option>
                        <option value="WEEKLY">WEEKLY</option>
                        <option value="MONTHLY">MONTHLY</option>
                      </select>
                    </div>
                  </div>

                  <div className="grid grid-cols-2 gap-2.5">
                    <div>
                      <label className="block text-slate-700 font-medium mb-1">Mobile</label>
                      <input
                        id="upd-mobile"
                        type="text"
                        value={updMobile}
                        onChange={(e) => setUpdMobile(e.target.value)}
                        placeholder={isCompanyGroup(updateLedgerDetail?.groupName) ? 'MOBILE' : undefined}
                        className="w-full px-2.5 py-1.5 bg-white border border-slate-300 rounded text-xs text-slate-800 focus:outline-none focus:border-blue-500 focus:bg-[#fde68a]"
                      />
                    </div>
                    <div>
                      <label className="block text-slate-700 font-medium mb-1">Address</label>
                      <input
                        id="upd-address"
                        type="text"
                        value={updAddress}
                        onChange={(e) => setUpdAddress(e.target.value)}
                        placeholder="ADDRESSS"
                        className="w-full px-2.5 py-1.5 bg-white border border-slate-300 rounded text-xs text-slate-800 placeholder:text-slate-300 focus:outline-none focus:border-blue-500 focus:bg-[#fde68a] uppercase"
                      />
                    </div>
                  </div>

                  <div className="pt-2">
                    <button
                      id="upd-save"
                      type="submit"
                      disabled={updateSaving}
                      className="px-6 py-1.5 bg-[#152847] hover:bg-[#1e3a68] active:bg-[#0f1d33] text-white font-bold rounded text-xs transition-colors shadow-xs disabled:opacity-50 outline-none focus:ring-2 focus:ring-offset-1 focus:ring-[#00897b]"
                    >
                      {updateSaving ? 'Saving...' : 'Save'}
                    </button>
                  </div>
                </div>

                {/* Right column: 3rd Party summary (read-only) — reflects the real rows
                    configured on the Re-Config tab (ledger_third_party_links), each shown as
                    its own stacked box, matching the live reference exactly. Hissa always
                    includes the party's own Self Hissa as a trailing "{%} | {own name}" box
                    alongside any real 3rd-party Hissa links, since live shows both together. */}
                <div className="w-full md:w-[37%] space-y-3 flex flex-col justify-start">
                  <div>
                    <label className="block text-slate-700 font-medium mb-1">3rd Party Commission</label>
                    {/* Company: all three read "-" here, as live (the rows stay on Re-Config) */}
                    {tpcLinks.length > 0 && !isCompanyGroup(updateLedgerDetail?.groupName) ? (
                      <div className="space-y-1">
                        {tpcLinks.map(l => (
                          <div key={l.id} className="w-full px-2.5 py-1.5 bg-white border border-slate-300 rounded text-xs font-bold text-slate-800 cursor-not-allowed">
                            {numOnly(l.dComm)}/{numOnly(l.aComm)} | {l.partyName}
                          </div>
                        ))}
                      </div>
                    ) : (
                      <div className="w-full px-2.5 py-1.5 text-xs text-slate-800">-</div>
                    )}
                  </div>
                  <div>
                    <label className="block text-slate-700 font-medium mb-1">3rd Party Rebate</label>
                    {tpvLinks.length > 0 && !isCompanyGroup(updateLedgerDetail?.groupName) ? (
                      <div className="space-y-1">
                        {tpvLinks.map(l => (
                          <div key={l.id} className="w-full px-2.5 py-1.5 bg-white border border-slate-300 rounded text-xs font-bold text-slate-800 cursor-not-allowed">
                            {numOnly(l.percent)} | {l.partyName}
                          </div>
                        ))}
                      </div>
                    ) : (
                      <div className="w-full px-2.5 py-1.5 text-xs text-slate-800">-</div>
                    )}
                  </div>
                  <div>
                    <label className="block text-slate-700 font-medium mb-1">Hissa</label>
                    {(hissaLinks.length > 0 || (updateLedgerDetail?.hissaPercentage ?? 0) > 0) && !isCompanyGroup(updateLedgerDetail?.groupName) ? (
                      <div className="space-y-1">
                        {hissaLinks.map(l => (
                          <div key={l.id} className="w-full px-2.5 py-1.5 bg-white border border-slate-300 rounded text-xs font-bold text-slate-800 cursor-not-allowed">
                            {numOnly(l.percent)} | {l.partyName}
                          </div>
                        ))}
                        {(updateLedgerDetail?.hissaPercentage ?? 0) > 0 && (
                          <div className="w-full px-2.5 py-1.5 bg-white border border-slate-300 rounded text-xs font-bold text-slate-800 cursor-not-allowed">
                            {numOnly(updateLedgerDetail!.hissaPercentage)} | {updateLedgerDetail!.partyName}
                          </div>
                        )}
                      </div>
                    ) : (
                      <div className="w-full px-2.5 py-1.5 text-xs text-slate-800">-</div>
                    )}
                  </div>
                </div>
              </form>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
