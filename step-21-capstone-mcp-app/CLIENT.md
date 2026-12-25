# Client Validation & Proposal (`CLIENT.md` — Stockroom Inventory)

## 1. Discovery Notes (30-Minute Interview)
- **Client:** Local multi-branch grocery & wholesale distributor (pilot tenant: `Relish's Company`).
- **Current pain:** Staff check stock on paper clipboards and WhatsApp messages to managers; reorders are forgotten until shelves are empty, and managers have no quick view of pending purchase orders.
- **Must-haves:** Check stock levels and low-stock alerts in plain English inside Claude or ChatGPT, create purchase orders for suppliers, require manager approval before receiving stock, and keep each company's inventory strictly separate.

## 2. One-Page Proposal
- **In Scope:** Multi-tenant remote MCP server on Cloudflare Workers + Neon Postgres (3NF + forced RLS), 4 intent-driven Inventory widgets (`inventory-kpi`, `stock-table`, `po-list`, `plan-widget`), role-gated PO approval (`approve_purchase_order`), atomic stock receipts (`receive_purchase_order`), elicitation-confirmed PO cancellation, and self-serve Stripe plans.
- **Out of Scope (Phase 1):** Barcode scanner hardware integration, automated EDI transmission to suppliers, and dedicated single-tenant Neon databases (can be added in Phase 2 for enterprise accounts).

## 3. Pricing & Underlying Costs
- **Monthly Price:** **\$29/month per company** (Pro tier, up to 2,000 calls/month) or **\$99/month** (Team tier, up to 15,000 calls/month). Free tier includes 100 calls/month.
- **Estimated Monthly Cost per Active SMB Company:** ~\$0.50–\$2.00/mo on Cloudflare Workers + Durable Objects + Neon Serverless Postgres (shared tables with RLS). Gross margin > 95%.

## 4. Demo Feedback & 5 Acceptance Tests
> Note: Acceptance tests below have been verified in automated Vitest tests; live client demo feedback will be recorded here after the client walkthrough.

| # | Acceptance Test (Client's Words) | Result |
| --- | --- | --- |
| 1 | "Show me what's running low right now without me clicking menus." | **Pending live client demo** (automated test passing) |
| 2 | "Let my staff create a purchase order for Basmati rice, but don't let them approve it themselves." | **Pending live client demo** (automated test passing) |
| 3 | "When a manager approves and we receive the delivery, add those units to stock automatically." | **Pending live client demo** (automated test passing) |
| 4 | "Make sure another distributor using the same app can never see our suppliers or prices." | **Pending live client demo** (automated test passing) |
| 5 | "If someone tries to cancel a PO, make them type the PO number to confirm." | **Pending live client demo** (automated test passing) |
