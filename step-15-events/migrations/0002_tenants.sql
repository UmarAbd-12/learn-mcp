-- Tenant routing registry in D1: maps each company (org_id) to its isolation tier
-- and Hyperdrive / database binding name.
CREATE TABLE IF NOT EXISTS tenants (
  org_id TEXT PRIMARY KEY,
  tier TEXT NOT NULL DEFAULT 'shared' CHECK (tier IN ('shared', 'dedicated')),
  db_binding TEXT NOT NULL DEFAULT 'HYPERDRIVE',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
