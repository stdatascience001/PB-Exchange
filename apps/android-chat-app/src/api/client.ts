import { API_URL } from '../config';
import type { ApiEnvelope, LoginResult } from './types';

// JSON client for the chat API. Every call carries the chat access token; when it has run out
// (TOKEN_EXPIRED) the refresh token gets a new one once and the call is repeated. A session that
// is over (logged in on another device, disabled, reset by the admin) signs the app out.

export class ApiError extends Error {
  code?: string;
  status: number;
  constructor(message: string, status: number, code?: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

interface TokenHooks {
  getAccess: () => string | null;
  getRefresh: () => string | null;
  // new tokens from /chat-auth/refresh (saved by the auth store)
  onRefreshed: (r: LoginResult) => Promise<void> | void;
  // the session is over — sign out and show why
  onSessionEnd: (reason: { code?: string; message: string }) => void;
}

let hooks: TokenHooks = {
  getAccess: () => null,
  getRefresh: () => null,
  onRefreshed: () => undefined,
  onSessionEnd: () => undefined,
};
export const setTokenHooks = (h: TokenHooks) => { hooks = h; };

const SESSION_END_CODES = new Set(['SESSION_REPLACED', 'SESSION_EXPIRED', 'CHAT_DISABLED', 'UNAUTHORIZED', 'IP_BLOCKED']);

async function rawRequest<T>(endpoint: string, method: string, body: unknown, token: string | null): Promise<{ res: Response; json: ApiEnvelope<T> | null }> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json', Accept: 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  let res: Response;
  try {
    res = await fetch(`${API_URL}${endpoint}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new ApiError('Unable to reach the server. Check your internet connection.', 0, 'NETWORK');
  }
  let json: ApiEnvelope<T> | null = null;
  try { json = (await res.json()) as ApiEnvelope<T>; } catch { json = null; }
  return { res, json };
}

// One refresh at a time, shared by every call that found its token expired
let refreshing: Promise<boolean> | null = null;
export function refreshSession(): Promise<boolean> {
  if (!refreshing) {
    refreshing = (async () => {
      const refreshToken = hooks.getRefresh();
      if (!refreshToken) return false;
      const { res, json } = await rawRequest<LoginResult>('/chat-auth/refresh', 'POST', { refreshToken }, null);
      if (!res.ok || !json?.data?.accessToken) {
        const code = json?.error?.code;
        hooks.onSessionEnd({ code, message: json?.error?.message || 'Your login session has expired. Please log in again.' });
        return false;
      }
      await hooks.onRefreshed(json.data);
      return true;
    })().finally(() => { refreshing = null; });
  }
  return refreshing;
}

export async function apiRequest<T>(
  endpoint: string,
  options: { method?: string; body?: unknown; auth?: boolean } = {},
): Promise<ApiEnvelope<T>> {
  const method = options.method || 'GET';
  const useAuth = options.auth !== false;
  let token = useAuth ? hooks.getAccess() : null;
  let { res, json } = await rawRequest<T>(endpoint, method, options.body, token);

  if (useAuth && token && res.status === 401 && json?.error?.code === 'TOKEN_EXPIRED') {
    if (await refreshSession()) {
      token = hooks.getAccess();
      ({ res, json } = await rawRequest<T>(endpoint, method, options.body, token));
    }
  }

  if (!res.ok || (json && json.success === false)) {
    const message = json?.error?.message || json?.message || `Request failed (${res.status})`;
    const code = json?.error?.code;
    if (useAuth && token && res.status === 401 && code !== 'TOKEN_EXPIRED' && (!code || SESSION_END_CODES.has(code))) {
      hooks.onSessionEnd({ code, message });
    }
    throw new ApiError(message, res.status, code);
  }
  return json || { success: true };
}

export const errorMessage = (err: unknown, fallback = 'Something went wrong'): string =>
  (err instanceof Error && err.message) ? err.message : fallback;
