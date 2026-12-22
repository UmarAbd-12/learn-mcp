import React, { useState } from "react";
import { createRoot } from "react-dom/client";
import { extractResultData, useMcpApp } from "./shared/useMcpApp";

interface StockLevelsResult {
  orgId: string;
  count: number;
  items: Array<{
    sku: string;
    name: string;
    supplier_id: string;
    supplier_name: string;
    on_hand_qty: number;
    reorder_point: number;
    unit_cost_cents: number;
    is_low_stock: boolean;
  }>;
}

function StockTableApp() {
  const { data, setData, error, busy, callTool, insets } =
    useMcpApp<StockLevelsResult>("StockroomStockTable");
  const [lowOnly, setLowOnly] = useState(false);

  async function refreshAll() {
    const res = await callTool<StockLevelsResult>("list_stock_levels", { lowStockOnly: false });
    const parsed = extractResultData<StockLevelsResult>(res);
    if (parsed) setData(parsed);
  }

  async function toggleLowOnly() {
    const next = !lowOnly;
    setLowOnly(next);
    // If the initial payload only had low-stock items, fetch all items once; otherwise filter in-memory (0ms)
    if (!next && data && data.items.every((i) => i.is_low_stock)) {
      await refreshAll();
    }
  }

  const visibleItems = data
    ? lowOnly
      ? data.items.filter((i) => i.is_low_stock)
      : data.items
    : [];

  return (
    <div style={{ paddingTop: insets.top, paddingRight: insets.right, paddingBottom: insets.bottom, paddingLeft: insets.left }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 10, gap: 6, flexWrap: "wrap" }}>
        <strong style={{ fontSize: 15 }}>Stockroom Inventory Levels</strong>
        <div style={{ display: "flex", gap: 6 }}>
          <button onClick={toggleLowOnly} disabled={busy} style={{ padding: "5px 10px", borderRadius: 6, border: "1px solid var(--sr-border)", background: lowOnly ? "var(--sr-accent)" : "var(--sr-surface)", color: lowOnly ? "var(--sr-accent-text)" : "var(--sr-text)", cursor: "pointer", fontSize: 12 }}>
            {lowOnly ? "Showing Low Stock" : "Filter Low Stock"}
          </button>
          <button onClick={refreshAll} disabled={busy} style={{ padding: "5px 10px", borderRadius: 6, border: "1px solid var(--sr-border)", background: "var(--sr-surface)", color: "var(--sr-text)", cursor: "pointer", fontSize: 12 }}>
            {busy ? "Loading..." : "Refresh"}
          </button>
        </div>
      </div>
      {error && <div style={{ color: "var(--sr-danger)", fontSize: 12, marginBottom: 8 }}>{error}</div>}
      {!data ? (
        <div style={{ color: "var(--sr-muted)", fontSize: 13 }}>Loading stock levels...</div>
      ) : (
        <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 12 }}>
          <thead>
            <tr style={{ borderBottom: "1px solid var(--sr-border)", textAlign: "left", color: "var(--sr-muted)" }}>
              <th style={{ padding: "6px 4px" }}>Item</th>
              <th style={{ padding: "6px 4px" }}>Supplier</th>
              <th style={{ padding: "6px 4px" }}>On Hand</th>
              <th style={{ padding: "6px 4px" }}>Reorder</th>
              <th style={{ padding: "6px 4px" }}>Status</th>
            </tr>
          </thead>
          <tbody>
            {visibleItems.map((item) => (
              <tr key={item.sku} style={{ borderBottom: "1px solid var(--sr-border)" }}>
                <td style={{ padding: "6px 4px" }}><strong>{item.name}</strong><div style={{ color: "var(--sr-muted)", fontSize: 11 }}>{item.sku}</div></td>
                <td style={{ padding: "6px 4px" }}>{item.supplier_name}</td>
                <td style={{ padding: "6px 4px", fontWeight: 600 }}>{item.on_hand_qty}</td>
                <td style={{ padding: "6px 4px" }}>{item.reorder_point}</td>
                <td style={{ padding: "6px 4px", color: item.is_low_stock ? "var(--sr-warn)" : "var(--sr-success)", fontWeight: 600 }}>
                  {item.is_low_stock ? "Low Stock" : "Healthy"}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}

const root = document.getElementById("root");
if (root) createRoot(root).render(<StockTableApp />);
