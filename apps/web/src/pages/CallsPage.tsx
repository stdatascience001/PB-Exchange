import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Phone, PhoneIncoming, PhoneMissed, PhoneOutgoing, RefreshCw, Search, Users, Video, X,
} from 'lucide-react';
import { apiRequest } from '../api/client.js';
import {
  fmtDur, getCallsState, loadCallUsers, setCallsState, startCall, useCalls,
  type CallLog, type CallMedia, type CallPeer, type CallUser,
} from '../calls/callStore.js';
import { Avatar, roleLabel } from '../calls/CallOverlay.js';

// CRM → Call: the staff to call (Online / On a call / Offline, audio and video buttons) and the
// call history (incoming / outgoing / missed). The call itself shows in CallOverlay, on any page.
// The same calls as the staff app's Chat → Call.

const fmtWhen = (iso: string) => {
  const d = new Date(iso);
  const time = d.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', hour12: true });
  const today = new Date();
  const y = new Date(today); y.setDate(today.getDate() - 1);
  if (d.toDateString() === today.toDateString()) return time;
  if (d.toDateString() === y.toDateString()) return `Yesterday ${time}`;
  return `${String(d.getDate()).padStart(2, '0')}-${String(d.getMonth() + 1).padStart(2, '0')}-${d.getFullYear()} ${time}`;
};

function useNotice(): [string, (s: string) => void] {
  const [notice, setNotice] = useState('');
  useEffect(() => {
    if (!notice) return;
    const t = setTimeout(() => setNotice(''), 3500);
    return () => clearTimeout(t);
  }, [notice]);
  return [notice, setNotice];
}

export const CallsPage: React.FC = () => {
  const [view, setView] = useState<'users' | 'history'>('users');
  const missed = useCalls((s) => s.missed);
  const live = useCalls((s) => s.live);
  return (
    <div className="p-3 sm:p-6">
      <div className="max-w-3xl mx-auto bg-white rounded-lg shadow-sm border border-slate-200 overflow-hidden">
        <div className="flex items-center gap-2 px-4 sm:px-5 py-3 border-b border-slate-100">
          <h1 className="text-lg font-bold text-slate-800 mr-2">Call</h1>
          {(['users', 'history'] as const).map((v) => (
            <button
              key={v}
              onClick={() => setView(v)}
              className={`flex items-center gap-1.5 px-4 py-1.5 rounded-full text-[13px] font-semibold border transition-colors ${view === v
                ? 'bg-[#1b2b48] border-[#1b2b48] text-white'
                : 'bg-white border-slate-300 text-slate-600 hover:bg-slate-50'}`}
            >
              {v === 'users' ? 'Contacts' : 'History'}
              {v === 'history' && missed > 0 && (
                <span className="min-w-[18px] h-[18px] px-1 rounded-full bg-red-600 text-white text-[10px] font-bold flex items-center justify-center">
                  {missed > 99 ? '99+' : missed}
                </span>
              )}
            </button>
          ))}
          <div className="flex-1" />
          <span className={`flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-bold ${live ? 'bg-emerald-100 text-emerald-700' : 'bg-slate-100 text-slate-500'}`}>
            <span className={`h-2 w-2 rounded-full ${live ? 'bg-emerald-500' : 'bg-slate-400'}`} />
            {live ? 'LIVE' : 'Connecting'}
          </span>
        </div>
        {view === 'users' ? <CallUsers /> : <CallHistory />}
      </div>
    </div>
  );
};

function CallButtons({ can, name, onCall }: { can: boolean; name: string; onCall: (m: CallMedia) => void }) {
  return (
    <>
      <button
        onClick={() => onCall('audio')}
        title={`Audio call ${name}`}
        className={`h-10 w-10 rounded-full flex items-center justify-center bg-slate-100 transition-colors ${can ? 'text-green-600 hover:bg-green-100' : 'text-slate-300 cursor-not-allowed'}`}
      >
        <Phone className="h-[18px] w-[18px]" />
      </button>
      <button
        onClick={() => onCall('video')}
        title={`Video call ${name}`}
        className={`h-10 w-10 rounded-full flex items-center justify-center bg-slate-100 transition-colors ${can ? 'text-blue-600 hover:bg-blue-100' : 'text-slate-300 cursor-not-allowed'}`}
      >
        <Video className="h-[19px] w-[19px]" />
      </button>
    </>
  );
}

function CallUsers() {
  const users = useCalls((s) => s.users);
  const loaded = useCalls((s) => s.usersLoaded);
  const error = useCalls((s) => s.usersError);
  const presence = useCalls((s) => s.presence);
  const [query, setQuery] = useState('');
  const [notice, setNotice] = useNotice();
  const [refreshing, setRefreshing] = useState(false);

  const rows = useMemo(() => {
    const q = query.trim().toLowerCase();
    return users
      .map((u) => ({ ...u, ...(presence[u.id] || {}) }))
      .filter((u) => !q || u.username.toLowerCase().includes(q) || roleLabel(u.role).toLowerCase().includes(q))
      .sort((a, b) => Number(b.online) - Number(a.online) || a.username.localeCompare(b.username));
  }, [users, presence, query]);

  const call = async (u: CallUser, media: CallMedia) => {
    if (!u.online) { setNotice(`${u.username} is offline`); return; }
    if (u.busy) { setNotice(`${u.username} is on another call`); return; }
    const err = await startCall({ id: u.id, username: u.username, role: u.role }, media);
    if (err) setNotice(err);
  };

  return (
    <div>
      <div className="flex items-center gap-2 px-4 sm:px-5 pt-3">
        <div className="flex-1 flex items-center gap-2 bg-slate-100 rounded-lg px-3 h-10">
          <Search className="h-4 w-4 text-slate-400" />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search"
            className="flex-1 bg-transparent outline-none text-sm text-slate-800 placeholder:text-slate-400"
          />
          {!!query && (
            <button onClick={() => setQuery('')} className="text-slate-400 hover:text-slate-600"><X className="h-4 w-4" /></button>
          )}
        </div>
        <button
          onClick={async () => { setRefreshing(true); await loadCallUsers(); setRefreshing(false); }}
          title="Refresh"
          className="h-10 w-10 rounded-lg bg-slate-100 text-slate-500 hover:bg-slate-200 flex items-center justify-center"
        >
          <RefreshCw className={`h-4 w-4 ${refreshing ? 'animate-spin' : ''}`} />
        </button>
      </div>
      {!!notice && <div className="mx-4 sm:mx-5 mt-3 px-3 py-2 rounded-md bg-amber-100 text-amber-800 text-[13px] font-semibold">{notice}</div>}
      {!!error && <div className="mx-4 sm:mx-5 mt-3 text-sm text-red-600">{error}</div>}
      {!loaded ? (
        <div className="py-16 text-center text-slate-400 text-sm">Loading…</div>
      ) : rows.length === 0 ? (
        <div className="py-16 text-center text-slate-400 text-sm">{query ? 'No one matches.' : 'No one to call yet.'}</div>
      ) : (
        <ul className="mt-2 max-h-[calc(100dvh-260px)] overflow-y-auto">
          {rows.map((u) => {
            const can = u.online && !u.busy;
            return (
              <li key={u.id} className="flex items-center gap-3 px-4 sm:px-5 py-2.5 border-b border-slate-100 last:border-0">
                <Avatar id={u.id} name={u.username} dot={u.busy ? 'busy' : u.online ? 'on' : 'off'} />
                <div className="flex-1 min-w-0">
                  <div className="font-semibold text-slate-800 truncate">{u.username}</div>
                  <div className="flex items-center gap-2 mt-0.5">
                    <span className="text-[10px] font-bold text-blue-700 bg-blue-100 rounded-full px-2 py-px">{roleLabel(u.role)}</span>
                    <span className={`text-[13px] ${u.busy ? 'text-amber-600 font-semibold' : u.online ? 'text-green-600 font-semibold' : 'text-slate-500'}`}>
                      {u.busy ? 'On a call' : u.online ? 'Online' : 'Offline'}
                    </span>
                  </div>
                </div>
                <CallButtons can={can} name={u.username} onCall={(m) => { void call(u, m); }} />
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

function CallHistory() {
  const [calls, setCalls] = useState<CallLog[] | null>(null);
  const [error, setError] = useState('');
  const [filter, setFilter] = useState<'all' | 'missed' | 'in' | 'out'>('all');
  const [notice, setNotice] = useNotice();
  const tick = useCalls((s) => s.historyTick);

  const load = useCallback(async () => {
    try {
      const res = await apiRequest<{ calls: CallLog[]; missedUnseen: number }>('/calls/history?limit=150');
      setCalls(res.data?.calls ?? []);
      setError('');
      if ((res.data?.missedUnseen ?? 0) > 0) {
        await apiRequest('/calls/history/seen', { method: 'POST' }).catch(() => undefined);
      }
      setCallsState({ missed: 0 });
    } catch (e: any) {
      setError(e?.message || 'Could not load call history');
      setCalls((p) => p ?? []);
    }
  }, []);

  useEffect(() => { void load(); }, [tick, load]);

  const rows = (calls ?? []).filter((c) =>
    filter === 'all' || (filter === 'missed' ? c.missed : filter === 'in' ? c.direction === 'INCOMING' : c.direction === 'OUTGOING'));

  const callBack = async (peer: CallPeer, media: CallMedia) => {
    const p = getCallsState().presence[peer.id];
    if (p && !p.online) { setNotice(`${peer.username} is offline`); return; }
    if (p?.busy) { setNotice(`${peer.username} is on another call`); return; }
    const err = await startCall(peer, media);
    if (err) setNotice(err);
  };

  return (
    <div>
      <div className="flex items-center gap-1.5 px-4 sm:px-5 pt-3">
        {(['all', 'missed', 'in', 'out'] as const).map((f) => (
          <button
            key={f}
            onClick={() => setFilter(f)}
            className={`px-3 py-1 rounded-full text-xs font-semibold ${filter === f ? 'bg-blue-100 text-blue-700' : 'bg-slate-100 text-slate-500 hover:bg-slate-200'}`}
          >
            {f === 'all' ? 'All' : f === 'missed' ? 'Missed' : f === 'in' ? 'Incoming' : 'Outgoing'}
          </button>
        ))}
        <div className="flex-1" />
        <button onClick={() => { void load(); }} title="Refresh" className="h-8 w-8 rounded-lg bg-slate-100 text-slate-500 hover:bg-slate-200 flex items-center justify-center">
          <RefreshCw className="h-3.5 w-3.5" />
        </button>
      </div>
      {!!notice && <div className="mx-4 sm:mx-5 mt-3 px-3 py-2 rounded-md bg-amber-100 text-amber-800 text-[13px] font-semibold">{notice}</div>}
      {!!error && <div className="mx-4 sm:mx-5 mt-3 text-sm text-red-600">{error}</div>}
      {calls === null ? (
        <div className="py-16 text-center text-slate-400 text-sm">Loading…</div>
      ) : rows.length === 0 ? (
        <div className="py-16 text-center text-slate-400 text-sm">No calls yet.</div>
      ) : (
        <ul className="mt-2 max-h-[calc(100dvh-260px)] overflow-y-auto">
          {rows.map((c) => {
            const DirIcon = c.missed ? PhoneMissed : c.direction === 'OUTGOING' ? PhoneOutgoing : PhoneIncoming;
            const dirColor = c.missed || (c.direction === 'OUTGOING' && c.status !== 'ENDED') ? 'text-red-600' : 'text-green-600';
            const what = c.status === 'ENDED' && c.durationSec != null
              ? fmtDur(c.durationSec)
              : c.missed ? 'Missed'
                : c.status === 'REJECTED' ? 'Declined'
                  : c.status === 'BUSY' ? 'Busy'
                    : c.status === 'UNAVAILABLE' ? 'Offline'
                      : c.status === 'MISSED' || c.status === 'CANCELLED' ? 'No answer'
                        : c.status === 'ENDED' ? 'Ended' : c.status === 'FAILED' ? 'Failed' : 'Calling';
            const name = c.isGroup && c.participants?.length ? c.participants.map((p) => p.username).join(', ') : c.peer.username;
            return (
              <li
                key={c.id}
                onClick={() => { void callBack(c.peer, c.media); }}
                title={`Call ${c.peer.username} back`}
                className="flex items-center gap-3 px-4 sm:px-5 py-2.5 border-b border-slate-100 last:border-0 cursor-pointer hover:bg-slate-50"
              >
                <Avatar id={c.peer.id} name={c.peer.username} />
                <div className="flex-1 min-w-0">
                  <div className={`font-semibold truncate ${c.missed ? 'text-red-600' : 'text-slate-800'}`}>{name}</div>
                  <div className="flex items-center gap-1.5 mt-0.5 text-[13px] text-slate-500">
                    <DirIcon className={`h-3.5 w-3.5 ${dirColor}`} />
                    {c.isGroup ? <Users className="h-3.5 w-3.5" /> : c.media === 'video' ? <Video className="h-3.5 w-3.5" /> : <Phone className="h-3.5 w-3.5" />}
                    <span className="truncate">
                      {c.isGroup ? 'Group · ' : ''}{c.direction === 'OUTGOING' ? 'Outgoing' : 'Incoming'} · {what}
                    </span>
                  </div>
                </div>
                <div className="flex flex-col items-end gap-1.5">
                  <span className="text-xs text-slate-500">{fmtWhen(c.createdAt)}</span>
                  {c.media === 'video' ? <Video className="h-[18px] w-[18px] text-blue-600" /> : <Phone className="h-[18px] w-[18px] text-green-600" />}
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
