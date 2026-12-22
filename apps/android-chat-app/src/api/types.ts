// Shapes returned by the chat API (apps/api/src/modules/chat)

export interface ApiEnvelope<T> {
  success: boolean;
  message?: string;
  data?: T;
  error?: { code?: string; message?: string };
}

export interface ChatProfile {
  ledgerId: number;
  partyName: string;
  userName: string;
  isLocked: boolean;
  mustChangePassword: boolean;
}

export interface LoginResult {
  user: ChatProfile;
  accessToken: string;
  refreshToken: string;
  expiresIn: string;
}

export interface ChatShift {
  id: number;
  name: string;
  businessDate: string; // YYYY-MM-DD (the shift's own date)
  openTime: string | null;
  closeTime: string | null;
  closeAt: string | null;
  timeRemainingSeconds: number;
  isOpen: boolean;
  reason: string | null;
  // This party's own entries in the shift for its date (rejected / cancelled not counted)
  myPending?: number;
  myAccepted?: number;
  myCount?: number;
}

export type EntryType = 'DARA' | 'HARUF_ANDAR' | 'HARUF_BAHAR';

export interface ChatEntry {
  entryType: EntryType;
  numberValue: string;
  amount: number;
}

export interface ChatBatch {
  id: number;
  shiftId: number;
  shiftName: string;
  businessDate: string;
  totalAmount: number;
  entryCount: number;
  status: 'PENDING' | 'PROCESSING' | 'ACCEPTED' | 'REJECTED' | 'CANCELLED';
  note: string | null;
  rejectReason: string | null;
  slipNumber: string | null;
  actionAt: string | null;
  createdAt: string;
  editCount?: number;
  editedAt?: string | null;
  entries: ChatEntry[];
}

export interface ChatMessage {
  id: number;
  sender: 'USER' | 'ADMIN';
  senderName: string;
  body: string;
  createdAt: string;
  readAt: string | null;
  // set when the user edited / deleted its message (allowed until an admin has read it)
  editedAt?: string | null;
  deletedAt?: string | null;
}

// The app's two conversations: chat with the admins, and the declared results
export type ChatThread = 'admin' | 'result';

export interface ChatThreadSummary {
  thread: ChatThread;
  name: string;
  unread: number;
  last: { sender: 'USER' | 'ADMIN'; body: string; createdAt: string; readAt: string | null } | null;
  results: Array<{ shift: string; number: string }>;
}
