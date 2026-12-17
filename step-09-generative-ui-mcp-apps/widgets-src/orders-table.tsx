import React from "react";
import ReactDOM from "react-dom/client";
import { createRoot } from "react-dom/client";

interface OrdersTableProps {
  orders: Array<{ order_id: string; order_date: string; customer: string; total: number }>;
}

const OrdersTable: React.FC<OrdersTableProps> = ({ orders }) => (
  <div style={{ fontFamily: "system-ui, sans-serif", padding: "16px" }}>
    <h2 style={{ fontSize: "18px", marginBottom: "12px" }}>Orders for Your Company</h2>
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
            <td style={{ padding: "8px", fontFamily: "monospace", fontSize: "14px" }}>{order.order_id}</td>
            <td style={{ padding: "8px" }}>{order.order_date}</td>
            <td style={{ padding: "8px" }}>{order.customer}</td>
            <td style={{ padding: "8px", textAlign: "right", fontWeight: "500" }}>
              ${order.total.toFixed(2)}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
    {orders.length === 0 && (
      <p style={{ color: "#6b7280", marginTop: "16px" }}>No orders found for your company.</p>
    )}
  </div>
);

function init() {
  const data = document.getElementById("widget-data")?.textContent;
  if (!data) return;
  const parsed = JSON.parse(data);
  const root = createRoot(document.getElementById("root")!);
  root.render(<OrdersTable orders={parsed.orders} />);
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", init);
} else {
  init();
}

export default OrdersTable;
