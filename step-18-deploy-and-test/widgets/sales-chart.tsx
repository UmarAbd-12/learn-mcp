import React from "react";
import { createRoot } from "react-dom/client";
import { extractResultData, useMcpApp } from "./shared/useMcpApp";

type GroupBy = "month" | "product" | "customer";

interface SummaryRow {
  group_key: string;
  order_count: number;
  units_sold: number;
  revenue_cents: number;
}

interface SalesSummaryResult {
  orgId: string;
  groupBy: GroupBy;
  rowCount: number;
  rows: SummaryRow[];
}

function formatMoney(cents: number): string {
  return `$${(Number(cents || 0) / 100).toFixed(2)}`;
}

function SalesChartApp() {
  const { data, setData, error, busy, callTool, insets } =
    useMcpApp<SalesSummaryResult>("StockroomSalesChart");

  async function switchDimension(groupBy: GroupBy) {
    const res = await callTool<SalesSummaryResult>("get_sales_summary", { groupBy });
    const parsed = extractResultData<SalesSummaryResult>(res);
    if (parsed) setData(parsed);
  }

  const maxRev = Math.max(
    1,
    ...(data?.rows ?? []).map((r) => Number(r.revenue_cents || 0)),
  );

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
          <strong style={{ fontSize: 15 }}>
            Sales Revenue {data ? `by ${data.groupBy}` : ""}
          </strong>
          {data?.orgId && (
            <span style={{ color: "var(--sr-muted)", marginLeft: 8, fontSize: 12 }}>
              {data.orgId}
            </span>
          )}
        </div>
        <div style={{ display: "flex", gap: 6 }}>
          {(["month", "product", "customer"] as const).map((dim) => {
            const active = data?.groupBy === dim;
            return (
              <button
                key={dim}
                type="button"
                disabled={busy}
                onClick={() => void switchDimension(dim)}
                style={{
                  padding: "5px 10px",
                  borderRadius: 6,
                  border: "1px solid var(--sr-border)",
                  background: active ? "var(--sr-accent)" : "var(--sr-surface)",
                  color: active ? "var(--sr-accent-text)" : "var(--sr-text)",
                  cursor: "pointer",
                  textTransform: "capitalize",
                }}
              >
                {dim}
              </button>
            );
          })}
        </div>
      </div>

      {error && (
        <div style={{ color: "var(--sr-danger)", marginBottom: 10, fontSize: 13 }}>
          {error}
        </div>
      )}

      {!data ? (
        <div style={{ color: "var(--sr-muted)", padding: 16 }}>
          Waiting for sales summary...
        </div>
      ) : data.rows.length === 0 ? (
        <div
          style={{
            padding: 16,
            borderRadius: 8,
            border: "1px solid var(--sr-border)",
            background: "var(--sr-surface)",
            color: "var(--sr-muted)",
          }}
        >
          No fulfilled sales found yet.
        </div>
      ) : (
        <div
          style={{
            display: "flex",
            flexDirection: "column",
            gap: 10,
            padding: 12,
            borderRadius: 8,
            border: "1px solid var(--sr-border)",
            background: "var(--sr-surface)",
          }}
        >
          {data.rows.map((row) => {
            const pct = Math.max(
              4,
              Math.round((Number(row.revenue_cents || 0) / maxRev) * 100),
            );
            return (
              <div key={row.group_key}>
                <div
                  style={{
                    display: "flex",
                    justifyContent: "space-between",
                    fontSize: 13,
                    marginBottom: 4,
                  }}
                >
                  <span style={{ fontWeight: 500 }}>{row.group_key}</span>
                  <span style={{ color: "var(--sr-muted)" }}>
                    {formatMoney(row.revenue_cents)} ({row.order_count} orders,{" "}
                    {row.units_sold} units)
                  </span>
                </div>
                <div
                  style={{
                    height: 10,
                    borderRadius: 999,
                    background: "var(--sr-border)",
                    overflow: "hidden",
                  }}
                >
                  <div
                    style={{
                      width: `${pct}%`,
                      height: "100%",
                      background: "var(--sr-accent)",
                      borderRadius: 999,
                    }}
                  />
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

createRoot(document.getElementById("root")!).render(<SalesChartApp />);
