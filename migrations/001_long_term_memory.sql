CREATE EXTENSION IF NOT EXISTS pgcrypto;
CREATE TABLE IF NOT EXISTS runs (
  id UUID PRIMARY KEY, task TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'running',
  final_result TEXT, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS entities (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(), name TEXT NOT NULL, type TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS entities_name_type_unique ON entities(lower(name),lower(type));
CREATE TABLE IF NOT EXISTS facts (
  id UUID PRIMARY KEY, entity_id UUID NOT NULL REFERENCES entities(id),
  content TEXT NOT NULL, fact_key TEXT, source_run_id UUID NOT NULL REFERENCES runs(id),
  confidence REAL NOT NULL CHECK(confidence >= 0 AND confidence <= 1),
  status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','superseded')),
  superseded_by UUID REFERENCES facts(id), created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS facts_entity_status_idx ON facts(entity_id,status);
CREATE INDEX IF NOT EXISTS facts_source_run_idx ON facts(source_run_id);
