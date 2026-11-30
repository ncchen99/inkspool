-- Phase 9B §3: generate-then-pay preview.
-- A preview job runs without payment; its record stays 'unpaid' (truncated preview only, every export
-- and the editor return 402) until the owner pays the exact final cost. Additive columns only: the
-- jobs CHECK constraints can't be altered without a table rebuild, so preview jobs keep
-- payment_method NULL with payment_status 'unpaid' and are marked by jobs.preview = 1.
ALTER TABLE records ADD COLUMN payment_status TEXT NOT NULL DEFAULT 'paid' CHECK (payment_status IN ('unpaid','paid'));
ALTER TABLE jobs ADD COLUMN preview INTEGER NOT NULL DEFAULT 0;
CREATE INDEX idx_records_owner_unpaid ON records(owner_type, owner_id, payment_status);
