# Cross-Client Manual Test Plan (`step-18-deploy-and-test`)

Run this checklist against **staging** (`https://learn-mcp-step-18-staging.uabdm.workers.dev/mcp`) before promoting, and again against **production** (`https://learn-mcp-step-18-production.uabdm.workers.dev/mcp`) after release.

| Area | Test Case | Expected Result | claude.ai | Claude Desktop | ChatGPT |
| --- | --- | --- | --- | --- | --- |
| **OAuth & Tenancy** | Connect `/mcp`, sign in, and approve consent | Redirects back and lists tools for caller's company only | [ ] | [ ] | [ ] |
| **Orders & Table Widget** | Call `list_orders` | Returns company orders + renders Orders Table widget (`ui://widgets/orders-table.html`) | [ ] | [ ] | [ ] |
| **Sales Chart Widget** | Call `get_sales_summary` (`groupBy: "month"`) | Returns monthly fulfilled revenue + renders Sales Chart widget | [ ] | [ ] | [ ] |
| **Order Form & Create** | Call `open_order_form` then `create_order` | Renders form, creates order in Neon, emits `order.created` | [ ] | [ ] | [ ] |
| **Drafts (Durable Object)** | `add_to_draft` → `view_draft` → `submit_draft` | Persists draft across turns and clears after order creation | [ ] | [ ] | [ ] |
| **Semantic Search (pgvector)** | `search_sales_policy` (on-topic & off-topic) | Cites `documentId` + line on-topic; abstains off-topic | [ ] | [ ] | [ ] |
| **Skills** | `skills/list` / company playbook | Serves shared + private company playbook | [ ] | [ ] | [ ] |
| **Bulk Import (Queue)** | `import_orders_csv` → `get_import_status` | Enqueues batch and reports processed/failed rows | [ ] | [ ] | [ ] |
| **Reports & Tasks (Workflow)** | `generate_sales_report` → `get_report_status` | Starts Workflow + renders Task Status widget | [ ] | [ ] | [ ] |
| **Events** | `subscribe_events` → `create_order` → `list_recent_events` | Shows `order.created` / `sales.threshold_reached` + suggested action | [ ] | [ ] | [ ] |
| **Security & Elicitation** | `cancel_order` without token → wrong `confirmText` → exact `orderId` | Returns `input_required`, refuses `"WRONG"`, cancels on exact match, logs in `list_audit_logs` | [ ] | [ ] | [ ] |
