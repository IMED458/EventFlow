# EventFlow

EventFlow is a production-ready **Event Management, Guest List, Invitation Design Studio, Ticketing, QR Generation, and Door Access Control** web application designed with **Georgian (`ქართული`)** as the primary interface language and **English (`ENG`)** as a full secondary language.

Built with React, TypeScript, Tailwind CSS, Express, and persistent SQLite (`node:sqlite` with WAL mode and `BEGIN IMMEDIATE` ACID transactions).

---

## Core Modules

1. **Authentication & RBAC (8 Roles)**
   - Email/password login (`bcrypt` password hashes, HTTP-only HMAC-signed session tokens, logout, password reset flow, and initial admin setup when empty).
   - Server-enforced Role-Based Access Control across 8 roles: `super_admin`, `org_admin`, `event_manager`, `ticket_manager`, `door_supervisor`, `door_staff`, `vip_staff`, and `analyst`.
2. **Organizations & Events**
   - Multi-organization scoping, event creation & lifecycle (`draft`, `published`, `active`, `completed`, `cancelled`, `archived`), capacity enforcement, entry gates, and restricted access zones (`VIP Lounge`, `Backstage`).
3. **Ticket Categories & Inventory**
   - Category allocation tracking against total event capacity, single-use vs. multi-admission group passes, re-entry rules, and zone privileges.
4. **Passes & Cryptographic QR Credentials**
   - Batch pass generation and individual guest pass issuance.
   - QR codes encode an encrypted & HMAC-SHA256-signed `EF1.*` token paired with a human-readable pass code (`EF-SF-1001`) so codes cannot be guessed or forged.
5. **Guest Lists & CSV/XLSX Import/Export**
   - Supports name-only guests (phone/email/company/notes optional), multi-guest capacities, search indexed for both Georgian and Latin text, downloadable XLSX template, CSV/XLSX import, and full CSV/XLSX export.
6. **Invitation Design Studio & Gallery**
   - Interactive canvas editor with drag/resize fields (`guestName`, `categoryName`, `eventName`, `eventDate`, `venue`, `guestCount`, `qrCode`, `passCode`, `customNote`), custom background uploads (`PNG`, `JPG`, `WEBP`), typography/color/QR controls, and preset framing (`4:5`, `A5`, `1:1`).
   - Bulk export to high-resolution **PNG**, print-ready **PDF**, and **ZIP** archives.
7. **Mobile-First Door Check-in & VIP Zone Control**
   - Dual-mode door interface: **QR Scanner** (`jsQR` live camera scanning + manual code fallback) and **Guest List Search** (name/phone/code lookup + partial group admission, e.g., admitting 2 of 4 guests).
   - Concurrency-safe `BEGIN IMMEDIATE` transactions with idempotency keys, live SSE attendance stream (`/api/events/:eventId/stream`), and restricted VIP/Backstage checkpoint logging that does not double-count main event attendance.
8. **Logs, Supervisor Reversals, Reports & Settings**
   - Filterable scan logs, entry logs, and audit history.
   - Door Supervisor admission reversal (`POST /api/checkins/:entryId/reverse`) with mandatory reason and capacity restoration.
   - Real-time category breakdown, hourly arrival chart, gate throughput, CSV/XLSX reporting, Light/Dark theme, and `KA` / `EN` language switch.

---

## Quick Start (Local Development)

### Prerequisites
- **Node.js 22+** (uses built-in `node:sqlite` `DatabaseSync`)
- npm

### Installation & Setup

1. Install dependencies:
   ```bash
   npm install
   ```

2. Configure environment variables (copy `.env.example` to `.env` if running outside AI Studio):
   ```bash
   cp .env.example .env
   ```
   Key variables:
   - `PORT` (default `3000`)
   - `SQLITE_DB_PATH` (default `./data/eventflow.db`)
   - `SESSION_SECRET` (random 32+ char secret in production)
   - `QR_ENCRYPTION_KEY` (32-byte key/secret for AES-256-GCM + HMAC-SHA256 pass tokens)
   - `ENABLE_DEMO_SEED` (`true` in development/preview, set to `false` in production)
   - `GEMINI_API_KEY` (optional Google AI Studio key; enables the AI Event Planner)
   - `GEMINI_MODEL` (optional, defaults to `gemini-flash-latest`)

3. Start the full-stack development server (Express API + Vite frontend on port `3000`):
   ```bash
   npm run dev
   ```

4. Run automated unit & integration tests:
   ```bash
   npm test
   ```

5. Build and start for production:
   ```bash
   npm run build
   npm start
   ```

---

## Hosting: Firebase + GitHub Pages (current setup)

EventFlow runs entirely in the browser. **There is no server**:

- **Firestore** stores everything (events, guests, tickets, invitations, designs incl. uploaded artwork, scans, audit).
- **Firebase Auth** (Email/Password) signs staff in. Roles live in `members/{uid}`.
- **GitHub Pages** hosts the built site (`.github/workflows/deploy.yml` builds `dist/` on every push to `main`).
- `firestore.rules` protect the data: guests (not logged in) can only register through the invitation link — one registration per phone per event, never above the limit — and read their own invitations.
- Uploaded design images are compressed in the browser (≤ ~650 KB) and saved inside the design document, so the free Spark plan is enough (no Storage bucket).
- The QR holds only a random token. Scanning runs in a Firestore transaction, so one code can never be used twice, even from two gates at the same moment.

### One-time setup

1. Firebase Console → **Authentication → Sign-in method → Email/Password → Enable**.
2. Firebase Console → **Firestore → Rules**: paste `firestore.rules` and publish
   (or `npx firebase login` with the project owner's account, then `npm run deploy:rules`, which also creates the indexes).
3. GitHub → repo **Settings → Pages → Source: GitHub Actions**.
4. Open the site — the first screen creates the organisation and the first admin account.

Invitation links look like `https://<user>.github.io/EventFlow/#/invite/<token>`.

### Development & tests

```bash
npm run dev            # against the real Firebase project
npm run dev:emulator   # against local emulators (run `npx firebase emulators:start --only firestore,auth --project demo-eventflow`)
npm test               # emulator end-to-end tests incl. security rules (needs Java)
```

Code: `src/firebase/` (Firestore data layer — `api/*` answers the same paths the old Express server did, so pages are unchanged), `firestore.rules`, `firestore.indexes.json`. The old Express/SQLite server (`server.ts`, `src/server/`) is no longer used.

### Free plan limits

Spark: 50k reads / 20k writes per day. A scan costs ~3 reads + 2 writes. For one night with thousands of entries, switch the project to **Blaze** (pay-as-you-go keeps the same free allowance; a large event typically costs cents) so the daily cap can never stop the door scanners. Set a budget alert.

## Event Workspace (how to use)

1. **Events → New event** — name, venue, date, capacity. Categories, guest lists and designs are created automatically.
2. **Open the event.** Everything for that event is on its top panel — no need to go back to the left menu:
   - **Overview** — how many tickets, invitations, VIP, backstage, guest-list and link invites. Click a number to change it.
   - **Guest list** — one "full name" field per guest, import/export Excel.
   - **Tickets** — generate tickets/invitations on a design (PNG, PDF, ZIP).
   - **Invite link** — one shared registration link (see below).
   - **Design**, **Report** (who came in, what was scanned, no-shows, Excel/PDF), **Setup** (ticket types, VIP zones, gates).
3. **Scanner** (left menu) — one scanner for every event. Each QR/ticket number identifies its own event; staff only need check-in rights on it.

## Public Invitation Registration

One link per event (`/invite/<token>`). A guest enters first name, last name, phone and quantity, confirms the phone with an SMS code and receives that many personal QR invitations rendered on the chosen design (PNG each, or all in one PDF).

Rules enforced on the server:

- One registration per phone per event — `UNIQUE(event_id, phone_normalized)`; phones are normalised to E.164 (`599123456`, `+995 599 12 34 56` → `+995599123456`).
- A returning number sees the same invitations (no new QR codes, no extra quantity) — only after OTP verification.
- Capacity = Active + Used invitations; revoked ones free their seat but stay in history. Issuing runs in a `BEGIN IMMEDIATE` transaction so the limit can never be exceeded, even with concurrent requests.
- Admins can pre-assign invitations to a phone, add more (above the per-phone limit, never above the total), set/reduce the total, revoke one or all, re-activate an unused one, block a guest, edit details, and see the audit history.
- Pause / close stops new registrations; registered guests still open their invitations. "New link" replaces the URL without touching issued invitations.
- QR codes carry only a random signed token (no phone or name). Scans are validated server-side and marked used atomically.
- Rate limits per IP, phone and event; honeypot field against bots. OTP codes are stored only as HMAC hashes, 5 attempts, 5-minute expiry.

Data model: `migrations/003_public_invites.sql` (+ columns added in `src/server/db.ts`). Invitations are ordinary `passes` linked to `invitation_registrations`, so designs, scanner, reports and revocation work unchanged. Code: `src/server/services/publicInviteService.ts`, `src/server/inviteRoutes.ts`, `src/server/workspaceRoutes.ts` (universal scanner + summary), `src/pages/PublicInvitePage.tsx`, `src/components/workspace/*`. Tests: `tests/publicInvites.test.ts` covers the 15 business scenarios.

## Development Demo Accounts

When `NODE_ENV !== "production"` and `ENABLE_DEMO_SEED !== "false"`, the database seeds **Tbilisi Live Productions**, **SUMMER FESTIVAL 2027**, **TBILISI TECH SUMMIT 2027**, sample gates/zones, invitation templates, and sample Georgian/English guests.

Password for all seeded demo accounts: `EventFlow2027!`

- **Super Admin**: `admin@eventflow.ge`
- **Organization Admin**: `org@eventflow.ge`
- **Event Manager**: `manager@eventflow.ge`
- **Ticket / Invitation Manager**: `tickets@eventflow.ge`
- **Door Supervisor**: `supervisor@eventflow.ge`
- **Door Staff**: `door@eventflow.ge`
- **VIP / Backstage Staff**: `vip@eventflow.ge`
- **Analyst (Read-Only)**: `analyst@eventflow.ge`

Quick-login helper buttons on the login screen are automatically hidden when `NODE_ENV=production` or `ENABLE_DEMO_SEED=false`.

## Google AI Studio

The event creation flow includes an optional AI Event Planner. It turns a short brief into a reviewable event draft (name, description, venue, capacity, expected attendance, VIP choice, and initial ticket allocation).

1. Create an API key in [Google AI Studio](https://aistudio.google.com/apikey).
2. Add it to the server or deployment environment as `GEMINI_API_KEY`.
3. Restart the application. The connection state appears under **Settings → Google AI Studio**.

The key is read only by the Express server. It is never exposed in the frontend bundle or returned by the status endpoint. EventFlow remains fully functional when no AI key is configured; only AI drafting is disabled.

---

## Architecture & Production Notes

- **Database**: Local persistent SQLite (`./data/eventflow.db`) using WAL journaling, foreign keys enabled, and normalized schema in `/migrations/001_init.sql`. For multi-instance horizontal scaling across separate containers, the repository/service layer in `/src/server/services/` can be pointed to a managed PostgreSQL instance using the same relational table design.
- **Email / Password Reset**: No external SMTP provider is bundled in this MVP. In non-production mode, requesting a password reset returns a single-use reset token preview in the API response so flows can be tested end-to-end without external mail infrastructure.
- **Invitation Backgrounds**: The studio canvas directly accepts `PNG`, `JPG`, and `WEBP` artwork uploads (`<= 5MB`).
- **Offline Tolerance**: Door check-in uses online server-authoritative transactions with client idempotency keys (`idempotencyKey`) to prevent duplicate admissions on flaky mobile networks; offline multi-device conflict resolution without connectivity is out of scope for this MVP.
