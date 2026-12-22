import type { CallerContext } from "./auth";
import { isCompanySubscriptionActive } from "./billing";
import { DomainError, forTenant } from "./db";
import {
  createTenantEnvelope,
  resolveTenantMembership,
  type TenantEnvelope,
} from "./tenant";

export const MAX_CSV_BYTES = 100 * 1024;
export const MAX_CSV_ROWS = 500;
export const IMPORT_BATCH_SIZE = 50;

export interface ParsedCsvRow {
  rowNumber: number;
  customerId: string;
  productId: string;
  quantityRaw: string;
  statusRaw: string;
}

export interface ImportBatchMessage {
  envelope: TenantEnvelope;
  importId: string;
  rows: ParsedCsvRow[];
}

export function parseCsvOrders(csvText: string): ParsedCsvRow[] {
  if (Buffer.byteLength(csvText, "utf8") > MAX_CSV_BYTES) {
    throw new DomainError(
      `CSV payload exceeds the ${MAX_CSV_BYTES / 1024} KiB limit.`,
    );
  }

  const lines = csvText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0);

  if (lines.length < 2) {
    throw new DomainError(
      "CSV must include a header row and at least one data row (customer_id,product_id,quantity,status).",
    );
  }

  const headerCols = lines[0]
    .split(",")
    .map((h) => h.trim().toLowerCase().replace(/[^a-z0-9]/g, ""));

  const custIdx = headerCols.findIndex(
    (h) => h === "customerid" || h === "customer_id".replace("_", ""),
  );
  const prodIdx = headerCols.findIndex(
    (h) => h === "productid" || h === "product_id".replace("_", ""),
  );
  const qtyIdx = headerCols.indexOf("quantity");
  const statusIdx = headerCols.indexOf("status");

  if (custIdx === -1 || prodIdx === -1 || qtyIdx === -1) {
    throw new DomainError(
      "Invalid CSV header. Required columns: customer_id, product_id, quantity (optional: status).",
    );
  }

  const dataLines = lines.slice(1);
  if (dataLines.length > MAX_CSV_ROWS) {
    throw new DomainError(
      `CSV has ${dataLines.length} rows; maximum is ${MAX_CSV_ROWS} rows per import.`,
    );
  }

  return dataLines.map((line, i) => {
    const cols = line.split(",").map((c) => c.trim());
    return {
      rowNumber: i + 1,
      customerId: cols[custIdx] ?? "",
      productId: cols[prodIdx] ?? "",
      quantityRaw: cols[qtyIdx] ?? "",
      statusRaw: statusIdx >= 0 ? (cols[statusIdx] ?? "pending") : "pending",
    };
  });
}

export async function enqueueOrderImport(
  env: Env,
  caller: CallerContext,
  csvText: string,
) {
  const rows = parseCsvOrders(csvText);
  const importId = `imp-${crypto.randomUUID().slice(0, 12)}`;

  await forTenant(env, caller, async (client) => {
    await client.query(
      `INSERT INTO imports (org_id, import_id, user_id, status, total_rows)
       VALUES ($1, $2, $3, 'queued', $4)`,
      [caller.orgId, importId, caller.userId, rows.length],
    );
  });

  const envelope = createTenantEnvelope(caller);
  const batches: ImportBatchMessage[] = [];
  for (let i = 0; i < rows.length; i += IMPORT_BATCH_SIZE) {
    batches.push({
      envelope,
      importId,
      rows: rows.slice(i, i + IMPORT_BATCH_SIZE),
    });
  }

  const queueBinding = (
    env as unknown as {
      ORDER_IMPORTS_QUEUE?: Queue<ImportBatchMessage>;
    }
  ).ORDER_IMPORTS_QUEUE;

  if (!queueBinding) {
    throw new Error("ORDER_IMPORTS_QUEUE binding is not configured.");
  }

  await queueBinding.sendBatch(
    batches.map((body) => ({ body })),
  );

  return {
    importId,
    orgId: caller.orgId,
    status: "queued" as const,
    totalRows: rows.length,
    batchCount: batches.length,
  };
}

/**
 * Processes one queued import batch idempotently.
 * Re-checks the starting user's current membership and role in D1 before touching Neon.
 */
export async function processImportBatch(
  env: Env,
  msg: ImportBatchMessage,
): Promise<{ refused: boolean; reason?: string }> {
  const { envelope, importId, rows } = msg;

  // Authority at run time: re-verify membership & role in D1 before writing
  const activeTenant = await resolveTenantMembership(
    env.DB,
    envelope.userId,
    envelope.orgId,
  );

  if (!activeTenant || !["admin", "owner", "member"].includes(activeTenant.role)) {
    const reason = !activeTenant
      ? "User is no longer a member of this company."
      : `User role "${activeTenant.role}" is not permitted to import orders.`;

    await forTenant(env, envelope.orgId, async (client) => {
      await client.query(
        `UPDATE imports
         SET status = 'refused', refused_reason = $3, updated_at = NOW()
         WHERE org_id = $1 AND import_id = $2`,
        [envelope.orgId, importId, reason],
      );
    });
    return { refused: true, reason };
  }

  const subActive = await isCompanySubscriptionActive(env, envelope.orgId);
  if (!subActive) {
    const reason = "Company subscription is no longer active (cancelled or past_due).";
    await forTenant(env, envelope.orgId, async (client) => {
      await client.query(
        `UPDATE imports
         SET status = 'refused', refused_reason = $3, updated_at = NOW()
         WHERE org_id = $1 AND import_id = $2`,
        [envelope.orgId, importId, reason],
      );
    });
    return { refused: true, reason };
  }

  await forTenant(env, activeTenant, async (client) => {
    const impRes = await client.query<{ status: string; total_rows: number }>(
      `SELECT status, total_rows FROM imports WHERE org_id = $1 AND import_id = $2 LIMIT 1`,
      [activeTenant.orgId, importId],
    );
    const imp = impRes.rows[0];
    if (!imp || imp.status === "refused") {
      return;
    }

    for (const row of rows) {
      const existingRow = await client.query<{ row_number: number }>(
        `SELECT row_number FROM import_row_results
         WHERE org_id = $1 AND import_id = $2 AND row_number = $3`,
        [activeTenant.orgId, importId, row.rowNumber],
      );
      if (existingRow.rows.length > 0) {
        continue;
      }

      const qty = Number(row.quantityRaw);
      const status = (row.statusRaw || "pending").toLowerCase();
      if (!row.customerId) {
        await recordRowFailure(client, activeTenant.orgId, importId, row.rowNumber, "Missing customer_id.");
        continue;
      }
      if (!row.productId) {
        await recordRowFailure(client, activeTenant.orgId, importId, row.rowNumber, "Missing product_id.");
        continue;
      }
      if (!Number.isInteger(qty) || qty < 1 || qty > 10000) {
        await recordRowFailure(
          client,
          activeTenant.orgId,
          importId,
          row.rowNumber,
          `Invalid quantity "${row.quantityRaw}" (must be an integer 1..10000).`,
        );
        continue;
      }
      if (status !== "pending" && status !== "fulfilled") {
        await recordRowFailure(
          client,
          activeTenant.orgId,
          importId,
          row.rowNumber,
          `Invalid status "${row.statusRaw}" (must be pending or fulfilled).`,
        );
        continue;
      }

      const custRes = await client.query<{ customer_id: string }>(
        `SELECT customer_id FROM customers WHERE org_id = $1 AND customer_id = $2`,
        [activeTenant.orgId, row.customerId],
      );
      if (custRes.rows.length === 0) {
        await recordRowFailure(
          client,
          activeTenant.orgId,
          importId,
          row.rowNumber,
          `Customer "${row.customerId}" was not found.`,
        );
        continue;
      }

      const prodRes = await client.query<{
        product_id: string;
        catalog_price_cents: number;
      }>(
        `SELECT product_id, catalog_price_cents FROM products WHERE org_id = $1 AND product_id = $2`,
        [activeTenant.orgId, row.productId],
      );
      const product = prodRes.rows[0];
      if (!product) {
        await recordRowFailure(
          client,
          activeTenant.orgId,
          importId,
          row.rowNumber,
          `Product "${row.productId}" was not found.`,
        );
        continue;
      }

      const orderId = `ord-${importId.slice(4, 12)}-r${row.rowNumber}`;
      const orderedAt = new Date().toISOString().slice(0, 10);

      await client.query(
        `INSERT INTO orders (org_id, order_id, customer_id, ordered_at, status)
         VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (org_id, order_id) DO NOTHING`,
        [activeTenant.orgId, orderId, row.customerId, orderedAt, status],
      );
      await client.query(
        `INSERT INTO order_items (org_id, order_id, line_number, product_id, quantity, unit_price_cents)
         VALUES ($1, $2, 1, $3, $4, $5)
         ON CONFLICT (org_id, order_id, line_number) DO NOTHING`,
        [activeTenant.orgId, orderId, product.product_id, qty, product.catalog_price_cents],
      );
      await client.query(
        `INSERT INTO import_row_results (org_id, import_id, row_number, status, order_id)
         VALUES ($1, $2, $3, 'succeeded', $4)
         ON CONFLICT (org_id, import_id, row_number) DO NOTHING`,
        [activeTenant.orgId, importId, row.rowNumber, orderId],
      );
    }

    const countsRes = await client.query<{
      succeeded: number;
      failed: number;
    }>(
      `SELECT
         COUNT(*) FILTER (WHERE status = 'succeeded')::INTEGER AS succeeded,
         COUNT(*) FILTER (WHERE status = 'failed')::INTEGER AS failed
       FROM import_row_results
       WHERE org_id = $1 AND import_id = $2`,
      [activeTenant.orgId, importId],
    );
    const succeeded = countsRes.rows[0]?.succeeded ?? 0;
    const failed = countsRes.rows[0]?.failed ?? 0;
    const nextStatus =
      succeeded + failed >= imp.total_rows ? "completed" : "processing";

    await client.query(
      `UPDATE imports
       SET processed_rows = $3,
           failed_rows = $4,
           status = $5,
           updated_at = NOW()
       WHERE org_id = $1 AND import_id = $2 AND status <> 'refused'`,
      [activeTenant.orgId, importId, succeeded, failed, nextStatus],
    );
  });

  return { refused: false };
}

async function recordRowFailure(
  client: import("pg").Client,
  orgId: string,
  importId: string,
  rowNumber: number,
  errorMessage: string,
) {
  await client.query(
    `INSERT INTO import_row_results (org_id, import_id, row_number, status, error_message)
     VALUES ($1, $2, $3, 'failed', $4)
     ON CONFLICT (org_id, import_id, row_number) DO NOTHING`,
    [orgId, importId, rowNumber, errorMessage],
  );
}

export async function getImportStatus(
  env: Env,
  caller: CallerContext,
  importId: string,
) {
  return forTenant(env, caller, async (client) => {
    const impRes = await client.query<{
      import_id: string;
      status: string;
      total_rows: number;
      processed_rows: number;
      failed_rows: number;
      refused_reason: string | null;
      updated_at: string;
    }>(
      `SELECT import_id, status, total_rows, processed_rows, failed_rows, refused_reason, updated_at::TEXT
       FROM imports
       WHERE org_id = $1 AND import_id = $2 AND user_id = $3
       LIMIT 1`,
      [caller.orgId, importId, caller.userId],
    );
    const imp = impRes.rows[0];
    if (!imp) {
      throw new DomainError(`Import "${importId}" was not found.`);
    }

    const failRes = await client.query<{
      row_number: number;
      error_message: string;
    }>(
      `SELECT row_number, error_message
       FROM import_row_results
       WHERE org_id = $1 AND import_id = $2 AND status = 'failed'
       ORDER BY row_number ASC
       LIMIT 20`,
      [caller.orgId, importId],
    );

    return {
      orgId: caller.orgId,
      importId: imp.import_id,
      status: imp.status,
      finished: imp.status === "completed" || imp.status === "refused",
      totalRows: Number(imp.total_rows),
      processedRows: Number(imp.processed_rows),
      failedRows: Number(imp.failed_rows),
      refusedReason: imp.refused_reason,
      failures: failRes.rows.map((f) => ({
        rowNumber: Number(f.row_number),
        reason: f.error_message,
      })),
      updatedAt: imp.updated_at,
    };
  });
}
