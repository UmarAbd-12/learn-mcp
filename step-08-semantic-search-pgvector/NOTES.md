Live MCP URL: `https://learn-mcp-step-08.uabdm.workers.dev/mcp`

# Step 08: Search by Meaning with pgvector — Answers That Cite or Abstain

Added tenant-scoped semantic search over sales policies and product descriptions using `pgvector` in Neon Postgres and `@cf/baai/bge-m3` (1,024 dimensions) on Cloudflare Workers AI.

## Retrieval & Eval Results

- **Model:** `@cf/baai/bge-m3` (1,024 dimensions) via Workers AI `AI` binding (with deterministic `USE_TEST_EMBEDDER=true` for unit tests and CI).
- **Similarity Threshold:** `0.55` (`DEFAULT_SIMILARITY_THRESHOLD` in `src/embeddings.ts`).
- **Eval Run (`npm run eval:retrieval` on `evals/retrieval.json`):**
  - `found-in-top-3`: **10/10**
  - `abstentions`: **2/2**
- **Test Suite (`npm test`):** **3 test files passed, 8/8 tests passed** (`tests/retrieval/retrieval.test.ts`, `tests/tenancy/tenancy.test.ts`, `test/index.test.ts`).

## Key Implementation Details

- **Migration (`db/migrations/0006_pgvector_policies.sql`):** Enabled `vector`, created `policy_documents` and `policy_passages` (`vector(1024)`), added `products.description_embedding`, enforced Forced RLS on all policy tables, and added HNSW cosine indexes.
- **Tools (`src/index.ts`):**
  - `search_sales_policy`: Searches the caller's company policies and returns up to 3 cited passages (`documentId`, `line`, `similarity`) or `abstained: true` below threshold.
  - `find_products`: Searches product descriptions by meaning inside the caller's company.
  - `add_policy_document` (admin-only): Splits a document into one passage per line, embeds via `AI`, and replaces the document atomically.

## Project Defence Recording

- Recording link: _Add your project defence video link here (see `SUBMITTING.md`)._
