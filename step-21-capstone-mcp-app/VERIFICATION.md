# Verification Report (`VERIFICATION.md` — Stockroom Inventory)

## 1. Automated Checks
- `npm run build:widgets` — builds the 4 standalone Inventory widgets (`inventory-kpi.html`, `stock-table.html`, `po-list.html`, `plan-widget.html`).
- `npm run typecheck` — `wrangler types && tsc --noEmit` (TypeScript strict mode).
- `npm test` — Vitest + `@cloudflare/vitest-plugin` against isolated D1, KV, Durable Objects, and Neon Postgres (`inventory`, `tenancy`, `security`, `billing`, `widgets`, `retrieval`, `observability`, `skills`).

## 2. Staging -> Production Gate
1. Deploy to staging: `npx wrangler deploy --env staging`
2. Run health & auth smoke checks against `https://learn-mcp-step-21-staging.uabdm.workers.dev/mcp` (`401` on unauthenticated `POST /mcp`, valid OAuth metadata at `/.well-known/oauth-protected-resource`).
3. Deploy to production: `npm run deploy` (`https://learn-mcp-step-21.uabdm.workers.dev/mcp`).

## 3. Evaluations
- Prompt set: `evals/inventory-prompts.json` (25 Stockroom Inventory prompts covering KPIs, low-stock filtering, PO lifecycle, stock adjustments, role gating, policy search, and billing).
- Runner: `evals/run-inventory-evals.ts` (uses Claude API MCP connector against live `/mcp`; never auto-fills `"Manual pass"`).
- Results: recorded in `evals/results.md`.
