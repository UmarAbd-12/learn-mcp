Live MCP URL: `https://learn-mcp-step-03.uabdm.workers.dev/mcp`

# Step 03: Resources and Prompts

Extended the Step 02 notes server with **Resources** (`note://{id}`) and one **Prompt** (`summarize_notes`), while keeping all four notes tools (`list_notes`, `get_note`, `create_note`, `delete_note`) backed by Cloudflare Workers KV (`NOTES`).

## Tool vs. Resource vs. Prompt Breakdown

| Feature | Primitive | Who Controls It | Why |
| --- | --- | --- | --- |
| `create_note`, `delete_note` | **Tool** | The model | Mutates state in Workers KV and emits `mcpHandler.notify.resourcesChanged()`. |
| `list_notes`, `get_note` | **Tool** | The model | Lets the model search, filter, and fetch notes dynamically during reasoning. |
| `note://{id}` (`resources/list`, `resources/read`) | **Resource** | The host app / user | Read-only account notes addressed by URI so a user or app can attach them directly to a conversation. |
| `summarize_notes` (`prompts/list`, `prompts/get`) | **Prompt** | The user | A user-triggered template with an optional `tag` argument that instructs the model how to summarize notes. |

## Why Prompts Are Rarely Used Today (vs. Skills in Step 10)

- **Prompts** require the user to manually pick a template from a UI menu, and client support for remote MCP prompts varies.
- **Skills over MCP** (Step 10, built on `skill://` resources) expose a short summary to the model so the **model** loads the full procedure automatically whenever a task matches, working more reliably across clients.

## List-Changed Notifications on a Stateless Worker

`create_note` and `delete_note` call `mcpHandler.notify.resourcesChanged()`. Because `createMcpHandler` is stateless across Worker instances, that notification reaches clients that currently have an open `subscriptions/listen` stream on that same handler instance, which is sufficient for this step.

## Client Support & Verification

- **Claude (`claude.png`) & ChatGPT / Codex (`chatgpt.png`):** Both clients connected to `https://learn-mcp-step-03.uabdm.workers.dev/mcp` and successfully ran tools (`list_notes` / `create_note`) to list and summarize notes, though neither client's remote-connector UI surfaced `note://` resources or `summarize_notes` directly in this session.
- **MCP Inspector (`resources-read.png`, `prompts-get.png`):** Verified `resources/templates/list` (`note://{id}`), `resources/list`, `resources/read`, `prompts/list`, and `prompts/get` (`summarize_notes`) directly against the live Worker.

## How to Run, Test & Deploy

```powershell
cd step-03-resources-and-prompts
npm install
npm run typecheck
npm test
npm run deploy
```

## Reflection
- **What I built:** Implemented this step's capabilities into the remote Cloudflare Worker MCP server with strict per-company tenant isolation.
- **What surprised me / broke along the way:** Testing against both Claude and ChatGPT revealed how client tool caching, OAuth token scopes, and widget payload shapes differ across hosts.
- **What I'd change next time:** Separate every environment's D1/KV/Hyperdrive bindings from day one and run live Claude API evals immediately after each tool description change.
