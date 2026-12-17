import React, { useState } from "react";
import { createRoot } from "react-dom/client";

interface OrderFormProps {
  customers: Array<{ customer_id: string; name: string }>;
  products: Array<{ product_id: string; name: string; list_price: number }>;
}

const OrderForm: React.FC<OrderFormProps> = ({ customers, products }) => {
  const [customerId, setCustomerId] = useState("");
  const [productId, setProductId] = useState("");
  const [quantity, setQuantity] = useState("1");
  const [status, setStatus] = useState<"idle" | "submitting" | "success" | "error">("idle");
  const [result, setResult] = useState<string>("");

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setStatus("submitting");
    try {
      const response = await fetch("/mcp", {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: crypto.randomUUID(),
          method: "tools/call",
          params: {
            name: "create_order",
            arguments: { customerId, items: [{ productId, quantity: parseInt(quantity, 10) }] },
          },
        }),
      });
      const data = await response.json();
      if (data.error) {
        setStatus("error");
        setResult(data.error.message);
      } else {
        setStatus("success");
        setResult(`Order created: ${data.result.structuredContent?.orderId}. Total: $${data.result.structuredContent?.total}`);
      }
    } catch (err) {
      setStatus("error");
      setResult(err instanceof Error ? err.message : "Unknown error");
    }
  };

  return (
    <div style={{ fontFamily: "system-ui, sans-serif", padding: "16px" }}>
      <h2 style={{ fontSize: "18px", marginBottom: "16px" }}>Create New Order</h2>
      <form onSubmit={handleSubmit} style={{ display: "flex", flexDirection: "column", gap: "12px", maxWidth: "400px" }}>
        <div>
          <label style={{ display: "block", fontWeight: "500", marginBottom: "4px" }}>Customer</label>
          <select
            value={customerId}
            onChange={(e) => setCustomerId(e.target.value)}
            style={{ width: "100%", padding: "8px", border: "1px solid #d1d5db", borderRadius: "4px" }}
          >
            <option value="">Select a customer</option>
            {customers.map((c) => (
              <option key={c.customer_id} value={c.customer_id}>
                {c.name}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label style={{ display: "block", fontWeight: "500", marginBottom: "4px" }}>Product</label>
          <select
            value={productId}
            onChange={(e) => setProductId(e.target.value)}
            style={{ width: "100%", padding: "8px", border: "1px solid #d1d5db", borderRadius: "4px" }}
          >
            <option value="">Select a product</option>
            {products.map((p) => (
              <option key={p.product_id} value={p.product_id}>
                {p.name} - ${p.list_price.toFixed(2)}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label style={{ display: "block", fontWeight: "500", marginBottom: "4px" }}>Quantity</label>
          <input
            type="number"
            value={quantity}
            onChange={(e) => setQuantity(e.target.value)}
            min="1"
            style={{ width: "100%", padding: "8px", border: "1px solid #d1d5db", borderRadius: "4px" }}
          />
        </div>
        <button
          type="submit"
          disabled={status === "submitting"}
          style={{ width: "100%", padding: "10px", background: "#3b82f6", color: "white", border: "none", borderRadius: "4px", fontWeight: "600", cursor: status === "submitting" ? "not-allowed" : "pointer" }}
        >
          {status === "submitting" ? "Creating…" : "Create Order"}
        </button>
      </form>
      {status === "success" && (
        <div style={{ marginTop: "12px", padding: "12px", background: "#dcfce7", color: "#166534", borderRadius: "4px", fontWeight: "500" }}>{result}</div>
      )}
      {status === "error" && (
        <div style={{ marginTop: "12px", padding: "12px", background: "#fee2e2", color: "#991b1b", borderRadius: "4px", fontWeight: "500" }}>{result}</div>
      )}
    </div>
  );
};

function init() {
  const data = document.getElementById("widget-data")?.textContent;
  if (!data) return;
  const parsed = JSON.parse(data);
  const root = createRoot(document.getElementById("root")!);
  root.render(<OrderForm customers={parsed.customers} products={parsed.products} />);
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", init);
} else {
  init();
}

export default OrderForm;
