import React, { useState, useEffect } from 'react';
import { apiRequest } from '../api/client.js';
import { X, Search, PlusCircle, RefreshCw, Trash2 } from 'lucide-react';

interface BlockedIpItem {
  id: number;
  ipAddress: string;
  reason?: string;
  blockedBy: number | null;
  isActive: boolean;
  createdAt: string;
  // Party = username tried on the auto-block ("-" when unknown); Added / Updated stamps.
  partyName?: string;
  addedBy?: string;
  updatedBy?: string;
  updatedAt?: string;
}

// Live prints 2025-07-20 03:09:35 (stored wall-clock value).
const stamp = (iso?: string) => (iso ? iso.slice(0, 19).replace('T', ' ') : '-');

export const AccessBlockPage: React.FC = () => {
  const [blockedList, setBlockedList] = useState<BlockedIpItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [searchTerm, setSearchTerm] = useState('');
  const [showModal, setShowModal] = useState(false);

  // Form State
  const [ipAddress, setIpAddress] = useState('');
  const [reason, setReason] = useState('Suspicious automated activity');

  const fetchBlocked = async () => {
    setLoading(true);
    try {
      const res = await apiRequest<BlockedIpItem[]>('/access');
      if (res.data) {
        setBlockedList(res.data);
      }
    } catch (err) {
      console.warn('Failed to load blocked IPs:', err);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchBlocked();
  }, []);

  // F2 Shortcut
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'F2') {
        e.preventDefault();
        setShowModal(true);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, []);

  const handleBlock = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!ipAddress.trim()) return;

    try {
      await apiRequest('/access', {
        method: 'POST',
        body: JSON.stringify({ ipAddress: ipAddress.trim(), reason }),
      });
      setShowModal(false);
      setIpAddress('');
      fetchBlocked();
    } catch (err: any) {
      alert(err.message || 'Failed to block IP');
    }
  };

  const handleUnblock = async (id: number) => {
    if (!window.confirm('Delete this blocked IP? It will be able to open the site again.')) return;
    try {
      await apiRequest(`/access/${id}`, { method: 'DELETE' });
      fetchBlocked();
    } catch (err: any) {
      alert(err.message || 'Unblock failed');
    }
  };

  const filteredIps = blockedList.filter(b =>
    b.ipAddress.includes(searchTerm) ||
    (b.partyName || '').toLowerCase().includes(searchTerm.toLowerCase()) ||
    (b.reason && b.reason.toLowerCase().includes(searchTerm.toLowerCase()))
  );

  return (
    <div className="min-h-full bg-[#eaedf2] p-2 sm:p-5 flex flex-col justify-between text-slate-800 select-none">
      <div className="bg-white rounded-lg shadow-sm border border-slate-200 overflow-hidden">
        {/* Phone (below md): title + count, a rounded search box, then Get Blocked IP and Add side by
            side — the same search and buttons as the bar below (shown from md up) */}
        <div className="md:hidden p-2.5 flex flex-col gap-2 border-b border-slate-200 bg-gradient-to-b from-white to-[#f7f9fc] text-xs">
          <div className="flex items-center justify-between">
            <span className="font-extrabold text-[17px] text-[#152847] tracking-tight">Access Block</span>
            <span className="font-mono text-[11px] text-slate-500">{filteredIps.length} blocked</span>
          </div>
          <div className="relative">
            <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-slate-500 pointer-events-none" />
            <input
              type="text"
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              placeholder="Search IP, party or reason..."
              className="w-full pl-9 pr-3 py-2.5 bg-[#f1f4fa] border border-slate-200 rounded-xl text-[13px] text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-200 focus:border-blue-400"
            />
          </div>
          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={fetchBlocked}
              disabled={loading}
              className="py-3 rounded-xl bg-[#152847] active:bg-[#0f1f38] text-white font-bold text-[12.5px] flex items-center justify-center gap-2 disabled:opacity-60"
            >
              <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
              {loading ? 'Loading...' : 'Get Blocked IP'}
            </button>
            <button
              type="button"
              onClick={() => setShowModal(true)}
              className="py-3 rounded-xl bg-gradient-to-b from-[#1f6fd6] to-[#1352ad] active:from-[#1354ab] active:to-[#0f4691] text-white font-bold text-[13px] shadow-md shadow-blue-900/20 flex items-center justify-center gap-2"
            >
              <PlusCircle className="w-4 h-4" />
              <span>Add (F2)</span>
            </button>
          </div>
        </div>

        {/* Subheader Filter Bar */}
        <div className="hidden md:flex p-3 sm:p-4 flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-slate-200">
          <div className="flex items-center gap-4">
            <span className="font-bold text-sm text-slate-700 mx-3">Access Block</span>
            <button
              type="button"
              onClick={fetchBlocked}
              disabled={loading}
              className="px-24 py-2 bg-[#1662c6] hover:bg-[#1354ab] text-white font-bold text-xs rounded-xs shadow-xs disabled:opacity-60"
            >
              {loading ? 'Loading...' : 'Get Blocked IP'}
            </button>
            <div className="flex items-center gap-2">
              <span className="text-xs text-slate-600 font-medium">Search</span>
              <input
                type="text"
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                placeholder=""
                className="w-48 sm:w-64 px-3 py-1.5 bg-[#fef08a] border border-amber-300 rounded text-xs font-semibold text-slate-900 focus:outline-none focus:ring-1 focus:ring-amber-500"
              />
            </div>
          </div>

          <button
            onClick={() => setShowModal(true)}
            className="px-5 py-2 bg-[#1662c6] hover:bg-[#1354ab] active:bg-[#0f4691] text-white font-bold text-xs rounded shadow transition-colors flex items-center justify-center gap-1.5 shrink-0"
          >
            <span>Add (F2)</span>
          </button>
        </div>

        {/* Phone: one card per blocked IP — the same data and the same Delete (unblock) */}
        <div className="md:hidden overflow-y-auto max-h-[calc(100dvh-230px)] min-h-[240px] bg-[#f4f6fa] p-2 flex flex-col gap-2">
          {filteredIps.length === 0 ? (
            <div className="py-8 text-center text-slate-400 text-xs">No blocked IP addresses currently active.</div>
          ) : filteredIps.map((b, idx) => (
            <div key={b.id} className="rounded-xl border border-slate-200 bg-white shadow-sm p-3 text-xs">
              <div className="flex items-start gap-2">
                <span className="mt-px h-5 min-w-7 px-1.5 rounded-md bg-[#152847] text-white text-[10px] font-bold font-mono flex items-center justify-center">{idx + 1}</span>
                <div className="flex-1 min-w-0">
                  <div className="font-mono font-extrabold text-[13.5px] text-slate-900 break-all">{b.ipAddress}</div>
                  <div className="mt-0.5 text-[10.5px] text-slate-500 uppercase">Party: <span className="font-bold text-slate-700">{b.partyName || '-'}</span></div>
                </div>
                <span className="shrink-0 px-2 py-1 rounded-md bg-[#fee2e2] text-[#b91c1c] text-[10px] font-bold uppercase">Blocked</span>
              </div>
              {b.reason && <div className="mt-2 rounded-lg bg-[#f1f4fa] px-2 py-1.5 text-[11px] text-slate-700">{b.reason}</div>}
              <div className="grid grid-cols-2 gap-1.5 mt-2">
                <div className="rounded-lg px-2 py-1.5 bg-[#f1f4fa] min-w-0">
                  <div className="text-[9.5px] text-slate-500">Added</div>
                  <div className="font-bold text-slate-700 uppercase truncate">{b.addedBy || 'SYSTEM'}</div>
                  <div className="font-mono text-[10px] text-slate-500">{stamp(b.createdAt)}</div>
                </div>
                <div className="rounded-lg px-2 py-1.5 bg-[#f1f4fa] min-w-0">
                  <div className="text-[9.5px] text-slate-500">Updated</div>
                  <div className="font-bold text-slate-700 uppercase truncate">{b.updatedBy || b.addedBy || 'SYSTEM'}</div>
                  <div className="font-mono text-[10px] text-slate-500">{stamp(b.updatedAt || b.createdAt)}</div>
                </div>
              </div>
              <div className="flex justify-end mt-2.5 pt-2.5 border-t border-slate-200/80">
                <button onClick={() => handleUnblock(b.id)}
                  className="inline-flex items-center gap-1 px-3.5 py-1.5 bg-[#00897b] hover:bg-[#00796b] text-white rounded-lg text-[11px] font-bold shadow-sm">
                  <Trash2 className="w-3 h-3" /> Delete
                </button>
              </div>
            </div>
          ))}
        </div>

        {/* Table */}
        <div className="hidden md:block overflow-x-auto">
          <table className="w-full text-left text-xs border-collapse">
            <thead>
              <tr className="bg-[#152847] text-white font-bold text-xs whitespace-nowrap">
                <th className="py-2.5 px-3 border-r border-[#223b63] w-14">Sr</th>
                <th className="py-2.5 px-3 border-r border-[#223b63] w-52">Party</th>
                <th className="py-2.5 px-3 border-r border-[#223b63] w-80">IP</th>
                <th className="py-2.5 px-3 border-r border-[#223b63] w-44 text-center">Added</th>
                <th className="py-2.5 px-3 border-r border-[#223b63] w-44 text-center">Updated</th>
                <th className="py-2.5 px-3">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 font-sans text-xs">
              {filteredIps.length === 0 ? (
                <tr>
                  <td colSpan={6} className="py-8 text-center text-slate-400">
                    No blocked IP addresses currently active.
                  </td>
                </tr>
              ) : (
                filteredIps.map((b, idx) => (
                  <tr key={b.id} className="even:bg-slate-50/60 hover:bg-slate-50 transition-colors" title={b.reason || undefined}>
                    <td className="py-2 px-3 font-semibold text-slate-700 border-r border-slate-100">{idx + 1}</td>
                    <td className="py-2 px-3 font-bold text-slate-700 uppercase border-r border-slate-100">{b.partyName || '-'}</td>
                    <td className="py-2 px-3 font-bold text-slate-700 border-r border-slate-100">{b.ipAddress}</td>
                    <td className="py-1.5 px-3 text-center border-r border-slate-100 leading-tight">
                      <div className="font-bold text-slate-700 uppercase">{b.addedBy || 'SYSTEM'}</div>
                      <div className="text-[10px] text-slate-500">{stamp(b.createdAt)}</div>
                    </td>
                    <td className="py-1.5 px-3 text-center border-r border-slate-100 leading-tight">
                      <div className="font-bold text-slate-700 uppercase">{b.updatedBy || b.addedBy || 'SYSTEM'}</div>
                      <div className="text-[10px] text-slate-500">{stamp(b.updatedAt || b.createdAt)}</div>
                    </td>
                    <td className="py-2 px-3">
                      <button
                        onClick={() => handleUnblock(b.id)}
                        className="px-3 py-1 bg-[#00897b] hover:bg-[#00796b] text-white rounded-xs text-[10px] font-bold shadow-sm"
                      >
                        Delete
                      </button>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
            <tfoot>
              <tr className="bg-[#152847] text-white font-bold text-xs">
                <th className="py-2.5 px-3 border-r border-[#223b63]">Sr</th>
                <th className="py-2.5 px-3 border-r border-[#223b63]">Party</th>
                <th className="py-2.5 px-3 border-r border-[#223b63]">IP</th>
                <th className="py-2.5 px-3 border-r border-[#223b63] text-center">Added</th>
                <th className="py-2.5 px-3 border-r border-[#223b63] text-center">Updated</th>
                <th className="py-2.5 px-3">Action</th>
              </tr>
            </tfoot>
          </table>
        </div>

        <div className="p-3 bg-slate-50 border-t border-slate-200 text-slate-500 text-xs font-semibold">
          Need Help?
        </div>
      </div>

      {/* Block IP Modal */}
      {showModal && (
        <div className="fixed inset-0 bg-black/60 backdrop-blur-xs flex items-center justify-center p-4 z-50">
          <div className="bg-white rounded-lg shadow-2xl max-w-md w-full overflow-hidden border border-slate-300">
            <div className="bg-[#1b2b48] text-white px-5 py-3 flex items-center justify-between">
              <h2 className="text-base font-bold tracking-wide">Block Client IP Address</h2>
              <button
                type="button"
                onClick={() => setShowModal(false)}
                className="text-white hover:text-slate-300 transition-colors p-1"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <form onSubmit={handleBlock} className="p-5 space-y-3.5 text-xs">
              <div>
                <label className="block text-slate-700 font-semibold mb-1">IP Address (IPv4 / IPv6)</label>
                <input
                  type="text"
                  required
                  value={ipAddress}
                  onChange={(e) => setIpAddress(e.target.value)}
                  placeholder="e.g. 157.49.37.106"
                  className="w-full px-3 py-1.5 bg-[#fef08a] border border-amber-300 rounded font-mono font-bold text-slate-900 text-xs focus:outline-none"
                />
              </div>

              <div>
                <label className="block text-slate-700 font-semibold mb-1">Block Reason</label>
                <input
                  type="text"
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                  placeholder="e.g. DDOS or unauthorized bot"
                  className="w-full px-3 py-1.5 bg-white border border-slate-300 rounded text-slate-800 text-xs"
                />
              </div>

              <div className="flex justify-end items-center gap-3 pt-4 border-t border-slate-100">
                <button
                  type="submit"
                  className="px-6 py-2 bg-rose-600 hover:bg-rose-700 text-white font-bold rounded text-xs transition-colors shadow-sm"
                >
                  Block IP
                </button>
                <button
                  type="button"
                  onClick={() => setShowModal(false)}
                  className="px-4 py-2 text-slate-600 hover:text-slate-900 font-bold text-xs"
                >
                  Close
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
