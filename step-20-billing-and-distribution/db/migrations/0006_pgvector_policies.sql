-- 0006_pgvector_policies.sql
-- Enables pgvector in Neon, creates tenant-scoped policy_documents and policy_passages
-- with 1,024-dim bge-m3 embeddings, adds product description embeddings, and enforces
-- Forced Row-Level Security + HNSW cosine indexes.

CREATE EXTENSION IF NOT EXISTS vector;

CREATE TABLE IF NOT EXISTS policy_documents (
  org_id TEXT NOT NULL,
  document_id TEXT NOT NULL,
  title TEXT NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (org_id, document_id)
);

CREATE TABLE IF NOT EXISTS policy_passages (
  org_id TEXT NOT NULL,
  document_id TEXT NOT NULL,
  line INTEGER NOT NULL CHECK (line >= 1),
  content TEXT NOT NULL CHECK (char_length(content) > 0),
  embedding vector(1024) NOT NULL,
  PRIMARY KEY (org_id, document_id, line),
  FOREIGN KEY (org_id, document_id)
    REFERENCES policy_documents(org_id, document_id)
    ON DELETE CASCADE
);

ALTER TABLE products ADD COLUMN IF NOT EXISTS description TEXT;
ALTER TABLE products ADD COLUMN IF NOT EXISTS description_embedding vector(1024);

-- Forced Row-Level Security on policy tables
ALTER TABLE policy_documents ENABLE ROW LEVEL SECURITY;
ALTER TABLE policy_documents FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS policy_documents_tenant_isolation ON policy_documents;
CREATE POLICY policy_documents_tenant_isolation ON policy_documents
  AS PERMISSIVE
  FOR ALL
  TO stockroom_connector
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

ALTER TABLE policy_passages ENABLE ROW LEVEL SECURITY;
ALTER TABLE policy_passages FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS policy_passages_tenant_isolation ON policy_passages;
CREATE POLICY policy_passages_tenant_isolation ON policy_passages
  AS PERMISSIVE
  FOR ALL
  TO stockroom_connector
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

REVOKE ALL ON TABLE policy_documents FROM PUBLIC;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE policy_documents TO stockroom_connector;
REVOKE TRUNCATE ON TABLE policy_documents FROM stockroom_connector;

REVOKE ALL ON TABLE policy_passages FROM PUBLIC;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE policy_passages TO stockroom_connector;
REVOKE TRUNCATE ON TABLE policy_passages FROM stockroom_connector;

-- HNSW cosine distance indexes for fast approximate nearest-neighbour search
CREATE INDEX IF NOT EXISTS idx_policy_passages_embedding_hnsw
  ON policy_passages USING hnsw (embedding vector_cosine_ops);

CREATE INDEX IF NOT EXISTS idx_products_description_embedding_hnsw
  ON products USING hnsw (description_embedding vector_cosine_ops);
