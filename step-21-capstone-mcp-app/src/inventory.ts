import type { CallerContext } from "./auth";
import { DomainError, forTenant } from "./db";
import { sanitizeUntrustedData } from "./security";
import { isAdmin } from "./tenant";

export interface StockItem {
  sku: string;
  name: string;
  supplier_id: string;
  supplier_name: string;
  on_hand_qty: number;
  reorder_point: number;
  unit_cost_cents: number;
  is_low_stock: boolean;
}

export interface PurchaseOrderRow {
  po_id: string;
  supplier_id: string;
  supplier_name: string;
  status: string;
  note: string;
  line_count: number;
  total_cost_cents: number;
  created_at: string;
}

export async function getInventoryDashboard(env: Env, caller: CallerContext) {
  return forTenant(env, caller, async (client) => {
    const kpiRes = await client.query<{
      total_skus: string | number;
      low_stock_count: string | number;
      total_stock_value_cents: string | number;
    }>(
      `SELECT
         COUNT(*) AS total_skus,
         COUNT(*) FILTER (WHERE on_hand_qty <= reorder_point) AS low_stock_count,
         COALESCE(SUM(on_hand_qty * unit_cost_cents), 0) AS total_stock_value_cents
       FROM inventory_items
       WHERE org_id = $1`,
      [caller.orgId],
    );

    const poRes = await client.query<{
      pending_approval_pos: string | number;
      approved_pos: string | number;
    }>(
      `SELECT
         COUNT(*) FILTER (WHERE status = 'pending_approval') AS pending_approval_pos,
         COUNT(*) FILTER (WHERE status = 'approved') AS approved_pos
       FROM purchase_orders
       WHERE org_id = $1`,
      [caller.orgId],
    );

    const lowRes = await client.query<StockItem>(
      `SELECT i.sku, i.name, i.supplier_id, s.name AS supplier_name,
              i.on_hand_qty, i.reorder_point, i.unit_cost_cents,
              (i.on_hand_qty <= i.reorder_point) AS is_low_stock
       FROM inventory_items i
       JOIN suppliers s ON s.org_id = i.org_id AND s.supplier_id = i.supplier_id
       WHERE i.org_id = $1 AND i.on_hand_qty <= i.reorder_point
       ORDER BY (i.reorder_point - i.on_hand_qty) DESC
       LIMIT 5`,
      [caller.orgId],
    );

    const kpi = kpiRes.rows[0];
    const po = poRes.rows[0];
    return {
      orgId: caller.orgId,
      orgName: caller.orgName,
      totalSkus: Number(kpi?.total_skus ?? 0),
      lowStockCount: Number(kpi?.low_stock_count ?? 0),
      totalStockValueCents: Number(kpi?.total_stock_value_cents ?? 0),
      pendingApprovalPOs: Number(po?.pending_approval_pos ?? 0),
      approvedPOs: Number(po?.approved_pos ?? 0),
      lowStockItems: lowRes.rows,
    };
  });
}

export async function listStockLevels(
  env: Env,
  caller: CallerContext,
  filters?: { lowStockOnly?: boolean; supplierId?: string; search?: string },
) {
  return forTenant(env, caller, async (client) => {
    const conditions: string[] = ["i.org_id = $1"];
    const params: unknown[] = [caller.orgId];

    if (filters?.lowStockOnly) {
      conditions.push("i.on_hand_qty <= i.reorder_point");
    }
    if (filters?.supplierId) {
      params.push(filters.supplierId);
      conditions.push(`i.supplier_id = $${params.length}`);
    }
    if (filters?.search) {
      params.push(`%${filters.search}%`);
      conditions.push(`(i.name ILIKE $${params.length} OR i.sku ILIKE $${params.length})`);
    }

    const res = await client.query<StockItem>(
      `SELECT i.sku, i.name, i.supplier_id, s.name AS supplier_name,
              i.on_hand_qty, i.reorder_point, i.unit_cost_cents,
              (i.on_hand_qty <= i.reorder_point) AS is_low_stock
       FROM inventory_items i
       JOIN suppliers s ON s.org_id = i.org_id AND s.supplier_id = i.supplier_id
       WHERE ${conditions.join(" AND ")}
       ORDER BY (i.on_hand_qty <= i.reorder_point) DESC, i.name ASC`,
      params,
    );

    return {
      orgId: caller.orgId,
      count: res.rows.length,
      items: res.rows,
    };
  });
}

export async function adjustStock(
  env: Env,
  caller: CallerContext,
  input: { sku: string; deltaQty: number; reason: string; referenceId?: string },
) {
  if (input.deltaQty === 0) {
    throw new DomainError("deltaQty cannot be zero.");
  }
  const safeReason = sanitizeUntrustedData(input.reason, 200);
  return forTenant(env, caller, async (client) => {
    const cur = await client.query<{
      sku: string;
      name: string;
      on_hand_qty: number;
      reorder_point: number;
    }>(
      `SELECT sku, name, on_hand_qty, reorder_point
       FROM inventory_items
       WHERE org_id = $1 AND sku = $2
       FOR UPDATE`,
      [caller.orgId, input.sku],
    );
    const item = cur.rows[0];
    if (!item) {
      throw new DomainError(`SKU "${input.sku}" was not found.`);
    }
    const nextQty = item.on_hand_qty + input.deltaQty;
    if (nextQty < 0) {
      throw new DomainError(
        `Insufficient stock for "${input.sku}": on hand is ${item.on_hand_qty}, cannot adjust by ${input.deltaQty}.`,
      );
    }

    await client.query(
      `UPDATE inventory_items
       SET on_hand_qty = $3, updated_at = NOW()
       WHERE org_id = $1 AND sku = $2`,
      [caller.orgId, input.sku, nextQty],
    );

    const movementId = `mov-${crypto.randomUUID().slice(0, 8)}`;
    await client.query(
      `INSERT INTO stock_movements (movement_id, org_id, sku, delta_qty, reason, reference_id, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [
        movementId,
        caller.orgId,
        input.sku,
        input.deltaQty,
        safeReason,
        input.referenceId ?? null,
        caller.userId,
      ],
    );

    return {
      orgId: caller.orgId,
      movementId,
      sku: item.sku,
      name: item.name,
      previousQty: item.on_hand_qty,
      newQty: nextQty,
      reorderPoint: item.reorder_point,
      isLowStock: nextQty <= item.reorder_point,
    };
  });
}

export async function listSuppliers(env: Env, caller: CallerContext) {
  return forTenant(env, caller, async (client) => {
    const res = await client.query<{
      supplier_id: string;
      name: string;
      email: string;
      lead_time_days: number;
      payment_terms: string;
    }>(
      `SELECT supplier_id, name, email, lead_time_days, payment_terms
       FROM suppliers
       WHERE org_id = $1
       ORDER BY name ASC`,
      [caller.orgId],
    );
    return { orgId: caller.orgId, suppliers: res.rows };
  });
}

export async function listPurchaseOrders(
  env: Env,
  caller: CallerContext,
  filters?: { status?: string; supplierId?: string },
) {
  return forTenant(env, caller, async (client) => {
    const conditions = ["po.org_id = $1"];
    const params: unknown[] = [caller.orgId];

    if (filters?.status) {
      params.push(filters.status);
      conditions.push(`po.status = $${params.length}`);
    }
    if (filters?.supplierId) {
      params.push(filters.supplierId);
      conditions.push(`po.supplier_id = $${params.length}`);
    }

    const res = await client.query<PurchaseOrderRow>(
      `SELECT po.po_id, po.supplier_id, s.name AS supplier_name, po.status, po.note,
              COUNT(poi.line_number)::INT AS line_count,
              COALESCE(SUM(poi.quantity * poi.unit_cost_cents), 0)::INT AS total_cost_cents,
              po.created_at::TEXT
       FROM purchase_orders po
       JOIN suppliers s ON s.org_id = po.org_id AND s.supplier_id = po.supplier_id
       LEFT JOIN purchase_order_items poi ON poi.org_id = po.org_id AND poi.po_id = po.po_id
       WHERE ${conditions.join(" AND ")}
       GROUP BY po.po_id, po.supplier_id, s.name, po.status, po.note, po.created_at
       ORDER BY po.created_at DESC
       LIMIT 25`,
      params,
    );

    return {
      orgId: caller.orgId,
      count: res.rows.length,
      purchaseOrders: res.rows.map((r) => ({
        ...r,
        note: sanitizeUntrustedData(r.note, 300),
      })),
    };
  });
}

export async function createPurchaseOrder(
  env: Env,
  caller: CallerContext,
  input: {
    supplierId: string;
    items: Array<{ sku: string; quantity: number }>;
    note?: string;
  },
) {
  const safeNote = sanitizeUntrustedData(input.note ?? "", 300);
  return forTenant(env, caller, async (client) => {
    const supRes = await client.query<{ supplier_id: string; name: string }>(
      `SELECT supplier_id, name FROM suppliers WHERE org_id = $1 AND supplier_id = $2`,
      [caller.orgId, input.supplierId],
    );
    const supplier = supRes.rows[0];
    if (!supplier) {
      throw new DomainError(`Supplier "${input.supplierId}" was not found.`);
    }

    const poId = `po-${crypto.randomUUID().slice(0, 8)}`;
    await client.query(
      `INSERT INTO purchase_orders (org_id, po_id, supplier_id, status, note, created_by)
       VALUES ($1, $2, $3, 'pending_approval', $4, $5)`,
      [caller.orgId, poId, supplier.supplier_id, safeNote, caller.userId],
    );

    let totalCostCents = 0;
    for (let i = 0; i < input.items.length; i++) {
      const item = input.items[i];
      const invRes = await client.query<{ sku: string; unit_cost_cents: number }>(
        `SELECT sku, unit_cost_cents FROM inventory_items WHERE org_id = $1 AND sku = $2`,
        [caller.orgId, item.sku],
      );
      const skuRow = invRes.rows[0];
      if (!skuRow) {
        throw new DomainError(`SKU "${item.sku}" was not found.`);
      }
      await client.query(
        `INSERT INTO purchase_order_items (org_id, po_id, line_number, sku, quantity, unit_cost_cents)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [caller.orgId, poId, i + 1, skuRow.sku, item.quantity, skuRow.unit_cost_cents],
      );
      totalCostCents += item.quantity * skuRow.unit_cost_cents;
    }

    return {
      orgId: caller.orgId,
      poId,
      supplierId: supplier.supplier_id,
      supplierName: supplier.name,
      status: "pending_approval" as const,
      totalCostCents,
      note: safeNote,
    };
  });
}

export async function approvePurchaseOrder(
  env: Env,
  caller: CallerContext,
  poId: string,
) {
  if (!isAdmin(caller)) {
    throw new DomainError(
      `Forbidden (403): Only company managers/admins can approve purchase orders. Your role is "${caller.role}".`,
    );
  }
  return forTenant(env, caller, async (client) => {
    const cur = await client.query<{ po_id: string; status: string }>(
      `SELECT po_id, status FROM purchase_orders WHERE org_id = $1 AND po_id = $2`,
      [caller.orgId, poId],
    );
    const po = cur.rows[0];
    if (!po) throw new DomainError(`Purchase order "${poId}" was not found.`);
    if (po.status !== "pending_approval") {
      throw new DomainError(`Purchase order "${poId}" is "${po.status}", not pending_approval.`);
    }
    await client.query(
      `UPDATE purchase_orders
       SET status = 'approved', approved_by = $3, updated_at = NOW()
       WHERE org_id = $1 AND po_id = $2`,
      [caller.orgId, poId, caller.userId],
    );
    return { orgId: caller.orgId, poId: po.po_id, status: "approved" as const };
  });
}

export async function receivePurchaseOrder(
  env: Env,
  caller: CallerContext,
  poId: string,
) {
  return forTenant(env, caller, async (client) => {
    const cur = await client.query<{ po_id: string; status: string }>(
      `SELECT po_id, status FROM purchase_orders WHERE org_id = $1 AND po_id = $2 FOR UPDATE`,
      [caller.orgId, poId],
    );
    const po = cur.rows[0];
    if (!po) throw new DomainError(`Purchase order "${poId}" was not found.`);
    if (po.status !== "approved") {
      throw new DomainError(`Purchase order "${poId}" must be approved before receiving (current: "${po.status}").`);
    }

    const lines = await client.query<{ sku: string; quantity: number }>(
      `SELECT sku, quantity FROM purchase_order_items WHERE org_id = $1 AND po_id = $2`,
      [caller.orgId, poId],
    );
    for (const line of lines.rows) {
      await client.query(
        `UPDATE inventory_items
         SET on_hand_qty = on_hand_qty + $3, updated_at = NOW()
         WHERE org_id = $1 AND sku = $2`,
        [caller.orgId, line.sku, line.quantity],
      );
      await client.query(
        `INSERT INTO stock_movements (movement_id, org_id, sku, delta_qty, reason, reference_id, created_by)
         VALUES ($1, $2, $3, $4, 'po_received', $5, $6)`,
        [
          `mov-${crypto.randomUUID().slice(0, 8)}`,
          caller.orgId,
          line.sku,
          line.quantity,
          poId,
          caller.userId,
        ],
      );
    }

    await client.query(
      `UPDATE purchase_orders SET status = 'received', updated_at = NOW() WHERE org_id = $1 AND po_id = $2`,
      [caller.orgId, poId],
    );
    return {
      orgId: caller.orgId,
      poId,
      status: "received" as const,
      itemsReceived: lines.rows.length,
    };
  });
}

export async function cancelPurchaseOrder(
  env: Env,
  caller: CallerContext,
  poId: string,
) {
  return forTenant(env, caller, async (client) => {
    const cur = await client.query<{ po_id: string; status: string }>(
      `SELECT po_id, status FROM purchase_orders WHERE org_id = $1 AND po_id = $2`,
      [caller.orgId, poId],
    );
    const po = cur.rows[0];
    if (!po) throw new DomainError(`Purchase order "${poId}" was not found.`);
    if (po.status === "received" || po.status === "cancelled") {
      throw new DomainError(`Purchase order "${poId}" cannot be cancelled (status: "${po.status}").`);
    }
    await client.query(
      `UPDATE purchase_orders SET status = 'cancelled', updated_at = NOW() WHERE org_id = $1 AND po_id = $2`,
      [caller.orgId, poId],
    );
    return {
      orgId: caller.orgId,
      poId,
      previousStatus: po.status,
      status: "cancelled" as const,
    };
  });
}
