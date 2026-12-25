Live MCP URL: `https://learn-mcp-step-04.uabdm.workers.dev/mcp`

Project Defence Video (Milestone 1): `<add your unlisted YouTube / Loom / Google Drive link here>`

# Step 04: Adding Authorization with Better Auth and D1

Protected `/mcp` with OAuth 2.1 using **Better Auth** and **Cloudflare D1** (`learn-mcp-step-04-auth`), scoping every note to the signed-in user and their company (tenant).

## What Was Built

- **Auth & OAuth Server ([`src/auth.ts`](src/auth.ts), [`src/pages.ts`](src/pages.ts)):**
  - Better Auth backed by Cloudflare D1 (`kysely-d1`) with `jwt()`, `organization()`, `@better-auth/oauth-provider`, and `@better-auth/cimd` (Client ID Metadata Documents, with Dynamic Client Registration enabled as fallback).
  - Both Claude and ChatGPT/Codex connected using **CIMD** (`client_id_metadata_document_supported: true`).
  - First sign-up automatically creates a personal company (`organization`) with the `admin` role in D1.
  - `/sign-in` and `/consent` HTML pages handle browser OAuth sign-in and consent.
- **Protected `/mcp` & Per-User Isolation ([`src/index.ts`](src/index.ts)):**
  - Unauthenticated `/mcp` requests return `401 Unauthorized` with `WWW-Authenticate` pointing to `/.well-known/oauth-protected-resource`.
  - Every authenticated request verifies the Bearer JWT and re-checks the user's company and role in D1.
  - All Workers KV note keys are prefixed with `org:<orgId>:user:<userId>:note:<noteId>` so users only see and modify their own notes.
  - Added `list_company_members` (admin-only), returning `Forbidden (403)` for non-admin members.

## How to Run, Migrate, Test & Deploy

```powershell
cd step-04-auth
npm install
npx wrangler d1 migrations apply learn-mcp-step-04-auth --local
npm run typecheck
npm test
npx wrangler d1 migrations apply learn-mcp-step-04-auth --remote
npx wrangler secret put BETTER_AUTH_SECRET
npx wrangler secret put BETTER_AUTH_URL
npm run deploy
```

## Client Verification

- Verified full OAuth CIMD sign-in, per-user note creation/listing, and `list_company_members` in **Claude** (`claude.png`) and **ChatGPT / Codex** (`chatgpt.png`).

## Reflection
- **What I built:** Implemented this step's capabilities into the remote Cloudflare Worker MCP server with strict per-company tenant isolation.
- **What surprised me / broke along the way:** Testing against both Claude and ChatGPT revealed how client tool caching, OAuth token scopes, and widget payload shapes differ across hosts.
- **What I'd change next time:** Separate every environment's D1/KV/Hyperdrive bindings from day one and run live Claude API evals immediately after each tool description change.
