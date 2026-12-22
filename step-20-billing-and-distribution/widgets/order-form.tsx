import React, { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { extractResultData, useMcpApp } from "./shared/useMcpApp";

interface CustomerOption {
  customer_id: string;
  name: string;
}

interface ProductOption {
  product_id: string;
  name: string;
  catalog_price_cents: number;
}

interface OrderFormPayload {
  orgId?: string;
  customers?: CustomerOption[];
  products?: ProductOption[];
  orderId?: string;
  customerName?: string;
  status?: string;
  totalCents?: number;
  items?: Array<{ productId: string; quantity: number; unitPriceCents?: number }>;
}

function formatMoney(cents: number): string {
  return `$${(Number(cents || 0) / 100).toFixed(2)}`;
}

function OrderFormApp() {
  const { data, error, setError, busy, callTool, insets } =
    useMcpApp<OrderFormPayload>("StockroomOrderForm");

  const [customerId, setCustomerId] = useState("");
  const [status, setStatus] = useState<"pending" | "fulfilled">("pending");
  const [lines, setLines] = useState<Array<{ productId: string; quantity: number }>>([
    { productId: "", quantity: 1 },
  ]);
  const [createdOrder, setCreatedOrder] = useState<OrderFormPayload | null>(null);

  useEffect(() => {
    if (data?.customers?.length && !customerId) {
      setCustomerId(data.customers[0].customer_id);
    }
    if (data?.products?.length && !lines[0]?.productId) {
      setLines([{ productId: data.products[0].product_id, quantity: 1 }]);
    }
    if (data?.orderId) {
      setCreatedOrder(data);
    }
  }, [data]);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!customerId.trim()) {
      setError("Please enter or select a customer ID.");
      return;
    }
    const validLines = lines.filter((l) => l.productId.trim() && l.quantity >= 1);
    if (validLines.length === 0) {
      setError("Please add at least one product line item.");
      return;
    }
    const res = await callTool<OrderFormPayload>("create_order", {
      customerId: customerId.trim(),
      status,
      items: validLines.map((l) => ({
        productId: l.productId.trim(),
        quantity: Number(l.quantity),
      })),
    });
    const parsed = extractResultData<OrderFormPayload>(res);
    if (parsed?.orderId) {
      setCreatedOrder(parsed);
    }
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
      <div style={{ marginBottom: 12 }}>
        <strong style={{ fontSize: 15 }}>Create Stockroom Order</strong>
        {data?.orgId && (
          <span style={{ color: "var(--sr-muted)", marginLeft: 8, fontSize: 12 }}>
            {data.orgId}
          </span>
        )}
      </div>

      {error && (
        <div style={{ color: "var(--sr-danger)", marginBottom: 10, fontSize: 13 }}>
          {error}
        </div>
      )}

      {createdOrder?.orderId && (
        <div
          style={{
            marginBottom: 12,
            padding: 12,
            borderRadius: 8,
            border: "1px solid var(--sr-success)",
            background: "var(--sr-surface)",
          }}
        >
          <strong style={{ color: "var(--sr-success)" }}>
            Order {createdOrder.orderId} created
          </strong>
          <div style={{ fontSize: 13, marginTop: 4 }}>
            Customer: {createdOrder.customerName} · Status: {createdOrder.status} · Total:{" "}
            {formatMoney(createdOrder.totalCents ?? 0)}
          </div>
        </div>
      )}

      <form
        onSubmit={(e) => void handleSubmit(e)}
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
        <div style={{ display: "grid", gridTemplateColumns: "1fr 140px", gap: 8 }}>
          <label style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 12 }}>
            <span>Customer</span>
            {data?.customers?.length ? (
              <select
                value={customerId}
                onChange={(e) => setCustomerId(e.target.value)}
                style={{
                  padding: "6px 8px",
                  borderRadius: 6,
                  border: "1px solid var(--sr-border)",
                  background: "var(--sr-bg)",
                  color: "var(--sr-text)",
                }}
              >
                {data.customers.map((c) => (
                  <option key={c.customer_id} value={c.customer_id}>
                    {c.name} ({c.customer_id})
                  </option>
                ))}
              </select>
            ) : (
              <input
                value={customerId}
                onChange={(e) => setCustomerId(e.target.value)}
                placeholder="e.g. cust-1"
                style={{
                  padding: "6px 8px",
                  borderRadius: 6,
                  border: "1px solid var(--sr-border)",
                  background: "var(--sr-bg)",
                  color: "var(--sr-text)",
                }}
              />
            )}
          </label>

          <label style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 12 }}>
            <span>Status</span>
            <select
              value={status}
              onChange={(e) => setStatus(e.target.value as "pending" | "fulfilled")}
              style={{
                padding: "6px 8px",
                borderRadius: 6,
                border: "1px solid var(--sr-border)",
                background: "var(--sr-bg)",
                color: "var(--sr-text)",
              }}
            >
              <option value="pending">Pending</option>
              <option value="fulfilled">Fulfilled</option>
            </select>
          </label>
        </div>

        <div style={{ fontSize: 12, fontWeight: 600 }}>Line Items</div>
        {lines.map((line, idx) => (
          <div
            key={idx}
            style={{ display: "grid", gridTemplateColumns: "1fr 80px auto", gap: 8 }}
          >
            {data?.products?.length ? (
              <select
                value={line.productId}
                onChange={(e) => {
                  const next = [...lines];
                  next[idx] = { ...next[idx], productId: e.target.value };
                  setLines(next);
                }}
                style={{
                  padding: "6px 8px",
                  borderRadius: 6,
                  border: "1px solid var(--sr-border)",
                  background: "var(--sr-bg)",
                  color: "var(--sr-text)",
                }}
              >
                {data.products.map((p) => (
                  <option key={p.product_id} value={p.product_id}>
                    {p.name} ({formatMoney(p.catalog_price_cents)})
                  </option>
                ))}
              </select>
            ) : (
              <input
                value={line.productId}
                onChange={(e) => {
                  const next = [...lines];
                  next[idx] = { ...next[idx], productId: e.target.value };
                  setLines(next);
                }}
                placeholder="Product ID (e.g. prod-basmati-rice-5kg)"
                style={{
                  padding: "6px 8px",
                  borderRadius: 6,
                  border: "1px solid var(--sr-border)",
                  background: "var(--sr-bg)",
                  color: "var(--sr-text)",
                }}
              />
            )}

            <input
              type="number"
              min={1}
              max={10000}
              value={line.quantity}
              onChange={(e) => {
                const next = [...lines];
                next[idx] = { ...next[idx], quantity: Number(e.target.value || 1) };
                setLines(next);
              }}
              style={{
                padding: "6px 8px",
                borderRadius: 6,
                border: "1px solid var(--sr-border)",
                background: "var(--sr-bg)",
                color: "var(--sr-text)",
              }}
            />

            {lines.length > 1 && (
              <button
                type="button"
                onClick={() => setLines(lines.filter((_, i) => i !== idx))}
                style={{
                  padding: "6px 10px",
                  borderRadius: 6,
                  border: "1px solid var(--sr-border)",
                  background: "var(--sr-bg)",
                  color: "var(--sr-danger)",
                  cursor: "pointer",
                }}
              >
                Remove
              </button>
            )}
          </div>
        ))}

        <div style={{ display: "flex", justifyContent: "space-between", marginTop: 4 }}>
          <button
            type="button"
            onClick={() =>
              setLines([
                ...lines,
                { productId: data?.products?.[0]?.product_id ?? "", quantity: 1 },
              ])
            }
            style={{
              padding: "6px 10px",
              borderRadius: 6,
              border: "1px solid var(--sr-border)",
              background: "var(--sr-bg)",
              color: "var(--sr-text)",
              cursor: "pointer",
            }}
          >
            + Add item
          </button>

          <button
            type="submit"
            disabled={busy}
            style={{
              padding: "7px 14px",
              borderRadius: 6,
              border: "none",
              background: "var(--sr-accent)",
              color: "var(--sr-accent-text)",
              fontWeight: 600,
              cursor: "pointer",
            }}
          >
            {busy ? "Creating..." : "Create Order"}
          </button>
        </div>
      </form>
    </div>
  );
}

createRoot(document.getElementById("root")!).render(<OrderFormApp />);
