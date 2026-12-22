import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import * as esbuild from "esbuild";

const WIDGETS = [
  { entry: "widgets/inventory-kpi.tsx", out: "inventory-kpi.html", exportName: "inventoryKpiHtml", title: "Stockroom Inventory KPIs" },
  { entry: "widgets/stock-table.tsx", out: "stock-table.html", exportName: "stockTableHtml", title: "Stockroom Stock Levels" },
  { entry: "widgets/po-list.tsx", out: "po-list.html", exportName: "poListHtml", title: "Stockroom Purchase Orders" },
  { entry: "widgets/plan-widget.tsx", out: "plan-widget.html", exportName: "planWidgetHtml", title: "Stockroom Plan & Usage" },
  { entry: "widgets/kpi-overview.tsx", out: "kpi-overview.html", exportName: "kpiOverviewHtml", title: "Stockroom KPI Overview" },
  { entry: "widgets/orders-table.tsx", out: "orders-table.html", exportName: "ordersTableHtml", title: "Stockroom Orders" },
  { entry: "widgets/sales-chart.tsx", out: "sales-chart.html", exportName: "salesChartHtml", title: "Stockroom Sales Chart" },
  { entry: "widgets/order-form.tsx", out: "order-form.html", exportName: "orderFormHtml", title: "Stockroom Order Form" },
  { entry: "widgets/task-status.tsx", out: "task-status.html", exportName: "taskStatusHtml", title: "Stockroom Task Status" },
];

const outDir = path.resolve(process.cwd(), "src/widgets/dist");
mkdirSync(outDir, { recursive: true });
const tsExports = [];

for (const w of WIDGETS) {
  const result = await esbuild.build({
    entryPoints: [path.resolve(process.cwd(), w.entry)],
    bundle: true,
    minify: true,
    write: false,
    format: "iife",
    platform: "browser",
    target: ["es2022"],
    jsx: "automatic",
    define: {
      "process.env.NODE_ENV": '"production"',
    },
  });

  const js = result.outputFiles[0].text.replace(/<\/script/gi, "<\\/script");
  const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${w.title}</title>
  <style>
    :root {
      color-scheme: light dark;
      --sr-bg: var(--color-background-primary, #ffffff);
      --sr-surface: var(--color-background-secondary, #f8fafc);
      --sr-border: var(--color-border-primary, #e2e8f0);
      --sr-text: var(--color-text-primary, #0f172a);
      --sr-muted: var(--color-text-secondary, #64748b);
      --sr-accent: #2563eb;
      --sr-accent-text: #ffffff;
      --sr-danger: #dc2626;
      --sr-success: #16a34a;
      --sr-warn: #d97706;
    }
    @media (prefers-color-scheme: dark) {
      :root {
        --sr-bg: var(--color-background-primary, #0f172a);
        --sr-surface: var(--color-background-secondary, #1e293b);
        --sr-border: var(--color-border-primary, #334155);
        --sr-text: var(--color-text-primary, #f8fafc);
        --sr-muted: var(--color-text-secondary, #94a3b8);
      }
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      font-family: var(--font-sans, system-ui, -apple-system, sans-serif);
      background: var(--sr-bg);
      color: var(--sr-text);
      font-size: 14px;
      line-height: 1.45;
    }
  </style>
</head>
<body>
  <div id="root"></div>
  <script>${js}</script>
</body>
</html>`;

  writeFileSync(path.join(outDir, w.out), html, "utf8");
  tsExports.push(`export const ${w.exportName} = ${JSON.stringify(html)};`);
  console.log(`Built ${w.out} (${(Buffer.byteLength(html) / 1024).toFixed(1)} KiB)`);
}

writeFileSync(path.join(outDir, "index.ts"), tsExports.join("\n") + "\n", "utf8");
