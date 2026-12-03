-- Phase 23 (P0): the grounded name check (Phase 18 §2) writes cost_events.item = 'entity_verification',
-- which the CHECK constraint rejected, so a paid job failed at settle after the record was made.
--   entity_verification  Gemini + Google Search tokens and queries for ≤ 8 doubtful names
-- SQLite can't alter a CHECK constraint, so the table is rebuilt (same pattern as 0002 and 0003).
CREATE TABLE cost_events_new (
  id                 TEXT PRIMARY KEY,
  job_id             TEXT REFERENCES jobs(id) ON DELETE CASCADE,
  record_id          TEXT REFERENCES records(id) ON DELETE CASCADE,
  item               TEXT NOT NULL CHECK (item IN (
                       'soniox','gemini','deepgram','claude_input','claude_output',
                       'claude_cache_write','claude_cache_read','hosting','tip','claude_revision',
                       'gemini_writing','claude_design','claude_blueprint','entity_verification')),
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
