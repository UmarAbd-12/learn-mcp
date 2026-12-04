import { AsyncLocalStorage } from "node:async_hooks";
import { env } from "cloudflare:workers";
import {
  oauthProviderAuthServerMetadata,
  oauthProviderOpenIdConfigMetadata,
} from "@better-auth/oauth-provider";
import {
  McpServer,
  ResourceNotFoundError,
  ResourceTemplate,
} from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { z } from "zod";
import {
  createAuth,
  resolveCallerContext,
  type CallerContext,
} from "./auth";
import { renderConsentPage, renderSignInPage } from "./pages";

const PrioritySchema = z.enum(["low", "normal", "high"]);

interface AccountNote {
  id: string;
  accountName: string;
  title: string;
  body: string;
  priority: z.infer<typeof PrioritySchema>;
  createdAt: string;
}

const callerStorage = new AsyncLocalStorage<CallerContext>();

function requireCaller(): CallerContext {
  const caller = callerStorage.getStore();
  if (!caller) {
    throw new Error("Missing authenticated caller context");
  }
  return caller;
}

function userNotePrefix(caller: CallerContext): string {
  return `org:${caller.orgId}:user:${caller.userId}:note:`;
}

function userNoteKey(caller: CallerContext, id: string): string {
  return `${userNotePrefix(caller)}${id}`;
}

function toolError(message: string) {
  return {
    isError: true as const,
    content: [{ type: "text" as const, text: message }],
  };
}

async function loadUserNotes(caller: CallerContext): Promise<AccountNote[]> {
  const listed = await env.NOTES.list({ prefix: userNotePrefix(caller) });
  const rawNotes = await Promise.all(
    listed.keys.map((entry) => env.NOTES.get<AccountNote>(entry.name, "json")),
  );
  return rawNotes
    .filter((note): note is AccountNote => note !== null)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

function formatNoteText(note: AccountNote): string {
  return [
    `ID: ${note.id}`,
    `Account: ${note.accountName}`,
    `Title: ${note.title}`,
    `Priority: ${note.priority}`,
    `Created: ${note.createdAt}`,
    "",
    note.body,
  ].join("\n");
}

/**
 * Builds a fresh, stateless McpServer instance for a single authenticated request.
 */
function createServer(): McpServer {
  const caller = requireCaller();

  const server = new McpServer({
    name: "learn-mcp-step-04",
    version: "1.0.0",
  });

  server.registerTool(
    "list_notes",
    {
      title: "List Account Notes",
      description:
        "List your saved Stockroom account notes, optionally filtered by account name or priority. Call this first when you need a note ID.",
      inputSchema: z.object({
        accountName: z
          .string()
          .trim()
          .min(1)
          .max(100)
          .optional()
          .describe("Optional customer/account name filter"),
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
      const accountFilter = accountName?.toLowerCase();
      const notes = (await loadUserNotes(caller))
        .filter((note) =>
          accountFilter
            ? note.accountName.toLowerCase().includes(accountFilter)
            : true,
        )
        .filter((note) => (priority ? note.priority === priority : true))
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
        structuredContent: {
          orgId: caller.orgId,
          count: notes.length,
          notes,
        },
      };
    },
  );

  server.registerTool(
    "get_note",
    {
      title: "Get Account Note",
      description:
        "Fetch the full details of one of your Stockroom account notes by its ID. If you do not have the ID, call list_notes first.",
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
      const note = await env.NOTES.get<AccountNote>(
        userNoteKey(caller, id),
        "json",
      );
      if (!note) {
        return toolError(
          `Note "${id}" was not found. Call list_notes to see your available note IDs.`,
        );
      }

      return {
        content: [{ type: "text", text: formatNoteText(note) }],
        structuredContent: { note },
      };
    },
  );

  server.registerTool(
    "create_note",
    {
      title: "Create Account Note",
      description:
        "Save a new Stockroom customer account note scoped to your signed-in account and company.",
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

      await env.NOTES.put(userNoteKey(caller, note.id), JSON.stringify(note));
      mcpHandler.notify.resourcesChanged();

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
        "Permanently delete one of your Stockroom account notes by its ID. Only call this when the user explicitly asks to remove a note.",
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
      const existing = await env.NOTES.get(userNoteKey(caller, id));
      if (!existing) {
        return toolError(
          `Cannot delete note "${id}" because it does not exist. Call list_notes to verify the ID.`,
        );
      }

      await env.NOTES.delete(userNoteKey(caller, id));
      mcpHandler.notify.resourcesChanged();

      return {
        content: [{ type: "text", text: `Deleted note "${id}".` }],
        structuredContent: { deleted: true, id },
      };
    },
  );

  server.registerTool(
    "list_company_members",
    {
      title: "List Company Members",
      description:
        "Admin-only tool that lists all members and roles in your current company.",
      inputSchema: z.object({}),
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async () => {
      if (caller.role !== "admin" && caller.role !== "owner") {
        return toolError(
          `Forbidden (403): Only company admins can list company members. Your current role is "${caller.role}".`,
        );
      }

      const rows = await env.DB.prepare(
        `SELECT u.id AS userId, u.name AS name, u.email AS email, m.role AS role
         FROM member m
         JOIN user u ON u.id = m.userId
         WHERE m.organizationId = ?
         ORDER BY m.createdAt ASC`,
      )
        .bind(caller.orgId)
        .all<{
          userId: string;
          name: string;
          email: string;
          role: string;
        }>();

      const members = rows.results ?? [];
      const summary = members
        .map((m) => `- ${m.name} (${m.email}) — ${m.role}`)
        .join("\n");

      return {
        content: [
          {
            type: "text",
            text: `Members of ${caller.orgName} (${members.length}):\n${summary}`,
          },
        ],
        structuredContent: {
          orgId: caller.orgId,
          orgName: caller.orgName,
          members,
        },
      };
    },
  );

  server.registerResource(
    "account-note",
    new ResourceTemplate("note://{id}", {
      list: async () => {
        const notes = await loadUserNotes(caller);
        return {
          resources: notes.map((note) => ({
            uri: `note://${note.id}`,
            name: `note-${note.id}`,
            title: `${note.accountName}: ${note.title}`,
            description: `${note.priority} priority note (${note.createdAt})`,
            mimeType: "text/plain",
          })),
        };
      },
    }),
    {
      title: "Stockroom Account Note",
      description:
        "Read-only account note stored in Workers KV, scoped to the signed-in user.",
      mimeType: "text/plain",
    },
    async (uri, variables) => {
      const id = String(variables.id ?? "").trim();
      const note = id
        ? await env.NOTES.get<AccountNote>(userNoteKey(caller, id), "json")
        : null;

      if (!note) {
        throw new ResourceNotFoundError(
          uri.href,
          `Note "${id}" was not found.`,
        );
      }

      return {
        contents: [
          {
            uri: uri.href,
            mimeType: "text/plain",
            text: formatNoteText(note),
          },
        ],
      };
    },
  );

  server.registerPrompt(
    "summarize_notes",
    {
      title: "Summarize Account Notes",
      description:
        "Create a concise summary of your Stockroom account notes, optionally filtered by a tag, priority, or account name.",
      argsSchema: z.object({
        tag: z
          .string()
          .trim()
          .min(1)
          .max(64)
          .optional()
          .describe("Optional filter such as 'high' or an account name"),
      }),
    },
    ({ tag }) => {
      const filterInstruction = tag
        ? `Focus specifically on notes matching "${tag}".`
        : "Include all available account notes.";

      return {
        messages: [
          {
            role: "user" as const,
            content: {
              type: "text" as const,
              text: `Please summarize my Stockroom account notes. ${filterInstruction} Use any attached note:// resources and call list_notes so nothing is missed.`,
            },
          },
        ],
      };
    },
  );

  return server;
}

const mcpHandler = createMcpHandler(createServer, {
  route: "/mcp",
});

function withCors(response: Response): Response {
  const headers = new Headers(response.headers);
  headers.set("Access-Control-Allow-Origin", "*");
  headers.set("Access-Control-Allow-Methods", "GET, POST, DELETE, OPTIONS");
  headers.set(
    "Access-Control-Allow-Headers",
    "Content-Type, Authorization, MCP-Protocol-Version, Mcp-Method, Mcp-Name",
  );
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

export default {
  async fetch(
    request: Request,
    envArg: Env,
    ctx: ExecutionContext,
  ): Promise<Response> {
    const url = new URL(request.url);

    if (request.method === "OPTIONS") {
      return withCors(new Response(null, { status: 204 }));
    }

    if (
      url.pathname === "/.well-known/oauth-protected-resource" ||
      url.pathname === "/.well-known/oauth-protected-resource/mcp"
    ) {
      return withCors(
        Response.json({
          resource: `${url.origin}/mcp`,
          authorization_servers: [url.origin],
          scopes_supported: ["openid", "profile", "email", "offline_access"],
          bearer_methods_supported: ["header"],
        }),
      );
    }

    const auth = createAuth(envArg, request.url);

    if (url.pathname === "/.well-known/oauth-authorization-server") {
      return withCors(await oauthProviderAuthServerMetadata(auth)(request));
    }

    if (url.pathname === "/.well-known/openid-configuration") {
      return withCors(await oauthProviderOpenIdConfigMetadata(auth)(request));
    }

    if (url.pathname.startsWith("/api/auth")) {
      return auth.handler(request);
    }

    if (url.pathname === "/sign-in") {
      return renderSignInPage();
    }

    if (url.pathname === "/consent") {
      return renderConsentPage(request.url);
    }

    if (url.pathname === "/mcp") {
      const caller = await resolveCallerContext(envArg, request);
      if (!caller) {
        return withCors(
          Response.json(
            { error: "unauthorized", error_description: "Valid Bearer token required" },
            {
              status: 401,
              headers: {
                "WWW-Authenticate": `Bearer resource_metadata="${url.origin}/.well-known/oauth-protected-resource"`,
              },
            },
          ),
        );
      }

      return callerStorage.run(caller, () => mcpHandler(request, envArg, ctx));
    }

    return new Response("Not found. Connect an MCP client to /mcp.", {
      status: 404,
    });
  },
};
