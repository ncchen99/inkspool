-- Security hardening (audit C1, H1, H2, M1, M2, M5): free-generation guards, payment fulfilment lock,
-- idempotent guest credit, and rate-limit windows that carry their own expiry.
-- Additive only: every new column is nullable or has a default, so old code keeps working.

-- H2: a payment is fulfilled by exactly one request (Notify and Return race each other).
-- fulfilled_at is claimed with a compare-and-set before fulfilment runs.
ALTER TABLE payments ADD COLUMN fulfilled_at INTEGER;
-- H2: the payment that unlocked a preview record; a re-entrant fulfil of that same payment is a no-op.
ALTER TABLE records ADD COLUMN unlocked_by_payment_id TEXT;

-- H2: guest credit gets the same idempotency the wallet ledger has (one row per idempotency key).
CREATE TABLE guest_credit_ledger (
  id               TEXT PRIMARY KEY,
  guest_id         TEXT NOT NULL,
  amount_micros    INTEGER NOT NULL,
  idempotency_key  TEXT NOT NULL UNIQUE,
  job_id           TEXT,
  payment_id       TEXT,
  description      TEXT NOT NULL,
  created_at       INTEGER NOT NULL
);
CREATE INDEX idx_guest_credit_ledger_guest ON guest_credit_ledger(guest_id, created_at);

-- C1: which network started a free job (HMAC'd IP, /64 for IPv6) and the budget it reserved.
ALTER TABLE jobs ADD COLUMN start_ip_hash TEXT;
ALTER TABLE jobs ADD COLUMN free_reserved_micros INTEGER NOT NULL DEFAULT 0;
ALTER TABLE jobs ADD COLUMN free_reserved_day TEXT;
CREATE INDEX idx_jobs_start_ip ON jobs(start_ip_hash, status) WHERE start_ip_hash IS NOT NULL;

-- C1 / H1: site-wide daily circuit breaker for free work (UTC day → reserved µ$ and counts).
CREATE TABLE daily_spend (
  day         TEXT PRIMARY KEY,
  micros      INTEGER NOT NULL DEFAULT 0,
  jobs        INTEGER NOT NULL DEFAULT 0,
  edits       INTEGER NOT NULL DEFAULT 0,
  updated_at  INTEGER NOT NULL
);

-- M1: each window remembers when it ends, so the sweep never drops a live 24-hour window.
ALTER TABLE rate_limits ADD COLUMN expires_at INTEGER;

-- M2: the sweep removes old guests that never owned anything.
CREATE INDEX idx_guests_created ON guests(created_at);
