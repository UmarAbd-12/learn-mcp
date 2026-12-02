import { env } from "cloudflare:workers";
import { McpServer } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { z } from "zod";

const NOTE_KEY_PREFIX = "note:";

const PrioritySchema = z.enum(["low", "normal", "high"]);

interface AccountNote {
  id: string;
  accountName: string;
  title: string;
  body: string;
  priority: z.infer<typeof PrioritySchema>;
  createdAt: string;
}

function noteKey(id: string): string {
  return `${NOTE_KEY_PREFIX}${id}`;
}

function toolError(message: string) {
  return {
    isError: true as const,
    content: [{ type: "text" as const, text: message }],
  };
}

/**
 * Builds a fresh, stateless McpServer instance for a single request.
 * Notes are persisted in Workers KV (env.NOTES), never in Worker memory.
 */
function createServer(): McpServer {
  const server = new McpServer({
    name: "learn-mcp-step-02",
    version: "1.0.0",
  });

  server.registerTool(
    "list_notes",
    {
      title: "List Account Notes",
      description:
        "List saved Stockroom account notes, optionally filtered by account name or priority. Call this first when you need a note ID before reading or deleting a note.",
      inputSchema: z.object({
        accountName: z
          .string()
          .trim()
          .min(1)
          .max(100)
          .optional()
          .describe("Optional customer/account name filter (case-insensitive substring match)"),
        priority: PrioritySchema.optional().describe("Optional priority filter"),
        limit: z
          .number()
          .int()
          .min(1)
          .max(50)
          .default(20)
          .describe("Maximum number of notes to return (1-50)"),
      }),
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ accountName, priority, limit }) => {
      const listed = await env.NOTES.list({ prefix: NOTE_KEY_PREFIX });
      const rawNotes = await Promise.all(
        listed.keys.map((entry) => env.NOTES.get<AccountNote>(entry.name, "json")),
      );

      const accountFilter = accountName?.toLowerCase();
      const notes = rawNotes
        .filter((note): note is AccountNote => note !== null)
        .filter((note) =>
          accountFilter ? note.accountName.toLowerCase().includes(accountFilter) : true,
        )
        .filter((note) => (priority ? note.priority === priority : true))
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
        .slice(0, limit);

      const summary =
        notes.length === 0
          ? "No matching account notes found."
          : notes
              .map(
                (n) =>
                  `- [${n.id}] (${n.priority}) ${n.accountName}: ${n.title}`,
              )
              .join("\n");

      return {
        content: [{ type: "text", text: summary }],
        structuredContent: { count: notes.length, notes },
      };
    },
  );

  server.registerTool(
    "get_note",
    {
      title: "Get Account Note",
      description:
        "Fetch the full details of a single Stockroom account note by its ID. If you do not have the ID, call list_notes first.",
      inputSchema: z.object({
        id: z
          .string()
          .trim()
          .min(1, "Note ID is required")
          .max(64)
          .describe("The note ID returned by list_notes or create_note"),
      }),
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ id }) => {
      const note = await env.NOTES.get<AccountNote>(noteKey(id), "json");
      if (!note) {
        return toolError(
          `Note "${id}" was not found. Call list_notes to see available note IDs.`,
        );
      }

      return {
        content: [
          {
            type: "text",
            text: `[${note.id}] ${note.accountName} — ${note.title} (${note.priority})\n${note.body}`,
          },
        ],
        structuredContent: { note },
      };
    },
  );

  server.registerTool(
    "create_note",
    {
      title: "Create Account Note",
      description:
        "Save a new Stockroom customer account note (for example, a sales call follow-up). Returns the created note and its generated ID.",
      inputSchema: z.object({
        accountName: z
          .string()
          .trim()
          .min(1, "Account name is required")
          .max(100)
          .describe("Customer or company name (e.g. 'Karachi Foods')"),
        title: z
          .string()
          .trim()
          .min(1, "Title is required")
          .max(120)
          .describe("Short summary of the note"),
        body: z
          .string()
          .trim()
          .min(1, "Note body is required")
          .max(2000)
          .describe("Full details of the interaction or follow-up"),
        priority: PrioritySchema.default("normal").describe(
          "Urgency of the follow-up: low, normal, or high",
        ),
      }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async ({ accountName, title, body, priority }) => {
      const note: AccountNote = {
        id: crypto.randomUUID().slice(0, 8),
        accountName,
        title,
        body,
        priority,
        createdAt: new Date().toISOString(),
      };

      await env.NOTES.put(noteKey(note.id), JSON.stringify(note));

      return {
        content: [
          {
            type: "text",
            text: `Saved note ${note.id} for ${note.accountName}: "${note.title}" (${note.priority}).`,
          },
        ],
        structuredContent: { note },
      };
    },
  );

  server.registerTool(
    "delete_note",
    {
      title: "Delete Account Note",
      description:
        "Permanently delete a Stockroom account note by its ID. Only call this when the user explicitly asks to remove a note.",
      inputSchema: z.object({
        id: z
          .string()
          .trim()
          .min(1, "Note ID is required")
          .max(64)
          .describe("The ID of the note to delete"),
      }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ id }) => {
      const existing = await env.NOTES.get(noteKey(id));
      if (!existing) {
        return toolError(
          `Cannot delete note "${id}" because it does not exist. Call list_notes to verify the ID.`,
        );
      }

      await env.NOTES.delete(noteKey(id));

      return {
        content: [{ type: "text", text: `Deleted note "${id}".` }],
        structuredContent: { deleted: true, id },
      };
    },
  );

  return server;
}

const mcpHandler = createMcpHandler(createServer, {
  route: "/mcp",
});

export default {
  async fetch(
    request: Request,
    envArg: Env,
    ctx: ExecutionContext,
  ): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === "/mcp") {
      return mcpHandler(request, envArg, ctx);
    }

    return new Response("Not found. Connect an MCP client to /mcp.", {
      status: 404,
    });
  },
};
