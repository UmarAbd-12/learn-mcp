import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { Pool } from "@neondatabase/serverless";

function getNeonUrl(): string {
  if (process.env.NEON_URL) {
    return process.env.NEON_URL;
  }
  const devVarsPath = path.resolve(process.cwd(), ".dev.vars");
  if (existsSync(devVarsPath)) {
    const lines = readFileSync(devVarsPath, "utf8").split(/\r?\n/);
    for (const line of lines) {
      const match = line.match(/^NEON_URL=(.+)$/);
      if (match) {
        return match[1].trim().replace(/^["']|["']$/g, "");
      }
    }
  }
  throw new Error(
    "NEON_URL is not set. Add it to .dev.vars or pass NEON_URL in the environment.",
  );
}

async function main() {
  const targetOrgId = process.argv[2]?.trim();
  if (!targetOrgId) {
    console.error("Usage: npm run db:seed -- <your-org-id>");
    process.exit(1);
  }

  const pool = new Pool({ connectionString: getNeonUrl() });
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query(`SELECT set_config('app.tenant_id', $1, true)`, [
      targetOrgId,
    ]);

    await client.query(
      `INSERT INTO staging.flat_sales (
         org_id, order_id, ordered_at, status,
         customer_id, customer_name, customer_email, customer_city,
         product_names, category_name, quantities, unit_prices_cents, line_total_cents
       )
       SELECT
         $1, order_id, ordered_at, status,
         customer_id, customer_name, customer_email, customer_city,
         product_names, category_name, quantities, unit_prices_cents, line_total_cents
       FROM staging.flat_sales
       WHERE org_id = 'demo-org'
         AND NOT EXISTS (
           SELECT 1 FROM staging.flat_sales s WHERE s.org_id = $1
         )`,
      [targetOrgId],
    );

    await client.query(
      `INSERT INTO customers (org_id, customer_id, name, email, city)
       SELECT $1, customer_id, name, email, city
       FROM customers WHERE org_id = 'demo-org'
       ON CONFLICT (org_id, customer_id) DO NOTHING`,
      [targetOrgId],
    );

    await client.query(
      `INSERT INTO categories (org_id, category_id, name)
       SELECT $1, category_id, name
       FROM categories WHERE org_id = 'demo-org'
       ON CONFLICT (org_id, category_id) DO NOTHING`,
      [targetOrgId],
    );

    await client.query(
      `INSERT INTO products (org_id, product_id, category_id, name, catalog_price_cents)
       SELECT $1, product_id, category_id, name, catalog_price_cents
       FROM products WHERE org_id = 'demo-org'
       ON CONFLICT (org_id, product_id) DO NOTHING`,
      [targetOrgId],
    );

    await client.query(
      `INSERT INTO orders (org_id, order_id, customer_id, ordered_at, status)
       SELECT $1, order_id, customer_id, ordered_at, status
       FROM orders WHERE org_id = 'demo-org'
       ON CONFLICT (org_id, order_id) DO NOTHING`,
      [targetOrgId],
    );

    await client.query(
      `INSERT INTO order_items (org_id, order_id, line_number, product_id, quantity, unit_price_cents)
       SELECT $1, order_id, line_number, product_id, quantity, unit_price_cents
       FROM order_items WHERE org_id = 'demo-org'
       ON CONFLICT (org_id, order_id, line_number) DO NOTHING`,
      [targetOrgId],
    );

    await client.query("COMMIT");
    console.log(`Seeded demo sales data into org "${targetOrgId}".`);
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
    await pool.end();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
