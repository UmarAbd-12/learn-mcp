import React from "react";
import { createRoot } from "react-dom/client";
import { extractResultData, useMcpApp } from "./shared/useMcpApp";

interface DashboardOverview {
  orgId: string;
  orgName: string;
  currency: string;
  periodMonth: string;
  totalRevenueCents: number;
  monthRevenueCents: number;
  salesThresholdCents: number;
  fulfilledOrders: number;
  pendingOrders: number;
  cancelledOrders: number;
  draftItemCount: number;
  topProduct: { name: string; revenueCents: number } | null;
  topCustomer: { name: string; revenueCents: number } | null;
}

function formatMoney(cents: number, currency: string = "USD"): string {
  return `${currency} ${(Number(cents || 0) / 100).toFixed(2)}`;
}

function KpiOverviewApp() {
  const { data, setData, error, busy, callTool, insets } =
    useMcpApp<DashboardOverview>("StockroomKpiOverview");

  async function refresh() {
    const res = await callTool<DashboardOverview>("get_dashboard_overview", {});
    const parsed = extractResultData<DashboardOverview>(res);
    if (parsed) setData(parsed);
  }

  const pct = data
    ? Math.min(
        100,
        Math.round(
          (Number(data.monthRevenueCents || 0) /
            Math.max(1, Number(data.salesThresholdCents || 1))) *
            100,
        ),
      )
    : 0;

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
          marginBottom: 12,
          gap: 8,
          flexWrap: "wrap",
        }}
      >
        <div>
          <strong style={{ fontSize: 15 }}>
            {data ? `${data.orgName} — Sales KPIs` : "Stockroom Sales KPIs"}
          </strong>
          {data && (
            <div style={{ fontSize: 12, color: "var(--sr-muted)" }}>
              Period: {data.periodMonth} · Target:{" "}
              {formatMoney(data.salesThresholdCents, data.currency)}
            </div>
          )}
        </div>
        <button
          onClick={refresh}
          disabled={busy}
          style={{
            padding: "5px 10px",
            borderRadius: 6,
            border: "1px solid var(--sr-border)",
            background: "var(--sr-surface)",
            color: "var(--sr-text)",
            cursor: "pointer",
            fontSize: 12,
          }}
        >
          {busy ? "Refreshing..." : "Refresh"}
        </button>
      </div>

      {error && (
        <div
          style={{
            padding: 8,
            marginBottom: 10,
            borderRadius: 6,
            border: "1px solid var(--sr-danger)",
            color: "var(--sr-danger)",
            fontSize: 12,
          }}
        >
          {error}
        </div>
      )}

      {!data ? (
        <div style={{ color: "var(--sr-muted)", fontSize: 13 }}>
          Loading KPI overview...
        </div>
      ) : (
        <>
          <div
            style={{
              display: "grid",
              gridTemplateColumns: "repeat(auto-fit, minmax(130px, 1fr))",
              gap: 8,
              marginBottom: 12,
            }}
          >
            <KpiCard
              label="Total Fulfilled"
              value={formatMoney(data.totalRevenueCents, data.currency)}
            />
            <KpiCard
              label={`Month (${data.periodMonth})`}
              value={formatMoney(data.monthRevenueCents, data.currency)}
            />
            <KpiCard
              label="Orders (F / P / C)"
              value={`${data.fulfilledOrders} / ${data.pendingOrders} / ${data.cancelledOrders}`}
            />
            <KpiCard label="Draft Items" value={String(data.draftItemCount)} />
          </div>

          <div
            style={{
              padding: 10,
              borderRadius: 8,
              background: "var(--sr-surface)",
              border: "1px solid var(--sr-border)",
              marginBottom: 12,
            }}
          >
            <div
              style={{
                display: "flex",
                justifyContent: "space-between",
                fontSize: 12,
                marginBottom: 6,
              }}
            >
              <span>Monthly Target Progress</span>
              <strong>{pct}%</strong>
            </div>
            <div
              style={{
                height: 8,
                borderRadius: 999,
                background: "var(--sr-border)",
                overflow: "hidden",
              }}
            >
              <div
                style={{
                  width: `${pct}%`,
                  height: "100%",
                  background:
                    pct >= 100 ? "var(--sr-success)" : "var(--sr-accent)",
                }}
              />
            </div>
          </div>

          <div
            style={{
              display: "grid",
              gridTemplateColumns: "repeat(auto-fit, minmax(180px, 1fr))",
              gap: 8,
              fontSize: 12,
            }}
          >
            <div
              style={{
                padding: 8,
                borderRadius: 6,
                border: "1px solid var(--sr-border)",
              }}
            >
              <div style={{ color: "var(--sr-muted)" }}>Top Product</div>
              <strong>
                {data.topProduct
                  ? `${data.topProduct.name} (${formatMoney(data.topProduct.revenueCents, data.currency)})`
                  : "No fulfilled sales yet"}
              </strong>
            </div>
            <div
              style={{
                padding: 8,
                borderRadius: 6,
                border: "1px solid var(--sr-border)",
              }}
            >
              <div style={{ color: "var(--sr-muted)" }}>Top Customer</div>
              <strong>
                {data.topCustomer
                  ? `${data.topCustomer.name} (${formatMoney(data.topCustomer.revenueCents, data.currency)})`
                  : "No fulfilled sales yet"}
              </strong>
            </div>
          </div>
        </>
      )}
    </div>
  );
}

function KpiCard({ label, value }: { label: string; value: string }) {
  return (
    <div
      style={{
        padding: 10,
        borderRadius: 8,
        background: "var(--sr-surface)",
        border: "1px solid var(--sr-border)",
      }}
    >
      <div style={{ fontSize: 11, color: "var(--sr-muted)", marginBottom: 4 }}>
        {label}
      </div>
      <div style={{ fontSize: 15, fontWeight: 700 }}>{value}</div>
    </div>
  );
}

const root = document.getElementById("root");
if (root) {
  createRoot(root).render(<KpiOverviewApp />);
}
