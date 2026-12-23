import { Platform } from 'react-native';

// Backend base URL — the same PB Exchange API (/api/v1), set in .env as EXPO_PUBLIC_API_URL.
// From a phone use the PC's LAN IP for a local API (not localhost); the Android emulator uses
// http://10.0.2.2:4000/api/v1.
const raw = process.env.EXPO_PUBLIC_API_URL || 'https://punjabking.supremetechnologiesindia.com/api/v1';

export const API_URL = raw.replace(/\/+$/, '');
export const IS_WEB = Platform.OS === 'web';

// Refresh timers used when the live stream is not connected (and as a safety net)
export const SHIFTS_POLL_MS = 30000;
export const ENTRIES_POLL_MS = 20000;
export const MESSAGES_POLL_MS = 15000;
// While the live stream is connected, messages come through it right away: the timers above only
// run as a slow safety net
export const LIVE_POLL_MS = 60000;
