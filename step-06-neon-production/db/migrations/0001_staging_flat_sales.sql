-- 0001_staging_flat_sales.sql
-- Loads a messy flat sales spreadsheet into staging.flat_sales.
-- Intentional anomalies included for Step 05 comparison:
--   1) 1NF violation: orders 'ord-1003' and 'ord-1008' pack multiple products in one cell.
--   2) Update anomaly: 'Karachi Foods' has conflicting cities ('Karachi' vs 'Karachi South').
--   3) Price history: 'Basmati Rice 5kg' changes from 1750 to 1850 cents mid-year.

CREATE SCHEMA IF NOT EXISTS staging;

CREATE TABLE IF NOT EXISTS staging.flat_sales (
  id SERIAL PRIMARY KEY,
  org_id TEXT NOT NULL,
  order_id TEXT NOT NULL,
  ordered_at DATE NOT NULL,
  status TEXT NOT NULL,
  customer_id TEXT NOT NULL,
  customer_name TEXT NOT NULL,
  customer_email TEXT NOT NULL,
  customer_city TEXT NOT NULL,
  product_names TEXT NOT NULL,
  category_name TEXT NOT NULL,
  quantities TEXT NOT NULL,
  unit_prices_cents TEXT NOT NULL,
  line_total_cents INTEGER NOT NULL
);

INSERT INTO staging.flat_sales (
  org_id, order_id, ordered_at, status,
  customer_id, customer_name, customer_email, customer_city,
  product_names, category_name, quantities, unit_prices_cents, line_total_cents
) VALUES
  ('demo-org', 'ord-1001', '2026-01-14', 'fulfilled', 'cust-1', 'Karachi Foods', 'orders@karachifoods.pk', 'Karachi', 'Basmati Rice 5kg', 'Grains', '10', '1750', 17500),
  ('demo-org', 'ord-1002', '2026-02-08', 'fulfilled', 'cust-2', 'Lahore Traders', 'buy@lahoretraders.pk', 'Lahore', 'Cooking Oil 5L', 'Oils', '8', '2400', 19200),
  ('demo-org', 'ord-1003', '2026-03-19', 'fulfilled', 'cust-1', 'Karachi Foods', 'orders@karachifoods.pk', 'Karachi South', 'Basmati Rice 5kg, White Sugar 2kg', 'Grains', '5, 12', '1750, 650', 16550),
  ('demo-org', 'ord-1004', '2026-04-11', 'fulfilled', 'cust-3', 'Islamabad Grocers', 'procurement@isbgrocers.pk', 'Islamabad', 'Black Tea 1kg', 'Beverages', '15', '1200', 18000),
  ('demo-org', 'ord-1005', '2026-05-22', 'fulfilled', 'cust-2', 'Lahore Traders', 'buy@lahoretraders.pk', 'Lahore', 'Whole Wheat Flour 10kg', 'Grains', '20', '1100', 22000),
  ('demo-org', 'ord-1006', '2026-06-15', 'fulfilled', 'cust-4', 'Multan Mart', 'supply@multanmart.pk', 'Multan', 'Cooking Oil 5L', 'Oils', '12', '2400', 28800),
  ('demo-org', 'ord-1007', '2026-07-09', 'fulfilled', 'cust-1', 'Karachi Foods', 'orders@karachifoods.pk', 'Karachi', 'Basmati Rice 5kg', 'Grains', '14', '1850', 25900),
  ('demo-org', 'ord-1008', '2026-08-27', 'fulfilled', 'cust-5', 'Faisalabad Wholesale', 'desk@fsdwholesale.pk', 'Faisalabad', 'Black Tea 1kg, White Sugar 2kg', 'Beverages', '10, 15', '1200, 650', 21750),
  ('demo-org', 'ord-1009', '2026-09-14', 'fulfilled', 'cust-3', 'Islamabad Grocers', 'procurement@isbgrocers.pk', 'Islamabad', 'Olive Oil 1L', 'Oils', '6', '3200', 19200),
  ('demo-org', 'ord-1010', '2026-10-03', 'pending', 'cust-2', 'Lahore Traders', 'buy@lahoretraders.pk', 'Lahore', 'Basmati Rice 5kg', 'Grains', '10', '1850', 18500),
  ('demo-org', 'ord-1011', '2026-11-12', 'fulfilled', 'cust-1', 'Karachi Foods', 'orders@karachifoods.pk', 'Karachi', 'Olive Oil 1L', 'Oils', '9', '3200', 28800),
  ('demo-org', 'ord-1012', '2026-11-28', 'cancelled', 'cust-4', 'Multan Mart', 'supply@multanmart.pk', 'Multan', 'White Sugar 2kg', 'Sweeteners', '10', '650', 6500);
