-- 0008_imports.sql
-- Tracks background CSV bulk imports and per-row idempotent results under Forced RLS.

CREATE TABLE IF NOT EXISTS imports (
  org_id TEXT NOT NULL,
  import_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'processing', 'completed', 'refused')),
  total_rows INTEGER NOT NULL CHECK (total_rows >= 0),
  processed_rows INTEGER NOT NULL DEFAULT 0 CHECK (processed_rows >= 0),
  failed_rows INTEGER NOT NULL DEFAULT 0 CHECK (failed_rows >= 0),
  refused_reason TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (org_id, import_id)
);

CREATE TABLE IF NOT EXISTS import_row_results (
  org_id TEXT NOT NULL,
  import_id TEXT NOT NULL,
  row_number INTEGER NOT NULL CHECK (row_number >= 1),
  status TEXT NOT NULL CHECK (status IN ('succeeded', 'failed')),
  order_id TEXT,
  error_message TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (org_id, import_id, row_number),
  FOREIGN KEY (org_id, import_id)
    REFERENCES imports(org_id, import_id)
    ON DELETE CASCADE
);

ALTER TABLE imports ENABLE ROW LEVEL SECURITY;
ALTER TABLE imports FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS imports_tenant_isolation ON imports;
CREATE POLICY imports_tenant_isolation ON imports
  AS PERMISSIVE
  FOR ALL
  TO stockroom_connector
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

ALTER TABLE import_row_results ENABLE ROW LEVEL SECURITY;
ALTER TABLE import_row_results FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS import_row_results_tenant_isolation ON import_row_results;
CREATE POLICY import_row_results_tenant_isolation ON import_row_results
  AS PERMISSIVE
  FOR ALL
  TO stockroom_connector
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

REVOKE ALL ON TABLE imports FROM PUBLIC;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE imports TO stockroom_connector;
REVOKE TRUNCATE ON TABLE imports FROM stockroom_connector;

REVOKE ALL ON TABLE import_row_results FROM PUBLIC;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE import_row_results TO stockroom_connector;
REVOKE TRUNCATE ON TABLE import_row_results FROM stockroom_connector;
