Live MCP URL: `https://learn-mcp-step-06.uabdm.workers.dev/mcp`

# Step 06: Production Data Tools on Neon — Hyperdrive, Writes & Row-Level Security

Upgraded the Step 05 sales server for production multi-tenant traffic using **Cloudflare Hyperdrive**, a **least-privilege Postgres role**, **forced Row-Level Security (RLS)**, and transactional/paginated tools.

## Architecture & Security Decisions

- **Cloudflare Hyperdrive (`0f4e2989c8f1471c8b49bbc179c6f609`) with Caching Disabled:**
  Pools Postgres connections at the edge so short-lived Worker calls don't exhaust Neon connections. Query caching is **disabled** (`caching.disabled: true`) because a shared cache unaware of `app.tenant_id` could hand one company another company's rows.
- **Least-Privilege Role (`stockroom_connector`):**
  Migrations run as the owner role, while Hyperdrive connects as `stockroom_connector` (`NOBYPASSRLS`, no DDL, no `staging` schema access, `TRUNCATE` revoked on all business tables).
- **Forced Row-Level Security & `forTenant()` ([`db/migrations/0004_rls_and_connector_role.sql`](db/migrations/0004_rls_and_connector_role.sql), [`src/db.ts`](src/db.ts)):**
  - Every business table (`customers`, `categories`, `products`, `orders`, `order_items`) has `ENABLE` and `FORCE ROW LEVEL SECURITY` with `USING` and `WITH CHECK` policies on `org_id = current_setting('app.tenant_id', true)`.
  - `forTenant()` opens a transaction, sets `set_config('app.tenant_id', $1, true)` from the verified token (transaction-local only), runs the queries, and commits/rolls back.
  - Queries without a tenant fail closed with 0 rows, and "not found" errors are identical whether a record is missing or belongs to another company.

## Tools

- `list_orders` (`readOnlyHint: true`) — filters (`customerId`, `status`, `fromDate`, `toDate`, `productName`) + cursor pagination (`nextCursor`).
- `get_sales_summary` (`readOnlyHint: true`) — totals grouped by `month`, `product`, or `customer`.
- `create_order` — validates input, verifies customer & products inside `forTenant()`, copies `catalog_price_cents` into `unit_price_cents`, and inserts `orders` + `order_items` atomically.
- `describe_schema`, `answer_business_question`, `list_company_members` — carried forward from Steps 04–05.

## Verification & Data Matrix

- `npm test` runs [`test/index.test.ts`](test/index.test.ts) against the live `step-06` Neon branch:
  - Verifies 0 rows are returned across all 5 tables when no `app.tenant_id` is set.
  - Verifies planted-bug checks: a query with no `WHERE` clause inside `forTenant('isolated-org-b')` returns 0 `demo-org` rows, and an `INSERT` targeting `'demo-org'` is rejected by RLS `WITH CHECK`.
  - Verifies identical `"was not found"` errors across tenants.
- Client verification: tested `list_orders` pagination, `get_sales_summary`, and `create_order` in **Claude** (`claude.png`, `claude-2.png`) and **ChatGPT / Codex** (`chatgpt.png`, `chatgpt-2.png`).

## How to Run, Migrate & Deploy

```powershell
cd step-06-neon-production
npm install
npx wrangler d1 migrations apply learn-mcp-step-06-auth --local
npm run db:migrate
npm run typecheck
npm test
npx wrangler d1 migrations apply learn-mcp-step-06-auth --remote
npx wrangler secret put BETTER_AUTH_SECRET
npx wrangler secret put BETTER_AUTH_URL
npm run deploy
npm run db:seed -- <your-org-id>
```

## Reflection
- **What I built:** Implemented this step's capabilities into the remote Cloudflare Worker MCP server with strict per-company tenant isolation.
- **What surprised me / broke along the way:** Testing against both Claude and ChatGPT revealed how client tool caching, OAuth token scopes, and widget payload shapes differ across hosts.
- **What I'd change next time:** Separate every environment's D1/KV/Hyperdrive bindings from day one and run live Claude API evals immediately after each tool description change.
