-- EventFlow Core Relational Schema (SQLite WAL + Foreign Keys)

CREATE TABLE IF NOT EXISTS organizations (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  slug TEXT NOT NULL UNIQUE,
  default_language TEXT NOT NULL DEFAULT 'ka',
  timezone TEXT NOT NULL DEFAULT 'Asia/Tbilisi',
  settings_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  full_name TEXT NOT NULL,
  phone TEXT,
  is_active INTEGER NOT NULL DEFAULT 1,
  reset_token_hash TEXT,
  reset_token_expires_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  expires_at TEXT NOT NULL,
  ip_address TEXT,
  user_agent TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);

CREATE TABLE IF NOT EXISTS roles (
  id TEXT PRIMARY KEY,
  code TEXT NOT NULL UNIQUE,
  name_ka TEXT NOT NULL,
  name_en TEXT NOT NULL,
  description_ka TEXT NOT NULL DEFAULT '',
  description_en TEXT NOT NULL DEFAULT '',
  is_system INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS permissions (
  id TEXT PRIMARY KEY,
  code TEXT NOT NULL UNIQUE,
  category TEXT NOT NULL,
  description_ka TEXT NOT NULL,
  description_en TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS role_permissions (
  role_id TEXT NOT NULL REFERENCES roles(id) ON DELETE CASCADE,
  permission_id TEXT NOT NULL REFERENCES permissions(id) ON DELETE CASCADE,
  PRIMARY KEY (role_id, permission_id)
);

CREATE TABLE IF NOT EXISTS organization_memberships (
  id TEXT PRIMARY KEY,
  organization_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role_id TEXT NOT NULL REFERENCES roles(id),
  custom_grants_json TEXT NOT NULL DEFAULT '[]',
  custom_revokes_json TEXT NOT NULL DEFAULT '[]',
  is_active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(organization_id, user_id)
);

CREATE TABLE IF NOT EXISTS venues (
  id TEXT PRIMARY KEY,
  organization_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  address TEXT NOT NULL DEFAULT '',
  city TEXT NOT NULL DEFAULT 'Tbilisi',
  capacity INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS events (
  id TEXT PRIMARY KEY,
  organization_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  venue_id TEXT REFERENCES venues(id) ON DELETE SET NULL,
  manager_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  cover_image_url TEXT NOT NULL DEFAULT '',
  venue_name TEXT NOT NULL DEFAULT '',
  location TEXT NOT NULL DEFAULT '',
  start_at TEXT NOT NULL,
  end_at TEXT NOT NULL,
  timezone TEXT NOT NULL DEFAULT 'Asia/Tbilisi',
  status TEXT NOT NULL DEFAULT 'draft',
  total_capacity INTEGER NOT NULL DEFAULT 0,
  estimated_attendees INTEGER NOT NULL DEFAULT 0,
  auto_admit_on_scan INTEGER NOT NULL DEFAULT 0,
  has_vip INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_events_org ON events(organization_id);

CREATE TABLE IF NOT EXISTS access_zones (
  id TEXT PRIMARY KEY,
  event_id TEXT NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  code TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  capacity INTEGER NOT NULL DEFAULT 0,
  is_restricted INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(event_id, code)
);

CREATE TABLE IF NOT EXISTS entry_gates (
  id TEXT PRIMARY KEY,
  event_id TEXT NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  code TEXT NOT NULL,
  gate_type TEXT NOT NULL DEFAULT 'main',
  zone_id TEXT REFERENCES access_zones(id) ON DELETE SET NULL,
  is_active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(event_id, code)
);

CREATE TABLE IF NOT EXISTS event_staff (
  id TEXT PRIMARY KEY,
  event_id TEXT NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role_id TEXT NOT NULL REFERENCES roles(id),
  assigned_gate_id TEXT REFERENCES entry_gates(id) ON DELETE SET NULL,
  allowed_zone_ids_json TEXT NOT NULL DEFAULT '[]',
  custom_grants_json TEXT NOT NULL DEFAULT '[]',
  custom_revokes_json TEXT NOT NULL DEFAULT '[]',
  is_active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(event_id, user_id)
);

CREATE TABLE IF NOT EXISTS invitation_templates (
  id TEXT PRIMARY KEY,
  organization_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  event_id TEXT REFERENCES events(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  orientation TEXT NOT NULL DEFAULT 'portrait',
  width INTEGER NOT NULL DEFAULT 900,
  height INTEGER NOT NULL DEFAULT 1200,
  background_url TEXT NOT NULL DEFAULT '',
  background_color TEXT NOT NULL DEFAULT '#111827',
  created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS template_elements (
  id TEXT PRIMARY KEY,
  template_id TEXT NOT NULL REFERENCES invitation_templates(id) ON DELETE CASCADE,
  element_type TEXT NOT NULL, -- 'qr' | 'placeholder' | 'text'
  placeholder_key TEXT NOT NULL DEFAULT '',
  text_content TEXT NOT NULL DEFAULT '',
  x REAL NOT NULL DEFAULT 0,
  y REAL NOT NULL DEFAULT 0,
  width REAL NOT NULL DEFAULT 220,
  height REAL NOT NULL DEFAULT 220,
  font_family TEXT NOT NULL DEFAULT 'Plus Jakarta Sans',
  font_size INTEGER NOT NULL DEFAULT 28,
  font_weight TEXT NOT NULL DEFAULT '600',
  color TEXT NOT NULL DEFAULT '#FFFFFF',
  align TEXT NOT NULL DEFAULT 'center',
  z_index INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX IF NOT EXISTS idx_template_elements_tpl ON template_elements(template_id);

CREATE TABLE IF NOT EXISTS ticket_categories (
  id TEXT PRIMARY KEY,
  event_id TEXT NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  color TEXT NOT NULL DEFAULT '#4F46E5',
  description TEXT NOT NULL DEFAULT '',
  total_quantity INTEGER NOT NULL DEFAULT 0,
  issued_quantity INTEGER NOT NULL DEFAULT 0,
  price_gel REAL NOT NULL DEFAULT 0,
  max_admissions_per_pass INTEGER NOT NULL DEFAULT 1,
  allow_reentry INTEGER NOT NULL DEFAULT 0,
  valid_from TEXT,
  valid_until TEXT,
  allowed_gate_ids_json TEXT NOT NULL DEFAULT '[]',
  allowed_zone_ids_json TEXT NOT NULL DEFAULT '[]',
  template_id TEXT REFERENCES invitation_templates(id) ON DELETE SET NULL,
  is_active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_categories_event ON ticket_categories(event_id);

CREATE TABLE IF NOT EXISTS ticket_inventory_allocations (
  id TEXT PRIMARY KEY,
  event_id TEXT NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  category_id TEXT NOT NULL REFERENCES ticket_categories(id) ON DELETE CASCADE,
  batch_name TEXT NOT NULL,
  quantity INTEGER NOT NULL,
  allocated_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  notes TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS guest_lists (
  id TEXT PRIMARY KEY,
  event_id TEXT NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  default_category_id TEXT REFERENCES ticket_categories(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_guest_lists_event ON guest_lists(event_id);

CREATE TABLE IF NOT EXISTS guests (
  id TEXT PRIMARY KEY,
  organization_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  event_id TEXT NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  first_name TEXT NOT NULL,
  last_name TEXT NOT NULL DEFAULT '',
  full_name TEXT NOT NULL,
  normalized_search TEXT NOT NULL,
  phone TEXT NOT NULL DEFAULT '',
  email TEXT NOT NULL DEFAULT '',
  company TEXT NOT NULL DEFAULT '',
  notes TEXT NOT NULL DEFAULT '',
  is_vip INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_guests_event_search ON guests(event_id, normalized_search);
CREATE INDEX IF NOT EXISTS idx_guests_event_phone ON guests(event_id, phone);
CREATE INDEX IF NOT EXISTS idx_guests_event_email ON guests(event_id, email);

CREATE TABLE IF NOT EXISTS guest_list_memberships (
  id TEXT PRIMARY KEY,
  guest_list_id TEXT NOT NULL REFERENCES guest_lists(id) ON DELETE CASCADE,
  guest_id TEXT NOT NULL REFERENCES guests(id) ON DELETE CASCADE,
  category_id TEXT REFERENCES ticket_categories(id) ON DELETE SET NULL,
  allowed_attendees INTEGER NOT NULL DEFAULT 1,
  notes TEXT NOT NULL DEFAULT '',
  added_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(guest_list_id, guest_id)
);

CREATE TABLE IF NOT EXISTS passes (
  id TEXT PRIMARY KEY,
  event_id TEXT NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  category_id TEXT NOT NULL REFERENCES ticket_categories(id) ON DELETE RESTRICT,
  guest_id TEXT REFERENCES guests(id) ON DELETE SET NULL,
  guest_list_id TEXT REFERENCES guest_lists(id) ON DELETE SET NULL,
  ticket_number TEXT NOT NULL UNIQUE,
  pass_type TEXT NOT NULL DEFAULT 'named_invitation', -- 'named_invitation' | 'unnamed_ticket' | 'group_invitation' | 'staff_pass' | 'manual_list_entry'
  status TEXT NOT NULL DEFAULT 'active', -- 'active' | 'revoked' | 'voided' | 'expired'
  allowed_admissions INTEGER NOT NULL DEFAULT 1 CHECK (allowed_admissions >= 1),
  used_admissions INTEGER NOT NULL DEFAULT 0 CHECK (used_admissions >= 0 AND used_admissions <= allowed_admissions),
  allow_reentry INTEGER NOT NULL DEFAULT 0,
  template_id TEXT REFERENCES invitation_templates(id) ON DELETE SET NULL,
  custom_zone_ids_json TEXT,
  issued_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  issued_at TEXT NOT NULL DEFAULT (datetime('now')),
  revoked_at TEXT,
  revoked_reason TEXT,
  notes TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_passes_event_guest ON passes(event_id, guest_id);
CREATE INDEX IF NOT EXISTS idx_passes_event_category ON passes(event_id, category_id);
CREATE INDEX IF NOT EXISTS idx_passes_ticket_number ON passes(ticket_number);

CREATE TABLE IF NOT EXISTS pass_access_permissions (
  id TEXT PRIMARY KEY,
  pass_id TEXT NOT NULL REFERENCES passes(id) ON DELETE CASCADE,
  zone_id TEXT NOT NULL REFERENCES access_zones(id) ON DELETE CASCADE,
  allowed INTEGER NOT NULL DEFAULT 1,
  UNIQUE(pass_id, zone_id)
);

CREATE TABLE IF NOT EXISTS qr_credentials (
  id TEXT PRIMARY KEY,
  pass_id TEXT NOT NULL REFERENCES passes(id) ON DELETE CASCADE,
  event_id TEXT NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  token_ciphertext TEXT NOT NULL,
  token_prefix TEXT NOT NULL,
  is_active INTEGER NOT NULL DEFAULT 1,
  rotated_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_qr_pass ON qr_credentials(pass_id, is_active);

CREATE TABLE IF NOT EXISTS admission_transactions (
  id TEXT PRIMARY KEY,
  event_id TEXT NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  pass_id TEXT NOT NULL REFERENCES passes(id) ON DELETE CASCADE,
  guest_id TEXT REFERENCES guests(id) ON DELETE SET NULL,
  operator_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  gate_id TEXT REFERENCES entry_gates(id) ON DELETE SET NULL,
  zone_id TEXT REFERENCES access_zones(id) ON DELETE SET NULL,
  method TEXT NOT NULL, -- 'qr' | 'manual'
  action_type TEXT NOT NULL DEFAULT 'admit', -- 'admit' | 'reversal'
  people_count INTEGER NOT NULL,
  idempotency_key TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'committed', -- 'committed' | 'reversed'
  reversed_transaction_id TEXT REFERENCES admission_transactions(id) ON DELETE SET NULL,
  notes TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(event_id, idempotency_key)
);
CREATE INDEX IF NOT EXISTS idx_admissions_event_time ON admission_transactions(event_id, created_at);
CREATE INDEX IF NOT EXISTS idx_admissions_pass ON admission_transactions(pass_id);

CREATE TABLE IF NOT EXISTS access_zone_logs (
  id TEXT PRIMARY KEY,
  event_id TEXT NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  pass_id TEXT NOT NULL REFERENCES passes(id) ON DELETE CASCADE,
  guest_id TEXT REFERENCES guests(id) ON DELETE SET NULL,
  zone_id TEXT NOT NULL REFERENCES access_zones(id) ON DELETE CASCADE,
  gate_id TEXT REFERENCES entry_gates(id) ON DELETE SET NULL,
  operator_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  direction TEXT NOT NULL DEFAULT 'entry', -- 'entry' | 'exit'
  result TEXT NOT NULL, -- 'granted' | 'denied'
  reason TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_zone_logs_event ON access_zone_logs(event_id, zone_id, created_at);

CREATE TABLE IF NOT EXISTS scan_attempts (
  id TEXT PRIMARY KEY,
  event_id TEXT NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  gate_id TEXT REFERENCES entry_gates(id) ON DELETE SET NULL,
  zone_id TEXT REFERENCES access_zones(id) ON DELETE SET NULL,
  operator_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  raw_token_prefix TEXT NOT NULL DEFAULT '',
  pass_id TEXT REFERENCES passes(id) ON DELETE SET NULL,
  result_code TEXT NOT NULL,
  message TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_scan_attempts_event ON scan_attempts(event_id, created_at);

CREATE TABLE IF NOT EXISTS invitation_artifacts (
  id TEXT PRIMARY KEY,
  event_id TEXT NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  pass_id TEXT NOT NULL REFERENCES passes(id) ON DELETE CASCADE,
  template_id TEXT REFERENCES invitation_templates(id) ON DELETE SET NULL,
  format TEXT NOT NULL DEFAULT 'png',
  generated_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS audit_logs (
  id TEXT PRIMARY KEY,
  organization_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  event_id TEXT REFERENCES events(id) ON DELETE CASCADE,
  actor_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  action TEXT NOT NULL,
  target_type TEXT NOT NULL,
  target_id TEXT NOT NULL,
  before_json TEXT,
  after_json TEXT,
  ip_address TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_audit_org_time ON audit_logs(organization_id, created_at);
