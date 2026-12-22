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
  // Reply: the message this one answers (short copy)
  replyTo?: ChatReplyRef | null;
  // Voice message: kind 'voice' and a signed link to play it (body is "🎤 Voice message")
  kind?: 'text' | 'voice' | 'image';
  voice?: { url: string; durationMs: number } | null;
  // Photo message: kind 'image' and a signed link to the picture (body is "📷 Photo")
  image?: { url: string; width: number | null; height: number | null } | null;
}

export interface ChatReplyRef {
  id: number;
  sender: 'USER' | 'ADMIN';
  senderName: string;
  body: string;
  deleted: boolean;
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

// Profile → Notifications (saved on the server, so they follow the user to another phone)
export interface NotificationSettings {
  enabled: boolean;
  mobilePush: boolean;
  desktop: boolean;
  messages: boolean;
  entries: boolean;
  results: boolean;
  sound: boolean;
  preview: boolean;
  muteAdmin: boolean;
  muteResult: boolean;
  dndEnabled: boolean;
  dndFrom: string; // HH:MM, India time
  dndTo: string;
}
