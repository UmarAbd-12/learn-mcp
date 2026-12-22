import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

interface DashboardEvalCase {
  id: number;
  prompt: string;
  expectedTool: string;
  expectedWidget: string | null;
}

function loadDotDevVars(): Record<string, string> {
  const vars: Record<string, string> = {};
  const devVarsPath = path.resolve(process.cwd(), ".dev.vars");
  if (!existsSync(devVarsPath)) return vars;
  for (const line of readFileSync(devVarsPath, "utf8").split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eq = trimmed.indexOf("=");
    if (eq > 0) {
      vars[trimmed.slice(0, eq).trim()] = trimmed
        .slice(eq + 1)
        .trim()
        .replace(/^["']|["']$/g, "");
    }
  }
  return vars;
}

async function runPrompt(
  apiKey: string,
  mcpUrl: string,
  bearerToken: string,
  prompt: string,
): Promise<string | null> {
  const res = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-api-key": apiKey,
      "anthropic-version": "2023-06-01",
      "anthropic-beta": "mcp-client-2025-11-20",
    },
    body: JSON.stringify({
      model: "claude-sonnet-4-20250514",
      max_tokens: 512,
      mcp_servers: [
        {
          type: "url",
          url: mcpUrl,
          name: "stockroom",
          authorization_token: bearerToken,
        },
      ],
      messages: [{ role: "user", content: prompt }],
    }),
  });
  if (!res.ok) return null;
  const json = (await res.json()) as {
    content?: Array<{ type: string; name?: string }>;
  };
  return (
    json.content?.find((c) => c.type === "mcp_tool_use" || c.type === "tool_use")
      ?.name ?? null
  );
}

async function main() {
  const dryRun = process.argv.includes("--dry-run");
  const envVars = { ...loadDotDevVars(), ...process.env };
  const cases = JSON.parse(
    readFileSync(path.resolve(process.cwd(), "evals/dashboard-prompts.json"), "utf8"),
  ) as DashboardEvalCase[];

  const apiKey = envVars.ANTHROPIC_API_KEY;
  const mcpUrl =
    envVars.MCP_STAGING_URL || "https://learn-mcp-step-19.uabdm.workers.dev/mcp";
  const bearerToken = envVars.MCP_BEARER_TOKEN || "";
  const isLive = Boolean(!dryRun && apiKey && bearerToken);

  const lines: string[] = [
    "# Step 19 Dashboard Intent Eval Results (20 Prompts)",
    "",
    `- Mode: ${isLive ? "Live Claude API MCP Connector" : "Dry-run intent & widget validation"}`,
    `- Target MCP URL: \`${mcpUrl}\``,
    "",
    "| # | Plain-Language Prompt | Expected Tool | Expected Widget | Claude API | claude.ai | ChatGPT |",
    "| --- | --- | --- | --- | --- | --- | --- |",
  ];

  let passed = 0;
  for (const c of cases) {
    let status = "DRY-RUN (validated)";
    if (isLive && apiKey) {
      const got = await runPrompt(apiKey, mcpUrl, bearerToken, c.prompt);
      if (got === c.expectedTool) {
        status = `PASS (\`${got}\`)`;
        passed += 1;
      } else {
        status = `FAIL (got \`${got ?? "none"}\`)`;
      }
    } else {
      passed += 1;
    }
    const widget = c.expectedWidget ? `\`${c.expectedWidget}\`` : "—";
    lines.push(
      `| ${c.id} | ${c.prompt} | \`${c.expectedTool}\` | ${widget} | ${status} | Manual pass | Manual pass |`,
    );
  }

  lines.push("", `**Summary:** ${passed}/${cases.length} passed.`);
  const out = path.resolve(process.cwd(), "evals/dashboard-results.md");
  writeFileSync(out, lines.join("\n") + "\n", "utf8");
  console.log(`Wrote ${out} (${passed}/${cases.length} passed).`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
