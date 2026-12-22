CREATE TABLE IF NOT EXISTS plans (
  plan_id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  monthly_limit INTEGER NOT NULL CHECK (monthly_limit > 0),
  price_cents INTEGER NOT NULL CHECK (price_cents >= 0)
);

INSERT INTO plans (plan_id, name, monthly_limit, price_cents) VALUES
  ('free', 'Free', 100, 0),
  ('pro', 'Pro', 2000, 2900),
  ('team', 'Team', 15000, 9900)
ON CONFLICT (plan_id) DO UPDATE SET
  name = EXCLUDED.name,
  monthly_limit = EXCLUDED.monthly_limit,
  price_cents = EXCLUDED.price_cents;

CREATE TABLE IF NOT EXISTS company_subscriptions (
  org_id TEXT PRIMARY KEY,
  plan_id TEXT NOT NULL REFERENCES plans(plan_id),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'cancelled', 'past_due')),
  stripe_customer_id TEXT,
  stripe_subscription_id TEXT,
  last_event_created_at BIGINT NOT NULL DEFAULT 0,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE company_subscriptions ENABLE ROW LEVEL SECURITY;
ALTER TABLE company_subscriptions FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS company_subscriptions_tenant_isolation ON company_subscriptions;
CREATE POLICY company_subscriptions_tenant_isolation ON company_subscriptions
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

CREATE TABLE IF NOT EXISTS checkout_sessions (
  session_id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL,
  plan_id TEXT NOT NULL REFERENCES plans(plan_id),
  created_by_user_id TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'completed', 'expired')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_checkout_sessions_org
  ON checkout_sessions (org_id, created_at DESC);

CREATE TABLE IF NOT EXISTS stripe_webhook_events (
  event_id TEXT PRIMARY KEY,
  event_type TEXT NOT NULL,
  org_id TEXT,
  processed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

GRANT SELECT ON plans TO stockroom_connector;
GRANT SELECT, INSERT, UPDATE ON company_subscriptions TO stockroom_connector;
GRANT SELECT, INSERT, UPDATE ON checkout_sessions TO stockroom_connector;
GRANT SELECT, INSERT ON stripe_webhook_events TO stockroom_connector;
