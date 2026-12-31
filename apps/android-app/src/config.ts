import { Platform } from 'react-native';

// Backend base URL — the same /api/v1 the web app calls (EXPO_PUBLIC_API_URL in .env).
// Web build: the dev server forwards /api to that API (metro.config.js), so the browser calls its
// own origin and the API's CORS setting doesn't block it.
const raw = process.env.EXPO_PUBLIC_API_URL || 'https://punjabking.supremetechnologiesindia.com/api/v1';

const apiPath = (() => {
  try { return new URL(raw).pathname.replace(/\/+$/, '') || '/api/v1'; } catch { return '/api/v1'; }
})();

export const API_URL = Platform.OS === 'web' ? apiPath : raw.replace(/\/+$/, '');

// Dashboard refresh when the live stream is not connected
export const DASHBOARD_POLL_MS = 10000;

// Admin chat live updates (WebSocket): always the API's own address — the web build's /api proxy
// (metro.config.js) does not pass WebSocket connections on
export const WS_URL = raw.replace(/\/+$/, '').replace(/^http/, 'ws');
// Voice / photo links of the chat (signed /chat-media/... paths) opened outside the app
export const API_FULL_URL = raw.replace(/\/+$/, '');
// Admin chat refresh: every 15 s while the live connection is down, once a minute while it is up
export const CHAT_POLL_MS = 15000;
export const CHAT_LIVE_POLL_MS = 60000;
// Chat tab → "User Chats" (chat with the chat-app users): hidden for now. false = the tab, its live
// connection and the unread badge on the Chat tab are off; true brings them back as they were.
export const SHOW_USER_CHATS = false;
