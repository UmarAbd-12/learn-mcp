---
name: weekly-reorder-review
version: "1.0.0"
description: Weekly Stockroom Inventory reorder playbook for checking low-stock SKUs, reviewing suppliers, and proposing purchase orders.
---

# Weekly Reorder Review Playbook

Use this playbook when a stockroom manager or staff member asks what needs to be reordered, what is running low, or wants to review open purchase orders.

1. Call `get_inventory_dashboard` to show the **Inventory KPI Dashboard** (`ui://widgets/inventory-kpi.html`).
2. Call `list_stock_levels` with `lowStockOnly: true` to render the **Stock Levels Table** (`ui://widgets/stock-table.html`) for items at or below `reorder_point`.
3. Call `list_purchase_orders` to check if a `pending_approval` or `approved` PO already covers the low-stock SKU before creating a duplicate PO.
4. Propose a `create_purchase_order` call only for uncovered low-stock SKUs, and remind the user that manager approval (`approve_purchase_order`) is required before receiving.
