https://learn-mcp-step-15.uabdm.workers.dev/mcp

# Step 15: Events

Implemented `io.modelcontextprotocol/events` (`order.created`, `sales.threshold_reached`) with Queue fan-out, Durable Object deduplication, and `list_recent_events` fallback.

## Reflection
- **What I built:** Implemented this step's capabilities into the remote Cloudflare Worker MCP server with strict per-company tenant isolation.
- **What surprised me / broke along the way:** Testing against both Claude and ChatGPT revealed how client tool caching, OAuth token scopes, and widget payload shapes differ across hosts.
- **What I'd change next time:** Separate every environment's D1/KV/Hyperdrive bindings from day one and run live Claude API evals immediately after each tool description change.
