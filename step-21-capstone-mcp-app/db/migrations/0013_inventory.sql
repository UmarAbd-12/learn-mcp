-- 0013_inventory.sql
-- Stockroom Inventory & Purchasing 3NF schema with Forced Row-Level Security

CREATE TABLE IF NOT EXISTS suppliers (
  org_id TEXT NOT NULL,
  supplier_id TEXT NOT NULL,
  name TEXT NOT NULL,
  email TEXT NOT NULL,
  lead_time_days INTEGER NOT NULL DEFAULT 3 CHECK (lead_time_days >= 1),
  payment_terms TEXT NOT NULL DEFAULT 'Net 15',
  PRIMARY KEY (org_id, supplier_id)
);

CREATE TABLE IF NOT EXISTS inventory_items (
  org_id TEXT NOT NULL,
  sku TEXT NOT NULL,
  name TEXT NOT NULL,
  supplier_id TEXT NOT NULL,
  on_hand_qty INTEGER NOT NULL DEFAULT 0 CHECK (on_hand_qty >= 0),
  reorder_point INTEGER NOT NULL DEFAULT 10 CHECK (reorder_point >= 0),
  unit_cost_cents INTEGER NOT NULL CHECK (unit_cost_cents >= 0),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (org_id, sku),
  FOREIGN KEY (org_id, supplier_id)
    REFERENCES suppliers(org_id, supplier_id)
    ON DELETE RESTRICT
);

CREATE TABLE IF NOT EXISTS stock_movements (
  movement_id TEXT NOT NULL,
  org_id TEXT NOT NULL,
  sku TEXT NOT NULL,
  delta_qty INTEGER NOT NULL CHECK (delta_qty <> 0),
  reason TEXT NOT NULL,
  reference_id TEXT,
  created_by TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (org_id, movement_id),
  FOREIGN KEY (org_id, sku)
    REFERENCES inventory_items(org_id, sku)
    ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS purchase_orders (
  org_id TEXT NOT NULL,
  po_id TEXT NOT NULL,
  supplier_id TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending_approval'
    CHECK (status IN ('draft', 'pending_approval', 'approved', 'received', 'cancelled')),
  note TEXT NOT NULL DEFAULT '',
  created_by TEXT NOT NULL,
  approved_by TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (org_id, po_id),
  FOREIGN KEY (org_id, supplier_id)
    REFERENCES suppliers(org_id, supplier_id)
    ON DELETE RESTRICT
);

CREATE TABLE IF NOT EXISTS purchase_order_items (
  org_id TEXT NOT NULL,
  po_id TEXT NOT NULL,
  line_number INTEGER NOT NULL CHECK (line_number >= 1),
  sku TEXT NOT NULL,
  quantity INTEGER NOT NULL CHECK (quantity > 0),
  unit_cost_cents INTEGER NOT NULL CHECK (unit_cost_cents >= 0),
  PRIMARY KEY (org_id, po_id, line_number),
  FOREIGN KEY (org_id, po_id)
    REFERENCES purchase_orders(org_id, po_id)
    ON DELETE CASCADE,
  FOREIGN KEY (org_id, sku)
    REFERENCES inventory_items(org_id, sku)
    ON DELETE RESTRICT
);

CREATE INDEX IF NOT EXISTS idx_inventory_low_stock
  ON inventory_items (org_id, on_hand_qty, reorder_point);

CREATE INDEX IF NOT EXISTS idx_po_org_status
  ON purchase_orders (org_id, status, created_at DESC);

ALTER TABLE suppliers ENABLE ROW LEVEL SECURITY;
ALTER TABLE suppliers FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS suppliers_tenant_isolation ON suppliers;
CREATE POLICY suppliers_tenant_isolation ON suppliers
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

ALTER TABLE inventory_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE inventory_items FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS inventory_items_tenant_isolation ON inventory_items;
CREATE POLICY inventory_items_tenant_isolation ON inventory_items
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

ALTER TABLE stock_movements ENABLE ROW LEVEL SECURITY;
ALTER TABLE stock_movements FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS stock_movements_tenant_isolation ON stock_movements;
CREATE POLICY stock_movements_tenant_isolation ON stock_movements
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

ALTER TABLE purchase_orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE purchase_orders FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS purchase_orders_tenant_isolation ON purchase_orders;
CREATE POLICY purchase_orders_tenant_isolation ON purchase_orders
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

ALTER TABLE purchase_order_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE purchase_order_items FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS purchase_order_items_tenant_isolation ON purchase_order_items;
CREATE POLICY purchase_order_items_tenant_isolation ON purchase_order_items
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

GRANT SELECT, INSERT, UPDATE, DELETE ON suppliers TO stockroom_connector;
GRANT SELECT, INSERT, UPDATE, DELETE ON inventory_items TO stockroom_connector;
GRANT SELECT, INSERT, UPDATE, DELETE ON stock_movements TO stockroom_connector;
GRANT SELECT, INSERT, UPDATE, DELETE ON purchase_orders TO stockroom_connector;
GRANT SELECT, INSERT, UPDATE, DELETE ON purchase_order_items TO stockroom_connector;
