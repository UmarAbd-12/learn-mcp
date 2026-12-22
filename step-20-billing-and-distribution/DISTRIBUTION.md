# Distribution & Directory Submission (`step-20-billing-and-distribution`)

## 1. Distribution Strategy
- **Public Directory Listing (Claude Connectors Directory & ChatGPT Plugin Directory):** Self-serve SMB distributors and retailers sign up via OAuth, start on the `Free` plan (100 calls/month), and upgrade to `Pro` (\$29/mo) or `Team` (\$99/mo) via Stripe Checkout outside the chat.
- **Private Custom Connector:** Enterprise clients requiring dedicated Neon databases (`tier: "dedicated"`) receive a dedicated connector URL and SAML/OIDC SSO.

## 2. Directory Review Checklist
- [x] **Streamable HTTP `/mcp` endpoint** with OAuth 2.1 + PKCE + CIMD metadata (`/.well-known/oauth-protected-resource`).
- [x] **Strict multi-tenancy**: `org_id` resolved from verified token + D1 membership on every request, forced RLS in Neon, company-prefixed KV/DO keys.
- [x] **Tool annotations**: `readOnlyHint`, `destructiveHint`, `idempotentHint`, and `openWorldHint` set accurately on every tool.
- [x] **Confirmations & Payments**: Destructive tools use form-mode elicitation (`input_required` + HMAC-sealed `requestState`); upgrades use URL-mode elicitation to Stripe Checkout (never collecting card details in chat or widgets).
- [x] **Observability & Security**: Structured `mcp.tool.call` logs, `SECURITY.md` threat model, `OBSERVABILITY.md` runbook, and secret redaction.
- [x] **Cross-client verification**: Tested in `claude.ai`, Claude Desktop, and ChatGPT (`TEST_PLAN.md`).

## 3. Privacy Policy (Draft)
- **Data Collected:** Company name, user name/email (for OAuth authentication in D1), and business sales records (customers, products, orders, policies) stored in isolated Neon PostgreSQL tables.
- **Data Isolation:** Every business row is isolated by `org_id` with PostgreSQL Row-Level Security. No customer data is used to train foundation models.
- **Payments:** Processed exclusively by Stripe; Stockroom never stores credit card numbers.
- **Retention & Deletion:** Companies may export or request deletion of all tenant rows at any time by contacting `support@stockroom-mcp.example`.

## 4. Terms of Service (Draft)
- **Plans & Quotas:** `Free` (100 calls/mo, \$0), `Pro` (2,000 calls/mo, \$29/mo), and `Team` (15,000 calls/mo, \$99/mo). Subscriptions renew monthly via Stripe and may be cancelled anytime.
- **Acceptable Use:** Automated abuse, cross-tenant probing, or exceeding rate limits may result in suspension.

## 5. Reviewer Test Account Plan
- **MCP URL:** `https://learn-mcp-step-20.uabdm.workers.dev/mcp`
- **Reviewer Account:** Dedicated demo user in `Relish's Company` (pre-seeded with 12 months of sample orders, customers, products, and policy documents).
- **Required Screenshots:**
  1. `claude.png`: Usage limit / `get_my_plan` + test-mode upgrade in Claude.
  2. `chatgpt.png`: Usage limit / `get_my_plan` + test-mode upgrade in ChatGPT.

## 6. Remaining Items Before Public Submission
- Replace test-mode Stripe keys (`sk_test_...`) with live-mode Stripe keys and register the production webhook URL (`https://learn-mcp-step-20.uabdm.workers.dev/webhooks/stripe`) in Stripe Dashboard.
- Publish the Privacy Policy and Terms of Service at public `https://` URLs on a custom domain and provide reviewer test credentials in the directory submission form.
