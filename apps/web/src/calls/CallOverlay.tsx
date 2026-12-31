import React, { useEffect, useRef, useState } from 'react';
import {
  Mic, MicOff, Phone, PhoneOff, UserPlus, Users, Video, VideoOff, X,
} from 'lucide-react';
import {
  MAX_CALL_PEOPLE, acceptCall, addToCall, fmtDur, hangUp, loadCallUsers, rejectCall, toggleCamera, toggleMute, useCalls,
  type CallMember, type CallUser,
} from './callStore.js';

// The call screen of the CRM (calling / incoming / in call), over any page. Mounted once in App
// while a Developer / Super Admin / Admin is signed in. 1-to-1: the other person big, my camera
// small; 3–4 people: a grid of everyone (video or initials + status) and an Add button.

const TONES = [
  'bg-orange-100 text-orange-700', 'bg-blue-100 text-blue-700', 'bg-pink-100 text-pink-700',
  'bg-green-100 text-green-700', 'bg-violet-100 text-violet-700', 'bg-sky-100 text-sky-700',
];
export const initials = (name: string) => {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  const s = parts.length > 1 ? parts[0][0] + parts[1][0] : name.replace(/[^A-Za-z0-9]/g, '').slice(0, 2);
  return (s || '?').toUpperCase();
};
const tone = (id: number) => TONES[Math.abs(id) % TONES.length];
export const roleLabel = (r: string) => (r === 'SUPER ADMIN' ? 'Super Admin' : r === 'DEVELOPER' ? 'Developer' : r === 'ADMIN' ? 'Admin' : r);

export function Avatar({ id, name, dot, size = 'md' }: { id: number; name: string; dot?: 'on' | 'off' | 'busy'; size?: 'md' | 'lg' | 'xl' }) {
  const box = size === 'xl' ? 'h-28 w-28 text-4xl' : size === 'lg' ? 'h-16 w-16 text-2xl' : 'h-11 w-11 text-[15px]';
  return (
    <div className="relative shrink-0">
      <div className={`${box} ${tone(id)} rounded-full flex items-center justify-center font-semibold`}>{initials(name)}</div>
      {dot && (
        <span className={`absolute right-0 bottom-0 h-3 w-3 rounded-full border-2 border-white ${dot === 'busy' ? 'bg-amber-500' : dot === 'on' ? 'bg-emerald-500' : 'bg-slate-300'}`} />
      )}
    </div>
  );
}

function VideoView({ stream, mirror, className, fit = 'cover' }: { stream: MediaStream | null; mirror?: boolean; className?: string; fit?: 'cover' | 'contain' }) {
  const ref = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    if (ref.current && ref.current.srcObject !== stream) ref.current.srcObject = stream;
  }, [stream]);
  if (!stream) return null;
  // always muted: the sound plays through AudioSink (also while the other camera is off)
  return (
    <video
      ref={ref} autoPlay playsInline muted
      className={`${className || ''} bg-black`}
      style={{ objectFit: fit, transform: mirror ? 'scaleX(-1)' : undefined }}
    />
  );
}

function AudioSink({ stream }: { stream: MediaStream | null }) {
  const ref = useRef<HTMLAudioElement>(null);
  useEffect(() => {
    if (ref.current && ref.current.srcObject !== stream) ref.current.srcObject = stream;
  }, [stream]);
  if (!stream) return null;
  return <audio ref={ref} autoPlay />;
}

function Timer({ since }: { since: number }) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  return <div className="text-slate-200 text-base mt-3 tabular-nums">{fmtDur(Math.max(0, Math.floor((now - since) / 1000)))}</div>;
}

function RoundBtn({ icon, label, onClick, on, danger, big, green }: {
  icon: React.ReactNode; label: string; onClick: () => void; on?: boolean; danger?: boolean; big?: boolean; green?: boolean;
}) {
  const color = danger ? 'bg-red-600 hover:bg-red-700 text-white'
    : green ? 'bg-green-600 hover:bg-green-700 text-white'
      : on ? 'bg-white text-[#1b2b48]' : 'bg-white/15 hover:bg-white/25 text-white';
  return (
    <div className="flex flex-col items-center gap-1.5">
      <button onClick={onClick} title={label} className={`${big ? 'h-16 w-16' : 'h-14 w-14'} rounded-full flex items-center justify-center transition-colors ${color}`}>
        {icon}
      </button>
      <span className="text-xs text-slate-200">{label}</span>
    </div>
  );
}

function Tile({ id, name, stream, video, label, mirror, muted }: {
  id: number; name: string; stream: MediaStream | null; video: boolean; label: string; mirror?: boolean; muted?: boolean;
}) {
  return (
    <div className="relative h-full w-full rounded-2xl overflow-hidden bg-[#1e2a44] flex items-center justify-center">
      {video && stream ? (
        <VideoView stream={stream} mirror={mirror} className="absolute inset-0 h-full w-full" />
      ) : (
        <Avatar id={id} name={name} size="lg" />
      )}
      <div className="absolute left-3 bottom-2.5 right-3 flex items-center gap-1">
        <span className="text-white text-[13px] font-bold truncate drop-shadow">{name}</span>
        {muted && <MicOff className="h-3.5 w-3.5 text-red-300" />}
      </div>
      {!!label && (
        <span className="absolute top-2.5 left-1/2 -translate-x-1/2 text-xs text-slate-100 bg-black/45 px-2.5 py-0.5 rounded-full whitespace-nowrap">{label}</span>
      )}
    </div>
  );
}

function AddPeople({ onClose }: { onClose: () => void }) {
  const call = useCalls((s) => s.call);
  const users = useCalls((s) => s.users);
  const presence = useCalls((s) => s.presence);
  const [msg, setMsg] = useState('');
  useEffect(() => { void loadCallUsers(); }, []);
  if (!call) return null;
  const inCall = new Set(Object.keys(call.members).map(Number));
  const room = MAX_CALL_PEOPLE - 1 - inCall.size;
  const list = users
    .filter((u) => !inCall.has(u.id))
    .map((u) => ({ ...u, ...(presence[u.id] || {}) }))
    .sort((a, b) => Number(b.online && !b.busy) - Number(a.online && !a.busy) || a.username.localeCompare(b.username));
  const add = (u: CallUser) => {
    if (!u.online) { setMsg(`${u.username} is offline`); return; }
    if (u.busy) { setMsg(`${u.username} is on another call`); return; }
    const err = addToCall(u);
    if (err) { setMsg(err); return; }
    onClose();
  };
  return (
    <div className="absolute inset-0 z-10 bg-black/50 flex items-end sm:items-center justify-center" onClick={onClose}>
      <div className="bg-white w-full sm:max-w-md rounded-t-2xl sm:rounded-2xl pt-4 pb-3 shadow-2xl" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between px-5">
          <h2 className="text-lg font-bold text-slate-800">Add people</h2>
          <button onClick={onClose} className="text-slate-400 hover:text-slate-600"><X className="h-5 w-5" /></button>
        </div>
        <p className="text-[13px] text-slate-500 px-5 mt-1 mb-2">
          {room > 0 ? `You can add ${room} more ${room === 1 ? 'person' : 'people'} (up to ${MAX_CALL_PEOPLE} in a call)` : `The call is full (${MAX_CALL_PEOPLE} people)`}
        </p>
        {!!msg && <div className="mx-5 mb-2 px-3 py-2 rounded-md bg-amber-100 text-amber-800 text-[13px] font-semibold">{msg}</div>}
        <ul className="max-h-[380px] overflow-y-auto">
          {room > 0 && list.length === 0 && <li className="py-10 text-center text-slate-400 text-sm">No one else to add.</li>}
          {room > 0 && list.map((u) => {
            const can = u.online && !u.busy;
            return (
              <li key={u.id} onClick={() => add(u)} className={`flex items-center gap-3 px-5 py-2.5 border-b border-slate-100 cursor-pointer hover:bg-slate-50 ${can ? '' : 'opacity-50'}`}>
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
                <UserPlus className={`h-5 w-5 ${can ? 'text-green-600' : 'text-slate-300'}`} />
              </li>
            );
          })}
        </ul>
      </div>
    </div>
  );
}

const memberLabel = (m: CallMember) =>
  m.state === 'RINGING' ? 'Ringing…' : m.link === 'lost' ? 'Connection lost' : m.link !== 'connected' ? 'Connecting…' : m.camOff ? 'Camera off' : '';

export function CallOverlay() {
  const call = useCalls((s) => s.call);
  const [adding, setAdding] = useState(false);
  useEffect(() => { if (!call || call.phase === 'ended') setAdding(false); }, [call?.phase, call]);
  if (!call) return null;
  const video = call.media === 'video';
  const others = Object.values(call.members);
  const joinedOthers = others.filter((m) => m.state === 'JOINED');
  const active = call.phase === 'outgoing' || call.phase === 'connecting' || call.phase === 'connected';
  const grid = active && call.phase !== 'outgoing' && others.length > 1;
  const one = others[0];
  const showRemote = !grid && video && !!one?.stream && !one.camOff && call.phase !== 'ended';
  const showLocal = video && !!call.localStream && !call.camOff && call.phase !== 'ended';
  const localBig = !grid && showLocal && !showRemote && (call.phase === 'outgoing' || call.phase === 'connecting');
  const canAdd = (call.phase === 'connected' || call.phase === 'connecting')
    && others.length + 1 < MAX_CALL_PEOPLE && joinedOthers.length > 0;
  const headName = call.isGroup && call.phase === 'incoming'
    ? call.peer.username
    : grid ? `Group call · ${joinedOthers.length + 1} people` : (one?.username || call.peer.username);
  const groupWith = call.isGroup && call.phase === 'incoming' && others.length > 1
    ? `with ${others.filter((m) => m.id !== call.peer.id).map((m) => m.username).join(', ')}` : '';
  const total = others.length + 1;
  const status = call.phase === 'connected' && call.connectedAt && !call.statusText
    ? <Timer since={call.connectedAt} />
    : <div className={`text-base mt-3 ${call.phase === 'ended' ? 'text-red-300 font-semibold' : 'text-slate-200'}`}>{call.statusText}</div>;

  return (
    <div className="fixed inset-0 z-[200] bg-[#0b1730] text-white flex flex-col select-none">
      {showRemote && <VideoView stream={one.stream} className="absolute inset-0 h-full w-full" fit="contain" />}
      {localBig && <VideoView stream={call.localStream} mirror className="absolute inset-0 h-full w-full opacity-55" />}
      {joinedOthers.map((m) => (m.stream ? <AudioSink key={`a${m.id}`} stream={m.stream} /> : null))}

      {grid ? (
        <>
          <div className="relative text-center pt-5 pb-2 px-4">
            <div className="text-lg font-bold truncate">{headName}</div>
            {status}
          </div>
          <div className="relative flex-1 grid grid-cols-2 auto-rows-fr gap-2 px-3 pb-40 sm:px-8 max-w-6xl w-full mx-auto">
            {others.map((m, i) => (
              <div key={m.id} className={total % 2 === 1 && i === 0 ? 'col-span-2' : ''}>
                <Tile id={m.id} name={m.username} stream={m.stream} video={video && !m.camOff && m.state === 'JOINED'} label={memberLabel(m)} />
              </div>
            ))}
            <div>
              <Tile id={-1} name="You" stream={call.localStream} video={showLocal} mirror label={call.camOff ? 'Camera off' : ''} muted={call.muted} />
            </div>
          </div>
        </>
      ) : (
        <div className="relative flex flex-col items-center pt-16 px-6 text-center [text-shadow:0_1px_6px_rgba(0,0,0,0.6)]">
          {!showRemote && (
            <div className="mb-5">
              {call.isGroup && call.phase === 'incoming'
                ? <div className="h-28 w-28 rounded-full bg-violet-100 text-violet-700 flex items-center justify-center"><Users className="h-14 w-14" /></div>
                : <Avatar id={call.peer.id} name={one?.username || call.peer.username} size="xl" />}
            </div>
          )}
          <div className="text-[26px] font-bold truncate max-w-full">{headName}</div>
          <div className="text-sm text-blue-200 mt-1">
            {call.isGroup && call.phase === 'incoming' ? 'is inviting you to a group call' : `${roleLabel(one?.role || call.peer.role)} · ${video ? 'Video call' : 'Audio call'}`}
          </div>
          {!!groupWith && <div className="text-[13px] text-blue-200 mt-1.5">{groupWith}</div>}
          {status}
          {video && one?.camOff && call.phase === 'connected' && <div className="text-[13px] text-blue-200 mt-1.5">Camera is off</div>}
        </div>
      )}

      {/* my camera (small), 1-to-1 */}
      {!grid && showLocal && !localBig && (
        <div className="absolute right-4 top-4 w-40 h-28 sm:w-56 sm:h-40 rounded-xl overflow-hidden border-2 border-white/60 bg-black">
          <VideoView stream={call.localStream} mirror className="h-full w-full" />
        </div>
      )}

      {!!call.notice && (
        <div className={`absolute left-1/2 -translate-x-1/2 ${grid ? 'top-20' : 'top-72'} bg-slate-900/85 text-white text-[13px] font-semibold px-4 py-1.5 rounded-full`}>
          {call.notice}
        </div>
      )}

      {/* buttons */}
      <div className="absolute left-0 right-0 bottom-0 pb-8 flex flex-col items-center gap-5">
        {call.phase === 'incoming' && (
          <div className="flex items-center justify-center gap-20">
            <RoundBtn icon={<PhoneOff className="h-7 w-7" />} label="Decline" danger big onClick={rejectCall} />
            <RoundBtn icon={video ? <Video className="h-7 w-7" /> : <Phone className="h-7 w-7" />} label={call.isGroup ? 'Join' : 'Accept'} green big onClick={() => { void acceptCall(); }} />
          </div>
        )}
        {active && (
          <>
            <div className="flex items-center justify-center gap-4 flex-wrap px-3">
              <RoundBtn icon={call.muted ? <MicOff className="h-6 w-6" /> : <Mic className="h-6 w-6" />} label={call.muted ? 'Unmute' : 'Mute'} on={call.muted} onClick={toggleMute} />
              {video && (
                <RoundBtn icon={call.camOff ? <VideoOff className="h-6 w-6" /> : <Video className="h-6 w-6" />} label={call.camOff ? 'Camera on' : 'Camera off'} on={call.camOff} onClick={toggleCamera} />
              )}
              {canAdd && <RoundBtn icon={<UserPlus className="h-6 w-6" />} label="Add" onClick={() => setAdding(true)} />}
            </div>
            <RoundBtn
              icon={<PhoneOff className="h-7 w-7" />}
              label={call.phase === 'outgoing' ? 'Cancel' : call.isGroup && joinedOthers.length > 1 ? 'Leave' : 'End'}
              danger big onClick={() => hangUp()}
            />
          </>
        )}
      </div>
      {adding && <AddPeople onClose={() => setAdding(false)} />}
    </div>
  );
}
