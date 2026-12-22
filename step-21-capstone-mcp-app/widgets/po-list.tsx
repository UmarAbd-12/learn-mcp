import React from "react";
import { createRoot } from "react-dom/client";
import { extractResultData, useMcpApp } from "./shared/useMcpApp";

interface PurchaseOrdersResult {
  orgId?: string;
  count?: number;
  purchaseOrders?: Array<{
    po_id: string;
    supplier_id: string;
    supplier_name: string;
    status: string;
    note: string;
    line_count: number;
    total_cost_cents: number;
    created_at: string;
  }>;
  poId?: string;
  supplierId?: string;
  supplierName?: string;
  status?: string;
  totalCostCents?: number;
  note?: string;
}

function PoListApp() {
  const { data, setData, error, busy, callTool, insets } =
    useMcpApp<PurchaseOrdersResult>("StockroomPurchaseOrders");

  async function refresh() {
    const res = await callTool<PurchaseOrdersResult>("list_purchase_orders", {});
    const parsed = extractResultData<PurchaseOrdersResult>(res);
    if (parsed) setData(parsed);
  }

  const rows = Array.isArray(data?.purchaseOrders)
    ? data.purchaseOrders
    : data?.poId
      ? [
          {
            po_id: data.poId,
            supplier_id: data.supplierId ?? "",
            supplier_name: data.supplierName ?? "",
            status: data.status ?? "pending_approval",
            note: data.note ?? "",
            line_count: 1,
            total_cost_cents: Number(data.totalCostCents ?? 0),
            created_at: new Date().toISOString(),
          },
        ]
      : null;

  return (
    <div style={{ paddingTop: insets.top, paddingRight: insets.right, paddingBottom: insets.bottom, paddingLeft: insets.left }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 10 }}>
        <strong style={{ fontSize: 15 }}>Purchase Orders</strong>
        <button onClick={refresh} disabled={busy} style={{ padding: "5px 10px", borderRadius: 6, border: "1px solid var(--sr-border)", background: "var(--sr-surface)", color: "var(--sr-text)", cursor: "pointer", fontSize: 12 }}>
          {busy ? "Refreshing..." : "Refresh"}
        </button>
      </div>
      {error && <div style={{ color: "var(--sr-danger)", fontSize: 12, marginBottom: 8 }}>{error}</div>}
      {!rows ? (
        <div style={{ color: "var(--sr-muted)", fontSize: 13 }}>Loading purchase orders...</div>
      ) : (
        <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 12 }}>
          <thead>
            <tr style={{ borderBottom: "1px solid var(--sr-border)", textAlign: "left", color: "var(--sr-muted)" }}>
              <th style={{ padding: "6px 4px" }}>PO</th>
              <th style={{ padding: "6px 4px" }}>Supplier</th>
              <th style={{ padding: "6px 4px" }}>Status</th>
              <th style={{ padding: "6px 4px" }}>Total</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((po) => (
              <tr key={po.po_id} style={{ borderBottom: "1px solid var(--sr-border)" }}>
                <td style={{ padding: "6px 4px", fontWeight: 600 }}>{po.po_id}</td>
                <td style={{ padding: "6px 4px" }}>{po.supplier_name}</td>
                <td style={{ padding: "6px 4px" }}>{po.status}</td>
                <td style={{ padding: "6px 4px" }}>${(Number(po.total_cost_cents || 0) / 100).toFixed(2)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}

const root = document.getElementById("root");
if (root) createRoot(root).render(<PoListApp />);
