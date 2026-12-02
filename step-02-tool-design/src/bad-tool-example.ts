import { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

/**
 * Deliberately badly designed tool for Step 02 comparison.
 * Do NOT register this in src/index.ts.
 *
 * Problems:
 * 1. Vague name ("do_note") gives no clue whether it reads, creates, or deletes.
 * 2. No description, so the model has to guess when to call it.
 * 3. Loose schema (z.string() with no limits, untyped action string, optional payload).
 * 4. No annotations (host cannot tell if it is read-only or destructive).
 * 5. Throws an opaque error and returns unstructured text only.
 */
export function registerBadTool(server: McpServer): void {
  server.registerTool(
    "do_note",
    {
      inputSchema: z.object({
        action: z.string(),
        data: z.string().optional(),
      }),
    },
    async ({ action, data }) => {
      if (action === "delete" && !data) {
        throw new Error("Missing data");
      }
      return {
        content: [{ type: "text", text: "ok" }],
      };
    },
  );
}
