Live MCP URL: `https://learn-mcp-step-01.uabdm.workers.dev/mcp`

# Step 01: Hello World — Minimal Remote MCP Server

A stateless remote MCP server for Stockroom deployed on Cloudflare Workers over Streamable HTTP (`/mcp`), using `createMcpHandler` (`agents/mcp/server`) and `@modelcontextprotocol/server` v2.

## Tools

- `greet`: Takes a required `name` string and returns a Stockroom welcome greeting.
- `get_time`: Takes an optional IANA `timezone` (defaults to `UTC`) and returns the formatted current date and time, or a clear error for an invalid timezone.

## How to Run Locally

```powershell
cd step-01-hello-world
npm install
npm run dev
```

The server listens at `http://localhost:8787/mcp`. To inspect it locally, run `npx @modelcontextprotocol/inspector` in another terminal and connect to `http://localhost:8787/mcp` (Streamable HTTP).

## How to Test & Typecheck

```powershell
npm run typecheck
npm test
```

- `npm run typecheck` runs `wrangler types && tsc` (TypeScript 7, `noEmit`).
- `npm test` runs the Vitest suite in the Cloudflare Workers runtime (`@cloudflare/vitest-plugin`), including a 20-concurrent-request test verifying that `greet` keeps no state between requests.

## How to Deploy

```powershell
npx wrangler login
npm run deploy
```

## Client Verification

- Tested in **Claude** (`claude.png`) and **ChatGPT / Codex** (`chatgpt.png`) calling `greet` and `get_time`.
