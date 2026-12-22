import React from "react";
import { createRoot } from "react-dom/client";
import { extractResultData, useMcpApp } from "./shared/useMcpApp";

interface InventoryDashboard {
  orgId: string;
  orgName: string;
  totalSkus: number;
  lowStockCount: number;
  totalStockValueCents: number;
  pendingApprovalPOs: number;
  approvedPOs: number;
  lowStockItems: Array<{
    sku: string;
    name: string;
    supplier_name: string;
    on_hand_qty: number;
    reorder_point: number;
  }>;
}

function money(cents: number) {
  return `$${(Number(cents || 0) / 100).toFixed(2)}`;
}

function InventoryKpiApp() {
  const { data, setData, error, busy, callTool, insets } =
    useMcpApp<InventoryDashboard>("StockroomInventoryKPI");

  async function refresh() {
    const res = await callTool<InventoryDashboard>("get_inventory_dashboard", {});
    const parsed = extractResultData<InventoryDashboard>(res);
    if (parsed) setData(parsed);
  }

  return (
    <div style={{ paddingTop: insets.top, paddingRight: insets.right, paddingBottom: insets.bottom, paddingLeft: insets.left }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 12 }}>
        <div>
          <strong style={{ fontSize: 15 }}>
            {data ? `${data.orgName} — Inventory KPIs` : "Stockroom Inventory KPIs"}
          </strong>
        </div>
        <button onClick={refresh} disabled={busy} style={{ padding: "5px 10px", borderRadius: 6, border: "1px solid var(--sr-border)", background: "var(--sr-surface)", color: "var(--sr-text)", cursor: "pointer", fontSize: 12 }}>
          {busy ? "Refreshing..." : "Refresh"}
        </button>
      </div>
      {error && <div style={{ color: "var(--sr-danger)", fontSize: 12, marginBottom: 8 }}>{error}</div>}
      {!data ? (
        <div style={{ color: "var(--sr-muted)", fontSize: 13 }}>Loading inventory KPIs...</div>
      ) : (
        <>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(120px, 1fr))", gap: 8, marginBottom: 12 }}>
            <Tile label="Stock Value" value={money(data.totalStockValueCents)} />
            <Tile label="Total SKUs" value={String(data.totalSkus)} />
            <Tile label="Low Stock Alerts" value={String(data.lowStockCount)} warn={data.lowStockCount > 0} />
            <Tile label="Pending POs" value={String(data.pendingApprovalPOs)} />
          </div>
          {data.lowStockItems.length > 0 && (
            <div style={{ padding: 10, borderRadius: 8, background: "var(--sr-surface)", border: "1px solid var(--sr-border)", fontSize: 12 }}>
              <strong style={{ display: "block", marginBottom: 6 }}>Items Below Reorder Point</strong>
              {data.lowStockItems.map((item) => (
                <div key={item.sku} style={{ display: "flex", justifyContent: "space-between", padding: "3px 0" }}>
                  <span>{item.name} ({item.supplier_name})</span>
                  <span style={{ color: "var(--sr-warn)", fontWeight: 600 }}>{item.on_hand_qty} / {item.reorder_point}</span>
                </div>
              ))}
            </div>
          )}
        </>
      )}
    </div>
  );
}

function Tile({ label, value, warn }: { label: string; value: string; warn?: boolean }) {
  return (
    <div style={{ padding: 10, borderRadius: 8, background: "var(--sr-surface)", border: "1px solid var(--sr-border)" }}>
      <div style={{ fontSize: 11, color: "var(--sr-muted)", marginBottom: 4 }}>{label}</div>
      <div style={{ fontSize: 15, fontWeight: 700, color: warn ? "var(--sr-warn)" : "var(--sr-text)" }}>{value}</div>
    </div>
  );
}

const root = document.getElementById("root");
if (root) createRoot(root).render(<InventoryKpiApp />);
