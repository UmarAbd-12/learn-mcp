Live MCP URL: `https://learn-mcp-step-02.uabdm.workers.dev/mcp`

# Step 02: Designing Good Tools

Refactored the Step 01 server into Stockroom's account-notes toolset (`list_notes`, `get_note`, `create_note`, `delete_note`) backed by Cloudflare Workers KV (`NOTES`) instead of in-memory state.

## What Was Built

- **4 single-purpose tools** in [`src/index.ts`](src/index.ts):
  - `list_notes` (`readOnlyHint: true`) — filters by `accountName`, `priority`, and `limit`
  - `get_note` (`readOnlyHint: true`) — fetches a note by ID, returning a recoverable `isError: true` hint if not found
  - `create_note` — validates `accountName`, `title`, `body`, and `priority` (`"low" | "normal" | "high"`) and persists to `env.NOTES` KV
  - `delete_note` (`destructiveHint: true`) — verifies existence and deletes by ID
- **Bad vs. good comparison:** [`src/bad-tool-example.ts`](src/bad-tool-example.ts) and [`TOOL_COMPARISON.md`](TOOL_COMPARISON.md) contrast an overloaded, under-specified `do_note` tool against the four well-designed tools.

## How to Run, Test & Deploy

```powershell
cd step-02-tool-design
npm install
npm run typecheck
npm test
npm run deploy
```

- `npm run typecheck` runs `wrangler types && tsc`.
- `npm test` runs the Vitest suite in the Workers runtime (tool annotations, KV CRUD, filtering, and recoverable errors).

## Client Verification

- Verified in **Claude** (`claude.png`, `claude-2.png`) and **ChatGPT / Codex** (`chatgpt.png`, `chatgpt-2.png`), including creating a note in Claude and listing/deleting it from ChatGPT/Codex via shared Workers KV state.
