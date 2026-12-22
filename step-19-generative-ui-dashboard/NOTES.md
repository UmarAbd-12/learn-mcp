https://learn-mcp-step-19.uabdm.workers.dev/mcp

# Step 19: Generative UI: An Intent-Driven Sales Dashboard

## Live Endpoint
- **MCP URL:** `https://learn-mcp-step-19.uabdm.workers.dev/mcp`

## Composable Widget Library (5 Widgets)
1. **KPI Overview Card (`ui://widgets/kpi-overview.html`)** — `get_dashboard_overview`: total fulfilled revenue, monthly revenue vs. `salesThresholdCents` progress bar, order status counts, active draft items, top product, and top customer.
2. **Sales Chart (`ui://widgets/sales-chart.html`)** — `get_sales_summary`: interactive revenue bar chart grouped by month, product, or customer.
3. **Orders Table (`ui://widgets/orders-table.html`)** — `list_orders`: paginated, filterable orders table.
4. **Order Form (`ui://widgets/order-form.html`)** — `open_order_form`, `create_order`, `add_to_draft`, `view_draft`, `submit_draft`: interactive order entry and draft persistence.
5. **Task Status / Report (`ui://widgets/task-status.html`)** — `generate_sales_report`, `get_report_status`: durable Workflow progress and approval status.

## Reflection: Where Generative UI Helps vs. Where Fixed UI Is Better
- **Where Generative UI helps:** Ad-hoc executive questions (*"how are we doing this month?"*, *"which products are driving revenue?"*, *"show me pending orders for Karachi Foods"*) are answered immediately with the right widget and live Neon data—zero menu navigation or training required.
- **Where a fixed UI is better:** High-frequency, repetitive operational workflows (like rapidly scanning barcodes, editing 50 order lines in a spreadsheet, or keyboard-only warehouse picking) are faster in a dedicated, fixed-layout screen where muscle memory and sub-100ms local state matter more than conversational flexibility.
