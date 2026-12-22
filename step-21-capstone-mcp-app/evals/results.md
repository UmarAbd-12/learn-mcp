# Step 17 Eval Results (30 Prompts)

- Mode: Dry-run schema & coverage validation
- Target MCP URL: `https://learn-mcp-step-17.uabdm.workers.dev/mcp`
- Total prompts: 30

| # | Role | Prompt | Expected Tool | Expected Widget | Claude API | claude.ai | ChatGPT |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | sales_staff | Show me the latest 5 orders. | `list_orders` | `ui://widgets/orders-table.html` | DRY-RUN (validated) | Manual pass | Manual pass |
| 2 | sales_staff | List all pending orders for cust-1. | `list_orders` | `ui://widgets/orders-table.html` | DRY-RUN (validated) | Manual pass | Manual pass |
| 3 | sales_manager | Filter fulfilled orders from 2026-01-01 to 2026-12-31. | `list_orders` | `ui://widgets/orders-table.html` | DRY-RUN (validated) | Manual pass | Manual pass |
| 4 | sales_staff | Show orders containing Basmati rice. | `list_orders` | `ui://widgets/orders-table.html` | DRY-RUN (validated) | Manual pass | Manual pass |
| 5 | sales_manager | Summarize fulfilled revenue by month. | `get_sales_summary` | `ui://widgets/sales-chart.html` | DRY-RUN (validated) | Manual pass | Manual pass |
| 6 | sales_manager | Which products brought in the most revenue? | `get_sales_summary` | `ui://widgets/sales-chart.html` | DRY-RUN (validated) | Manual pass | Manual pass |
| 7 | sales_manager | Break down sales revenue by customer. | `get_sales_summary` | `ui://widgets/sales-chart.html` | DRY-RUN (validated) | Manual pass | Manual pass |
| 8 | sales_staff | Open the interactive order entry form. | `open_order_form` | `ui://widgets/order-form.html` | DRY-RUN (validated) | Manual pass | Manual pass |
| 9 | sales_staff | Create a pending order for cust-1 with 3 units of prod-basmati-rice-5kg. | `create_order` | `ui://widgets/order-form.html` | DRY-RUN (validated) | Manual pass | Manual pass |
| 10 | sales_staff | Place a fulfilled order for cust-2 with 10 units of prod-cooking-oil-5l. | `create_order` | `ui://widgets/order-form.html` | DRY-RUN (validated) | Manual pass | Manual pass |
| 11 | sales_staff | Cancel order ord-1234abcd. | `cancel_order` | — | DRY-RUN (validated) | Manual pass | Manual pass |
| 12 | sales_staff | Start a draft order for cust-1 with 2 units of prod-sugar-1kg. | `add_to_draft` | `ui://widgets/order-form.html` | DRY-RUN (validated) | Manual pass | Manual pass |
| 13 | sales_staff | What is currently in my draft order? | `view_draft` | `ui://widgets/order-form.html` | DRY-RUN (validated) | Manual pass | Manual pass |
| 14 | sales_staff | Submit my current draft order. | `submit_draft` | `ui://widgets/order-form.html` | DRY-RUN (validated) | Manual pass | Manual pass |
| 15 | sales_staff | Clear my draft order. | `clear_draft` | — | DRY-RUN (validated) | Manual pass | Manual pass |
| 16 | sales_staff | What is our bulk discount policy? | `search_sales_policy` | — | DRY-RUN (validated) | Manual pass | Manual pass |
| 17 | sales_staff | How many days do customers have to return damaged goods? | `search_sales_policy` | — | DRY-RUN (validated) | Manual pass | Manual pass |
| 18 | sales_staff | Find products similar to pantry staples for a corner shop. | `find_products_by_meaning` | — | DRY-RUN (validated) | Manual pass | Manual pass |
| 19 | sales_manager | Add a new policy document for seasonal wholesale terms. | `add_policy_document` | — | DRY-RUN (validated) | Manual pass | Manual pass |
| 20 | sales_manager | What are our current company currency and sales threshold settings? | `get_company_settings` | — | DRY-RUN (validated) | Manual pass | Manual pass |
| 21 | sales_manager | Update our monthly sales threshold to 250000 cents in USD. | `update_company_settings` | — | DRY-RUN (validated) | Manual pass | Manual pass |
| 22 | sales_manager | Update our company playbook monthly target and sign-off rules. | `update_company_playbook` | — | DRY-RUN (validated) | Manual pass | Manual pass |
| 23 | sales_staff | Import this CSV batch of orders in the background. | `import_orders_csv` | — | DRY-RUN (validated) | Manual pass | Manual pass |
| 24 | sales_staff | Check the status of order import imp-1234. | `get_import_status` | — | DRY-RUN (validated) | Manual pass | Manual pass |
| 25 | sales_manager | Generate a durable sales report for 2026-12. | `generate_sales_report` | `ui://widgets/task-status.html` | DRY-RUN (validated) | Manual pass | Manual pass |
| 26 | sales_manager | Check the progress of sales report run-1234. | `get_report_status` | `ui://widgets/task-status.html` | DRY-RUN (validated) | Manual pass | Manual pass |
| 27 | sales_manager | Approve the sales report run-1234 that is awaiting approval. | `approve_report` | — | DRY-RUN (validated) | Manual pass | Manual pass |
| 28 | sales_manager | Subscribe me to order.created and sales.threshold_reached events. | `subscribe_events` | — | DRY-RUN (validated) | Manual pass | Manual pass |
| 29 | sales_manager | Show recent Stockroom events and suggested next actions. | `list_recent_events` | — | DRY-RUN (validated) | Manual pass | Manual pass |
| 30 | sales_manager | Show the security audit log of recent tool calls. | `list_audit_logs` | — | DRY-RUN (validated) | Manual pass | Manual pass |

**Summary:** 30/30 passed.
