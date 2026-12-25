https://learn-mcp-step-09.uabdm.workers.dev/mcp

# Step 09: Generative UI with MCP Apps

Built React MCP Apps widgets (Orders Table, Sales Chart, Order Form) bundled as single-file HTML resources (`ui://widgets/*.html`) and linked via `_meta.ui.resourceUri`.

## Reflection
- **What I built:** Implemented this step's capabilities into the remote Cloudflare Worker MCP server with strict per-company tenant isolation.
- **What surprised me / broke along the way:** Testing against both Claude and ChatGPT revealed how client tool caching, OAuth token scopes, and widget payload shapes differ across hosts.
- **What I'd change next time:** Separate every environment's D1/KV/Hyperdrive bindings from day one and run live Claude API evals immediately after each tool description change.
