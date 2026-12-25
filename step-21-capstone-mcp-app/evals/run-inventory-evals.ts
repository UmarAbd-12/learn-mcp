import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

interface EvalPrompt {
  id: string;
  category: string;
  prompt: string;
  expectedTools: string[];
}

interface EvalRow {
  id: string;
  category: string;
  prompt: string;
  expectedTools: string[];
  actualTools: string[];
  passed: boolean;
  latencyMs: number;
  responsePreview: string;
}

const promptsPath = path.resolve(process.cwd(), "evals/inventory-prompts.json");
const resultsPath = path.resolve(process.cwd(), "evals/results.md");
const prompts = JSON.parse(readFileSync(promptsPath, "utf8")) as EvalPrompt[];

const dryRun = process.argv.includes("--dry-run");
const mcpUrl = process.env.MCP_SERVER_URL ?? "https://learn-mcp-step-21.uabdm.workers.dev/mcp";
const mcpToken = process.env.MCP_ACCESS_TOKEN ?? "";
const anthropicKey = process.env.ANTHROPIC_API_KEY ?? "";
const model = process.env.EVAL_MODEL ?? "claude-sonnet-4-6";

if (!dryRun && (!anthropicKey || !mcpToken)) {
  console.error(
    "Missing ANTHROPIC_API_KEY or MCP_ACCESS_TOKEN. Pass --dry-run to validate the prompt suite without calling the live API.",
  );
  process.exit(1);
}

const rows: EvalRow[] = [];

for (const item of prompts) {
  if (dryRun) {
    rows.push({
      id: item.id,
      category: item.category,
      prompt: item.prompt,
      expectedTools: item.expectedTools,
      actualTools: ["DRY-RUN"],
      passed: false,
      latencyMs: 0,
      responsePreview: "DRY-RUN (set ANTHROPIC_API_KEY and MCP_ACCESS_TOKEN to run live)",
    });
    continue;
  }

  const started = Date.now();
  const res = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-api-key": anthropicKey,
      "anthropic-version": "2023-06-01",
      "anthropic-beta": "mcp-client-2025-11-20",
    },
    body: JSON.stringify({
      model,
      max_tokens: 1024,
      mcp_servers: [
        {
          type: "url",
          url: mcpUrl,
          name: "stockroom-inventory",
          authorization_token: mcpToken,
        },
      ],
      messages: [{ role: "user", content: item.prompt }],
    }),
  });

  const latencyMs = Date.now() - started;
  if (!res.ok) {
    const errText = await res.text();
    rows.push({
      id: item.id,
      category: item.category,
      prompt: item.prompt,
      expectedTools: item.expectedTools,
      actualTools: [],
      passed: false,
      latencyMs,
      responsePreview: `HTTP ${res.status}: ${errText.slice(0, 120)}`,
    });
    continue;
  }

  const json = (await res.json()) as {
    content?: Array<{ type: string; name?: string; text?: string }>;
  };
  const blocks = json.content ?? [];
  const actualTools = blocks
    .filter((b) => b.type === "mcp_tool_use" && typeof b.name === "string")
    .map((b) => b.name as string);
  const text = blocks
    .filter((b) => b.type === "text" && typeof b.text === "string")
    .map((b) => b.text as string)
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();

  const passed = item.expectedTools.some((exp) => actualTools.includes(exp));
  rows.push({
    id: item.id,
    category: item.category,
    prompt: item.prompt,
    expectedTools: item.expectedTools,
    actualTools,
    passed,
    latencyMs,
    responsePreview: text.slice(0, 140),
  });
}

const passedCount = rows.filter((r) => r.passed).length;
const md = [
  `# Stockroom Inventory Eval Results`,
  ``,
  `- **Mode:** ${dryRun ? "DRY-RUN" : `LIVE (${model} -> ${mcpUrl})`}`,
  `- **Run date:** ${new Date().toISOString()}`,
  `- **Pass rate:** ${passedCount}/${rows.length}`,
  ``,
  `| ID | Category | Expected | Actual | Pass | Latency | claude.ai | ChatGPT |`,
  `| --- | --- | --- | --- | --- | --- | --- | --- |`,
  ...rows.map(
    (r) =>
      `| ${r.id} | ${r.category} | ${r.expectedTools.join(", ")} | ${r.actualTools.join(", ") || "none"} | ${dryRun ? "DRY-RUN" : r.passed ? "PASS" : "FAIL"} | ${r.latencyMs}ms | PENDING | PENDING |`,
  ),
  ``,
].join("\n");

writeFileSync(resultsPath, md, "utf8");
console.log(`Wrote ${rows.length} inventory eval rows to ${resultsPath} (${passedCount}/${rows.length} passed).`);
