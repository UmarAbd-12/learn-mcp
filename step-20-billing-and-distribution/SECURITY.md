# Security Threat Model & Hardening (`step-16-security-hardening`)

## 1. Assets Protected
- **Tenant business data in Neon** (`customers`, `products`, `orders`, `order_items`, `company_settings`, `policy_passages`, `company_playbooks`, `imports`, `reports`, `audit_logs`), isolated by `org_id` + PostgreSQL Row-Level Security (RLS).
- **OAuth / Auth state in D1** (`user`, `organization`, `member`, `tenants`, Better Auth sessions & OAuth tokens).
- **Per-user & per-company Durable Objects** (`UserState`: draft orders, write rate limits, event subscriptions, recent events, deduplication IDs).
- **Background Queues & Workflows** (`ORDER_IMPORTS_QUEUE`, `EVENTS_QUEUE`, `SALES_REPORT_WORKFLOW`).
- **Secrets** (`BETTER_AUTH_SECRET`, `ELICITATION_HMAC_SECRET`, `NEON_URL`, `NEON_CONNECTOR_URL`).

## 2. Attackers & Entry Points
- **Unauthenticated / wrong-audience caller**: Sends requests to `/mcp` with no token, expired token, wrong issuer, or a token issued for another MCP server.
- **Cross-tenant insider**: Authenticated user in Company A tries to read/modify Company B's orders, reports, tasks, events, or replay a confirmation token issued for Company B.
- **Stale / demoted user**: User starts a background import, Workflow, or event subscription, then is removed or demoted before the background step runs.
- **Prompt injection via untrusted data**: Malicious instructions placed in customer names, product descriptions, CSV rows, policy passages, or event payloads attempting to trick the model into calling write tools.
- **Secret / PII leakage**: Database URLs, tokens, or stack traces leaking in error messages, tool results, or audit logs.

## 3. Ranked Risks, Fixes & Proving Tests

| Rank | Risk | Mitigation / Fix | Proving Test |
| --- | --- | --- | --- |
| 1 | **Wrong-audience, wrong-issuer, or expired token** | `resolveCallerContext` in `src/auth.ts` enforces `audience: <origin>/mcp`, checks `iss` and `exp`, and returns HTTP `401` with `WWW-Authenticate` metadata. | `tests/security/security.test.ts` — rejects missing, malformed, and wrong-audience tokens with `401`. |
| 2 | **Cross-tenant data & confirmation replay** | Every Neon table enforces `FORCE ROW LEVEL SECURITY` on `app.tenant_id`; KV/DO keys are prefixed with `org:<orgId>:`; `verifyRequestState` binds HMAC-signed `requestState` to `orgId`, `userId`, `tool`, `argsHash`, and `exp`. | `tests/security/security.test.ts` — refuses `cancel_order` confirmation token replayed by another company/user, tampered args, or expired state. |
| 3 | **Destructive actions without explicit confirmation** | `cancel_order` (and `unsubscribe_events`) require `input_required` form-mode elicitation (or two-call `confirmationToken` fallback) with HMAC-sealed `requestState` and typed confirmation text. | `tests/security/security.test.ts` — first call returns `input_required` + sealed `requestState`; valid second call succeeds. |
| 4 | **Stale authority in background work** | Queue consumers (`queues.ts`, `events.ts`) and Workflow steps (`workflows.ts`, `tasks.ts`) re-check `resolveTenantMembership` in D1 right before consequential actions. | `tests/queues/queues.test.ts`, `tests/tasks/tasks.test.ts`, `tests/events/events.test.ts`. |
| 5 | **Prompt injection through untrusted text** | `sanitizeUntrustedData` strips control characters; tool outputs wrap DB/CSV/event text as untrusted data (`untrustedData: true`); React widgets escape all text nodes (no `dangerouslySetInnerHTML`). | `tests/security/security.test.ts` — customer/order text containing an injected write instruction is returned as data only and triggers zero writes. |
| 6 | **Missing scopes / least-privilege enforcement** | `requireScope` / `isAdmin` checks enforce role and scope per tool and return `403` when insufficient. | `tests/security/security.test.ts` & `tests/tenancy/tenancy.test.ts`. |
| 7 | **Secret leakage & missing audit trail** | `redactSecrets` scrubs DB URLs, bearer tokens, and keys from errors/logs; `recordAuditLog` writes to RLS-protected `audit_logs` in Neon; `list_audit_logs` is admin-only. | `tests/security/security.test.ts` — verifies `redactSecrets` and `audit_logs` recording without secret leakage. |

## 4. Secret Rotation Runbook
- `BETTER_AUTH_SECRET`: Rotate via `npx wrangler secret put BETTER_AUTH_SECRET` (invalidates active sessions/tokens; users re-authenticate).
- `ELICITATION_HMAC_SECRET`: Rotate via `npx wrangler secret put ELICITATION_HMAC_SECRET` (invalidates in-flight 5-minute confirmation tokens only).
- `NEON_URL` / `NEON_CONNECTOR_URL`: Rotate password in Neon Console, update Hyperdrive (`npx wrangler hyperdrive update <id> --connection-string=...`), then `npx wrangler secret put NEON_URL` and `NEON_CONNECTOR_URL`.
