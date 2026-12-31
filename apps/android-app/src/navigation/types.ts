// Route params of the app's stacks

export type RootStackParamList = {
  Login: undefined;
  Main: undefined;
  StaffWorking: undefined;
  Profile: undefined;
  Ledgers: undefined;
  AddLedger: undefined;
  UpdateLedger: { id: number };
  AgentGroups: undefined;
  UpdateAgentGroup: { id: number; agentName: string; mainAgentName?: string; parentAgentName?: string };
  Vouchers: { type: 'JOURNAL' | 'LIMIT' };
  VoucherAudit: undefined;
  Staffs: undefined;
  AddStaff: undefined;
  UpdateStaff: { staff: import('../api/types').Staff };
  Shifts: undefined;
  AddShift: { shift?: import('../api/types').Shift } | undefined;
  UpdateShift: { shift: import('../api/types').Shift };
  Transactions: { shiftId: number; shiftName?: string; date?: string };
  DailyReport: undefined;
  AllShiftReport: undefined;
  ProfitLoss: undefined;
  AdminCash: undefined;
  Outstanding: undefined;
  VoucherReport: undefined;
  CashAgentReport: undefined;
  PaidVapsi: undefined;
  PaidHp: undefined;
  SalaryRegister: undefined;
  LimitBalance: undefined;
  ResultReport: undefined;
  CashReportDetails: { ledgerId: number; name: string; from: string; to: string };
  AgentOutstanding: undefined;
  ShiftTransactions: { shiftId: number; shiftName: string; date: string; declared?: boolean };
  Jantri: { shiftId: number; shiftName: string; date: string; net: boolean };
  ProfitLossShift: { shiftId: number; title: string; from: string; to: string };
  Prediction: undefined;
  Productivity: undefined;
  // Chat tab → User Chats → one user's conversation (Developer / Super Admin / Admin)
  AdminChat: { ledgerId: number; partyName: string; userName: string };
  // header name → the user's details, Delete chat
  AdminChatUser: { ledgerId: number; partyName: string };
  // Chat tab → WhatsApp: one CRM WhatsApp group / chat
  WhatsAppChat: { jid: string; subject: string; isGroup: boolean; avatarUrl: string | null };
};

export type TabParamList = {
  Dashboard: undefined;
  Master: undefined;
  Report: undefined;
  Chat: undefined;
};
