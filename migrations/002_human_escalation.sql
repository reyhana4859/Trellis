CREATE TABLE IF NOT EXISTS escalations (
  id UUID PRIMARY KEY,
  proposal_id TEXT NOT NULL UNIQUE,
  run_id UUID NOT NULL,
  thread_id TEXT NOT NULL,
  proposed_action TEXT NOT NULL,
  args JSONB NOT NULL,
  reason TEXT NOT NULL,
  confidence REAL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','approved','rejected','guided')),
  human_feedback TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  resolved_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS escalations_pending_created_idx ON escalations(status,created_at DESC);
CREATE TABLE IF NOT EXISTS action_executions (
  proposal_id TEXT PRIMARY KEY,
  status TEXT NOT NULL CHECK(status IN ('started','completed','failed')),
  result JSONB,
  error TEXT,
  started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  completed_at TIMESTAMPTZ
);
