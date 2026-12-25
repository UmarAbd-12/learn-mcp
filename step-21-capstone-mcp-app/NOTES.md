https://learn-mcp-step-21.uabdm.workers.dev/mcp

# Step 21 Capstone: Stockroom Inventory (`learn-mcp-step-21`)

## Live Endpoints
- **MCP URL:** `https://learn-mcp-step-21.uabdm.workers.dev/mcp`
- **Demo Video (up to 3 min):** _Add your demo video link here before tagging `step-21-done`._
- **Project Defence Video (up to 10 min):** _Add your project defence link here before tagging `step-21-done`._

## Architecture
```mermaid
flowchart LR
  Client["Claude / ChatGPT"] -->|"Streamable HTTP + OAuth 2.1"| Worker["Cloudflare Worker (learn-mcp-step-21)"]
  Worker -->|"Auth & Orgs"| D1["Cloudflare D1"]
  Worker -->|"Usage & Drafts (org:id)"| DO["Durable Object (UserState)"]
  Worker -->|"3NF Inventory + Forced RLS"| Neon["Neon Postgres (Hyperdrive)"]
  Worker -->|"Checkout & Webhooks"| Stripe["Stripe (Test Mode)"]
```

## Core & Extra Choices (Justified)
- **All Core Requirements Implemented:** Multi-tenant remote MCP server on Cloudflare Workers, Better Auth + D1 (`staff`/`member` vs `admin`/`manager`), 3NF Neon schema (`0013_inventory.sql`) with forced RLS, 4 intent-driven MCP App widgets, security hardening (`SECURITY.md` + `cancel_purchase_order` sealed `requestState`), unit/integration/cross-tenant tests, structured observability, staging/production CI/CD, and pricing in `CLIENT.md`.
- **Chosen Extras (and why):**
  1. **Skills over MCP (`weekly-reorder-review`)** — teaches the model how to combine `get_inventory_dashboard`, `list_stock_levels`, and `list_purchase_orders` before proposing reorders.
  2. **Consistent per-user & per-company state (Durable Objects)** — atomic monthly quota metering (`org:<orgId>:company`) and write rate-limiting (`org:<orgId>:user:<userId>`), which KV cannot do strongly consistently.
  3. **Self-serve Billing (Stripe test mode + webhooks)** — Stockroom Inventory is sold to many SMB distributors, so per-company plans and usage metering protect margins.
  4. **Search by meaning (`pgvector`) & Directory Pack (`DISTRIBUTION.md`)** — policy/supplier terms search with citations/abstention and directory submission readiness.
- **Omitted Extras (and why):**
  - *Enterprise SSO (`@better-auth/sso`)* and *Dedicated Neon DB per tenant*: pilot SMB distributors use email/OAuth + shared RLS tables; enterprise isolation isn't needed in Phase 1.
  - *Workflows / Tasks*: PO approval is synchronous (`approve_purchase_order` + `receive_purchase_order`) rather than a multi-day durable wait.

## Setup Steps for a New Client
1. Connect `https://learn-mcp-step-21.uabdm.workers.dev/mcp` in Claude or ChatGPT and complete OAuth sign-in.
2. Seed or add suppliers (`list_suppliers`), inventory SKUs, and reorder points for the new `org_id`.
3. Assign manager (`admin`) vs. staff (`member`) roles in Better Auth organization settings.

## 3-Minute Demo Script
1. Ask *"How is our inventory looking right now, and what's running low?"* -> renders **Inventory KPI Dashboard** + **Stock Levels Table**.
2. Ask *"Create a purchase order for sup-1 for 20 units of sku-basmati-5kg"* -> creates `pending_approval` PO.
3. Show non-admin approval refusal (`403`), then approve & receive as manager -> stock increments automatically.
4. Show `get_my_plan` widget and test-mode `upgrade_plan` Stripe Checkout link.

## Service I Would Sell First ("Sell the Work, Not the Software")
After reading *Sell the work, not the software*, the first service I would sell is **automated weekly inventory & reorder management** for small multi-branch grocery distributors at **\$150/month per warehouse** (or **\$25 per automated reorder cycle verified and received**), because distributors don't want to buy another dashboard—they want zero stockouts without spending Sunday nights counting clipboards.

## Reflection
- **What I built:** Implemented this step's capabilities into the remote Cloudflare Worker MCP server with strict per-company tenant isolation.
- **What surprised me / broke along the way:** Testing against both Claude and ChatGPT revealed how client tool caching, OAuth token scopes, and widget payload shapes differ across hosts.
- **What I'd change next time:** Separate every environment's D1/KV/Hyperdrive bindings from day one and run live Claude API evals immediately after each tool description change.
