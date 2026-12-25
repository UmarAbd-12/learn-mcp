# Security Posture (`SECURITY.md` — Stockroom Inventory)

## 1. Authentication & Tenant Resolution
- OAuth 2.1 + PKCE via Better Auth (`src/auth.ts`), backed by dedicated Cloudflare D1 (`learn-mcp-step-21-prod-auth` / `learn-mcp-step-21-staging-auth`).
- Access tokens carry `org_id` via `customAccessTokenClaims` so invited users always reach the company they were invited to.
- Every `/mcp` request re-resolves `CallerContext` (`orgId`, `userId`, `role`, `tier`) from D1 (`resolveCallerContext`) — role demotion or member removal takes effect immediately on the next request.
- No tool accepts `orgId` or `userId` as an input parameter.

## 2. Database Isolation (Forced RLS)
- Every business table (`suppliers`, `warehouses`, `inventory_items`, `purchase_orders`, `purchase_order_items`, `stock_movements`, `audit_logs`, `company_subscriptions`, `stripe_events`, `policy_passages`) has `ENABLE ROW LEVEL SECURITY` and `FORCE ROW LEVEL SECURITY` with `USING` and `WITH CHECK` bound to `current_setting('app.tenant_id', true)`.
- Hyperdrive connects as `stockroom_connector` (`NOBYPASSRLS`, `NOCREATEDB`, `NOCREATEROLE`) with query caching disabled.
- The `stockroom_connector` password is never committed to migrations or git; it is injected at migration time via `CONNECTOR_PASSWORD` and stored only in Hyperdrive and `.dev.vars`.

## 3. Destructive Action Confirmation & Role Gating
- `approve_purchase_order`, `receive_purchase_order`, `cancel_purchase_order`, `adjust_stock`, `invite_member`, `remove_member`, `upgrade_plan`, and `list_audit_logs` enforce `admin`/`owner` role or `mcp:write` / `mcp:admin` scope.
- `cancel_purchase_order` requires an HMAC-SHA256 sealed `requestState` token (`ELICITATION_HMAC_SECRET`) bound to `{ orgId, userId, tool: "cancel_purchase_order", args: { poId }, exp }` plus exact `confirmText === poId`.
- All error messages and audit log summaries pass through `redactSecrets()` to strip connection strings, Bearer tokens, and API keys.
