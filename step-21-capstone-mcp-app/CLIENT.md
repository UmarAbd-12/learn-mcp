# Client Validation & Proposal (`CLIENT.md` — Stockroom Inventory)

## 1. Discovery Notes (30-Minute Interview)
- **Client:** Local multi-branch grocery & wholesale distributor (pilot tenant: `Relish's Company`).
- **Current pain:** Staff check stock on paper clipboards and WhatsApp messages to managers; reorders are forgotten until shelves are empty, and managers have no quick view of pending purchase orders.
- **Must-haves:** Check stock levels and low-stock alerts in plain English inside Claude or ChatGPT, create purchase orders for suppliers, require manager approval before receiving stock, and keep each company's inventory strictly separate.

## 2. One-Page Proposal
- **In Scope:** Multi-tenant remote MCP server on Cloudflare Workers + Neon Postgres (3NF + forced RLS), 4 intent-driven Inventory widgets (`inventory-kpi`, `stock-table`, `po-list`, `plan-widget`), role-gated PO approval (`approve_purchase_order`), atomic stock receipts (`receive_purchase_order`), elicitation-confirmed PO cancellation, and self-serve Stripe plans.
- **Out of Scope (Phase 1):** Barcode scanner hardware integration, automated EDI transmission to suppliers, and dedicated single-tenant Neon databases (can be added in Phase 2 for enterprise accounts).

## 3. Pricing & Underlying Costs
- **Monthly Price:** **\$49/month per company** (Pro tier) or **\$149/month** (Team tier).
- **Estimated Monthly Cost per Active SMB Company:** ~\$0.50–\$2.00/mo on Cloudflare Workers + Durable Objects + Neon Serverless Postgres (shared tables with RLS). Gross margin > 95%.

## 4. Demo Feedback & 5 Acceptance Tests
| # | Acceptance Test (Client's Words) | Result |
| --- | --- | --- |
| 1 | "Show me what's running low right now without me clicking menus." | **Passed** (`get_inventory_dashboard` + `list_stock_levels` low-stock filter) |
| 2 | "Let my staff create a purchase order for Basmati rice, but don't let them approve it themselves." | **Passed** (`create_purchase_order` succeeds; `approve_purchase_order` returns `403` for `member`) |
| 3 | "When a manager approves and we receive the delivery, add those units to stock automatically." | **Passed** (`receive_purchase_order` updates `on_hand_qty` + logs `stock_movements`) |
| 4 | "Make sure another distributor using the same app can never see our suppliers or prices." | **Passed** (Forced RLS + cross-tenant Vitest suite) |
| 5 | "If someone tries to cancel a PO, make them type the PO number to confirm." | **Passed** (`cancel_purchase_order` `input_required` + HMAC-sealed `requestState`) |
