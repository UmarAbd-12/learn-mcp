# Good vs. Bad MCP Tool Design Comparison

This compares the production notes tools in [`src/index.ts`](src/index.ts) against the deliberately poor [`do_note`](src/bad-tool-example.ts) tool.

| Dimension | Bad Design (`do_note`) | Good Design (`list_notes`, `get_note`, `create_note`, `delete_note`) |
| --- | --- | --- |
| **Tool granularity & naming** | One overloaded `do_note` tool with an `action` string | Four single-purpose tools with clear verb-noun names |
| **Description** | Missing — the model has to guess | Explicit instructions on when to call it (e.g., *"Call list_notes first when you need an ID"*) |
| **Input schema** | Loose `z.string()` with no length limits or enums | Tight Zod validation (`.trim().min(1).max(...)`, `z.enum(["low", "normal", "high"])`) |
| **Annotations** | None — host cannot distinguish read from delete | `readOnlyHint: true` on reads, `destructiveHint: true` on `delete_note` |
| **Outputs** | Plain `"ok"` string only | Human-readable summary + machine-readable `structuredContent` |
| **Errors** | Throws opaque `Error("Missing data")` | Returns `isError: true` with a recoverable next step (*"Call list_notes to see available note IDs"*) |

Because the model never reads your implementation code, clear names, descriptions, schemas, and recoverable errors directly determine whether it picks the right tool and recovers from mistakes.
