# Observability Runbook (`step-17-testing-and-observability`)

## 1. Where to Look When Something Breaks
1. **Cloudflare Workers Logs** (Dashboard → **Workers & Pages** → `learn-mcp-step-17` → **Logs** / **Observability**):
   - Filter by `event:"mcp.tool.call"` to inspect every tool invocation (`tool`, `orgId`, `userId`, `durationMs`, `status`, `errorType`, `traceId`).
   - Filter by `status:"error"` or `status:"denied"` to find failing or unauthorized calls.
   - No secrets, Bearer tokens, DB URLs, or full customer contact details are ever logged (`redactSecrets` scrubs any error string).
2. **Cloudflare Workers Traces & Custom Spans** (Dashboard → `learn-mcp-step-17` → **Traces**):
   - Enabled in `wrangler.jsonc` (`"observability": { "enabled": true, "head_sampling_rate": 1 }`).
   - `withSpan(...)` in `src/observability.ts` emits `mcp.span` records with `traceId`, `spanId`, `durationMs`, and `attributes` around tool calls, database queries, queue publishes, and workflow runs.
   - Correlate a failing tool call across services by filtering on its `traceId`.
3. **Cloudflare Metrics & Analytics** (Dashboard → `learn-mcp-step-17` → **Metrics**):
   - Watch **Requests**, **Errors (5xx)**, **CPU time (p50/p99)**, and **Queue backlog / DLQ depth** (`order-imports-step-17-dlq`, `events-step-17-dlq`).
4. **Live Tail from Terminal**:
   ```bash
   cd step-17-testing-and-observability
   npx wrangler tail learn-mcp-step-17 --format pretty
   ```

## 2. Automated Evals & CI
- **Unit & Integration Tests** (`npm test`): Run in the Cloudflare Workers runtime via `@cloudflare/vitest-plugin` against real D1, KV, Durable Objects, Queues, and Neon RLS.
- **30-Prompt Eval Suite** (`npm run evals`): Sends 30 realistic manager & staff prompts to the Claude API with `learn-mcp-step-17` attached via the MCP connector and writes `evals/results.md`. Use `npm run evals -- --dry-run` in CI to validate prompt coverage against registered tools and widgets without API spend.
- **CI Workflow** (`.github/workflows/step-17-ci.yml`): Runs build, typecheck, eval validation, and the full Vitest + cross-tenant isolation suite on every push.
