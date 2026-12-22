import type { ChatBatch } from '../api/types';

export type TabParamList = {
  Home: undefined;
  // editBatch: a PENDING entry opened from My Entries → Edit (its numbers are loaded to change)
  AddNumber: { shiftId?: number; editBatch?: ChatBatch } | undefined;
  MyEntries: undefined;
  // threadOpen: a conversation is open (the tab bar is hidden then)
  Chat: { threadOpen?: boolean } | undefined;
  Profile: undefined;
};

export type RootStackParamList = {
  Login: undefined;
  ForceChangePassword: undefined;
  Main: undefined;
  ChangePassword: undefined;
  NotificationSettings: undefined;
};
