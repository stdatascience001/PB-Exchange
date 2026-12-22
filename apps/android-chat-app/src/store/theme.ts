import { create } from 'zustand';
import { applyTheme, ThemeMode } from '../theme';
import { storage } from '../utils/storage';

// Light / Dark mode (Profile → Appearance), kept on the device so the app opens in the mode chosen.
const THEME_KEY = 'pbchat_theme';

interface ThemeState {
  mode: ThemeMode;
  hydrate: () => Promise<void>;
  setMode: (mode: ThemeMode) => Promise<void>;
}

export const useThemeMode = create<ThemeState>((set) => ({
  mode: 'light',

  hydrate: async () => {
    try {
      const saved = await storage.get(THEME_KEY);
      if (saved === 'dark' || saved === 'light') {
        applyTheme(saved);
        set({ mode: saved });
      }
    } catch { /* stays light */ }
  },

  setMode: async (mode) => {
    applyTheme(mode);
    set({ mode });
    await storage.set(THEME_KEY, mode).catch(() => undefined);
  },
}));
