-- Inkspool（墨軸）initial schema — Cloudflare D1 (SQLite)
-- Conventions
--   * ids are opaque random strings (crypto.getRandomValues, base32), never sequential
--   * timestamps are INTEGER unix epoch milliseconds
--   * money is INTEGER micro-USD (1 USD = 1_000_000) so per-minute STT costs stay exact;
--     Stripe amounts (cents) are stored separately in `payments`
--   * ownership is (owner_type, owner_id) where owner_type ∈ {'user','guest'} so guest work can be
--     claimed by a new account with a single UPDATE per table

PRAGMA foreign_keys = ON;

-- ───────────────────────────── identity ─────────────────────────────
CREATE TABLE users (
  id                     TEXT PRIMARY KEY,
  email                  TEXT NOT NULL UNIQUE COLLATE NOCASE,
  display_name           TEXT,
  google_sub             TEXT UNIQUE,
  wallet_balance_micros  INTEGER NOT NULL DEFAULT 0 CHECK (wallet_balance_micros >= 0),
  locale                 TEXT NOT NULL DEFAULT 'zh-TW',
  created_at             INTEGER NOT NULL,
  updated_at             INTEGER NOT NULL,
  deleted_at             INTEGER
);

CREATE TABLE guests (
  id                   TEXT PRIMARY KEY,
  created_at           INTEGER NOT NULL,
  last_seen_at         INTEGER NOT NULL,
  claimed_by_user_id   TEXT REFERENCES users(id) ON DELETE SET NULL,
  claimed_at           INTEGER
);

-- session id column stores SHA-256(token); the raw token only lives in the httpOnly cookie
CREATE TABLE sessions (
  id            TEXT PRIMARY KEY,
  user_id       TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at    INTEGER NOT NULL,
  expires_at    INTEGER NOT NULL,
  last_seen_at  INTEGER NOT NULL,
  user_agent    TEXT,
  ip_hash       TEXT
);
CREATE INDEX idx_sessions_user ON sessions(user_id);
CREATE INDEX idx_sessions_expires ON sessions(expires_at);

-- magic-link + 6-digit OTP challenges (both hashed)
CREATE TABLE auth_challenges (
  id            TEXT PRIMARY KEY,
  email         TEXT NOT NULL COLLATE NOCASE,
  link_hash     TEXT NOT NULL UNIQUE,
  otp_hash      TEXT NOT NULL,
  guest_id      TEXT,
  redirect_to   TEXT,
  attempts      INTEGER NOT NULL DEFAULT 0,
  created_at    INTEGER NOT NULL,
  expires_at    INTEGER NOT NULL,
  consumed_at   INTEGER
);
CREATE INDEX idx_auth_challenges_email ON auth_challenges(email, created_at);

-- ───────────────────────────── library ─────────────────────────────
CREATE TABLE folders (
  id          TEXT PRIMARY KEY,
  owner_type  TEXT NOT NULL CHECK (owner_type IN ('user','guest')),
  owner_id    TEXT NOT NULL,
  name        TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 60),
  color       TEXT NOT NULL DEFAULT 'ink' CHECK (color IN ('ink','vermilion','cobalt','sage','amber','brass')),
  position    INTEGER NOT NULL DEFAULT 0,
  created_at  INTEGER NOT NULL,
  updated_at  INTEGER NOT NULL
);
CREATE INDEX idx_folders_owner ON folders(owner_type, owner_id, position);

-- ───────────────────────────── jobs ─────────────────────────────
CREATE TABLE jobs (
  id                          TEXT PRIMARY KEY,
  owner_type                  TEXT NOT NULL CHECK (owner_type IN ('user','guest')),
  owner_id                    TEXT NOT NULL,
  mode                        TEXT NOT NULL CHECK (mode IN ('editorial','minutes','transcript')),
  byoai                       INTEGER NOT NULL DEFAULT 0 CHECK (byoai IN (0,1)),
  options_json                TEXT NOT NULL DEFAULT '{}',
  context_json                TEXT NOT NULL DEFAULT '{}',
  status                      TEXT NOT NULL DEFAULT 'draft' CHECK (status IN (
                                'draft','awaiting_payment','queued','transcribing','cross_checking',
                                'generating','deleting_audio','completed','failed','cancelled')),
  progress                    INTEGER NOT NULL DEFAULT 0 CHECK (progress BETWEEN 0 AND 100),
  stage_detail                TEXT,
  error_code                  TEXT,
  error_message               TEXT,
  audio_duration_ms           INTEGER NOT NULL DEFAULT 0,
  quote_micros                INTEGER NOT NULL DEFAULT 0,
  quote_json                  TEXT,
  final_cost_micros           INTEGER,
  receipt_json                TEXT,
  payment_method              TEXT CHECK (payment_method IN ('wallet','checkout','free')),
  payment_status              TEXT NOT NULL DEFAULT 'unpaid' CHECK (payment_status IN (
                                'unpaid','pending','held','paid','settled','refunded','waived')),
  record_id                   TEXT,
  audio_deleted_at            INTEGER,
  attempts                    INTEGER NOT NULL DEFAULT 0,
  workflow_instance_id        TEXT,
  created_at                  INTEGER NOT NULL,
  updated_at                  INTEGER NOT NULL,
  started_at                  INTEGER,
  completed_at                INTEGER
);
CREATE INDEX idx_jobs_owner ON jobs(owner_type, owner_id, created_at DESC);
CREATE INDEX idx_jobs_status ON jobs(status, updated_at);

CREATE TABLE uploads (
  id             TEXT PRIMARY KEY,
  job_id         TEXT NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
  kind           TEXT NOT NULL CHECK (kind IN ('audio','slides','slide_image','photo')),
  filename       TEXT NOT NULL,
  content_type   TEXT NOT NULL,
  detected_type  TEXT,
  size_bytes     INTEGER NOT NULL CHECK (size_bytes > 0),
  part_size      INTEGER NOT NULL,
  part_count     INTEGER NOT NULL,
  r2_key         TEXT NOT NULL UNIQUE,
  r2_upload_id   TEXT,
  parts_json     TEXT NOT NULL DEFAULT '[]',
  duration_ms    INTEGER,
  position       INTEGER NOT NULL DEFAULT 0,
  status         TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','uploading','complete','aborted','deleted')),
  created_at     INTEGER NOT NULL,
  completed_at   INTEGER,
  deleted_at     INTEGER
);
CREATE INDEX idx_uploads_job ON uploads(job_id, kind, position);

CREATE TABLE job_events (
  id          TEXT PRIMARY KEY,
  job_id      TEXT NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
  stage       TEXT NOT NULL,
  message     TEXT NOT NULL,
  created_at  INTEGER NOT NULL
);
CREATE INDEX idx_job_events_job ON job_events(job_id, created_at);

-- ───────────────────────────── records ─────────────────────────────
CREATE TABLE records (
  id                 TEXT PRIMARY KEY,
  owner_type         TEXT NOT NULL CHECK (owner_type IN ('user','guest')),
  owner_id           TEXT NOT NULL,
  job_id             TEXT REFERENCES jobs(id) ON DELETE SET NULL,
  folder_id          TEXT REFERENCES folders(id) ON DELETE SET NULL,
  kind               TEXT NOT NULL DEFAULT 'html' CHECK (kind IN ('html','pack')),
  mode               TEXT NOT NULL,
  title              TEXT NOT NULL,
  summary            TEXT NOT NULL DEFAULT '',
  tags_json          TEXT NOT NULL DEFAULT '[]',
  language           TEXT NOT NULL DEFAULT 'zh-TW',
  event_date         TEXT,
  html_r2_key        TEXT,
  transcript_r2_key  TEXT,
  report_r2_key      TEXT,
  pack_r2_key        TEXT,
  og_r2_key          TEXT,
  size_bytes         INTEGER NOT NULL DEFAULT 0,
  visibility         TEXT NOT NULL DEFAULT 'private' CHECK (visibility IN ('private','unlisted','public')),
  hosted_slug        TEXT,
  discrepancy_count  INTEGER NOT NULL DEFAULT 0,
  created_at         INTEGER NOT NULL,
  updated_at         INTEGER NOT NULL,
  deleted_at         INTEGER
);
CREATE INDEX idx_records_owner ON records(owner_type, owner_id, deleted_at, created_at DESC);
CREATE INDEX idx_records_folder ON records(folder_id);

-- Trigram full-text index (works for CJK substrings ≥ 3 chars; shorter queries fall back to LIKE)
CREATE VIRTUAL TABLE records_fts USING fts5(
  record_id UNINDEXED, title, summary, tags, tokenize = 'trigram'
);
CREATE TRIGGER records_ai AFTER INSERT ON records BEGIN
  INSERT INTO records_fts(record_id, title, summary, tags) VALUES (new.id, new.title, new.summary, new.tags_json);
END;
CREATE TRIGGER records_au AFTER UPDATE OF title, summary, tags_json ON records BEGIN
  DELETE FROM records_fts WHERE record_id = old.id;
  INSERT INTO records_fts(record_id, title, summary, tags) VALUES (new.id, new.title, new.summary, new.tags_json);
END;
CREATE TRIGGER records_ad AFTER DELETE ON records BEGIN
  DELETE FROM records_fts WHERE record_id = old.id;
END;

CREATE TABLE short_links (
  slug         TEXT PRIMARY KEY,
  slug_lower   TEXT NOT NULL UNIQUE,
  record_id    TEXT NOT NULL REFERENCES records(id) ON DELETE CASCADE,
  owner_type   TEXT NOT NULL CHECK (owner_type IN ('user','guest')),
  owner_id     TEXT NOT NULL,
  visibility   TEXT NOT NULL DEFAULT 'unlisted' CHECK (visibility IN ('unlisted','public')),
  title        TEXT NOT NULL,
  description  TEXT NOT NULL DEFAULT '',
  hits         INTEGER NOT NULL DEFAULT 0,
  created_at   INTEGER NOT NULL,
  updated_at   INTEGER NOT NULL
);
CREATE INDEX idx_short_links_record ON short_links(record_id);

-- ───────────────────────────── money ─────────────────────────────
CREATE TABLE wallet_ledger (
  id                    TEXT PRIMARY KEY,
  user_id               TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  type                  TEXT NOT NULL CHECK (type IN ('topup','hold','release','debit','refund','adjustment')),
  amount_micros         INTEGER NOT NULL,
  balance_after_micros  INTEGER NOT NULL CHECK (balance_after_micros >= 0),
  job_id                TEXT,
  payment_id            TEXT,
  description           TEXT NOT NULL,
  idempotency_key       TEXT UNIQUE,
  created_at            INTEGER NOT NULL
);
CREATE INDEX idx_wallet_ledger_user ON wallet_ledger(user_id, created_at DESC);

CREATE TABLE payments (
  id                          TEXT PRIMARY KEY,
  owner_type                  TEXT NOT NULL CHECK (owner_type IN ('user','guest')),
  owner_id                    TEXT NOT NULL,
  kind                        TEXT NOT NULL CHECK (kind IN ('job','topup')),
  job_id                      TEXT,
  amount_cents                INTEGER NOT NULL CHECK (amount_cents > 0),
  currency                    TEXT NOT NULL DEFAULT 'usd',
  stripe_checkout_session_id  TEXT UNIQUE,
  stripe_payment_intent_id    TEXT,
  status                      TEXT NOT NULL DEFAULT 'pending' CHECK (status IN (
                                'pending','paid','refunded','partially_refunded','expired','failed')),
  refunded_cents              INTEGER NOT NULL DEFAULT 0,
  created_at                  INTEGER NOT NULL,
  updated_at                  INTEGER NOT NULL
);
CREATE INDEX idx_payments_owner ON payments(owner_type, owner_id, created_at DESC);
CREATE INDEX idx_payments_job ON payments(job_id);

CREATE TABLE cost_events (
  id                 TEXT PRIMARY KEY,
  job_id             TEXT NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
  item               TEXT NOT NULL CHECK (item IN (
                       'soniox','gemini','deepgram','claude_input','claude_output',
                       'claude_cache_write','claude_cache_read','hosting','tip')),
  quantity           REAL NOT NULL,
  unit               TEXT NOT NULL,
  unit_cost_micros   REAL NOT NULL,
  amount_micros      INTEGER NOT NULL,
  meta_json          TEXT NOT NULL DEFAULT '{}',
  created_at         INTEGER NOT NULL
);
CREATE INDEX idx_cost_events_job ON cost_events(job_id);

CREATE TABLE stripe_events (
  id            TEXT PRIMARY KEY,
  type          TEXT NOT NULL,
  received_at   INTEGER NOT NULL,
  processed_at  INTEGER,
  status        TEXT NOT NULL DEFAULT 'processing' CHECK (status IN ('processing','processed','ignored','failed')),
  error         TEXT
);

-- ───────────────────────────── ops ─────────────────────────────
CREATE TABLE audit_logs (
  id           TEXT PRIMARY KEY,
  actor_type   TEXT NOT NULL CHECK (actor_type IN ('user','guest','system','stripe')),
  actor_id     TEXT,
  action       TEXT NOT NULL,
  target_type  TEXT,
  target_id    TEXT,
  meta_json    TEXT NOT NULL DEFAULT '{}',
  ip_hash      TEXT,
  created_at   INTEGER NOT NULL
);
CREATE INDEX idx_audit_target ON audit_logs(target_type, target_id, created_at);
CREATE INDEX idx_audit_action ON audit_logs(action, created_at);

-- fixed-window fallback limiter (used when the Workers Rate Limiting binding is absent)
CREATE TABLE rate_limits (
  key           TEXT PRIMARY KEY,
  window_start  INTEGER NOT NULL,
  count         INTEGER NOT NULL
);

-- mock-mode outbox for magic-link emails (never written when INKSPOOL_MOCK_EXTERNAL is off)
CREATE TABLE dev_outbox (
  id          TEXT PRIMARY KEY,
  to_email    TEXT NOT NULL,
  subject     TEXT NOT NULL,
  body_text   TEXT NOT NULL,
  created_at  INTEGER NOT NULL
);
