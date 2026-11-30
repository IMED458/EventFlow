-- Public Invitation Registration & QR Generation
-- Column additions to `events` and `passes` are applied by src/server/db.ts
-- (SQLite has no ADD COLUMN IF NOT EXISTS), this file holds the new tables.

-- One registration per phone number per event.
CREATE TABLE IF NOT EXISTS invitation_registrations (
  id TEXT PRIMARY KEY,
  event_id TEXT NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  guest_id TEXT REFERENCES guests(id) ON DELETE SET NULL,
  first_name TEXT NOT NULL,
  last_name TEXT NOT NULL,
  phone_normalized TEXT NOT NULL,              -- E.164, e.g. +995599123456
  phone_verified_at TEXT,                      -- NULL until the owner proves the number via OTP
  initial_requested_quantity INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'active',       -- 'active' | 'blocked'
  source TEXT NOT NULL DEFAULT 'public',       -- 'public' | 'admin'
  created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(event_id, phone_normalized)
);
CREATE INDEX IF NOT EXISTS idx_inv_reg_event_created ON invitation_registrations(event_id, created_at);

-- OTP verification attempts. The code itself is never stored, only an HMAC.
CREATE TABLE IF NOT EXISTS phone_verifications (
  id TEXT PRIMARY KEY,
  event_id TEXT NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  phone_normalized TEXT NOT NULL,
  code_hash TEXT NOT NULL,
  payload_json TEXT NOT NULL DEFAULT '{}',     -- first/last name + requested quantity
  attempts INTEGER NOT NULL DEFAULT 0,
  max_attempts INTEGER NOT NULL DEFAULT 5,
  expires_at TEXT NOT NULL,
  verified_at TEXT,
  ip_address TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_phone_ver_lookup ON phone_verifications(event_id, phone_normalized, created_at);

-- Short-lived guest sessions issued only after a verified OTP.
CREATE TABLE IF NOT EXISTS invite_guest_sessions (
  id TEXT PRIMARY KEY,
  event_id TEXT NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  registration_id TEXT NOT NULL REFERENCES invitation_registrations(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_passes_registration ON passes(registration_id);
CREATE UNIQUE INDEX IF NOT EXISTS idx_events_invite_token ON events(invite_token) WHERE invite_token IS NOT NULL;
