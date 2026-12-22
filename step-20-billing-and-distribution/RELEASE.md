# Production Release & Rollback Guide (`step-18-deploy-and-test`)

## 1. Environments
| Environment | Worker Name | MCP URL | Purpose |
| --- | --- | --- | --- |
| **Dev (Local)** | `learn-mcp-step-18` | `http://localhost:8787/mcp` | Local Wrangler dev with `.dev.vars` |
| **Staging** | `learn-mcp-step-18-staging` | `https://learn-mcp-step-18-staging.uabdm.workers.dev/mcp` | Pre-release verification & automated evals |
| **Production** | `learn-mcp-step-18-production` | `https://learn-mcp-step-18-production.uabdm.workers.dev/mcp` | Live customer endpoint (custom domain ready via Wrangler `routes`) |

Each environment keeps its own Wrangler secrets (`BETTER_AUTH_SECRET`, `BETTER_AUTH_URL`, `ELICITATION_HMAC_SECRET`, `NEON_URL`, `NEON_CONNECTOR_URL`). No tenant data or secrets are shared across environments.

## 2. Release Checklist
- [ ] All unit, integration, and cross-tenant isolation tests pass (`npm test`).
- [ ] Typecheck and widget/skill builds succeed (`npm run typecheck && npm run build:skills && npm run build:widgets`).
- [ ] Staging deployed (`npm run deploy:staging`) and cross-client test plan ([TEST_PLAN.md](./TEST_PLAN.md)) passed.
- [ ] Automated evals (`npm run evals`) meet pass-rate threshold against staging.
- [ ] Version tag & changelog entry recorded before promoting to production (`npm run deploy:production`).

## 3. Gradual Rollout & Rollback
- **Upload & gradually roll out** a new Worker version:
  ```bash
  npx wrangler versions upload --env production
  npx wrangler versions deploy --env production
  ```
- **Instant rollback** if error rates spike or a regression appears in logs/traces:
  ```bash
  npm run rollback:production
  # or: npx wrangler rollback --env production
  ```

## 4. Post-Release Monitoring
Watch Cloudflare Dashboard → `learn-mcp-step-18-production` → **Observability** for 15 minutes after each deploy:
- **Logs**: Filter `event:"mcp.tool.call"` for `status:"error"` or `status:"denied"`.
- **Traces**: Inspect `mcp.span` durations for `db.*`, `queue.*`, and `workflow.*`.
- **Metrics**: Check 5xx error rate, CPU time p99, and DLQ depth (`order-imports-step-18-*-dlq`, `events-step-18-*-dlq`).
