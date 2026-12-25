# Architecture & Isolation Overview

## Component Diagram
```mermaid
flowchart LR
  Client["Claude / ChatGPT"] -->|"Streamable HTTP + OAuth 2.1 (PKCE / CIMD)"| Worker["Cloudflare Worker (/mcp)"]
  Worker -->|"Auth, Orgs & Roles"| D1["Cloudflare D1"]
  Worker -->|"Per-User / Per-Company State"| DO["Durable Object (UserState)"]
  Worker -->|"Settings & Plan Cache"| KV["Workers KV (org:<id>:*)"]
  Worker -->|"Async Jobs & Events"| Queues["Cloudflare Queues + DLQ"]
  Worker -->|"Durable Reports"| WF["Cloudflare Workflows"]
  Worker -->|"Business Data + Forced RLS"| Hyperdrive["Hyperdrive -> Neon Postgres"]
```

## Non-Negotiable Invariants
1. **Tenant Context:** `orgId`, `userId`, and `role` are resolved once per request from the verified OAuth token and re-checked against D1 on every request. No tool ever accepts `orgId` or `userId` as input.
2. **Database Isolation:** Every business table in Neon enforces `FORCE ROW LEVEL SECURITY` on `current_setting('app.tenant_id', true)`, set per transaction via `forTenant`, connecting as `stockroom_connector` (`NOBYPASSRLS`).
3. **Cache & Object Naming:** All KV keys (`tenantKey`), Durable Object names (`tenantObjectName`), and background envelopes (`createTenantEnvelope`) are prefixed with `org:<orgId>`.
4. **Environment Separation:** Staging and production use separate D1 databases, KV namespaces, Hyperdrive configs, Queues, and Neon branches.
