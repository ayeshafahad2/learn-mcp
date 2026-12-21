import { build } from "esbuild";
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, "..");
const SRC = resolve(ROOT, "widgets-src");
const OUT = resolve(ROOT, "widgets");

const WIDGETS = ["orders-table", "sales-chart", "order-form"];

async function main() {
  mkdirSync(OUT, { recursive: true });

  for (const widget of WIDGETS) {
    // Bundle each widget into a JS file
    await build({
      entryPoints: [resolve(SRC, `${widget}.tsx`)],
      outfile: resolve(OUT, `${widget}.js`),
      bundle: true,
      format: "esm",
      platform: "browser",
      target: "es2020",
      minify: true,
      plugins: [
        {
          name: "react-externals",
          setup(build) {
            build.onResolve({ filter: /^(react|react-dom|@modelcontextprotocol\/ext-apps)$/ }, () => ({
              external: true,
            }));
          },
        },
      ],
    });
  }

  // Create self-contained HTML files for each widget
  // Inline React and ReactDOM from CDN (sandbox allows declared domains)
  const reactUrl = "https://esm.sh/react@18.3.1";
  const reactDomUrl = "https://esm.sh/react-dom/client@18.3.1";
  const extAppsUrl = "https://esm.sh/@modelcontextprotocol/ext-apps@0.1.0";

  for (const widget of WIDGETS) {
    const jsCode = readFileSync(resolve(OUT, `${widget}.js`), "utf8");
    const html = `<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${widget}</title><style>body{font-family:system-ui,sans-serif;padding:16px;margin:0}#root{height:100vh}</style></head><body><div id="root"></div><script type="importmap">{ "imports": { "react": "${reactUrl}", "react-dom/client": "${reactDomUrl}", "@modelcontextprotocol/ext-apps": "${extAppsUrl}" } }</script><script type="module">${jsCode}</script></body></html>`;
    writeFileSync(resolve(OUT, `${widget}.html`), html);
    console.log(`Built ${widget}.html`);
  }

  console.log("All widgets built successfully.");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
