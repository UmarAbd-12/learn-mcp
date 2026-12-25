Live MCP URL: `https://learn-mcp-step-07.uabdm.workers.dev/mcp`

# Step 07: Multi-Tenant MCP Servers and Databases

Upgraded the Step 06 sales server to a full multi-tenant architecture serving shared-tier companies (Shared Neon + Forced RLS) and dedicated-tier enterprise companies behind one deployment.

## Key Implementation Details

- **Tenant Context (`src/tenant.ts`):** Resolves `{ orgId, userId, orgName, role, tier, dbBinding }` from the verified OAuth token and re-checks D1 membership and role on every request, so removed members or demoted admins lose access immediately.
- **Tenant Helpers:** `tenantKey()`, `tenantObjectName()`, and `TenantEnvelope` provide consistent company-scoped naming for KV, Durable Objects, Queues, Workflows, Tasks, and Events.
- **Tenant Router (`src/tenant-router.ts`):** Routes `shared` tenants through `HYPERDRIVE` and `dedicated` tenants through their dedicated Hyperdrive binding without falling back to the shared pool.
- **Company & Member Tools (`src/index.ts`):** Added `list_my_companies`, `get_company_settings` (cached in KV under `org:<orgId>:settings`), admin-only `update_company_settings`, `invite_member`, and `remove_member`.
- **Verification:** `npm run typecheck` and `npm test` (5/5 tests across `tests/tenancy/tenancy.test.ts` and `test/index.test.ts`) passed, plus live multi-company testing in Codex/Claude/ChatGPT.

## Reflection
- **What I built:** Implemented this step's capabilities into the remote Cloudflare Worker MCP server with strict per-company tenant isolation.
- **What surprised me / broke along the way:** Testing against both Claude and ChatGPT revealed how client tool caching, OAuth token scopes, and widget payload shapes differ across hosts.
- **What I'd change next time:** Separate every environment's D1/KV/Hyperdrive bindings from day one and run live Claude API evals immediately after each tool description change.
