-- Free generation + voluntary tipping (自由打賞).
-- Rebuild payments to allow kind = 'tip' and link tips to a record (record_id).
-- Same table-rebuild pattern as 0003 / 0006 / 0007 (SQLite cannot alter CHECK constraints).
CREATE TABLE payments_new (
  id                          TEXT PRIMARY KEY,
  owner_type                  TEXT NOT NULL CHECK (owner_type IN ('user','guest')),
  owner_id                    TEXT NOT NULL,
  kind                        TEXT NOT NULL CHECK (kind IN ('job','topup','tip')),
  job_id                      TEXT,
  record_id                   TEXT,
  amount_cents                INTEGER NOT NULL CHECK (amount_cents > 0),
  currency                    TEXT NOT NULL DEFAULT 'usd',
  stripe_checkout_session_id  TEXT UNIQUE,
  stripe_payment_intent_id    TEXT,
  status                      TEXT NOT NULL DEFAULT 'pending' CHECK (status IN (
                                'pending','paid','refunded','partially_refunded','expired','failed')),
  refunded_cents              INTEGER NOT NULL DEFAULT 0,
  provider                    TEXT NOT NULL DEFAULT 'stripe',
  provider_order_no           TEXT,
  provider_trade_no           TEXT,
  created_at                  INTEGER NOT NULL,
  updated_at                  INTEGER NOT NULL
);
INSERT INTO payments_new (
  id, owner_type, owner_id, kind, job_id, amount_cents, currency,
  stripe_checkout_session_id, stripe_payment_intent_id, status, refunded_cents,
  provider, provider_order_no, provider_trade_no, created_at, updated_at
)
SELECT
  id, owner_type, owner_id, kind, job_id, amount_cents, currency,
  stripe_checkout_session_id, stripe_payment_intent_id, status, refunded_cents,
  provider, provider_order_no, provider_trade_no, created_at, updated_at
FROM payments;
DROP TABLE payments;
ALTER TABLE payments_new RENAME TO payments;
CREATE INDEX idx_payments_owner ON payments(owner_type, owner_id, created_at DESC);
CREATE INDEX idx_payments_job ON payments(job_id);
CREATE INDEX idx_payments_record ON payments(record_id);
CREATE UNIQUE INDEX idx_payments_provider_order ON payments(provider, provider_order_no);
