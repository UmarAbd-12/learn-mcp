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
  createOrder,
  DomainError,
  getSalesSummary,
  listOrders,
  runBusinessQuestion,
  SCHEMA_DESCRIPTION,
  SUMMARY_GROUP_BY,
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

function safeErrorMessage(err: unknown): string {
  if (err instanceof DomainError) {
    return err.message;
  }
  return "Request failed while accessing sales data. Please verify your inputs and try again.";
}

/**
 * Builds a fresh, stateless McpServer instance for a single authenticated request.
 */
function createServer(): McpServer {
  const { caller, env } = requireContext();

  const server = new McpServer({
    name: "learn-mcp-step-06",
    version: "1.0.0",
  });

  server.registerTool(
    "list_orders",
    {
      title: "List Orders",
      description:
        "List Stockroom orders for your company with optional filters (customerId, status, date range, productName) and cursor pagination. Always use nextCursor to fetch the next page.",
      inputSchema: z.object({
        customerId: z
          .string()
          .trim()
          .min(1)
          .max(64)
          .optional()
          .describe("Optional customer ID filter (e.g. 'cust-1')"),
        status: z
          .enum(["pending", "fulfilled", "cancelled"])
          .optional()
          .describe("Optional order status filter"),
        fromDate: z
          .string()
          .regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD format")
          .optional()
          .describe("Optional start date (YYYY-MM-DD)"),
        toDate: z
          .string()
          .regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD format")
          .optional()
          .describe("Optional end date (YYYY-MM-DD)"),
        productName: z
          .string()
          .trim()
          .min(1)
          .max(100)
          .optional()
          .describe("Optional product name substring filter"),
        cursor: z
          .string()
          .trim()
          .min(1)
          .max(128)
          .optional()
          .describe("Pagination cursor returned by a previous list_orders call"),
        limit: z
          .number()
          .int()
          .min(1)
          .max(25)
          .default(5)
          .describe("Page size (1 to 25, defaults to 5)"),
      }),
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async (args) => {
      try {
        const result = await listOrders(env, caller.orgId, args);
        const summary =
          result.count === 0
            ? "No matching orders found."
            : result.orders
                .map(
                  (o) =>
                    `- ${o.order_id} (${o.ordered_at}, ${o.status}) ${o.customer_name}: ${o.item_count} items, ${o.total_cents} cents`,
                )
                .join("\n") +
              (result.nextCursor ? `\n\nNext cursor: ${result.nextCursor}` : "");

        return {
          content: [{ type: "text", text: summary }],
          structuredContent: result,
        };
      } catch (err) {
        return toolError(safeErrorMessage(err));
      }
    },
  );

  server.registerTool(
    "get_sales_summary",
    {
      title: "Get Sales Summary",
      description:
        "Summarize fulfilled Stockroom sales totals grouped by month, product, or customer for your company.",
      inputSchema: z.object({
        groupBy: z
          .enum(SUMMARY_GROUP_BY)
          .describe("Dimension to summarize by: month, product, or customer"),
      }),
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ groupBy }) => {
      try {
        const result = await getSalesSummary(env, caller.orgId, groupBy);
        return {
          content: [
            {
              type: "text",
              text: `Sales summary by ${groupBy} (${result.rowCount} rows):\n${JSON.stringify(result.rows, null, 2)}`,
            },
          ],
          structuredContent: result,
        };
      } catch (err) {
        return toolError(safeErrorMessage(err));
      }
    },
  );

  server.registerTool(
    "create_order",
    {
      title: "Create Order",
      description:
        "Create a new Stockroom order and its line items in a single atomic transaction, copying each product's current catalog price into unit_price_cents.",
      inputSchema: z.object({
        customerId: z
          .string()
          .trim()
          .min(1, "customerId is required")
          .max(64)
          .describe("Existing customer ID in your company (e.g. 'cust-1')"),
        status: z
          .enum(["pending", "fulfilled"])
          .default("pending")
          .describe("Initial order status"),
        items: z
          .array(
            z.object({
              productId: z
                .string()
                .trim()
                .min(1)
                .max(64)
                .describe("Existing product ID (e.g. 'prod-basmati-rice-5kg')"),
              quantity: z
                .number()
                .int()
                .min(1)
                .max(10000)
                .describe("Positive whole quantity"),
            }),
          )
          .min(1, "At least one order item is required")
          .max(20, "Maximum 20 items per order"),
      }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async (args) => {
      try {
        const created = await createOrder(env, caller.orgId, args);
        return {
          content: [
            {
              type: "text",
              text: `Created order ${created.orderId} for ${created.customerName} (${created.status}), ${created.items.length} line(s), total ${created.totalCents} cents.`,
            },
          ],
          structuredContent: created,
        };
      } catch (err) {
        return toolError(safeErrorMessage(err));
      }
    },
  );

  server.registerTool(
    "describe_schema",
    {
      title: "Describe Sales Schema",
      description:
        "Inspect Stockroom's normalized 3NF sales database schema (tables, columns, composite keys, and forced RLS rules).",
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
            `- ${t.name} | PK: (${t.primaryKey.join(", ")}) | Columns: ${t.columns.join(", ")}`,
        ),
      ].join("\n");

      return {
        content: [{ type: "text", text }],
        structuredContent: { orgId: caller.orgId, ...SCHEMA_DESCRIPTION },
      };
    },
  );

  server.registerTool(
    "answer_business_question",
    {
      title: "Answer Business Question",
      description:
        "Answer a named Stockroom sales question for your company using fixed parameterized SQL inside an RLS-scoped transaction.",
      inputSchema: z.object({
        question: z.enum(BUSINESS_QUESTIONS),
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
        return toolError(safeErrorMessage(err));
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
  allowedOriginHostnames: "*",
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

    if (
      url.pathname === "/.well-known/openid-configuration" ||
      url.pathname === "/.well-known/openid-configuration/api/auth" ||
      url.pathname === "/api/auth/.well-known/openid-configuration"
    ) {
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
