---
name: monthly-sales-review
version: "1.0.0"
description: Step-by-step playbook for preparing a monthly Stockroom sales review using revenue summaries, recent orders, policy checks, and interactive widgets.
---

# Monthly Sales Review Playbook

Use this shared playbook whenever a user asks for a monthly sales review, performance check, or executive summary for their company.

## Workflow

1. **Pull revenue trends (`get_sales_summary`):**
   - Call `get_sales_summary` with `groupBy: "month"` to render the interactive **Sales Chart** widget and inspect monthly fulfilled revenue.
   - Optionally call `get_sales_summary` with `groupBy: "product"` or `groupBy: "customer"` to identify top performers.
2. **Inspect recent orders (`list_orders`):**
   - Call `list_orders` (e.g., `limit: 10`) to render the **Orders Table** widget and spot pending or cancelled orders that need follow-up.
3. **Check company playbook & policies (`skills/get` + `search_sales_policy`):**
   - Load the caller's `company-playbook` skill (if available) to compare actual revenue against their company's monthly target and sign-off rules.
   - If the user asks about discount or return exceptions, call `search_sales_policy` and cite the exact document and line—or abstain if not covered.
4. **Write a concise narrative summary:**
   - Summarize total fulfilled revenue, top products/customers, and any pending order bottlenecks.
   - Give 2–3 concrete recommendations grounded strictly in the tool outputs.
