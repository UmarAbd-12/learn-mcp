import React, { useState } from "react";
import { createRoot } from "react-dom/client";
import { extractResultData, useMcpApp } from "./shared/useMcpApp";

interface OrderRow {
  order_id: string;
  ordered_at: string;
  status: "pending" | "fulfilled" | "cancelled";
  customer_name: string;
  item_count: number;
  total_cents: number;
}

interface OrdersResult {
  orgId: string;
  count: number;
  hasMore: boolean;
  nextCursor: string | null;
  orders: OrderRow[];
}

function formatMoney(cents: number): string {
  return `$${(Number(cents || 0) / 100).toFixed(2)}`;
}

function badgeColor(status: OrderRow["status"]): string {
  if (status === "fulfilled") return "var(--sr-success)";
  if (status === "cancelled") return "var(--sr-danger)";
  return "var(--sr-warn)";
}

function OrdersTableApp() {
  const { data, setData, error, busy, callTool, insets } =
    useMcpApp<OrdersResult>("StockroomOrdersTable");
  const [statusFilter, setStatusFilter] = useState<string>("all");

  async function loadOrders(status: string, cursor?: string) {
    const args: Record<string, unknown> = { limit: 10 };
    if (status !== "all") args.status = status;
    if (cursor) args.cursor = cursor;
    const res = await callTool<OrdersResult>("list_orders", args);
    const parsed = extractResultData<OrdersResult>(res);
    if (parsed) setData(parsed);
  }

  return (
    <div
      style={{
        paddingTop: insets.top,
        paddingRight: insets.right,
        paddingBottom: insets.bottom,
        paddingLeft: insets.left,
      }}
    >
      <div
        style={{
          display: "flex",
          justifyContent: "space-between",
          alignItems: "center",
          gap: 8,
          marginBottom: 12,
          flexWrap: "wrap",
        }}
      >
        <div>
          <strong style={{ fontSize: 15 }}>Stockroom Orders</strong>
          {data?.orgId && (
            <span style={{ color: "var(--sr-muted)", marginLeft: 8, fontSize: 12 }}>
              {data.orgId}
            </span>
          )}
        </div>
        <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
          <select
            value={statusFilter}
            disabled={busy}
            onChange={(e) => {
              const next = e.target.value;
              setStatusFilter(next);
              void loadOrders(next);
            }}
            style={{
              padding: "5px 8px",
              borderRadius: 6,
              border: "1px solid var(--sr-border)",
              background: "var(--sr-surface)",
              color: "var(--sr-text)",
            }}
          >
            <option value="all">All statuses</option>
            <option value="pending">Pending</option>
            <option value="fulfilled">Fulfilled</option>
            <option value="cancelled">Cancelled</option>
          </select>
          <button
            type="button"
            disabled={busy}
            onClick={() => void loadOrders(statusFilter)}
            style={{
              padding: "5px 10px",
              borderRadius: 6,
              border: "1px solid var(--sr-border)",
              background: "var(--sr-surface)",
              color: "var(--sr-text)",
              cursor: "pointer",
            }}
          >
            {busy ? "Loading..." : "Refresh"}
          </button>
        </div>
      </div>

      {error && (
        <div style={{ color: "var(--sr-danger)", marginBottom: 10, fontSize: 13 }}>
          {error}
        </div>
      )}

      {!data ? (
        <div style={{ color: "var(--sr-muted)", padding: 16 }}>
          Waiting for orders data...
        </div>
      ) : data.orders.length === 0 ? (
        <div
          style={{
            padding: 16,
            borderRadius: 8,
            border: "1px solid var(--sr-border)",
            background: "var(--sr-surface)",
            color: "var(--sr-muted)",
          }}
        >
          No orders found for this filter.
        </div>
      ) : (
        <div style={{ overflowX: "auto", border: "1px solid var(--sr-border)", borderRadius: 8 }}>
          <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 13 }}>
            <thead>
              <tr style={{ background: "var(--sr-surface)", textAlign: "left" }}>
                <th style={{ padding: "8px 10px", borderBottom: "1px solid var(--sr-border)" }}>Order</th>
                <th style={{ padding: "8px 10px", borderBottom: "1px solid var(--sr-border)" }}>Date</th>
                <th style={{ padding: "8px 10px", borderBottom: "1px solid var(--sr-border)" }}>Customer</th>
                <th style={{ padding: "8px 10px", borderBottom: "1px solid var(--sr-border)" }}>Status</th>
                <th style={{ padding: "8px 10px", borderBottom: "1px solid var(--sr-border)", textAlign: "right" }}>Items</th>
                <th style={{ padding: "8px 10px", borderBottom: "1px solid var(--sr-border)", textAlign: "right" }}>Total</th>
              </tr>
            </thead>
            <tbody>
              {data.orders.map((o) => (
                <tr key={o.order_id} style={{ borderBottom: "1px solid var(--sr-border)" }}>
                  <td style={{ padding: "8px 10px", fontFamily: "monospace" }}>{o.order_id}</td>
                  <td style={{ padding: "8px 10px" }}>{o.ordered_at}</td>
                  <td style={{ padding: "8px 10px" }}>{o.customer_name}</td>
                  <td style={{ padding: "8px 10px" }}>
                    <span
                      style={{
                        color: badgeColor(o.status),
                        fontWeight: 600,
                        textTransform: "capitalize",
                      }}
                    >
                      {o.status}
                    </span>
                  </td>
                  <td style={{ padding: "8px 10px", textAlign: "right" }}>{o.item_count}</td>
                  <td style={{ padding: "8px 10px", textAlign: "right", fontWeight: 600 }}>
                    {formatMoney(o.total_cents)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {data?.hasMore && data.nextCursor && (
        <div style={{ marginTop: 10, display: "flex", justifyContent: "flex-end" }}>
          <button
            type="button"
            disabled={busy}
            onClick={() => void loadOrders(statusFilter, data.nextCursor ?? undefined)}
            style={{
              padding: "6px 12px",
              borderRadius: 6,
              border: "none",
              background: "var(--sr-accent)",
              color: "var(--sr-accent-text)",
              cursor: "pointer",
            }}
          >
            Load next page
          </button>
        </div>
      )}
    </div>
  );
}

createRoot(document.getElementById("root")!).render(<OrdersTableApp />);
