import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { Pool } from "@neondatabase/serverless";

function getNeonUrl(): string {
  if (process.env.NEON_URL) return process.env.NEON_URL;
  const devVarsPath = path.resolve(process.cwd(), ".dev.vars");
  if (existsSync(devVarsPath)) {
    const match = readFileSync(devVarsPath, "utf8")
      .split(/\r?\n/)
      .find((l) => l.startsWith("NEON_URL="));
    if (match) return match.slice(9).trim().replace(/^["']|["']$/g, "");
  }
  throw new Error("NEON_URL is not set");
}

export async function seedInventoryForOrg(pool: Pool, orgId: string) {
  await pool.query(
    `INSERT INTO suppliers (org_id, supplier_id, name, email, lead_time_days, payment_terms) VALUES
       ($1, 'sup-1', 'Indus Grain Wholesale', 'orders@indusgrain.example', 2, 'Net 15'),
       ($1, 'sup-2', 'Lahore Edible Oils', 'supply@lahoreoils.example', 3, 'Net 30'),
       ($1, 'sup-3', 'Karachi Beverage Co', 'dispatch@karachibev.example', 1, 'COD')
     ON CONFLICT (org_id, supplier_id) DO NOTHING`,
    [orgId],
  );

  await pool.query(
    `INSERT INTO inventory_items (org_id, sku, name, supplier_id, on_hand_qty, reorder_point, unit_cost_cents) VALUES
       ($1, 'sku-basmati-5kg', 'Basmati Rice 5kg', 'sup-1', 8, 20, 1400),
       ($1, 'sku-wheat-flour-10kg', 'Whole Wheat Flour 10kg', 'sup-1', 35, 15, 950),
       ($1, 'sku-cooking-oil-5l', 'Cooking Oil 5L', 'sup-2', 6, 15, 1950),
       ($1, 'sku-olive-oil-1l', 'Olive Oil 1L', 'sup-2', 24, 10, 2600),
       ($1, 'sku-black-tea-1kg', 'Black Tea 1kg', 'sup-3', 42, 12, 1050),
       ($1, 'sku-mineral-water-6x', 'Mineral Water 6x1.5L', 'sup-3', 18, 20, 420)
     ON CONFLICT (org_id, sku) DO NOTHING`,
    [orgId],
  );

  await pool.query(
    `INSERT INTO purchase_orders (org_id, po_id, supplier_id, status, note, created_by) VALUES
       ($1, 'po-1001', 'sup-1', 'received', 'Initial grain restock', 'seed'),
       ($1, 'po-1002', 'sup-2', 'approved', 'Oil replenishment for December', 'seed'),
       ($1, 'po-1003', 'sup-1', 'pending_approval', 'Low-stock Basmati rice reorder', 'seed')
     ON CONFLICT (org_id, po_id) DO NOTHING`,
    [orgId],
  );

  await pool.query(
    `INSERT INTO purchase_order_items (org_id, po_id, line_number, sku, quantity, unit_cost_cents) VALUES
       ($1, 'po-1001', 1, 'sku-wheat-flour-10kg', 25, 950),
       ($1, 'po-1002', 1, 'sku-olive-oil-1l', 12, 2600),
       ($1, 'po-1003', 1, 'sku-basmati-5kg', 30, 1400)
     ON CONFLICT (org_id, po_id, line_number) DO NOTHING`,
    [orgId],
  );
}

async function main() {
  const orgIds = process.argv.slice(2);
  if (orgIds.length === 0) {
    console.log("Usage: node db/seed-inventory.ts <orgId1> [orgId2 ...]");
    process.exit(1);
  }
  const pool = new Pool({ connectionString: getNeonUrl() });
  try {
    for (const orgId of orgIds) {
      await seedInventoryForOrg(pool, orgId);
      console.log(`Seeded inventory data for org "${orgId}".`);
    }
  } finally {
    await pool.end();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
