CREATE TABLE IF NOT EXISTS audit_events (
  id UUID PRIMARY KEY,
  run_id TEXT NOT NULL,
  thread_id TEXT,
  agent TEXT NOT NULL,
  action TEXT NOT NULL,
  event_type TEXT NOT NULL CHECK (
    event_type IN ('task','plan','delegation','tool_call','memory','decision','escalation','queue','result','error')
  ),
  input_summary TEXT NOT NULL DEFAULT '',
  output_summary TEXT NOT NULL DEFAULT '',
  detail JSONB,
  duration_ms INTEGER,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS audit_events_run_created_idx ON audit_events(run_id, created_at ASC);
CREATE INDEX IF NOT EXISTS audit_events_created_idx ON audit_events(created_at DESC);
CREATE INDEX IF NOT EXISTS audit_events_agent_idx ON audit_events(agent, created_at DESC);

CREATE TABLE IF NOT EXISTS task_jobs (
  id TEXT PRIMARY KEY,
  run_id TEXT,
  thread_id TEXT NOT NULL,
  mode TEXT NOT NULL CHECK (mode IN ('guarded_graph','supervisor')),
  task TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('queued','running','pending_review','completed','failed')),
  current_agent TEXT NOT NULL DEFAULT 'queue',
  final_result TEXT NOT NULL DEFAULT '',
  error TEXT,
  duration_ms INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  started_at TIMESTAMPTZ,
  completed_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS task_jobs_created_idx ON task_jobs(created_at DESC);
CREATE INDEX IF NOT EXISTS task_jobs_thread_idx ON task_jobs(thread_id);
