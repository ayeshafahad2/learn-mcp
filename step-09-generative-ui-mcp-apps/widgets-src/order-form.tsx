import React, { useState } from "react";
import { createRoot } from "react-dom/client";
import { App, PostMessageTransport } from "@modelcontextprotocol/ext-apps";

interface OrderFormProps {
  customerId?: string;
  productId?: string;
  quantity?: string;
}

const OrderForm: React.FC<OrderFormProps> = ({ customerId, productId, quantity }) => {
  const [custId, setCustId] = useState(customerId ?? "");
  const [prodId, setProdId] = useState(productId ?? "");
  const [qty, setQty] = useState(quantity ?? "1");
  const [status, setStatus] = useState<"idle" | "submitting" | "success" | "error">("idle");
  const [result, setResult] = useState<string>("");

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setStatus("submitting");
    try {
      const result_ = await (appRef as App).callServerTool({
        name: "create_order",
        arguments: {
          customerId: custId,
          items: [{ productId: prodId, quantity: parseInt(qty, 10) }],
        },
      });
      const structured = (result_ as unknown as {
        structuredContent?: { orderId?: string; total?: number; note?: string };
        isError?: boolean;
      }).structuredContent;
      if ((result_ as unknown as { isError?: boolean }).isError) {
        setStatus("error");
        setResult(structured?.note ?? "Create order failed.");
      } else {
        setStatus("success");
        setResult(
          `Order created: ${structured?.orderId}. Total: $${structured?.total?.toFixed(2) ?? "0.00"}`,
        );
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
          <label style={{ display: "block", fontWeight: "500", marginBottom: "4px" }}>Customer ID</label>
          <input
            value={custId}
            onChange={(e) => setCustId(e.target.value)}
            placeholder="e.g. lahore-textiles"
            style={{ width: "100%", padding: "8px", border: "1px solid #d1d5db", borderRadius: "4px" }}
          />
        </div>
        <div>
          <label style={{ display: "block", fontWeight: "500", marginBottom: "4px" }}>Product ID</label>
          <input
            value={prodId}
            onChange={(e) => setProdId(e.target.value)}
            placeholder="e.g. desk-lamp"
            style={{ width: "100%", padding: "8px", border: "1px solid #d1d5db", borderRadius: "4px" }}
          />
        </div>
        <div>
          <label style={{ display: "block", fontWeight: "500", marginBottom: "4px" }}>Quantity</label>
          <input
            type="number"
            value={qty}
            onChange={(e) => setQty(e.target.value)}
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

let rootEl: HTMLElement | null = null;
let renderForm: (props: OrderFormProps) => void = () => {};
let appRef: App | null = null;

function renderError(message: string) {
  const root = createRoot(document.getElementById("root")!);
  root.render(
    <div style={{ fontFamily: "system-ui, sans-serif", padding: "16px", color: "#991b1b" }}>
      <h2 style={{ fontSize: "18px", marginBottom: "12px" }}>Create New Order</h2>
      <p>{message}</p>
    </div>,
  );
}

async function main() {
  const app = new App({ name: "order-form", version: "1.0.0" }, {});

  app.ontoolinput = (params) => {
    const args = (params.arguments ?? {}) as Record<string, unknown>;
    renderForm({
      customerId: typeof args.customerId === "string" ? args.customerId : undefined,
      productId: typeof args.productId === "string" ? args.productId : undefined,
      quantity: typeof args.quantity === "string" ? args.quantity : undefined,
    });
  };

  rootEl = document.getElementById("root")!;
  const root = createRoot(rootEl);
  renderForm = (props: OrderFormProps) => {
    root.render(<OrderForm {...props} />);
  };
  renderForm({});

  appRef = app;
  await app.connect(new PostMessageTransport(window.parent));
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", main);
} else {
  main();
}

export default OrderForm;
