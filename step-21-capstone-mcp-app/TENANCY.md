# Tenancy Decision Record (`step-07-multi-tenancy`)

## 1. Isolation Model Comparison

Stockroom serves both small distributors on a shared plan and enterprise retailers that require their own database and sign-in. Below is the comparison of the three PostgreSQL / Neon multi-tenant isolation models:

| Dimension | Shared Schema + Forced RLS (Pool) | Schema per Tenant (Bridge) | Database / Neon Project per Tenant (Silo) |
| --- | --- | --- | --- |
| **Isolation** | Logical isolation enforced by Postgres `ENABLE` + `FORCE ROW LEVEL SECURITY` (`USING` and `WITH CHECK` on `app.tenant_id`). Requires careful handling of pooled connections (`set_config(..., true)` per transaction), keys, views, and `TRUNCATE`. | Separate Postgres schemas (`org_<id>.orders`) inside one database. Risk of `search_path` bugs or cross-schema joins if misconfigured. | Physical database-level (or Neon project-level) separation. Strongest blast-radius isolation; one tenant's credentials cannot reach another's database. |
| **Cost** | Lowest. One Neon database and one Hyperdrive config serve thousands of small tenants. | Medium. Single database, but Postgres catalog bloat (`pg_class`, `pg_attribute`) degrades performance at thousands of schemas. | Highest. Dedicated Neon database/project and Hyperdrive config per enterprise tenant. |
| **Migrations** | Run once against the shared database. Instant and atomic. | Must loop over every tenant schema; partial failures leave schemas out of sync. | Must run numbered migrations across every dedicated database (automated via `npm run db:migrate:all`). |
| **Noisy Neighbours** | Shared compute and I/O; mitigated with per-company rate limits, query limits, and pagination. | Shared compute and I/O; same noisy-neighbour risk as shared schema. | Compute/connection pools can be isolated per database or Neon project. |
| **Backups & Restore** | Point-in-time recovery restores the entire database; per-tenant restore requires logical export/filtering. | Same database-level PITR; per-schema restore is manual. | Independent Neon branches, PITR, and per-tenant restore/export out of the box. |
| **Compliance** | Suitable for most SaaS/SMB customers when paired with Forced RLS and audit logging. | Rarely satisfies strict contractual "dedicated database" clauses on its own. | Meets strict enterprise data-residency, audit, and contractual isolation requirements. |

## 2. Decision

Stockroom uses a **hybrid two-tier model**:

1. **Shared tier (default):** Shared schema with `ENABLE` + `FORCE ROW LEVEL SECURITY` on all business tables in Neon, accessed through the shared `HYPERDRIVE` binding using the least-privilege `stockroom_connector` role (no `BYPASSRLS`). Every business row carries `org_id`, and `forTenant()` sets `app.tenant_id` for the duration of a single transaction (`set_config('app.tenant_id', $1, true)`).
2. **Enterprise tier (`dedicated`):** Dedicated Neon database accessed through its own Hyperdrive binding (e.g., `HYPERDRIVE_ENTERPRISE`), selected transparently by the **tenant router** (`src/tenant-router.ts`) based on the `tenants` table. Both tiers run the exact same numbered migrations and `forTenant()` transaction wrapper so **no tool code knows which tier it is using**.

## 3. Tenant Context Surface Map

Every place the server touches company data receives a verified `TenantContext` (`{ orgId, userId, orgName, role, tier }`) resolved once per request in `resolveTenantContext()`:

- **Verified Token & D1 Membership Check (`src/tenant.ts`, `src/auth.ts`):** `orgId` and `userId` come exclusively from the verified OAuth access token. On every request, D1 (`member` + `organization` tables) is queried to verify active membership and read the caller's current `role` (`admin` or `member`). No tool, resource, or prompt accepts `org_id` or `user_id` as input.
- **Business Database (`src/db.ts`, `src/tenant-router.ts`):** All tools (`list_orders`, `get_sales_summary`, `create_order`, `answer_business_question`, `compare_designs`, `get_company_settings`, `update_company_settings`) call `forTenant(env, tenant, fn)`, which routes to the shared or dedicated Hyperdrive binding and executes `SELECT set_config('app.tenant_id', $1, true)` inside the transaction.
- **Workers KV (`src/tenant.ts`):** Company settings and future cached entries use `tenantKey(tenant, ...parts)` -> `org:<orgId>:...` (e.g., `org:<orgId>:settings`).
- **Durable Objects (`src/tenant.ts`):** Future per-user and per-company Durable Objects use `tenantObjectName(tenant, scope)` -> `org:<orgId>:user:<userId>` or `org:<orgId>:company`.
- **Background Work (`src/tenant.ts`):** Queue messages, Workflow params, Tasks, and Events carry `TenantEnvelope` (`{ orgId, userId, requestId }`) and re-verify membership/role before executing writes.
- **Logs & Errors (`src/index.ts`):** Errors are sanitized (`DomainError` or generic message) so no cross-tenant rows or internal IDs leak.

## 4. Cross-Tenant Test Results (`tests/tenancy/`)

- `npm run typecheck` (`wrangler types && tsc`): **Passed** (0 errors).
- `npm run db:migrate`: **Passed** (`0001_staging_flat_sales.sql` through `0005_company_settings.sql` applied).
- `npm test` (`vitest run`): **Passed** (2 test files, 5/5 tests passing):
  - `tests/tenancy/tenancy.test.ts`: **3/3 passed** (tenant helpers, shared vs. dedicated routing, no `org_id`/`user_id` tool inputs, cross-company rejection, `403` for non-admin settings updates, `401` immediately after member removal, and RLS-enforced zero-row isolation without `WHERE`).
  - `test/index.test.ts`: **2/2 passed** (tool registration, identical not-found errors across tenants, and forced RLS data matrix across all 5 sales tables).
