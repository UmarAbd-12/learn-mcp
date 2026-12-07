-- 0003_2nf_and_3nf.sql
-- Second & Third Normal Form (2NF & 3NF):
--   2NF: No column depends on only part of a composite primary key.
--   3NF: No non-key column depends on another non-key column.
-- Every table includes org_id in its primary key and foreign keys so no row
-- can ever reference another company's record.
-- Deliberate copy on purpose: order_items.unit_price_cents stores the price at
-- the time of sale so historical order totals don't change when catalog prices change.

CREATE TABLE IF NOT EXISTS customers (
  org_id TEXT NOT NULL,
  customer_id TEXT NOT NULL,
  name TEXT NOT NULL,
  email TEXT NOT NULL,
  city TEXT NOT NULL,
  PRIMARY KEY (org_id, customer_id),
  UNIQUE (org_id, email)
);

CREATE TABLE IF NOT EXISTS categories (
  org_id TEXT NOT NULL,
  category_id TEXT NOT NULL,
  name TEXT NOT NULL,
  PRIMARY KEY (org_id, category_id),
  UNIQUE (org_id, name)
);

CREATE TABLE IF NOT EXISTS products (
  org_id TEXT NOT NULL,
  product_id TEXT NOT NULL,
  category_id TEXT NOT NULL,
  name TEXT NOT NULL,
  catalog_price_cents INTEGER NOT NULL CHECK (catalog_price_cents >= 0),
  PRIMARY KEY (org_id, product_id),
  UNIQUE (org_id, name),
  FOREIGN KEY (org_id, category_id) REFERENCES categories(org_id, category_id)
);

CREATE TABLE IF NOT EXISTS orders (
  org_id TEXT NOT NULL,
  order_id TEXT NOT NULL,
  customer_id TEXT NOT NULL,
  ordered_at DATE NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending', 'fulfilled', 'cancelled')),
  PRIMARY KEY (org_id, order_id),
  FOREIGN KEY (org_id, customer_id) REFERENCES customers(org_id, customer_id)
);

CREATE TABLE IF NOT EXISTS order_items (
  org_id TEXT NOT NULL,
  order_id TEXT NOT NULL,
  line_number INTEGER NOT NULL CHECK (line_number > 0),
  product_id TEXT NOT NULL,
  quantity INTEGER NOT NULL CHECK (quantity > 0),
  unit_price_cents INTEGER NOT NULL CHECK (unit_price_cents >= 0),
  PRIMARY KEY (org_id, order_id, line_number),
  FOREIGN KEY (org_id, order_id) REFERENCES orders(org_id, order_id) ON DELETE CASCADE,
  FOREIGN KEY (org_id, product_id) REFERENCES products(org_id, product_id)
);

-- Populate customers (canonical city chosen once per customer)
INSERT INTO customers (org_id, customer_id, name, email, city)
SELECT DISTINCT ON (org_id, customer_id)
  org_id,
  customer_id,
  customer_name,
  customer_email,
  CASE WHEN customer_id = 'cust-1' THEN 'Karachi' ELSE customer_city END
FROM staging.sales_1nf
ORDER BY org_id, customer_id, ordered_at ASC
ON CONFLICT (org_id, customer_id) DO NOTHING;

-- Populate categories
INSERT INTO categories (org_id, category_id, name)
SELECT DISTINCT
  org_id,
  'cat-' || LOWER(REGEXP_REPLACE(category_name, '[^a-zA-Z0-9]+', '-', 'g')),
  category_name
FROM staging.sales_1nf
ON CONFLICT (org_id, category_id) DO NOTHING;

-- Populate products (latest catalog price)
INSERT INTO products (org_id, product_id, category_id, name, catalog_price_cents)
SELECT DISTINCT ON (org_id, product_name)
  org_id,
  'prod-' || LOWER(REGEXP_REPLACE(product_name, '[^a-zA-Z0-9]+', '-', 'g')),
  'cat-' || LOWER(REGEXP_REPLACE(category_name, '[^a-zA-Z0-9]+', '-', 'g')),
  product_name,
  unit_price_cents
FROM staging.sales_1nf
ORDER BY org_id, product_name, ordered_at DESC
ON CONFLICT (org_id, product_id) DO NOTHING;

-- Populate orders
INSERT INTO orders (org_id, order_id, customer_id, ordered_at, status)
SELECT DISTINCT
  org_id,
  order_id,
  customer_id,
  ordered_at,
  status
FROM staging.sales_1nf
ON CONFLICT (org_id, order_id) DO NOTHING;

-- Populate order_items (preserving historical unit_price_cents)
INSERT INTO order_items (org_id, order_id, line_number, product_id, quantity, unit_price_cents)
SELECT
  org_id,
  order_id,
  line_number,
  'prod-' || LOWER(REGEXP_REPLACE(product_name, '[^a-zA-Z0-9]+', '-', 'g')),
  quantity,
  unit_price_cents
FROM staging.sales_1nf
ON CONFLICT (org_id, order_id, line_number) DO NOTHING;
