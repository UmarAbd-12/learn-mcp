---
name: monthly-sales-review
version: "2.0.0"
description: Intent-driven Stockroom sales dashboard playbook mapping plain-language manager and staff questions to composable KPI, chart, table, form, and report widgets.
---

# Monthly Sales Review Playbook

Use this playbook whenever a user asks a plain-language question about sales performance, orders, drafts, targets, or policies. Choose the right tool(s) and widget(s) directly from the user's intent—never ask them to navigate menus.

## 10-Intent-to-UI Mapping

| # | User Intent (Plain Language) | Primary Tool(s) | Widget Rendered |
| --- | --- | --- | --- |
| 1 | "How are we doing overall?" / "Are we hitting our monthly target?" | `get_dashboard_overview` | `ui://widgets/kpi-overview.html` (KPI Card) |
| 2 | "Show revenue by month / product / customer" | `get_sales_summary` | `ui://widgets/sales-chart.html` (Chart) |
| 3 | "Show recent / pending / fulfilled orders" | `list_orders` | `ui://widgets/orders-table.html` (Table) |
| 4 | "I want to place a new order" | `open_order_form` or `create_order` | `ui://widgets/order-form.html` (Form) |
| 5 | "Start or finish my draft order" | `add_to_draft`, `view_draft`, `submit_draft` | `ui://widgets/order-form.html` (Form) |
| 6 | "Generate an executive sales report" | `generate_sales_report` | `ui://widgets/task-status.html` (Report/Task) |
| 7 | "Check my report approval or progress" | `get_report_status`, `approve_report` | `ui://widgets/task-status.html` (Report/Task) |
| 8 | "What is our return or discount policy?" | `search_sales_policy` | Narrative with exact citations |
| 9 | "Notify me on new orders or target milestones" | `subscribe_events`, `list_recent_events` | Narrative + follow-up widget |
| 10 | "Cancel an order safely" | `cancel_order` | `input_required` confirmation |

## Workflow

1. **Match the intent** to one or more tools above (for broad questions like "monthly sales review", combine `get_dashboard_overview` + `get_sales_summary` + `list_orders`).
2. **Ground every number** in the structured tool output—never invent totals or cite missing policies.
3. **Suggest one clear next action** when relevant (e.g., following up on pending orders or starting a report task).
