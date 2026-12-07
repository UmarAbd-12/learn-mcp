import { neon } from "@neondatabase/serverless";

export const BUSINESS_QUESTIONS = [
  "monthly_revenue",
  "top_products",
  "best_customers",
  "revenue_by_category",
  "order_status_breakdown",
  "average_order_value",
  "customer_cities",
  "repeat_customers",
  "price_history_check",
  "recent_orders",
] as const;

export type BusinessQuestion = (typeof BUSINESS_QUESTIONS)[number];

export const COMPARE_TOPICS = [
  "customer_cities",
  "category_revenue",
  "total_revenue",
] as const;

export type CompareTopic = (typeof COMPARE_TOPICS)[number];

export const SCHEMA_DESCRIPTION = {
  database: "Neon Serverless Postgres (3NF Sales Schema)",
  tenantRule:
    "Every table includes org_id in its PRIMARY KEY and FOREIGN KEYs so no row can ever point to another company's row.",
  deliberateCopyOnPurpose:
    "order_items.unit_price_cents stores the unit price at the time of sale (breaking strict 3NF on purpose) so historical order totals stay accurate even when products.catalog_price_cents changes.",
  tables: [
    {
      name: "customers",
      primaryKey: ["org_id", "customer_id"],
      foreignKeys: [],
      columns: ["org_id", "customer_id", "name", "email (UNIQUE per org)", "city"],
    },
    {
      name: "categories",
      primaryKey: ["org_id", "category_id"],
      foreignKeys: [],
      columns: ["org_id", "category_id", "name (UNIQUE per org)"],
    },
    {
      name: "products",
      primaryKey: ["org_id", "product_id"],
      foreignKeys: ["(org_id, category_id) -> categories(org_id, category_id)"],
      columns: [
        "org_id",
        "product_id",
        "category_id",
        "name (UNIQUE per org)",
        "catalog_price_cents (CHECK >= 0)",
      ],
    },
    {
      name: "orders",
      primaryKey: ["org_id", "order_id"],
      foreignKeys: ["(org_id, customer_id) -> customers(org_id, customer_id)"],
      columns: [
        "org_id",
        "order_id",
        "customer_id",
        "ordered_at",
        "status (pending | fulfilled | cancelled)",
      ],
    },
    {
      name: "order_items",
      primaryKey: ["org_id", "order_id", "line_number"],
      foreignKeys: [
        "(org_id, order_id) -> orders(org_id, order_id)",
        "(org_id, product_id) -> products(org_id, product_id)",
      ],
      columns: [
        "org_id",
        "order_id",
        "line_number (CHECK > 0)",
        "product_id",
        "quantity (CHECK > 0)",
        "unit_price_cents (CHECK >= 0, historical sale price)",
      ],
    },
  ],
};

function getSql(env: Env) {
  const url = (env as unknown as Record<string, string | undefined>).NEON_URL;
  if (!url) {
    throw new Error(
      "NEON_URL is not configured. Set it in .dev.vars locally or with `npx wrangler secret put NEON_URL`.",
    );
  }
  return neon(url);
}

const QUESTION_SQL: Record<
  BusinessQuestion,
  { description: string; query: string }
> = {
  monthly_revenue: {
    description: "Monthly fulfilled revenue (in cents) ordered chronologically",
    query: `
      SELECT TO_CHAR(o.ordered_at, 'YYYY-MM') AS month,
             COUNT(DISTINCT o.order_id)::INTEGER AS order_count,
             SUM(oi.quantity * oi.unit_price_cents)::INTEGER AS revenue_cents
      FROM orders o
      JOIN order_items oi ON oi.org_id = o.org_id AND oi.order_id = o.order_id
      WHERE o.org_id = $1 AND o.status = 'fulfilled'
      GROUP BY 1
      ORDER BY 1 ASC
    `,
  },
  top_products: {
    description: "Products ranked by fulfilled revenue and units sold",
    query: `
      SELECT p.name AS product_name,
             c.name AS category_name,
             SUM(oi.quantity)::INTEGER AS units_sold,
             SUM(oi.quantity * oi.unit_price_cents)::INTEGER AS revenue_cents
      FROM order_items oi
      JOIN orders o ON o.org_id = oi.org_id AND o.order_id = oi.order_id
      JOIN products p ON p.org_id = oi.org_id AND p.product_id = oi.product_id
      JOIN categories c ON c.org_id = p.org_id AND c.category_id = p.category_id
      WHERE o.org_id = $1 AND o.status = 'fulfilled'
      GROUP BY p.name, c.name
      ORDER BY revenue_cents DESC
    `,
  },
  best_customers: {
    description: "Customers ranked by total fulfilled spend",
    query: `
      SELECT cu.name AS customer_name,
             cu.city,
             COUNT(DISTINCT o.order_id)::INTEGER AS fulfilled_orders,
             SUM(oi.quantity * oi.unit_price_cents)::INTEGER AS total_spend_cents
      FROM customers cu
      JOIN orders o ON o.org_id = cu.org_id AND o.customer_id = cu.customer_id
      JOIN order_items oi ON oi.org_id = o.org_id AND oi.order_id = o.order_id
      WHERE cu.org_id = $1 AND o.status = 'fulfilled'
      GROUP BY cu.name, cu.city
      ORDER BY total_spend_cents DESC
    `,
  },
  revenue_by_category: {
    description: "Fulfilled revenue broken down by product category",
    query: `
      SELECT c.name AS category_name,
             SUM(oi.quantity)::INTEGER AS units_sold,
             SUM(oi.quantity * oi.unit_price_cents)::INTEGER AS revenue_cents
      FROM order_items oi
      JOIN orders o ON o.org_id = oi.org_id AND o.order_id = oi.order_id
      JOIN products p ON p.org_id = oi.org_id AND p.product_id = oi.product_id
      JOIN categories c ON c.org_id = p.org_id AND c.category_id = p.category_id
      WHERE o.org_id = $1 AND o.status = 'fulfilled'
      GROUP BY c.name
      ORDER BY revenue_cents DESC
    `,
  },
  order_status_breakdown: {
    description: "Order count and value grouped by status (fulfilled, pending, cancelled)",
    query: `
      SELECT o.status,
             COUNT(DISTINCT o.order_id)::INTEGER AS order_count,
             SUM(oi.quantity * oi.unit_price_cents)::INTEGER AS total_cents
      FROM orders o
      JOIN order_items oi ON oi.org_id = o.org_id AND oi.order_id = o.order_id
      WHERE o.org_id = $1
      GROUP BY o.status
      ORDER BY total_cents DESC
    `,
  },
  average_order_value: {
    description: "Average fulfilled order value in cents",
    query: `
      SELECT COUNT(*)::INTEGER AS fulfilled_orders,
             ROUND(AVG(order_total))::INTEGER AS avg_order_cents
      FROM (
        SELECT o.order_id, SUM(oi.quantity * oi.unit_price_cents) AS order_total
        FROM orders o
        JOIN order_items oi ON oi.org_id = o.org_id AND oi.order_id = o.order_id
        WHERE o.org_id = $1 AND o.status = 'fulfilled'
        GROUP BY o.order_id
      ) sub
    `,
  },
  customer_cities: {
    description: "Each customer and their single canonical city in 3NF",
    query: `
      SELECT customer_id, name, email, city
      FROM customers
      WHERE org_id = $1
      ORDER BY name ASC
    `,
  },
  repeat_customers: {
    description: "Customers with 2 or more orders",
    query: `
      SELECT cu.name AS customer_name,
             COUNT(o.order_id)::INTEGER AS order_count
      FROM customers cu
      JOIN orders o ON o.org_id = cu.org_id AND o.customer_id = cu.customer_id
      WHERE cu.org_id = $1
      GROUP BY cu.name
      HAVING COUNT(o.order_id) >= 2
      ORDER BY order_count DESC
    `,
  },
  price_history_check: {
    description: "Compares historical sale prices on order_items vs current catalog price",
    query: `
      SELECT p.name AS product_name,
             o.ordered_at,
             oi.unit_price_cents AS sold_price_cents,
             p.catalog_price_cents AS current_catalog_price_cents
      FROM order_items oi
      JOIN orders o ON o.org_id = oi.org_id AND o.order_id = oi.order_id
      JOIN products p ON p.org_id = oi.org_id AND p.product_id = oi.product_id
      WHERE o.org_id = $1 AND oi.unit_price_cents <> p.catalog_price_cents
      ORDER BY o.ordered_at ASC
    `,
  },
  recent_orders: {
    description: "Most recent 5 orders with customer name and order total",
    query: `
      SELECT o.order_id,
             o.ordered_at,
             o.status,
             cu.name AS customer_name,
             SUM(oi.quantity * oi.unit_price_cents)::INTEGER AS total_cents
      FROM orders o
      JOIN customers cu ON cu.org_id = o.org_id AND cu.customer_id = o.customer_id
      JOIN order_items oi ON oi.org_id = o.org_id AND oi.order_id = o.order_id
      WHERE o.org_id = $1
      GROUP BY o.order_id, o.ordered_at, o.status, cu.name
      ORDER BY o.ordered_at DESC
      LIMIT 5
    `,
  },
};

export async function runBusinessQuestion(
  env: Env,
  orgId: string,
  question: BusinessQuestion,
) {
  const sql = getSql(env);
  const spec = QUESTION_SQL[question];
  const rows = await sql.query(spec.query, [orgId]);
  return {
    question,
    description: spec.description,
    orgId,
    rowCount: rows.length,
    rows,
  };
}

export async function runDesignComparison(
  env: Env,
  orgId: string,
  topic: CompareTopic,
) {
  const sql = getSql(env);

  if (topic === "customer_cities") {
    const flatRows = await sql.query(
      `SELECT customer_name, ARRAY_AGG(DISTINCT customer_city ORDER BY customer_city) AS cities_in_flat_table,
              COUNT(*)::INTEGER AS row_count
       FROM staging.flat_sales
       WHERE org_id = $1
       GROUP BY customer_name
       ORDER BY customer_name`,
      [orgId],
    );
    const normalizedRows = await sql.query(
      `SELECT name AS customer_name, city
       FROM customers
       WHERE org_id = $1
       ORDER BY name`,
      [orgId],
    );
    return {
      topic,
      anomalyExplanation:
        "In staging.flat_sales, customer_city is repeated on every order row, so Karachi Foods ended up with two conflicting cities ('Karachi' and 'Karachi South'). In 3NF, city lives once in customers.",
      flatTableResult: flatRows,
      normalizedResult: normalizedRows,
    };
  }

  if (topic === "category_revenue") {
    const flatRows = await sql.query(
      `SELECT category_name, SUM(line_total_cents)::INTEGER AS total_cents
       FROM staging.flat_sales
       WHERE org_id = $1 AND status = 'fulfilled'
       GROUP BY category_name
       ORDER BY total_cents DESC`,
      [orgId],
    );
    const normalizedRows = await sql.query(
      `SELECT c.name AS category_name, SUM(oi.quantity * oi.unit_price_cents)::INTEGER AS total_cents
       FROM order_items oi
       JOIN orders o ON o.org_id = oi.org_id AND o.order_id = oi.order_id
       JOIN products p ON p.org_id = oi.org_id AND p.product_id = oi.product_id
       JOIN categories c ON c.org_id = p.org_id AND c.category_id = p.category_id
       WHERE o.org_id = $1 AND o.status = 'fulfilled'
       GROUP BY c.name
       ORDER BY total_cents DESC`,
      [orgId],
    );
    return {
      topic,
      anomalyExplanation:
        "In staging.flat_sales, multi-product orders ('Basmati Rice 5kg, White Sugar 2kg') force the entire order total into one category ('Grains' or 'Beverages'), misattributing Sweeteners revenue. 1NF+3NF splits each line item to its true product and category.",
      flatTableResult: flatRows,
      normalizedResult: normalizedRows,
    };
  }

  const flatRows = await sql.query(
    `SELECT COUNT(*)::INTEGER AS flat_rows, SUM(line_total_cents)::INTEGER AS total_cents
     FROM staging.flat_sales
     WHERE org_id = $1 AND status = 'fulfilled'`,
    [orgId],
  );
  const normalizedRows = await sql.query(
    `SELECT COUNT(*)::INTEGER AS line_items, SUM(oi.quantity * oi.unit_price_cents)::INTEGER AS total_cents
     FROM order_items oi
     JOIN orders o ON o.org_id = oi.org_id AND o.order_id = oi.order_id
     WHERE o.org_id = $1 AND o.status = 'fulfilled'`,
    [orgId],
  );
  return {
    topic,
    anomalyExplanation:
      "Both queries sum fulfilled revenue, but the flat table hides 2 multi-product orders in single rows (10 flat rows vs 12 atomic line items in 3NF).",
    flatTableResult: flatRows,
    normalizedResult: normalizedRows,
  };
}
