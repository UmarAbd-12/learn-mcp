import { Client } from "pg";
import {
  DEFAULT_SIMILARITY_THRESHOLD,
  embed,
  formatVectorLiteral,
  splitPolicyIntoPassages,
} from "./embeddings";
import { tenantKey, type TenantContext } from "./tenant";
import { routeForTenant } from "./tenant-router";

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

export const SUMMARY_GROUP_BY = ["month", "product", "customer"] as const;
export type SummaryGroupBy = (typeof SUMMARY_GROUP_BY)[number];

export const SCHEMA_DESCRIPTION = {
  database: "Neon Postgres via Cloudflare Hyperdrive (Forced RLS + 3NF)",
  tenantRule:
    "Every business table has ENABLE + FORCE ROW LEVEL SECURITY with USING and WITH CHECK on current_setting('app.tenant_id', true), set per transaction by forTenant().",
  deliberateCopyOnPurpose:
    "order_items.unit_price_cents copies products.catalog_price_cents at order creation so historical order totals never change when catalog prices update.",
  tables: [
    {
      name: "customers",
      primaryKey: ["org_id", "customer_id"],
      foreignKeys: [],
      columns: ["org_id", "customer_id", "name", "email", "city"],
    },
    {
      name: "categories",
      primaryKey: ["org_id", "category_id"],
      foreignKeys: [],
      columns: ["org_id", "category_id", "name"],
    },
    {
      name: "products",
      primaryKey: ["org_id", "product_id"],
      foreignKeys: ["(org_id, category_id) -> categories(org_id, category_id)"],
      columns: ["org_id", "product_id", "category_id", "name", "catalog_price_cents"],
    },
    {
      name: "orders",
      primaryKey: ["org_id", "order_id"],
      foreignKeys: ["(org_id, customer_id) -> customers(org_id, customer_id)"],
      columns: ["org_id", "order_id", "customer_id", "ordered_at", "status"],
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
        "line_number",
        "product_id",
        "quantity",
        "unit_price_cents",
      ],
    },
  ],
};

export type TenantTarget = Pick<TenantContext, "orgId" | "tier" | "dbBinding">;

function toTenantTarget(tenantOrOrgId: TenantTarget | string): TenantTarget {
  if (typeof tenantOrOrgId === "string") {
    return { orgId: tenantOrOrgId, tier: "shared", dbBinding: "HYPERDRIVE" };
  }
  return tenantOrOrgId;
}

/**
 * Opens a Postgres transaction scoped to one verified tenant (orgId),
 * routed to either the shared Hyperdrive pool or the tenant's dedicated database.
 */
export async function forTenant<T>(
  env: Env,
  tenantOrOrgId: TenantTarget | string,
  fn: (client: Client) => Promise<T>,
): Promise<T> {
  return routeForTenant(env, toTenantTarget(tenantOrOrgId), fn);
}

export class DomainError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "DomainError";
  }
}

export interface ListOrdersFilters {
  customerId?: string;
  status?: "pending" | "fulfilled" | "cancelled";
  fromDate?: string;
  toDate?: string;
  productName?: string;
  cursor?: string;
  limit: number;
}

export async function listOrders(
  env: Env,
  tenantOrOrgId: TenantContext | string,
  filters: ListOrdersFilters,
) {
  const target = toTenantTarget(tenantOrOrgId);
  const orgId = target.orgId;
  return forTenant(env, target, async (client) => {
    const conditions: string[] = ["o.org_id = $1"];
    const params: unknown[] = [orgId];
    let idx = 2;

    if (filters.customerId) {
      conditions.push(`o.customer_id = $${idx++}`);
      params.push(filters.customerId);
    }
    if (filters.status) {
      conditions.push(`o.status = $${idx++}`);
      params.push(filters.status);
    }
    if (filters.fromDate) {
      conditions.push(`o.ordered_at >= $${idx++}::date`);
      params.push(filters.fromDate);
    }
    if (filters.toDate) {
      conditions.push(`o.ordered_at <= $${idx++}::date`);
      params.push(filters.toDate);
    }
    if (filters.productName) {
      conditions.push(
        `EXISTS (
          SELECT 1 FROM order_items oi2
          JOIN products p2 ON p2.org_id = oi2.org_id AND p2.product_id = oi2.product_id
          WHERE oi2.org_id = o.org_id AND oi2.order_id = o.order_id
            AND LOWER(p2.name) LIKE $${idx++}
        )`,
      );
      params.push(`%${filters.productName.toLowerCase()}%`);
    }
    if (filters.cursor) {
      const [cursorDate, cursorId] = filters.cursor.split("|");
      if (!cursorDate || !cursorId) {
        throw new DomainError("Invalid pagination cursor.");
      }
      conditions.push(
        `(o.ordered_at, o.order_id) < ($${idx++}::date, $${idx++})`,
      );
      params.push(cursorDate, cursorId);
    }

    params.push(filters.limit + 1);
    const limitParam = `$${idx}`;

    const res = await client.query<{
      order_id: string;
      ordered_at: string;
      status: string;
      customer_id: string;
      customer_name: string;
      item_count: number;
      total_cents: number;
    }>(
      `SELECT o.order_id,
              TO_CHAR(o.ordered_at, 'YYYY-MM-DD') AS ordered_at,
              o.status,
              o.customer_id,
              cu.name AS customer_name,
              COUNT(oi.line_number)::INTEGER AS item_count,
              COALESCE(SUM(oi.quantity * oi.unit_price_cents), 0)::INTEGER AS total_cents
       FROM orders o
       JOIN customers cu ON cu.org_id = o.org_id AND cu.customer_id = o.customer_id
       LEFT JOIN order_items oi ON oi.org_id = o.org_id AND oi.order_id = o.order_id
       WHERE ${conditions.join(" AND ")}
       GROUP BY o.order_id, o.ordered_at, o.status, o.customer_id, cu.name
       ORDER BY o.ordered_at DESC, o.order_id DESC
       LIMIT ${limitParam}`,
      params,
    );

    const hasMore = res.rows.length > filters.limit;
    const orders = res.rows.slice(0, filters.limit);
    const last = orders.at(-1);
    const nextCursor =
      hasMore && last ? `${last.ordered_at}|${last.order_id}` : null;

    return {
      orgId,
      count: orders.length,
      hasMore,
      nextCursor,
      orders,
    };
  });
}

export async function getSalesSummary(
  env: Env,
  tenantOrOrgId: TenantContext | string,
  groupBy: SummaryGroupBy,
) {
  const target = toTenantTarget(tenantOrOrgId);
  const orgId = target.orgId;
  return forTenant(env, target, async (client) => {
    const queries: Record<SummaryGroupBy, string> = {
      month: `
        SELECT TO_CHAR(o.ordered_at, 'YYYY-MM') AS group_key,
               COUNT(DISTINCT o.order_id)::INTEGER AS order_count,
               SUM(oi.quantity)::INTEGER AS units_sold,
               SUM(oi.quantity * oi.unit_price_cents)::INTEGER AS revenue_cents
        FROM orders o
        JOIN order_items oi ON oi.org_id = o.org_id AND oi.order_id = o.order_id
        WHERE o.org_id = $1 AND o.status = 'fulfilled'
        GROUP BY 1
        ORDER BY 1 ASC
      `,
      product: `
        SELECT p.name AS group_key,
               COUNT(DISTINCT o.order_id)::INTEGER AS order_count,
               SUM(oi.quantity)::INTEGER AS units_sold,
               SUM(oi.quantity * oi.unit_price_cents)::INTEGER AS revenue_cents
        FROM order_items oi
        JOIN orders o ON o.org_id = oi.org_id AND o.order_id = oi.order_id
        JOIN products p ON p.org_id = oi.org_id AND p.product_id = oi.product_id
        WHERE o.org_id = $1 AND o.status = 'fulfilled'
        GROUP BY p.name
        ORDER BY revenue_cents DESC
        LIMIT 25
      `,
      customer: `
        SELECT cu.name AS group_key,
               COUNT(DISTINCT o.order_id)::INTEGER AS order_count,
               SUM(oi.quantity)::INTEGER AS units_sold,
               SUM(oi.quantity * oi.unit_price_cents)::INTEGER AS revenue_cents
        FROM customers cu
        JOIN orders o ON o.org_id = cu.org_id AND o.customer_id = cu.customer_id
        JOIN order_items oi ON oi.org_id = o.org_id AND oi.order_id = o.order_id
        WHERE cu.org_id = $1 AND o.status = 'fulfilled'
        GROUP BY cu.name
        ORDER BY revenue_cents DESC
        LIMIT 25
      `,
    };

    const res = await client.query(queries[groupBy], [orgId]);
    return {
      orgId,
      groupBy,
      rowCount: res.rows.length,
      rows: res.rows,
    };
  });
}

export interface CreateOrderInput {
  customerId: string;
  status?: "pending" | "fulfilled";
  items: Array<{ productId: string; quantity: number }>;
}

export async function createOrder(
  env: Env,
  tenantOrOrgId: TenantContext | string,
  input: CreateOrderInput,
) {
  const target = toTenantTarget(tenantOrOrgId);
  const orgId = target.orgId;
  return forTenant(env, target, async (client) => {
    const customerRes = await client.query<{
      customer_id: string;
      name: string;
    }>(
      `SELECT customer_id, name
       FROM customers
       WHERE org_id = $1 AND customer_id = $2`,
      [orgId, input.customerId],
    );

    const customer = customerRes.rows[0];
    if (!customer) {
      throw new DomainError(`Customer "${input.customerId}" was not found.`);
    }

    const orderId = `ord-${crypto.randomUUID().slice(0, 8)}`;
    const orderedAt = new Date().toISOString().slice(0, 10);
    const status = input.status ?? "pending";

    await client.query(
      `INSERT INTO orders (org_id, order_id, customer_id, ordered_at, status)
       VALUES ($1, $2, $3, $4::date, $5)`,
      [orgId, orderId, customer.customer_id, orderedAt, status],
    );

    const createdLines: Array<{
      lineNumber: number;
      productId: string;
      productName: string;
      quantity: number;
      unitPriceCents: number;
    }> = [];
    let totalCents = 0;

    for (let i = 0; i < input.items.length; i++) {
      const item = input.items[i];
      const prodRes = await client.query<{
        product_id: string;
        name: string;
        catalog_price_cents: number;
      }>(
        `SELECT product_id, name, catalog_price_cents
         FROM products
         WHERE org_id = $1 AND product_id = $2`,
        [orgId, item.productId],
      );

      const product = prodRes.rows[0];
      if (!product) {
        throw new DomainError(`Product "${item.productId}" was not found.`);
      }

      const lineNumber = i + 1;
      await client.query(
        `INSERT INTO order_items (org_id, order_id, line_number, product_id, quantity, unit_price_cents)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [
          orgId,
          orderId,
          lineNumber,
          product.product_id,
          item.quantity,
          product.catalog_price_cents,
        ],
      );

      totalCents += item.quantity * product.catalog_price_cents;
      createdLines.push({
        lineNumber,
        productId: product.product_id,
        productName: product.name,
        quantity: item.quantity,
        unitPriceCents: product.catalog_price_cents,
      });
    }

    return {
      orgId,
      orderId,
      customerId: customer.customer_id,
      customerName: customer.name,
      orderedAt,
      status,
      totalCents,
      items: createdLines,
    };
  });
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
    description: "Order count and value grouped by status",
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
    description: "Each customer and their canonical city",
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
             TO_CHAR(o.ordered_at, 'YYYY-MM-DD') AS ordered_at,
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
  tenantOrOrgId: TenantContext | string,
  question: BusinessQuestion,
) {
  const target = toTenantTarget(tenantOrOrgId);
  const orgId = target.orgId;
  return forTenant(env, target, async (client) => {
    const spec = QUESTION_SQL[question];
    const res = await client.query(spec.query, [orgId]);
    return {
      question,
      description: spec.description,
      orgId,
      rowCount: res.rows.length,
      rows: res.rows,
    };
  });
}

export interface CompanySettings {
  orgId: string;
  currency: string;
  fiscalYearStart: number;
  salesThresholdCents: number;
  source: "cache" | "database" | "default";
}

export async function getCompanySettings(
  env: Env,
  tenant: TenantContext,
): Promise<CompanySettings> {
  const cacheKey = tenantKey(tenant, "settings");
  const kv = (env as unknown as { KV?: KVNamespace }).KV;

  if (kv) {
    const cached = await kv.get(cacheKey, "json");
    if (cached && typeof cached === "object") {
      const c = cached as Omit<CompanySettings, "source">;
      return { ...c, source: "cache" };
    }
  }

  const fromDb = await forTenant(env, tenant, async (client) => {
    const res = await client.query<{
      currency: string;
      fiscal_year_start: number;
      sales_threshold_cents: string | number;
    }>(
      `SELECT currency, fiscal_year_start, sales_threshold_cents
       FROM company_settings
       WHERE org_id = $1
       LIMIT 1`,
      [tenant.orgId],
    );
    return res.rows[0] ?? null;
  });

  const settings: Omit<CompanySettings, "source"> = fromDb
    ? {
        orgId: tenant.orgId,
        currency: fromDb.currency,
        fiscalYearStart: Number(fromDb.fiscal_year_start),
        salesThresholdCents: Number(fromDb.sales_threshold_cents),
      }
    : {
        orgId: tenant.orgId,
        currency: "USD",
        fiscalYearStart: 1,
        salesThresholdCents: 100000,
      };

  if (kv) {
    await kv.put(cacheKey, JSON.stringify(settings), { expirationTtl: 60 });
  }

  return {
    ...settings,
    source: fromDb ? "database" : "default",
  };
}

export interface UpdateCompanySettingsInput {
  currency: string;
  fiscalYearStart: number;
  salesThresholdCents: number;
}

export async function updateCompanySettings(
  env: Env,
  tenant: TenantContext,
  input: UpdateCompanySettingsInput,
): Promise<CompanySettings> {
  const updated = await forTenant(env, tenant, async (client) => {
    const res = await client.query<{
      currency: string;
      fiscal_year_start: number;
      sales_threshold_cents: string | number;
    }>(
      `INSERT INTO company_settings (org_id, currency, fiscal_year_start, sales_threshold_cents, updated_at)
       VALUES ($1, $2, $3, $4, NOW())
       ON CONFLICT (org_id) DO UPDATE SET
         currency = EXCLUDED.currency,
         fiscal_year_start = EXCLUDED.fiscal_year_start,
         sales_threshold_cents = EXCLUDED.sales_threshold_cents,
         updated_at = NOW()
       RETURNING currency, fiscal_year_start, sales_threshold_cents`,
      [
        tenant.orgId,
        input.currency.toUpperCase(),
        input.fiscalYearStart,
        input.salesThresholdCents,
      ],
    );
    return res.rows[0];
  });

  const cacheKey = tenantKey(tenant, "settings");
  const kv = (env as unknown as { KV?: KVNamespace }).KV;
  if (kv) {
    await kv.delete(cacheKey);
  }

  return {
    orgId: tenant.orgId,
    currency: updated.currency,
    fiscalYearStart: Number(updated.fiscal_year_start),
    salesThresholdCents: Number(updated.sales_threshold_cents),
    source: "database",
  };
}

export interface PolicyMatch {
  documentId: string;
  line: number;
  content: string;
  similarity: number;
}

export interface PolicySearchResult {
  orgId: string;
  abstained: boolean;
  threshold: number;
  matches: PolicyMatch[];
  message?: string;
}

export async function searchSalesPolicy(
  env: Env,
  tenantOrOrgId: TenantTarget | string,
  question: string,
  threshold: number = DEFAULT_SIMILARITY_THRESHOLD,
): Promise<PolicySearchResult> {
  const target = toTenantTarget(tenantOrOrgId);
  const [queryVec] = await embed(env, [question]);
  const vecLiteral = formatVectorLiteral(queryVec);

  const rows = await forTenant(env, target, async (client) => {
    const res = await client.query<{
      document_id: string;
      line: number;
      content: string;
      similarity: number;
    }>(
      `SELECT document_id,
              line,
              content,
              (1 - (embedding <=> $1::vector))::FLOAT8 AS similarity
       FROM policy_passages
       WHERE org_id = $2
       ORDER BY embedding <=> $1::vector ASC
       LIMIT 3`,
      [vecLiteral, target.orgId],
    );
    return res.rows;
  });

  const matches: PolicyMatch[] = rows
    .filter((r) => r.similarity >= threshold)
    .map((r) => ({
      documentId: r.document_id,
      line: Number(r.line),
      content: r.content,
      similarity: Number(r.similarity.toFixed(4)),
    }));

  if (matches.length === 0) {
    return {
      orgId: target.orgId,
      abstained: true,
      threshold,
      matches: [],
      message:
        "No company policy passage met the similarity threshold. Tell the user that the company's policies do not cover this question and advise checking with a manager.",
    };
  }

  return {
    orgId: target.orgId,
    abstained: false,
    threshold,
    matches,
  };
}

export async function findProductsByMeaning(
  env: Env,
  tenantOrOrgId: TenantTarget | string,
  query: string,
  limit: number = 5,
) {
  const target = toTenantTarget(tenantOrOrgId);
  const [queryVec] = await embed(env, [query]);
  const vecLiteral = formatVectorLiteral(queryVec);

  const products = await forTenant(env, target, async (client) => {
    const res = await client.query<{
      product_id: string;
      name: string;
      description: string | null;
      catalog_price_cents: number;
      similarity: number;
    }>(
      `SELECT product_id,
              name,
              description,
              catalog_price_cents,
              (1 - (description_embedding <=> $1::vector))::FLOAT8 AS similarity
       FROM products
       WHERE org_id = $2 AND description_embedding IS NOT NULL
       ORDER BY description_embedding <=> $1::vector ASC
       LIMIT $3`,
      [vecLiteral, target.orgId, limit],
    );
    return res.rows
      .filter((r) => r.similarity >= 0.25)
      .map((r) => ({
        productId: r.product_id,
        name: r.name,
        description: r.description,
        catalogPriceCents: Number(r.catalog_price_cents),
        similarity: Number(r.similarity.toFixed(4)),
      }));
  });

  return {
    orgId: target.orgId,
    count: products.length,
    abstained: products.length === 0,
    products,
  };
}

export interface AddPolicyDocumentInput {
  documentId: string;
  title: string;
  content: string;
}

export async function addPolicyDocument(
  env: Env,
  tenantOrOrgId: TenantTarget | string,
  input: AddPolicyDocumentInput,
) {
  const target = toTenantTarget(tenantOrOrgId);
  const passages = splitPolicyIntoPassages(input.content);
  if (passages.length === 0) {
    throw new DomainError("Policy document must contain at least one non-empty line.");
  }
  if (passages.length > 100) {
    throw new DomainError("Policy document exceeds the 100-passage limit per document.");
  }

  const vectors = await embed(
    env,
    passages.map((p) => p.content),
  );

  await forTenant(env, target, async (client) => {
    await client.query(
      `INSERT INTO policy_documents (org_id, document_id, title, updated_at)
       VALUES ($1, $2, $3, NOW())
       ON CONFLICT (org_id, document_id) DO UPDATE SET
         title = EXCLUDED.title,
         updated_at = NOW()`,
      [target.orgId, input.documentId, input.title],
    );
    await client.query(
      `DELETE FROM policy_passages WHERE org_id = $1 AND document_id = $2`,
      [target.orgId, input.documentId],
    );
    for (let i = 0; i < passages.length; i++) {
      await client.query(
        `INSERT INTO policy_passages (org_id, document_id, line, content, embedding)
         VALUES ($1, $2, $3, $4, $5::vector)`,
        [
          target.orgId,
          input.documentId,
          passages[i].line,
          passages[i].content,
          formatVectorLiteral(vectors[i]),
        ],
      );
    }
  });

  return {
    orgId: target.orgId,
    documentId: input.documentId,
    title: input.title,
    passageCount: passages.length,
  };
}

export async function getOrderFormOptions(
  env: Env,
  tenantOrOrgId: TenantTarget | string,
) {
  const target = toTenantTarget(tenantOrOrgId);
  return forTenant(env, target, async (client) => {
    const customersRes = await client.query<{
      customer_id: string;
      name: string;
    }>(
      `SELECT customer_id, name
       FROM customers
       WHERE org_id = $1
       ORDER BY name ASC
       LIMIT 50`,
      [target.orgId],
    );

    const productsRes = await client.query<{
      product_id: string;
      name: string;
      catalog_price_cents: number;
    }>(
      `SELECT product_id, name, catalog_price_cents
       FROM products
       WHERE org_id = $1
       ORDER BY name ASC
       LIMIT 50`,
      [target.orgId],
    );

    return {
      orgId: target.orgId,
      customers: customersRes.rows,
      products: productsRes.rows,
    };
  });
}

export interface CompanyPlaybook {
  orgId: string;
  monthlyTargetCents: number;
  productTerms: string;
  signoffSteps: string;
  version: number;
  updatedAt: string;
}

export async function getCompanyPlaybook(
  env: Env,
  tenantOrOrgId: TenantTarget | string,
): Promise<CompanyPlaybook> {
  const target = toTenantTarget(tenantOrOrgId);
  return forTenant(env, target, async (client) => {
    const res = await client.query<{
      monthly_target_cents: string | number;
      product_terms: string;
      signoff_steps: string;
      version: number;
      updated_at: string;
    }>(
      `SELECT monthly_target_cents, product_terms, signoff_steps, version, updated_at::TEXT
       FROM company_playbooks
       WHERE org_id = $1
       LIMIT 1`,
      [target.orgId],
    );
    const row = res.rows[0];
    if (!row) {
      return {
        orgId: target.orgId,
        monthlyTargetCents: 500000,
        productTerms: "Standard catalog terms apply.",
        signoffSteps: "Manager sign-off required for discounts above 10%.",
        version: 1,
        updatedAt: new Date(0).toISOString(),
      };
    }
    return {
      orgId: target.orgId,
      monthlyTargetCents: Number(row.monthly_target_cents),
      productTerms: row.product_terms,
      signoffSteps: row.signoff_steps,
      version: Number(row.version),
      updatedAt: row.updated_at,
    };
  });
}

export interface UpdateCompanyPlaybookInput {
  monthlyTargetCents: number;
  productTerms: string;
  signoffSteps: string;
}

export async function updateCompanyPlaybook(
  env: Env,
  tenantOrOrgId: TenantTarget | string,
  input: UpdateCompanyPlaybookInput,
): Promise<CompanyPlaybook> {
  const target = toTenantTarget(tenantOrOrgId);
  return forTenant(env, target, async (client) => {
    const res = await client.query<{
      monthly_target_cents: string | number;
      product_terms: string;
      signoff_steps: string;
      version: number;
      updated_at: string;
    }>(
      `INSERT INTO company_playbooks (org_id, monthly_target_cents, product_terms, signoff_steps, version, updated_at)
       VALUES ($1, $2, $3, $4, 1, NOW())
       ON CONFLICT (org_id) DO UPDATE SET
         monthly_target_cents = EXCLUDED.monthly_target_cents,
         product_terms = EXCLUDED.product_terms,
         signoff_steps = EXCLUDED.signoff_steps,
         version = company_playbooks.version + 1,
         updated_at = NOW()
       RETURNING monthly_target_cents, product_terms, signoff_steps, version, updated_at::TEXT`,
      [
        target.orgId,
        input.monthlyTargetCents,
        input.productTerms,
        input.signoffSteps,
      ],
    );
    const row = res.rows[0];
    return {
      orgId: target.orgId,
      monthlyTargetCents: Number(row.monthly_target_cents),
      productTerms: row.product_terms,
      signoffSteps: row.signoff_steps,
      version: Number(row.version),
      updatedAt: row.updated_at,
    };
  });
}

export async function cancelOrder(
  env: Env,
  tenantOrOrgId: TenantTarget | string,
  orderId: string,
): Promise<{
  orgId: string;
  orderId: string;
  previousStatus: string;
  status: "cancelled";
}> {
  const target = toTenantTarget(tenantOrOrgId);
  return forTenant(env, target, async (client) => {
    const existing = await client.query<{ order_id: string; status: string }>(
      `SELECT order_id, status
       FROM orders
       WHERE org_id = $1 AND order_id = $2
       LIMIT 1`,
      [target.orgId, orderId],
    );
    const row = existing.rows[0];
    if (!row) {
      throw new DomainError(`Order "${orderId}" was not found.`);
    }
    if (row.status === "cancelled") {
      throw new DomainError(`Order "${orderId}" is already cancelled.`);
    }

    await client.query(
      `UPDATE orders
       SET status = 'cancelled'
       WHERE org_id = $1 AND order_id = $2`,
      [target.orgId, orderId],
    );

    return {
      orgId: target.orgId,
      orderId: row.order_id,
      previousStatus: row.status,
      status: "cancelled" as const,
    };
  });
}

export async function getDashboardOverview(
  env: Env,
  tenant: TenantContext,
  periodMonth: string = new Date().toISOString().slice(0, 7),
) {
  const settings = await getCompanySettings(env, tenant);
  return forTenant(env, tenant, async (client) => {
    const totalsRes = await client.query<{
      total_revenue_cents: string | number;
      month_revenue_cents: string | number;
      fulfilled_orders: string | number;
      pending_orders: string | number;
      cancelled_orders: string | number;
    }>(
      `SELECT
         COALESCE(SUM(CASE WHEN o.status = 'fulfilled' THEN oi.quantity * oi.unit_price_cents ELSE 0 END), 0) AS total_revenue_cents,
         COALESCE(SUM(CASE WHEN o.status = 'fulfilled' AND TO_CHAR(o.ordered_at, 'YYYY-MM') = $2 THEN oi.quantity * oi.unit_price_cents ELSE 0 END), 0) AS month_revenue_cents,
         COUNT(DISTINCT CASE WHEN o.status = 'fulfilled' THEN o.order_id END) AS fulfilled_orders,
         COUNT(DISTINCT CASE WHEN o.status = 'pending' THEN o.order_id END) AS pending_orders,
         COUNT(DISTINCT CASE WHEN o.status = 'cancelled' THEN o.order_id END) AS cancelled_orders
       FROM orders o
       LEFT JOIN order_items oi ON oi.org_id = o.org_id AND oi.order_id = o.order_id
       WHERE o.org_id = $1`,
      [tenant.orgId, periodMonth],
    );

    const topProductRes = await client.query<{
      name: string;
      revenue_cents: string | number;
    }>(
      `SELECT p.name, COALESCE(SUM(oi.quantity * oi.unit_price_cents), 0) AS revenue_cents
       FROM orders o
       JOIN order_items oi ON oi.org_id = o.org_id AND oi.order_id = o.order_id
       JOIN products p ON p.org_id = oi.org_id AND p.product_id = oi.product_id
       WHERE o.org_id = $1 AND o.status = 'fulfilled'
       GROUP BY p.name
       ORDER BY revenue_cents DESC
       LIMIT 1`,
      [tenant.orgId],
    );

    const topCustomerRes = await client.query<{
      name: string;
      revenue_cents: string | number;
    }>(
      `SELECT c.name, COALESCE(SUM(oi.quantity * oi.unit_price_cents), 0) AS revenue_cents
       FROM orders o
       JOIN order_items oi ON oi.org_id = o.org_id AND oi.order_id = o.order_id
       JOIN customers c ON c.org_id = o.org_id AND c.customer_id = o.customer_id
       WHERE o.org_id = $1 AND o.status = 'fulfilled'
       GROUP BY c.name
       ORDER BY revenue_cents DESC
       LIMIT 1`,
      [tenant.orgId],
    );

    const row = totalsRes.rows[0];
    return {
      orgId: tenant.orgId,
      orgName: tenant.orgName,
      currency: settings.currency,
      periodMonth,
      totalRevenueCents: Number(row?.total_revenue_cents ?? 0),
      monthRevenueCents: Number(row?.month_revenue_cents ?? 0),
      salesThresholdCents: settings.salesThresholdCents,
      fulfilledOrders: Number(row?.fulfilled_orders ?? 0),
      pendingOrders: Number(row?.pending_orders ?? 0),
      cancelledOrders: Number(row?.cancelled_orders ?? 0),
      topProduct: topProductRes.rows[0]
        ? {
            name: topProductRes.rows[0].name,
            revenueCents: Number(topProductRes.rows[0].revenue_cents),
          }
        : null,
      topCustomer: topCustomerRes.rows[0]
        ? {
            name: topCustomerRes.rows[0].name,
            revenueCents: Number(topCustomerRes.rows[0].revenue_cents),
          }
        : null,
    };
  });
}
