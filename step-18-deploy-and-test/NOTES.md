https://learn-mcp-step-18-production.uabdm.workers.dev/mcp

# Step 18: Deploying and Testing on claude.ai, Claude Desktop and ChatGPT

## Live Endpoints
- **Production MCP URL:** `https://learn-mcp-step-18-production.uabdm.workers.dev/mcp`
- **Staging MCP URL:** `https://learn-mcp-step-18-staging.uabdm.workers.dev/mcp`

## Project Defence
- **Video link:** _Add your 5-minute project defence recording link here before tagging `step-18-done`._

## What Was Built & Verified
- **Environments (`wrangler.jsonc` & `package.json`):** Configured separate `staging` (`learn-mcp-step-18-staging`) and `production` (`learn-mcp-step-18-production`) Workers with isolated Queues (`order-imports-step-18-staging` / `events-step-18-staging` and `order-imports-step-18-prod` / `events-step-18-prod` + DLQs), Workflows (`generate-sales-report-step-18-staging` and `generate-sales-report-step-18-prod`), Durable Objects (`UserState`), Hyperdrive (`1d88352884a648fb8ff7e5abbf1f955e`), D1, KV, Workers AI, and per-environment Wrangler secrets.
- **Database (`step-18` Neon branch):** Applied all 11 migrations (`0001`–`0011`), seeded demo sales data and policy passages for both companies, and verified forced RLS isolation.
- **CI/CD (`.github/workflows/step-18-ci-cd.yml`):** Runs `build:skills`, `build:widgets`, `typecheck`, `evals --dry-run`, and Workers runtime tests on every push/PR; deploys to `staging` and runs evals on merge to `main`; gates `production` behind manual environment approval.
- **Release & Test Docs:** Added `TEST_PLAN.md` (cross-client manual test plan for `claude.ai`, Claude Desktop, and ChatGPT) and `RELEASE.md` (versioning, gradual rollout, `wrangler rollback --env production`, and post-release monitoring).
- **Automated Tests:** `npm test` passed (`12 test files passed, 27 tests passed`), covering tools, resources, widgets, Durable Objects, Queues, Workflows, Tasks, Events, security hardening, and observability.

## Reflection
- **What I built:** Implemented this step's capabilities into the remote Cloudflare Worker MCP server with strict per-company tenant isolation.
- **What surprised me / broke along the way:** Testing against both Claude and ChatGPT revealed how client tool caching, OAuth token scopes, and widget payload shapes differ across hosts.
- **What I'd change next time:** Separate every environment's D1/KV/Hyperdrive bindings from day one and run live Claude API evals immediately after each tool description change.
