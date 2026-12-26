import { AsyncLocalStorage } from "node:async_hooks";
import {
  oauthProviderAuthServerMetadata,
  oauthProviderOpenIdConfigMetadata,
} from "@better-auth/oauth-provider";
import { McpServer } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { z } from "zod";
import {
  createAuth,
  resolveCallerContext,
  type CallerContext,
} from "./auth";
import {
  BUSINESS_QUESTIONS,
  COMPARE_TOPICS,
  runBusinessQuestion,
  runDesignComparison,
  SCHEMA_DESCRIPTION,
} from "./db";
import { renderConsentPage, renderSignInPage } from "./pages";

interface RequestContext {
  caller: CallerContext;
  env: Env;
}

const requestStorage = new AsyncLocalStorage<RequestContext>();

function requireContext(): RequestContext {
  const ctx = requestStorage.getStore();
  if (!ctx) {
    throw new Error("Missing authenticated request context");
  }
  return ctx;
}

function toolError(message: string) {
  return {
    isError: true as const,
    content: [{ type: "text" as const, text: message }],
  };
}

/**
 * Builds a fresh, stateless McpServer instance for a single authenticated request.
 */
function createServer(): McpServer {
  const { caller, env } = requireContext();

  const server = new McpServer({
    name: "learn-mcp-step-05",
    version: "1.0.0",
  });

  server.registerTool(
    "describe_schema",
    {
      title: "Describe Sales Schema",
      description:
        "Inspect Stockroom's normalized 3NF sales database schema (tables, columns, primary keys, foreign keys, and why unit_price_cents is kept on order_items). Call this when asked to explain the database design.",
      inputSchema: z.object({}),
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async () => {
      const text = [
        `${SCHEMA_DESCRIPTION.database} (org: ${caller.orgId})`,
        `Tenant rule: ${SCHEMA_DESCRIPTION.tenantRule}`,
        `Copy on purpose: ${SCHEMA_DESCRIPTION.deliberateCopyOnPurpose}`,
        "",
        ...SCHEMA_DESCRIPTION.tables.map(
          (t) =>
            `- ${t.name} | PK: (${t.primaryKey.join(", ")}) | Columns: ${t.columns.join(", ")}${
              t.foreignKeys.length > 0 ? ` | FKs: ${t.foreignKeys.join("; ")}` : ""
            }`,
        ),
      ].join("\n");

      return {
        content: [{ type: "text", text }],
        structuredContent: {
          orgId: caller.orgId,
          ...SCHEMA_DESCRIPTION,
        },
      };
    },
  );

  server.registerTool(
    "answer_business_question",
    {
      title: "Answer Business Question",
      description:
        "Answer a Stockroom sales question for the signed-in company using fixed, parameterized SQL queries on Neon Postgres. Pick the closest question from the enum.",
      inputSchema: z.object({
        question: z
          .enum(BUSINESS_QUESTIONS)
          .describe("The named business question to answer"),
      }),
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ question }) => {
      try {
        const result = await runBusinessQuestion(env, caller.orgId, question);
        if (result.rowCount === 0) {
          return {
            content: [
              {
                type: "text",
                text: `No sales rows found for company "${caller.orgId}" (${caller.orgName}). Seed demo data into this org with: npm run db:seed -- ${caller.orgId}`,
              },
            ],
            structuredContent: result,
          };
        }

        return {
          content: [
            {
              type: "text",
              text: `${result.description} (${result.rowCount} rows):\n${JSON.stringify(result.rows, null, 2)}`,
            },
          ],
          structuredContent: result,
        };
      } catch (err) {
        return toolError(
          `Database query failed: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    },
  );

  server.registerTool(
    "compare_designs",
    {
      title: "Compare Flat vs 3NF Designs",
      description:
        "Run the same question against the messy staging.flat_sales spreadsheet and the normalized 3NF tables to show the anomalies (conflicting customer cities, misattributed categories, multi-product cells) that normalization fixes.",
      inputSchema: z.object({
        topic: z
          .enum(COMPARE_TOPICS)
          .describe("Which comparison to run: customer_cities, category_revenue, or total_revenue"),
      }),
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ topic }) => {
      try {
        const result = await runDesignComparison(env, caller.orgId, topic);
        return {
          content: [
            {
              type: "text",
              text: [
                result.anomalyExplanation,
                "",
                `Flat table: ${JSON.stringify(result.flatTableResult)}`,
                `3NF tables: ${JSON.stringify(result.normalizedResult)}`,
              ].join("\n"),
            },
          ],
          structuredContent: result,
        };
      } catch (err) {
        return toolError(
          `Comparison query failed: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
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
          authorization_servers: [`${url.origin}/api/auth`],
          scopes_supported: ["openid", "profile", "email", "offline_access"],
          bearer_methods_supported: ["header"],
        }),
      );
    }

    const auth = createAuth(envArg, request.url);

    if (
      url.pathname === "/.well-known/oauth-authorization-server" ||
      url.pathname === "/.well-known/oauth-authorization-server/api/auth" ||
      url.pathname === "/api/auth/.well-known/oauth-authorization-server"
    ) {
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
            {
              error: "unauthorized",
              error_description: "Valid Bearer token required",
            },
            {
              status: 401,
              headers: {
                "WWW-Authenticate": `Bearer resource_metadata="${url.origin}/.well-known/oauth-protected-resource"`,
              },
            },
          ),
        );
      }

      return requestStorage.run({ caller, env: envArg }, () =>
        mcpHandler(request, envArg, ctx),
      );
    }

    return new Response("Not found. Connect an MCP client to /mcp.", {
      status: 404,
    });
  },
};
