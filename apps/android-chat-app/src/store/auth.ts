import { create } from 'zustand';
import { apiRequest, setTokenHooks } from '../api/client';
import type { ChatProfile, LoginResult } from '../api/types';
import { storage } from '../utils/storage';

// Signed-in chat session (the ledger), kept in the device's secure storage so the app opens
// signed in until logout, a login on another device, or the admin closing it.
const ACCESS_KEY = 'pbchat_access';
const REFRESH_KEY = 'pbchat_refresh';
const USER_KEY = 'pbchat_user';

interface AuthState {
  ready: boolean;
  accessToken: string | null;
  refreshToken: string | null;
  user: ChatProfile | null;
  endedReason: string | null;
  hydrate: () => Promise<void>;
  login: (userName: string, password: string, device?: string) => Promise<void>;
  saveSession: (r: LoginResult) => Promise<void>;
  setUser: (u: ChatProfile) => Promise<void>;
  logout: (reason?: string | null, callServer?: boolean) => Promise<void>;
  clearEndedReason: () => void;
}

export const useAuth = create<AuthState>((set, get) => ({
  ready: false,
  accessToken: null,
  refreshToken: null,
  user: null,
  endedReason: null,

  hydrate: async () => {
    try {
      const [accessToken, refreshToken, userJson] = await Promise.all([
        storage.get(ACCESS_KEY), storage.get(REFRESH_KEY), storage.get(USER_KEY),
      ]);
      const user = userJson ? (JSON.parse(userJson) as ChatProfile) : null;
      const ok = !!(refreshToken && user);
      set({ accessToken: ok ? accessToken : null, refreshToken: ok ? refreshToken : null, user: ok ? user : null, ready: true });
    } catch {
      set({ accessToken: null, refreshToken: null, user: null, ready: true });
    }
  },

  saveSession: async (r) => {
    await Promise.all([
      storage.set(ACCESS_KEY, r.accessToken),
      storage.set(REFRESH_KEY, r.refreshToken),
      storage.set(USER_KEY, JSON.stringify(r.user)),
    ]);
    set({ accessToken: r.accessToken, refreshToken: r.refreshToken, user: r.user, endedReason: null });
  },

  setUser: async (u) => {
    await storage.set(USER_KEY, JSON.stringify(u));
    set({ user: u });
  },

  login: async (userName, password, device) => {
    const res = await apiRequest<LoginResult>('/chat-auth/login', {
      method: 'POST',
      auth: false,
      body: { userName: userName.trim(), password, device },
    });
    if (!res.data?.accessToken) throw new Error(res.message || 'Login failed');
    await get().saveSession(res.data);
  },

  logout: async (reason = null, callServer = false) => {
    if (callServer && get().accessToken) {
      await apiRequest('/chat-auth/logout', { method: 'POST' }).catch(() => undefined);
    }
    await Promise.all([
      storage.remove(ACCESS_KEY).catch(() => undefined),
      storage.remove(REFRESH_KEY).catch(() => undefined),
      storage.remove(USER_KEY).catch(() => undefined),
    ]);
    set({ accessToken: null, refreshToken: null, user: null, endedReason: reason });
  },

  clearEndedReason: () => set({ endedReason: null }),
}));

setTokenHooks({
  getAccess: () => useAuth.getState().accessToken,
  getRefresh: () => useAuth.getState().refreshToken,
  onRefreshed: (r) => useAuth.getState().saveSession(r),
  onSessionEnd: ({ message }) => {
    if (useAuth.getState().refreshToken || useAuth.getState().accessToken) void useAuth.getState().logout(message);
  },
});
