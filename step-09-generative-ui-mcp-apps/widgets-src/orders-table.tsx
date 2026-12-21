import React from "react";
import { createRoot } from "react-dom/client";
import { App, PostMessageTransport } from "@modelcontextprotocol/ext-apps";

interface OrdersTableProps {
  orders: Array<{ order_id: string; order_date: string; customer: string; total: number }>;
}

const OrdersTable: React.FC<OrdersTableProps> = ({ orders }) => (
  <div style={{ fontFamily: "system-ui, sans-serif", padding: "16px" }}>
    <h2 style={{ fontSize: "18px", marginBottom: "12px" }}>Orders for Your Company</h2>
    {orders.length === 0 ? (
      <p style={{ color: "#6b7280", marginTop: "16px" }}>No orders found for your company.</p>
    ) : (
      <table style={{ width: "100%", borderCollapse: "collapse" }}>
        <thead>
          <tr style={{ textAlign: "left", borderBottom: "2px solid #e5e7eb" }}>
            <th style={{ padding: "8px", fontWeight: "600" }}>Order ID</th>
            <th style={{ padding: "8px", fontWeight: "600" }}>Date</th>
            <th style={{ padding: "8px", fontWeight: "600" }}>Customer</th>
            <th style={{ padding: "8px", fontWeight: "600", textAlign: "right" }}>Total</th>
          </tr>
        </thead>
        <tbody>
          {orders.map((order) => (
            <tr key={order.order_id} style={{ borderBottom: "1px solid #f3f4f6" }}>
              <td style={{ padding: "8px", fontFamily: "monospace", fontSize: "14px" }}>
                {order.order_id}
              </td>
              <td style={{ padding: "8px" }}>{order.order_date}</td>
              <td style={{ padding: "8px" }}>{order.customer}</td>
              <td style={{ padding: "8px", textAlign: "right", fontWeight: "500" }}>
                ${order.total.toFixed(2)}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    )}
  </div>
);

function renderError(message: string) {
  const root = createRoot(document.getElementById("root")!);
  root.render(
    <div style={{ fontFamily: "system-ui, sans-serif", padding: "16px", color: "#991b1b" }}>
      <h2 style={{ fontSize: "18px", marginBottom: "12px" }}>Orders for Your Company</h2>
      <p>{message}</p>
    </div>,
  );
}

async function main() {
  const app = new App({ name: "orders-table", version: "1.0.0" }, {});

  app.ontoolinput = async (params) => {
    const args = (params.arguments ?? {}) as Record<string, unknown>;
    try {
      const result = await app.callServerTool({ name: "list_orders", arguments: args });
      const structured = (result as unknown as { structuredContent?: unknown }).structuredContent as
        | { orders: OrdersTableProps["orders"]; count: number; note?: string }
        | undefined;
      const orders = structured?.orders ?? [];
      const root = createRoot(document.getElementById("root")!);
      root.render(<OrdersTable orders={orders} />);
    } catch (err) {
      renderError(
        `Could not load orders: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  };

  await app.connect(new PostMessageTransport(window.parent));
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", main);
} else {
  main();
}

export default OrdersTable;
