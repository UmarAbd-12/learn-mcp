import React from "react";
import { createRoot } from "react-dom/client";
import { extractResultData, useMcpApp } from "./shared/useMcpApp";

interface PlanStatus {
  orgId: string;
  orgName: string;
  planId: "free" | "pro" | "team";
  planName: string;
  status: "active" | "cancelled" | "past_due";
  monthlyLimit: number;
  monthlyUsed: number;
  monthlyRemaining: number;
  periodMonth: string;
  priceCents: number;
}

function PlanWidgetApp() {
  const { data, setData, error, busy, callTool, insets } =
    useMcpApp<PlanStatus>("StockroomPlanWidget");

  async function refresh() {
    const res = await callTool<PlanStatus>("get_my_plan", {});
    const parsed = extractResultData<PlanStatus>(res);
    if (parsed) setData(parsed);
  }

  const pct = data
    ? Math.min(
        100,
        Math.round(
          (Number(data.monthlyUsed || 0) /
            Math.max(1, Number(data.monthlyLimit || 1))) *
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
        }}
      >
        <div>
          <strong style={{ fontSize: 15 }}>
            {data ? `${data.orgName} — Plan & Usage` : "Company Plan & Usage"}
          </strong>
          {data && (
            <div style={{ fontSize: 12, color: "var(--sr-muted)" }}>
              {data.planName} Plan (${(data.priceCents / 100).toFixed(2)}/mo) ·{" "}
              {data.status}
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
          Loading plan details...
        </div>
      ) : (
        <div
          style={{
            padding: 12,
            borderRadius: 8,
            background: "var(--sr-surface)",
            border: "1px solid var(--sr-border)",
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
            <span>Monthly Usage ({data.periodMonth})</span>
            <strong>
              {data.monthlyUsed} / {data.monthlyLimit} calls ({pct}%)
            </strong>
          </div>
          <div
            style={{
              height: 8,
              borderRadius: 999,
              background: "var(--sr-border)",
              overflow: "hidden",
              marginBottom: 10,
            }}
          >
            <div
              style={{
                width: `${pct}%`,
                height: "100%",
                background:
                  pct >= 90 ? "var(--sr-danger)" : "var(--sr-accent)",
              }}
            />
          </div>
          <div style={{ fontSize: 12, color: "var(--sr-muted)" }}>
            Remaining this month: <strong>{data.monthlyRemaining}</strong>{" "}
            calls. To upgrade, ask in chat (checkout opens on Stripe outside
            the chat).
          </div>
        </div>
      )}
    </div>
  );
}

const root = document.getElementById("root");
if (root) {
  createRoot(root).render(<PlanWidgetApp />);
}
