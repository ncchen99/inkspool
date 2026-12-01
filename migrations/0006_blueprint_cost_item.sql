-- Phase 13: three-stage pipeline (Claude architect → Gemini prose → Claude design).
-- cost_events gains one line item so receipts and the cost ledger record the new first stage:
--   claude_blueprint  stage-1 Claude tokens for the fact-checked editorial blueprint
-- SQLite can't alter a CHECK constraint, so the table is rebuilt (same pattern as 0002 and 0003).
CREATE TABLE cost_events_new (
  id                 TEXT PRIMARY KEY,
  job_id             TEXT REFERENCES jobs(id) ON DELETE CASCADE,
  record_id          TEXT REFERENCES records(id) ON DELETE CASCADE,
  item               TEXT NOT NULL CHECK (item IN (
                       'soniox','gemini','deepgram','claude_input','claude_output',
                       'claude_cache_write','claude_cache_read','hosting','tip','claude_revision',
                       'gemini_writing','claude_design','claude_blueprint')),
  quantity           REAL NOT NULL,
  unit               TEXT NOT NULL,
  unit_cost_micros   REAL NOT NULL,
  amount_micros      INTEGER NOT NULL,
  meta_json          TEXT NOT NULL DEFAULT '{}',
  created_at         INTEGER NOT NULL,
  CHECK (job_id IS NOT NULL OR record_id IS NOT NULL)
);
INSERT INTO cost_events_new (id, job_id, record_id, item, quantity, unit, unit_cost_micros, amount_micros, meta_json, created_at)
  SELECT id, job_id, record_id, item, quantity, unit, unit_cost_micros, amount_micros, meta_json, created_at FROM cost_events;
DROP TABLE cost_events;
ALTER TABLE cost_events_new RENAME TO cost_events;
CREATE INDEX idx_cost_events_job ON cost_events(job_id);
CREATE INDEX idx_cost_events_record ON cost_events(record_id);
