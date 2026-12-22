import React from "react";
import { createRoot } from "react-dom/client";
import { extractResultData, useMcpApp } from "./shared/useMcpApp";

interface TaskResultPayload {
  orgId?: string;
  taskId?: string;
  runId?: string;
  periodLabel?: string;
  status?: string;
  currentStep?: string;
  progress?: number;
  progressPct?: number;
  refusedReason?: string | null;
  inputPrompt?: { message?: string } | null;
  elicitation?: { message?: string } | null;
  summary?: {
    orderCount: number;
    totalRevenueCents: number;
    byMonth?: Array<{ month: string; revenueCents: number }>;
  } | null;
}

function formatMoney(cents: number): string {
  return `$${(Number(cents || 0) / 100).toFixed(2)}`;
}

function statusColor(status: string): string {
  if (status === "published" || status === "completed") return "var(--sr-success)";
  if (status === "cancelled" || status === "refused" || status === "failed") {
    return "var(--sr-danger)";
  }
  if (status === "input_required" || status === "awaiting_approval") {
    return "var(--sr-warn)";
  }
  return "var(--sr-accent)";
}

function TaskStatusApp() {
  const { data, setData, error, busy, callTool, insets } =
    useMcpApp<TaskResultPayload>("StockroomTaskStatus");

  const id = data?.taskId ?? data?.runId ?? "";
  const status = data?.status ?? "working";
  const progress =
    data?.progress ??
    data?.progressPct ??
    (status === "published" || status === "completed"
      ? 100
      : status === "awaiting_approval"
        ? 80
        : 25);

  async function refresh() {
    if (!id) return;
    const res = await callTool<TaskResultPayload>("get_report_status", { runId: id });
    const parsed = extractResultData<TaskResultPayload>(res);
    if (parsed) setData(parsed);
  }

  async function approve() {
    if (!id) return;
    await callTool("approve_report", { runId: id });
    await refresh();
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
          <strong style={{ fontSize: 15 }}>
            Sales Report Task {data?.periodLabel ? `— ${data.periodLabel}` : ""}
          </strong>
          {id && (
            <div style={{ fontSize: 12, color: "var(--sr-muted)", fontFamily: "monospace" }}>
              {id}
            </div>
          )}
        </div>
        <div style={{ display: "flex", gap: 6 }}>
          {status === "awaiting_approval" && (
            <button
              type="button"
              disabled={busy}
              onClick={() => void approve()}
              style={{
                padding: "5px 10px",
                borderRadius: 6,
                border: "none",
                background: "var(--sr-success)",
                color: "#fff",
                fontWeight: 600,
                cursor: "pointer",
              }}
            >
              Approve & Publish
            </button>
          )}
          <button
            type="button"
            disabled={busy || !id}
            onClick={() => void refresh()}
            style={{
              padding: "5px 10px",
              borderRadius: 6,
              border: "1px solid var(--sr-border)",
              background: "var(--sr-surface)",
              color: "var(--sr-text)",
              cursor: "pointer",
            }}
          >
            {busy ? "Refreshing..." : "Refresh"}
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
          Waiting for task status...
        </div>
      ) : (
        <div
          style={{
            padding: 12,
            borderRadius: 8,
            border: "1px solid var(--sr-border)",
            background: "var(--sr-surface)",
            display: "flex",
            flexDirection: "column",
            gap: 10,
          }}
        >
          <div style={{ display: "flex", justifyContent: "space-between", fontSize: 13 }}>
            <span>
              Status:{" "}
              <strong style={{ color: statusColor(status), textTransform: "uppercase" }}>
                {status}
              </strong>
              {data.currentStep ? ` (${data.currentStep})` : ""}
            </span>
            <span>{progress}%</span>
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
                width: `${Math.max(4, Math.min(100, progress))}%`,
                height: "100%",
                background: statusColor(status),
              }}
            />
          </div>

          {(data.elicitation?.message || data.inputPrompt?.message) && (
            <div style={{ fontSize: 13, color: "var(--sr-warn)" }}>
              Input required: {data.elicitation?.message ?? data.inputPrompt?.message}
            </div>
          )}

          {data.refusedReason && (
            <div style={{ fontSize: 13, color: "var(--sr-danger)" }}>
              {data.refusedReason}
            </div>
          )}

          {data.summary && (
            <div style={{ fontSize: 13 }}>
              <strong>Summary:</strong> {data.summary.orderCount} fulfilled order(s) ·{" "}
              {formatMoney(data.summary.totalRevenueCents)} total revenue
            </div>
          )}
        </div>
      )}
    </div>
  );
}

createRoot(document.getElementById("root")!).render(<TaskStatusApp />);
