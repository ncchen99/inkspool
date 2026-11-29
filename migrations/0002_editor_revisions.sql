-- Inkspool（墨軸）0002 — inline editor, version history and AI revision chat
-- (docs/EDITOR_AND_AI_REVISION_SPEC.md)

ALTER TABLE records ADD COLUMN current_version INTEGER NOT NULL DEFAULT 1;
ALTER TABLE records ADD COLUMN published_version INTEGER;
ALTER TABLE records ADD COLUMN published_at INTEGER;
-- bumps on every content save (optimistic concurrency between tabs)
ALTER TABLE records ADD COLUMN content_rev INTEGER NOT NULL DEFAULT 1;
-- content saved since the last version checkpoint
ALTER TABLE records ADD COLUMN dirty INTEGER NOT NULL DEFAULT 0;

CREATE TABLE record_revisions (
  id               TEXT PRIMARY KEY,
  record_id        TEXT NOT NULL REFERENCES records(id) ON DELETE CASCADE,
  version_number   INTEGER NOT NULL,
  source           TEXT NOT NULL CHECK (source IN ('initial','manual','ai','restore')),
  summary          TEXT NOT NULL DEFAULT '',
  r2_html_key      TEXT NOT NULL,
  cost_micro_usd   INTEGER NOT NULL DEFAULT 0,
  created_at       INTEGER NOT NULL,
  UNIQUE (record_id, version_number)
);
CREATE INDEX idx_record_revisions_record ON record_revisions(record_id, version_number DESC);

CREATE TABLE record_chat_messages (
  id                TEXT PRIMARY KEY,
  record_id         TEXT NOT NULL REFERENCES records(id) ON DELETE CASCADE,
  role              TEXT NOT NULL CHECK (role IN ('user','assistant')),
  scope             TEXT NOT NULL CHECK (scope IN ('document','block')),
  target_block_id   TEXT,
  selected_text     TEXT,
  content           TEXT NOT NULL,
  revision_id       TEXT REFERENCES record_revisions(id) ON DELETE SET NULL,
  input_tokens      INTEGER NOT NULL DEFAULT 0,
  output_tokens     INTEGER NOT NULL DEFAULT 0,
  cache_read_tokens INTEGER NOT NULL DEFAULT 0,
  cache_write_tokens INTEGER NOT NULL DEFAULT 0,
  cost_micro_usd    INTEGER NOT NULL DEFAULT 0,
  status            TEXT NOT NULL DEFAULT 'ok' CHECK (status IN ('ok','failed')),
  created_at        INTEGER NOT NULL
);
CREATE INDEX idx_record_chat_record ON record_chat_messages(record_id, created_at);

-- Small AI-revision charges for owners without wallet funds accrue here (capped at Stripe's floor)
-- and are deducted automatically from the next wallet top-up.
CREATE TABLE owner_balances (
  owner_type    TEXT NOT NULL CHECK (owner_type IN ('user','guest')),
  owner_id      TEXT NOT NULL,
  owed_micros   INTEGER NOT NULL DEFAULT 0 CHECK (owed_micros >= 0),
  updated_at    INTEGER NOT NULL,
  PRIMARY KEY (owner_type, owner_id)
);

-- cost_events: allow record-level (AI revision) costs, not only job costs.
CREATE TABLE cost_events_new (
  id                 TEXT PRIMARY KEY,
  job_id             TEXT REFERENCES jobs(id) ON DELETE CASCADE,
  record_id          TEXT REFERENCES records(id) ON DELETE CASCADE,
  item               TEXT NOT NULL CHECK (item IN (
                       'soniox','gemini','deepgram','claude_input','claude_output',
                       'claude_cache_write','claude_cache_read','hosting','tip','claude_revision')),
  quantity           REAL NOT NULL,
  unit               TEXT NOT NULL,
  unit_cost_micros   REAL NOT NULL,
  amount_micros      INTEGER NOT NULL,
  meta_json          TEXT NOT NULL DEFAULT '{}',
  created_at         INTEGER NOT NULL,
  CHECK (job_id IS NOT NULL OR record_id IS NOT NULL)
);
INSERT INTO cost_events_new (id, job_id, item, quantity, unit, unit_cost_micros, amount_micros, meta_json, created_at)
  SELECT id, job_id, item, quantity, unit, unit_cost_micros, amount_micros, meta_json, created_at FROM cost_events;
DROP TABLE cost_events;
ALTER TABLE cost_events_new RENAME TO cost_events;
CREATE INDEX idx_cost_events_job ON cost_events(job_id);
CREATE INDEX idx_cost_events_record ON cost_events(record_id);

-- Wallet ledger: describe revision charges explicitly.
-- (type 'debit' with job_id NULL and description prefixed 「AI 修改」 is used; no schema change needed.)
