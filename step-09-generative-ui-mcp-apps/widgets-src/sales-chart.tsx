import React from "react";
import { createRoot } from "react-dom/client";

interface SalesChartProps {
  rows: Array<{ group_key: string; revenue: number; orders: number }>;
  totalRevenue: number;
}

const SalesChart: React.FC<SalesChartProps> = ({ rows, totalRevenue }) => {
  const maxRevenue = Math.max(...rows.map((r) => r.revenue), 1);
  return (
    <div style={{ fontFamily: "system-ui, sans-serif", padding: "16px" }}>
      <h2 style={{ fontSize: "18px", marginBottom: "16px" }}>Sales Summary</h2>
      <div style={{ fontSize: "24px", fontWeight: "bold", marginBottom: "16px" }}>
        Total Revenue: ${totalRevenue.toFixed(2)}
      </div>
      <div style={{ height: "200px", display: "flex", alignItems: "flex-end", gap: "8px", borderBottom: "2px solid #e5e7eb", paddingBottom: "8px" }}>
        {rows.map((row) => {
          const height = Math.max(20, (row.revenue / maxRevenue) * 150);
          return (
            <div key={row.group_key} style={{ display: "flex", flexDirection: "column", alignItems: "center", flex: 1 }}>
              <div
                style={{
                  width: "40px",
                  height: `${height}px`,
                  background: "#3b82f6",
                  borderRadius: "4px 4px 0 0",
                  marginBottom: "4px",
                }}
              />
              <div style={{ fontSize: "12px", fontWeight: "500" }}>${row.revenue.toFixed(0)}</div>
              <div style={{ fontSize: "11px", color: "#6b7280", textTransform: "uppercase" }}>
                {row.group_key.length > 6 ? row.group_key.slice(0, 6) + "…" : row.group_key}
              </div>
            </div>
          );
        })}
      </div>
      <table style={{ width: "100%", marginTop: "12px", borderCollapse: "collapse" }}>
        <thead>
          <tr style={{ textAlign: "left", borderBottom: "2px solid #e5e7eb" }}>
            <th style={{ padding: "8px", fontWeight: "600" }}>Group</th>
            <th style={{ padding: "8px", fontWeight: "600", textAlign: "right" }}>{"Revenue"}</th>
            <th style={{ padding: "8px", fontWeight: "600", textAlign: "right" }}>{"Revenue"}</th>
            <th style={{ padding: "8px", fontWeight: "600", textAlign: "right" }}>{"Orders"}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.group_key} style={{ borderBottom: "1px solid #f3f4f6" }}>
              <td style={{ padding: "8px" }}>{row.group_key}</td>
              <td style={{ padding: "8px", fontFamily: "monospace" }}>{row.revenue.toFixed(2)}</td>
              <td style={{ padding: "8px", textAlign: "right" }}>{row.orders}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
};

function init() {
  const data = document.getElementById("widget-data")?.textContent;
  if (!data) return;
  const parsed = JSON.parse(data);
  const root = createRoot(document.getElementById("root")!);
  root.render(<SalesChart rows={parsed.rows} totalRevenue={parsed.totalRevenue} />);
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", init);
} else {
  init();
}

export default SalesChart;
