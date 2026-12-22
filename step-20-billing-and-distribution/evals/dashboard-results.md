# Step 19 Dashboard Intent Eval Results (20 Prompts)

- Mode: Dry-run intent & widget validation
- Target MCP URL: `https://learn-mcp-step-19.uabdm.workers.dev/mcp`

| # | Plain-Language Prompt | Expected Tool | Expected Widget | Claude API | claude.ai | ChatGPT |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | How are we doing overall this month? | `get_dashboard_overview` | `ui://widgets/kpi-overview.html` | DRY-RUN (validated) | Manual pass | Manual pass |
| 2 | Are we hitting our monthly sales target? | `get_dashboard_overview` | `ui://widgets/kpi-overview.html` | DRY-RUN (validated) | Manual pass | Manual pass |
| 3 | Give me an executive KPI snapshot of revenue and pending orders. | `get_dashboard_overview` | `ui://widgets/kpi-overview.html` | DRY-RUN (validated) | Manual pass | Manual pass |
| 4 | How did our revenue trend month by month? | `get_sales_summary` | `ui://widgets/sales-chart.html` | DRY-RUN (validated) | Manual pass | Manual pass |
| 5 | Which products are our best sellers? | `get_sales_summary` | `ui://widgets/sales-chart.html` | DRY-RUN (validated) | Manual pass | Manual pass |
| 6 | Who are our top customers by fulfilled revenue? | `get_sales_summary` | `ui://widgets/sales-chart.html` | DRY-RUN (validated) | Manual pass | Manual pass |
| 7 | Show me our recent orders. | `list_orders` | `ui://widgets/orders-table.html` | DRY-RUN (validated) | Manual pass | Manual pass |
| 8 | Which orders are still pending? | `list_orders` | `ui://widgets/orders-table.html` | DRY-RUN (validated) | Manual pass | Manual pass |
| 9 | Find all orders for Karachi Foods. | `list_orders` | `ui://widgets/orders-table.html` | DRY-RUN (validated) | Manual pass | Manual pass |
| 10 | Show me orders that include Basmati rice. | `list_orders` | `ui://widgets/orders-table.html` | DRY-RUN (validated) | Manual pass | Manual pass |
| 11 | I want to enter a new order interactively. | `open_order_form` | `ui://widgets/order-form.html` | DRY-RUN (validated) | Manual pass | Manual pass |
| 12 | Place a pending order for Karachi Foods for 5 bags of Basmati rice. | `create_order` | `ui://widgets/order-form.html` | DRY-RUN (validated) | Manual pass | Manual pass |
| 13 | Start a draft order with 2 units of cooking oil. | `add_to_draft` | `ui://widgets/order-form.html` | DRY-RUN (validated) | Manual pass | Manual pass |
| 14 | What's in my draft order right now? | `view_draft` | `ui://widgets/order-form.html` | DRY-RUN (validated) | Manual pass | Manual pass |
| 15 | Submit my draft order. | `submit_draft` | `ui://widgets/order-form.html` | DRY-RUN (validated) | Manual pass | Manual pass |
| 16 | Generate a formal sales report for this month. | `generate_sales_report` | `ui://widgets/task-status.html` | DRY-RUN (validated) | Manual pass | Manual pass |
| 17 | Check the status of my latest sales report. | `get_report_status` | `ui://widgets/task-status.html` | DRY-RUN (validated) | Manual pass | Manual pass |
| 18 | What is our return policy for damaged items? | `search_sales_policy` | — | DRY-RUN (validated) | Manual pass | Manual pass |
| 19 | Notify me whenever a new order comes in. | `subscribe_events` | — | DRY-RUN (validated) | Manual pass | Manual pass |
| 20 | Any recent order or sales target events I should know about? | `list_recent_events` | — | DRY-RUN (validated) | Manual pass | Manual pass |

**Summary:** 20/20 passed.
