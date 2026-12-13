import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { resolve } from "node:path";
import { readFileSync } from "node:fs";
import { writeFileSync, mkdirSync } from "node:fs";

export default defineConfig({
  plugins: [
    react(),
    {
      name: "widget-bundler",
      configResolved(config) {
        const outDir = resolve(config.root, "widgets");
        mkdirSync(outDir, { recursive: true });

        // After build, copy each widget bundle into a self-contained HTML file
        const originalWriteBundle = config.build?.writeBundle;
        config.build!.writeBundle = async (bundle, chunks) => {
          // Wait for Vite's own writeBundle first
          if (originalWriteBundle) {
            await originalWriteBundle(bundle, chunks);
          }

          const entryDir = resolve(outDir, "assets");
          const files = readFileSync(resolve(outDir, "index.html"), "utf8");

          // Each widget gets its own HTML file that loads its JS/CSS
          const widgets = ["orders-table", "sales-chart", "order-form"];
          for (const widget of widgets) {
            const jsFile = `assets/${widget}.js`;
            const cssFile = `assets/${widget}.css`;
            const html = `<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${widget}</title>${readFileSync(resolve(entryDir, `${widget}.css`), "utf8") ? `<style>${readFileSync(resolve(entryDir, `${widget}.css`), "utf8")}</style>` : ""}</head><body><div id="root"></div><script type="module" src="./${jsFile}"></script></body></html>`;
            writeFileSync(resolve(outDir, `${widget}.html`), html);
          }
        };
      },
    },
  ],
  root: "widgets-src",
  build: {
    outDir: resolve(__dirname, "widgets"),
    emptyOutDir: true,
    rollupOptions: {
      input: {
        "orders-table": resolve(__dirname, "widgets-src/orders-table.tsx"),
        "sales-chart": resolve(__dirname, "widgets-src/sales-chart.tsx"),
        "order-form": resolve(__dirname, "widgets-src/order-form.tsx"),
      },
    },
  },
});
