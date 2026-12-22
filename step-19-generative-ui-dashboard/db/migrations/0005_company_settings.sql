-- Per-company settings stored in Neon with Forced Row-Level Security
CREATE TABLE IF NOT EXISTS company_settings (
  org_id TEXT PRIMARY KEY,
  currency TEXT NOT NULL DEFAULT 'USD' CHECK (char_length(currency) = 3),
  fiscal_year_start INTEGER NOT NULL DEFAULT 1 CHECK (fiscal_year_start BETWEEN 1 AND 12),
  sales_threshold_cents BIGINT NOT NULL DEFAULT 100000 CHECK (sales_threshold_cents >= 0),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE company_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE company_settings FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS company_settings_tenant_isolation ON company_settings;
CREATE POLICY company_settings_tenant_isolation ON company_settings
  AS PERMISSIVE
  FOR ALL
  TO stockroom_connector
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

REVOKE ALL ON TABLE company_settings FROM PUBLIC;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE company_settings TO stockroom_connector;
REVOKE TRUNCATE ON TABLE company_settings FROM stockroom_connector;
