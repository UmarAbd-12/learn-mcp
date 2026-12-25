# Distribution & Deployment (`DISTRIBUTION.md` — Stockroom Inventory)

## 1. Environments
- **Staging:** `learn-mcp-step-21-staging` (`https://learn-mcp-step-21-staging.uabdm.workers.dev/mcp`), isolated D1 (`learn-mcp-step-21-staging-auth`), isolated KV (`KV_STEP_21_STAGING`), isolated Hyperdrive (`learn-mcp-step-21-staging-hd`), isolated Neon branch (`step-21-staging`).
- **Production:** `learn-mcp-step-21` (`https://learn-mcp-step-21.uabdm.workers.dev/mcp`), isolated D1 (`learn-mcp-step-21-prod-auth`), isolated KV (`KV_STEP_21_PROD`), isolated Hyperdrive (`learn-mcp-step-21-prod-hd`), isolated Neon branch (`step-21-prod`).

## 2. Plans & Billing (Stripe Test Mode)
- **Free:** \$0/mo, 100 MCP calls/month.
- **Pro:** \$29/mo, 2,000 MCP calls/month.
- **Team:** \$99/mo, 15,000 MCP calls/month.
- Usage is metered atomically per company per month in Durable Object `UserState` (`org:<orgId>`).
- `upgrade_plan` creates a real Stripe Checkout Session (`api.stripe.com/v1/checkout/sessions`) and fails explicitly with `DomainError` if `STRIPE_SECRET_KEY` is missing or Stripe returns an error.
- `POST /webhooks/stripe` verifies `Stripe-Signature` in constant time, deduplicates `event.id` in `stripe_events`, ignores out-of-order older events, and resolves `orgId` from the stored checkout session.

## 3. Directory Listing Metadata
- **Product Name:** Stockroom Inventory
- **Endpoint:** `https://learn-mcp-step-21.uabdm.workers.dev/mcp`
- **Transport:** Streamable HTTP (`2026-07-28`)
- **Auth:** OAuth 2.1 + PKCE (`/.well-known/oauth-protected-resource`, `/.well-known/oauth-authorization-server`)
- **Widgets:** 4 interactive MCP Apps widgets (`inventory-kpi`, `stock-table`, `po-list`, `plan-widget`)
