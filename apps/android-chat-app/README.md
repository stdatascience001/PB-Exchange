# PB Chat — chat app for parties (Android)

React Native + Expo (SDK 52, TypeScript strict). A separate app from `apps/android-app` (the
staff app, unchanged). Its users are the **ledgers (parties)**: they log in with the ledger's
**User Name** and password, send numbers for an open shift, and chat with the admins. An admin
accepts each entry on the website, and it becomes a normal slip.

## Screens

| Tab | What it does | API |
|---|---|---|
| Login | Ledger User Name + password | `POST /chat-auth/login` |
| (first login) Change Password | Forced while the ledger is on the default password `123456` | `POST /chat-auth/change-password` |
| Home | Shifts with their date, OPEN / closed, time left | `GET /chat/shifts`, `GET /chat-auth/me` |
| Add Number | Shift → Dara (00–99) / Andar / Bahar (0–9) + amount → Send | `POST /chat/entries` |
| My Entries | Pending / Accepted / Rejected (with reason), cancel a pending one | `GET /chat/entries`, `POST /chat/entries/:id/cancel` |
| Chat | Messages with the admins, unread badge | `GET/POST /chat/messages` |
| Profile | Party, User Name, Change Password, Logout | |

Live updates: `GET /chat/stream` (SSE, Redis pub/sub on the API), plus refresh timers. Push
notifications (entry accepted / rejected, admin message) through Expo push.

## Admin side (website)

**Admin Reports → Chat Numbers** (`/chat_numbers`): every submit with its numbers, total,
shift and date; **Accept** creates the slip (same checks as Add Transaction: cut-off,
declared result, Locked, party limit), **Reject** asks for a reason the user sees.
**Admin Reports → Chat Users** (`/chat_users`): online / last seen, pending entries, chat,
chat ON/OFF, Reset Password, Logout. Super Admin, Developer and Admin only.

## Login and security

- Password: the ledger's own password (Ledgers → Update → Password) on the first login, then the
  app keeps its own strong hash (PBKDF2). Admin **Reset Pwd** makes the next login use the
  ledger's password again. The CRM's ledger password is never changed by the app.
- Tokens: access token 12 h + refresh token 30 days (only its hash is stored, replaced on every
  refresh), in the phone's secure storage. Signed with a separate secret (`CHAT_JWT_SECRET`, or
  one derived from `JWT_SECRET`) — a chat token cannot open any CRM API.
- One device at a time: a new login logs the old phone out.
- 10 wrong passwords lock that User Name for 15 minutes.
- A Locked ledger can log in and chat, but cannot send numbers.

## Setup

1. API address — copy `.env.example` to `.env`:
   ```
   EXPO_PUBLIC_API_URL=https://punjabking.supremetechnologiesindia.com/api/v1
   ```
   For a local API use the PC's LAN IP from a phone (`http://192.168.x.x:4000/api/v1`), or
   `http://10.0.2.2:4000/api/v1` from the Android emulator — not `localhost`.
2. Install from the repo root (this folder is an npm workspace): `npm install`

## Run

```
cd apps/android-chat-app
npx expo start        # scan the QR with Expo Go, or press "a" for the emulator
npm run typecheck
```

## Build the APK

```
npm i -g eas-cli
eas login
cd apps/android-chat-app
eas init              # first time only: creates the EAS project, writes extra.eas.projectId (needed for push)
npm run build:apk     # preview profile → installable .apk link
```

`eas.json` sets `EXPO_PUBLIC_API_URL` to the live API for the preview / production builds.

## API server settings (optional)

| Env | Default | Meaning |
|---|---|---|
| `CHAT_JWT_SECRET` | derived from `JWT_SECRET` | secret for chat tokens |
| `CHAT_TIMING_ROLE` | `DATA ENTRY OPERATOR` | whose shift timing (Edit Shift → Time) is the app's entry window |
| `CHAT_PUSH_DISABLED` | `false` | `true` turns push notifications off |

Tables (created on first use, also in `packages/database/src/migrate.ts`): `chat_sessions`,
`chat_entry_batches`, `chat_entries`, `chat_messages`, and three new columns on `ledgers`
(`chat_password_hash`, `chat_enabled`, `chat_must_change_password`).
