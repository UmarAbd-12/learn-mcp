-- 0007_company_playbooks.sql
-- Stores per-company playbook data (sales targets, product terms, sign-off steps)
-- with Forced Row-Level Security and an incrementing version counter.

CREATE TABLE IF NOT EXISTS company_playbooks (
  org_id TEXT PRIMARY KEY,
  monthly_target_cents BIGINT NOT NULL DEFAULT 500000 CHECK (monthly_target_cents >= 0),
  product_terms TEXT NOT NULL DEFAULT 'Standard catalog terms apply.',
  signoff_steps TEXT NOT NULL DEFAULT 'Manager sign-off required for discounts above 10%.',
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE company_playbooks ENABLE ROW LEVEL SECURITY;
ALTER TABLE company_playbooks FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS company_playbooks_tenant_isolation ON company_playbooks;
CREATE POLICY company_playbooks_tenant_isolation ON company_playbooks
  AS PERMISSIVE
  FOR ALL
  TO stockroom_connector
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

REVOKE ALL ON TABLE company_playbooks FROM PUBLIC;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE company_playbooks TO stockroom_connector;
REVOKE TRUNCATE ON TABLE company_playbooks FROM stockroom_connector;
