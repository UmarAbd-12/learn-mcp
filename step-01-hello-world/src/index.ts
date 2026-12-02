import { McpServer } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { z } from "zod";

/**
 * Builds a fresh, stateless McpServer instance for a single request.
 * No request state is ever stored in module scope.
 */
function createServer(): McpServer {
  const server = new McpServer({
    name: "learn-mcp-step-01",
    version: "1.0.0",
  });

  server.registerTool(
    "greet",
    {
      title: "Greet",
      description:
        "Return a friendly greeting for a person or customer name. Use this when the user asks to be greeted or wants to test the Stockroom MCP connection.",
      inputSchema: z.object({
        name: z
          .string()
          .trim()
          .min(1, "Name is required")
          .max(100, "Name must be 100 characters or fewer")
          .describe("The name of the person to greet"),
      }),
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ name }) => {
      const greeting = `Hello, ${name}! Welcome to Stockroom's MCP server.`;
      return {
        content: [{ type: "text", text: greeting }],
        structuredContent: { greeting, name },
      };
    },
  );

  server.registerTool(
    "get_time",
    {
      title: "Get Time",
      description:
        "Return the current date and time, optionally formatted for an IANA timezone such as 'UTC', 'America/New_York', or 'Asia/Karachi'.",
      inputSchema: z.object({
        timezone: z
          .string()
          .trim()
          .min(1)
          .max(64)
          .optional()
          .describe("Optional IANA timezone name (defaults to UTC)"),
      }),
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async ({ timezone }) => {
      const targetZone = timezone ?? "UTC";
      const now = new Date();
      try {
        const formatted = new Intl.DateTimeFormat("en-US", {
          timeZone: targetZone,
          dateStyle: "full",
          timeStyle: "long",
        }).format(now);

        return {
          content: [
            {
              type: "text",
              text: `Current time in ${targetZone}: ${formatted}`,
            },
          ],
          structuredContent: {
            timezone: targetZone,
            formatted,
            iso: now.toISOString(),
          },
        };
      } catch {
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: `Invalid IANA timezone "${targetZone}". Try a standard name like "UTC", "America/New_York", or "Asia/Karachi".`,
            },
          ],
        };
      }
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
    env: Env,
    ctx: ExecutionContext,
  ): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === "/mcp") {
      return mcpHandler(request, env, ctx);
    }

    return new Response("Not found. Connect an MCP client to /mcp.", {
      status: 404,
    });
  },
};
