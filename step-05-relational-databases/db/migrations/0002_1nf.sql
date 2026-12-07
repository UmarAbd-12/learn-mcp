-- 0002_1nf.sql
-- First Normal Form (1NF):
-- Rule: Every cell must hold a single atomic value (no comma-separated product lists).
-- Splits multi-product cells from staging.flat_sales into one row per order line.

CREATE TABLE IF NOT EXISTS staging.sales_1nf (
  org_id TEXT NOT NULL,
  order_id TEXT NOT NULL,
  line_number INTEGER NOT NULL,
  ordered_at DATE NOT NULL,
  status TEXT NOT NULL,
  customer_id TEXT NOT NULL,
  customer_name TEXT NOT NULL,
  customer_email TEXT NOT NULL,
  customer_city TEXT NOT NULL,
  product_name TEXT NOT NULL,
  category_name TEXT NOT NULL,
  quantity INTEGER NOT NULL,
  unit_price_cents INTEGER NOT NULL,
  PRIMARY KEY (org_id, order_id, line_number)
);

INSERT INTO staging.sales_1nf (
  org_id, order_id, line_number, ordered_at, status,
  customer_id, customer_name, customer_email, customer_city,
  product_name, category_name, quantity, unit_price_cents
)
SELECT
  f.org_id,
  f.order_id,
  p.ord::INTEGER AS line_number,
  f.ordered_at,
  f.status,
  f.customer_id,
  f.customer_name,
  f.customer_email,
  f.customer_city,
  TRIM(p.val) AS product_name,
  CASE TRIM(p.val)
    WHEN 'White Sugar 2kg' THEN 'Sweeteners'
    ELSE f.category_name
  END AS category_name,
  TRIM(q.val)::INTEGER AS quantity,
  TRIM(u.val)::INTEGER AS unit_price_cents
FROM staging.flat_sales f
CROSS JOIN LATERAL unnest(string_to_array(f.product_names, ',')) WITH ORDINALITY AS p(val, ord)
JOIN LATERAL unnest(string_to_array(f.quantities, ',')) WITH ORDINALITY AS q(val, ord) ON q.ord = p.ord
JOIN LATERAL unnest(string_to_array(f.unit_prices_cents, ',')) WITH ORDINALITY AS u(val, ord) ON u.ord = p.ord
ON CONFLICT (org_id, order_id, line_number) DO NOTHING;
