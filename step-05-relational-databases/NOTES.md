Live MCP URL: `https://learn-mcp-step-05.uabdm.workers.dev/mcp`

# Step 05: Relational Databases and Normal Forms with Neon

Replaced the KV notes store with **Neon Serverless Postgres** (`@neondatabase/serverless`) while keeping Better Auth + Cloudflare D1 (`learn-mcp-step-05-auth`) for authentication and company/role resolution.

## 1NF, 2NF & 3NF Walkthrough

### Starting Point (`0001_staging_flat_sales.sql`)
`staging.flat_sales` loads a year of raw sales in one flat table, causing three classic anomalies:
- **Update anomaly:** `customer_city` is repeated on every order row, so `Karachi Foods` ended up with conflicting cities (`Karachi` and `Karachi South`).
- **Insert anomaly:** You cannot add a new product or category without creating a fake order.
- **Delete anomaly:** Deleting the last order for a customer or product erases all record of that customer or product.

### First Normal Form — 1NF (`0002_1nf.sql`)
- **Rule:** Every cell holds one atomic value (no repeating groups or comma-separated lists).
- **What broke it:** `product_names`, `quantities`, and `unit_prices_cents` in `staging.flat_sales` packed multiple items into single cells (e.g. `"Basmati Rice 5kg, White Sugar 2kg"`).
- **Fix:** `staging.sales_1nf` splits each item into its own row keyed by `(org_id, order_id, line_number)`.

### Second Normal Form — 2NF (`0003_2nf_and_3nf.sql`)
- **Rule:** In a table with a composite key, every non-key column must depend on the *entire* key, not just part of it.
- **What broke it:** In `staging.sales_1nf` (keyed by `(org_id, order_id, line_number)`), `ordered_at`, `status`, and `customer_*` depend only on `(org_id, order_id)`, not `line_number`.
- **Fix:** Moved order-level facts into `orders` and line-level facts into `order_items`.

### Third Normal Form — 3NF (`0003_2nf_and_3nf.sql`)
- **Rule:** No non-key column depends on another non-key column; each fact lives once in the table it describes.
- **What broke it:** `customer_name`, `customer_email`, and `customer_city` depended on `customer_id`; `category_name` depended on `product_name` / `category_id`.
- **Fix:** Extracted `customers`, `categories`, and `products`, all with composite `(org_id, ...)` primary keys and foreign keys so no row can point to another company's data.
- **Deliberate copy on purpose:** `order_items.unit_price_cents` stores the price at the time of sale (breaking strict 3NF intentionally) so historical order totals never change if `products.catalog_price_cents` is updated later.

## ER Diagram

```mermaid
erDiagram
  customers {
    text org_id PK
    text customer_id PK
    text name
    text email
    text city
  }
  categories {
    text org_id PK
    text category_id PK
    text name
  }
  products {
    text org_id PK
    text product_id PK
    text category_id FK
    text name
    int catalog_price_cents
  }
  orders {
    text org_id PK
    text order_id PK
    text customer_id FK
    date ordered_at
    text status
  }
  order_items {
    text org_id PK
    text order_id PK,FK
    int line_number PK
    text product_id FK
    int quantity
    int unit_price_cents
  }

  customers ||--o{ orders : places
  categories ||--o{ products : groups
  orders ||--|{ order_items : contains
  products ||--o{ order_items : "sold as"
```

## Read-Only MCP Tools

- `describe_schema` — returns the 5 normalized tables, composite keys, and why `unit_price_cents` is stored on `order_items`.
- `answer_business_question` — runs one of 10 fixed, parameterized SQL queries scoped to `caller.orgId` (never accepts raw SQL from the model).
- `compare_designs` — runs the same question against `staging.flat_sales` and the 3NF tables to show the anomalies fixed by normalization.
- `list_company_members` — admin-only role check against D1.

## How to Run, Migrate, Seed & Deploy

```powershell
cd step-05-relational-databases
npm install
npx wrangler d1 migrations apply learn-mcp-step-05-auth --local
npm run db:migrate
npm run typecheck
npm test
npx wrangler d1 migrations apply learn-mcp-step-05-auth --remote
npx wrangler secret put NEON_URL
npx wrangler secret put BETTER_AUTH_SECRET
npx wrangler secret put BETTER_AUTH_URL
npm run deploy
npm run db:seed -- <your-org-id>
```

## Client Verification

- Verified `describe_schema`, `answer_business_question`, and `compare_designs` in **Claude** (`claude.png`, `claude-2.png`, `claude-3.png`) and **ChatGPT / Codex** (`chatgpt.png`, `chatgpt-2.png`).

## Reflection
- **What I built:** Implemented this step's capabilities into the remote Cloudflare Worker MCP server with strict per-company tenant isolation.
- **What surprised me / broke along the way:** Testing against both Claude and ChatGPT revealed how client tool caching, OAuth token scopes, and widget payload shapes differ across hosts.
- **What I'd change next time:** Separate every environment's D1/KV/Hyperdrive bindings from day one and run live Claude API evals immediately after each tool description change.
