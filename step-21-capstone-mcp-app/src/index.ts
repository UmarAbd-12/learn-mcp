import { AsyncLocalStorage } from "node:async_hooks";
import { RESOURCE_MIME_TYPE } from "@modelcontextprotocol/ext-apps/server";
import {
  oauthProviderAuthServerMetadata,
  oauthProviderOpenIdConfigMetadata,
} from "@better-auth/oauth-provider";
import { McpServer } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { z } from "zod";
import {
  createAuth,
  hasScope,
  resolveCallerContext,
  type CallerContext,
  type ToolScope,
} from "./auth";
import {
  createCheckoutSessionForCompany,
  enforceAndConsumePlanQuota,
  getCompanyPlan,
  processStripeWebhookEvent,
  verifyStripeSignature,
  type StripeWebhookEvent,
} from "./billing";
import {
  addPolicyDocument,
  BUSINESS_QUESTIONS,
  cancelOrder,
  createOrder,
  DomainError,
  findProductsByMeaning,
  getCompanySettings,
  getDashboardOverview,
  getOrderFormOptions,
  getSalesSummary,
  listOrders,
  runBusinessQuestion,
  SCHEMA_DESCRIPTION,
  searchSalesPolicy,
  SUMMARY_GROUP_BY,
  updateCompanyPlaybook,
  updateCompanySettings,
} from "./db";
import {
  emitOrderCreatedAndCheckThreshold,
  listEventDefinitions,
  listSubscriptionsForCaller,
  pollEventsForCaller,
  processEventMessage,
  subscribeForCaller,
  unsubscribeForCaller,
  type DomainEventMessage,
} from "./events";
import {
  adjustStock,
  approvePurchaseOrder,
  cancelPurchaseOrder,
  createPurchaseOrder,
  getInventoryDashboard,
  listPurchaseOrders,
  listStockLevels,
  listSuppliers,
  receivePurchaseOrder,
} from "./inventory";
import { logToolCall, withSpan } from "./observability";
import { renderConsentPage, renderSignInPage } from "./pages";
import {
  listAuditLogs,
  recordAuditLog,
  redactSecrets,
  sanitizeUntrustedData,
  sealRequestState,
  verifyRequestState,
} from "./security";
import {
  enqueueOrderImport,
  getImportStatus,
  processImportBatch,
  type ImportBatchMessage,
} from "./queues";
import {
  COMPANY_SKILL_NAME,
  COMPANY_SKILL_URI,
  getSkillForTenant,
  listSkillsForTenant,
  SHARED_SKILL_NAME,
  SHARED_SKILL_URI,
} from "./skills";
import {
  cancelTaskForCaller,
  getTaskForCaller,
  updateTaskForCaller,
} from "./tasks";
import { isAdmin } from "./tenant";
import { getUserStateStub, UserState } from "./user-state";
import {
  inventoryKpiHtml,
  kpiOverviewHtml,
  orderFormHtml,
  ordersTableHtml,
  planWidgetHtml,
  poListHtml,
  salesChartHtml,
  stockTableHtml,
  taskStatusHtml,
} from "./widgets/dist";
import {
  approveReport,
  GenerateSalesReportWorkflow,
  getReportStatus,
  startSalesReport,
} from "./workflows";

export { GenerateSalesReportWorkflow, UserState };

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
    return redactSecrets(err.message);
  }
  return "Request failed while accessing sales data. Please verify your inputs and try again.";
}

function enforceScope(caller: CallerContext, required: ToolScope) {
  if (!hasScope(caller, required)) {
    return toolError(
      `Forbidden (403): Missing required scope "${required}" or role for this action.`,
    );
  }
  return null;
}

async function enforcePlanQuota(
  env: Env,
  caller: CallerContext,
  cost: number = 1,
) {
  const res = await enforceAndConsumePlanQuota(env, caller, cost);
  if (!res.allowed) {
    return toolError(res.message);
  }
  return null;
}

async function enforceWriteRateLimit(env: Env, caller: CallerContext) {
  const rl = await getUserStateStub(env, caller).checkRateLimit();
  if (!rl.allowed) {
    return toolError(
      `Rate limit exceeded (${rl.count}/${rl.limit} write calls this minute). Please wait ${rl.retryAfterSeconds} second(s) and try again.`,
    );
  }
  return null;
}

/**
 * Builds a fresh, stateless McpServer instance for a single authenticated request.
 */
function createServer(): McpServer {
  const { caller, env } = requireContext();

  const server = new McpServer({
    name: "learn-mcp-step-21",
    version: "1.0.0",
  });

  server.registerResource(
    "Inventory KPI Dashboard Widget",
    "ui://widgets/inventory-kpi.html",
    {
      description: "Executive Stockroom Inventory KPI dashboard (stock value, low-stock alerts, pending POs).",
      mimeType: RESOURCE_MIME_TYPE,
    },
    async () => ({
      contents: [
        {
          uri: "ui://widgets/inventory-kpi.html",
          mimeType: RESOURCE_MIME_TYPE,
          text: inventoryKpiHtml,
        },
      ],
    }),
  );

  server.registerResource(
    "Stock Levels Table Widget",
    "ui://widgets/stock-table.html",
    {
      description: "Interactive Stockroom inventory levels and low-stock filter table.",
      mimeType: RESOURCE_MIME_TYPE,
    },
    async () => ({
      contents: [
        {
          uri: "ui://widgets/stock-table.html",
          mimeType: RESOURCE_MIME_TYPE,
          text: stockTableHtml,
        },
      ],
    }),
  );

  server.registerResource(
    "Purchase Orders Widget",
    "ui://widgets/po-list.html",
    {
      description: "Interactive Stockroom purchase orders status table.",
      mimeType: RESOURCE_MIME_TYPE,
    },
    async () => ({
      contents: [
        {
          uri: "ui://widgets/po-list.html",
          mimeType: RESOURCE_MIME_TYPE,
          text: poListHtml,
        },
      ],
    }),
  );

  server.registerResource(
    "Plan & Usage Widget",
    "ui://widgets/plan-widget.html",
    {
      description: "Company billing plan, monthly usage meter, and upgrade instructions.",
      mimeType: RESOURCE_MIME_TYPE,
    },
    async () => ({
      contents: [
        {
          uri: "ui://widgets/plan-widget.html",
          mimeType: RESOURCE_MIME_TYPE,
          text: planWidgetHtml,
        },
      ],
    }),
  );

  server.registerResource(
    "KPI Overview Widget",
    "ui://widgets/kpi-overview.html",
    {
      description: "Interactive Stockroom executive KPI overview card showing revenue, order counts, monthly target progress, top product, and top customer.",
      mimeType: RESOURCE_MIME_TYPE,
    },
    async () => ({
      contents: [
        {
          uri: "ui://widgets/kpi-overview.html",
          mimeType: RESOURCE_MIME_TYPE,
          text: kpiOverviewHtml,
        },
      ],
    }),
  );

  server.registerResource(
    "Task Status Widget",
    "ui://widgets/task-status.html",
    {
      description: "Interactive Stockroom long-running task status widget",
      mimeType: RESOURCE_MIME_TYPE,
    },
    async () => ({
      contents: [
        {
          uri: "ui://widgets/task-status.html",
          mimeType: RESOURCE_MIME_TYPE,
          text: taskStatusHtml,
        },
      ],
    }),
  );

  server.registerResource(
    "Shared Skill: Monthly Sales Review",
    SHARED_SKILL_URI,
    {
      description: "Shared Stockroom playbook for monthly sales reviews.",
      mimeType: "text/markdown",
    },
    async () => {
      const skill = await getSkillForTenant(env, caller, SHARED_SKILL_NAME);
      return {
        contents: [
          {
            uri: SHARED_SKILL_URI,
            mimeType: "text/markdown",
            text: skill?.skill.content ?? "",
          },
        ],
      };
    },
  );

  server.registerResource(
    "Company Playbook Skill",
    COMPANY_SKILL_URI,
    {
      description: "Per-company sales targets, product terms, and sign-off rules.",
      mimeType: "text/markdown",
    },
    async () => {
      const skill = await getSkillForTenant(env, caller, COMPANY_SKILL_NAME);
      return {
        _meta: { cacheScope: "private" },
        contents: [
          {
            uri: COMPANY_SKILL_URI,
            mimeType: "text/markdown",
            text: skill?.skill.content ?? "",
          },
        ],
      };
    },
  );

  server.registerResource(
    "Orders Table Widget",
    "ui://widgets/orders-table.html",
    {
      description: "Interactive Stockroom orders table widget",
      mimeType: RESOURCE_MIME_TYPE,
    },
    async () => ({
      contents: [
        {
          uri: "ui://widgets/orders-table.html",
          mimeType: RESOURCE_MIME_TYPE,
          text: ordersTableHtml,
        },
      ],
    }),
  );

  server.registerResource(
    "Sales Chart Widget",
    "ui://widgets/sales-chart.html",
    {
      description: "Interactive Stockroom sales revenue chart widget",
      mimeType: RESOURCE_MIME_TYPE,
    },
    async () => ({
      contents: [
        {
          uri: "ui://widgets/sales-chart.html",
          mimeType: RESOURCE_MIME_TYPE,
          text: salesChartHtml,
        },
      ],
    }),
  );

  server.registerResource(
    "Order Form Widget",
    "ui://widgets/order-form.html",
    {
      description: "Interactive Stockroom order entry form widget",
      mimeType: RESOURCE_MIME_TYPE,
    },
    async () => ({
      contents: [
        {
          uri: "ui://widgets/order-form.html",
          mimeType: RESOURCE_MIME_TYPE,
          text: orderFormHtml,
        },
      ],
    }),
  );

  server.registerTool(
    "get_dashboard_overview",
    {
      title: "Get Dashboard KPI Overview",
      description:
        "Show an executive KPI overview card for your company (total fulfilled revenue, monthly revenue vs target threshold, fulfilled/pending/cancelled order counts, active draft items, top product, and top customer). Use this when the user asks 'how are we doing?', 'give me an overview', or 'are we hitting our target?'.",
      _meta: {
        ui: {
          resourceUri: "ui://widgets/kpi-overview.html",
        },
      },
      inputSchema: z.object({
        periodMonth: z
          .string()
          .regex(/^\d{4}-\d{2}$/, "Use YYYY-MM format")
          .optional()
          .describe("Optional month (YYYY-MM) to compare against monthly target; defaults to current month"),
      }),
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ periodMonth }) => {
      try {
        const overview = await getDashboardOverview(env, caller, periodMonth);
        const draft = await getUserStateStub(env, caller).viewDraft();
        const result = {
          ...overview,
          draftItemCount: draft?.items.length ?? 0,
        };
        return {
          content: [
            {
              type: "text" as const,
              text: `${result.orgName} KPIs (${result.periodMonth}): Total fulfilled ${result.totalRevenueCents} cents, month ${result.monthRevenueCents}/${result.salesThresholdCents} cents, orders ${result.fulfilledOrders} fulfilled / ${result.pendingOrders} pending / ${result.cancelledOrders} cancelled.`,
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
    "list_orders",
    {
      title: "List Orders",
      description:
        "Return Stockroom orders for your company with optional status filters and cursor pagination, rendered in the Orders Table widget.",
      _meta: {
        ui: {
          resourceUri: "ui://widgets/orders-table.html",
        },
      },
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
      const traceId = crypto.randomUUID();
      const startMs = Date.now();
      const quotaErr = await enforcePlanQuota(env, caller, 1);
      if (quotaErr) return quotaErr;
      try {
        const result = await withSpan(
          "db.list_orders",
          { orgId: caller.orgId, userId: caller.userId },
          () => listOrders(env, caller, args),
          traceId,
        );
        logToolCall({
          level: "info",
          traceId,
          orgId: caller.orgId,
          userId: caller.userId,
          tool: "list_orders",
          durationMs: Date.now() - startMs,
          status: "ok",
        });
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
        logToolCall({
          level: "error",
          traceId,
          orgId: caller.orgId,
          userId: caller.userId,
          tool: "list_orders",
          durationMs: Date.now() - startMs,
          status: "error",
          errorType: err instanceof Error ? err.name : "UnknownError",
        });
        return toolError(safeErrorMessage(err));
      }
    },
  );

  server.registerTool(
    "get_sales_summary",
    {
      title: "Get Sales Summary",
      description:
        "Summarize fulfilled Stockroom sales revenue grouped by month, product, or customer, rendered in the Sales Chart widget.",
      _meta: {
        ui: {
          resourceUri: "ui://widgets/sales-chart.html",
        },
      },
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
        const result = await getSalesSummary(env, caller, groupBy);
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
    "open_order_form",
    {
      title: "Open Order Entry Form",
      description:
        "Open an interactive Order Entry Form widget pre-populated with your company's customers and products. Use this when the user asks to open a form or interactively enter a new order.",
      _meta: {
        ui: {
          resourceUri: "ui://widgets/order-form.html",
        },
      },
      inputSchema: z.object({}),
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async () => {
      try {
        const options = await getOrderFormOptions(env, caller);
        return {
          content: [
            {
              type: "text",
              text: `Opened order entry form for ${caller.orgName} (${options.customers.length} customers, ${options.products.length} products).`,
            },
          ],
          structuredContent: options,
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
        "Create a new Stockroom order and its line items in a single atomic transaction, copying each product's current catalog price into unit_price_cents. Renders confirmation in the Order Form widget.",
      _meta: {
        ui: {
          resourceUri: "ui://widgets/order-form.html",
        },
      },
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
      const traceId = crypto.randomUUID();
      const startMs = Date.now();
      const denied = enforceScope(caller, "mcp:write");
      if (denied) {
        logToolCall({
          level: "error",
          traceId,
          orgId: caller.orgId,
          userId: caller.userId,
          tool: "create_order",
          durationMs: Date.now() - startMs,
          status: "denied",
          errorType: "ForbiddenScope",
        });
        await recordAuditLog(env, caller, {
          toolName: "create_order",
          status: "denied",
          summary: "Missing mcp:write scope",
        });
        return denied;
      }
      const limited = await enforceWriteRateLimit(env, caller);
      if (limited) return limited;
      const quotaErr = await enforcePlanQuota(env, caller, 1);
      if (quotaErr) return quotaErr;
      try {
        const created = await withSpan(
          "db.create_order",
          { orgId: caller.orgId, userId: caller.userId },
          () => createOrder(env, caller, args),
          traceId,
        );
        const eventResult = await withSpan(
          "queue.emit_order_events",
          { orgId: caller.orgId, orderId: created.orderId },
          () => emitOrderCreatedAndCheckThreshold(env, caller, created),
          traceId,
        );
        logToolCall({
          level: "info",
          traceId,
          orgId: caller.orgId,
          userId: caller.userId,
          tool: "create_order",
          durationMs: Date.now() - startMs,
          status: "ok",
        });
        await recordAuditLog(env, caller, {
          toolName: "create_order",
          status: "ok",
          summary: `Created order ${created.orderId} (${created.status}, ${created.totalCents} cents)`,
        });
        return {
          content: [
            {
              type: "text",
              text:
                `Created order ${created.orderId} for ${created.customerName} (${created.status}), ${created.items.length} line(s), total ${created.totalCents} cents.` +
                (eventResult.thresholdReached
                  ? " Monthly sales threshold reached — emitted order.created and sales.threshold_reached events (suggested next step: run generate_sales_report or get_sales_summary)."
                  : ` Emitted order.created event (${eventResult.emittedEventIds[0]}).`),
            },
          ],
          structuredContent: {
            ...created,
            events: eventResult,
          },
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
        const result = await runBusinessQuestion(env, caller, question);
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
      if (!isAdmin(caller)) {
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

  server.registerTool(
    "list_my_companies",
    {
      title: "List My Companies",
      description:
        "List all companies you belong to and show which company your current connection is scoped to. To work in another company, reconnect your MCP client.",
      inputSchema: z.object({}),
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async () => {
      const rows = await env.DB.prepare(
        `SELECT o.id AS orgId,
                o.name AS orgName,
                m.role AS role,
                COALESCE(t.tier, 'shared') AS tier
         FROM member m
         JOIN organization o ON o.id = m.organizationId
         LEFT JOIN tenants t ON t.org_id = o.id
         WHERE m.userId = ?
         ORDER BY m.createdAt ASC`,
      )
        .bind(caller.userId)
        .all<{
          orgId: string;
          orgName: string;
          role: string;
          tier: string;
        }>();

      const companies = (rows.results ?? []).map((c) => ({
        ...c,
        isActive: c.orgId === caller.orgId,
      }));
      const summary = companies
        .map(
          (c) =>
            `- ${c.orgName} (${c.role}, ${c.tier})${c.isActive ? " [active]" : ""}`,
        )
        .join("\n");

      return {
        content: [
          {
            type: "text",
            text: `Your companies (${companies.length}):\n${summary}\n\nNote: A token speaks for one company for its whole life. To work in a different company, reconnect your MCP client.`,
          },
        ],
        structuredContent: {
          activeOrgId: caller.orgId,
          companies,
        },
      };
    },
  );

  server.registerTool(
    "get_company_settings",
    {
      title: "Get Company Settings",
      description:
        "Read your current company's configuration (currency, fiscal year start month, and sales alert threshold).",
      inputSchema: z.object({}),
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async () => {
      try {
        const settings = await getCompanySettings(env, caller);
        return {
          content: [
            {
              type: "text",
              text: `Settings for ${caller.orgName} (${settings.source}): currency=${settings.currency}, fiscalYearStart=${settings.fiscalYearStart}, salesThresholdCents=${settings.salesThresholdCents}.`,
            },
          ],
          structuredContent: { ...settings },
        };
      } catch (err) {
        return toolError(safeErrorMessage(err));
      }
    },
  );

  server.registerTool(
    "update_company_settings",
    {
      title: "Update Company Settings",
      description:
        "Admin-only tool to update your company's currency, fiscal year start month (1-12), and sales alert threshold in cents.",
      inputSchema: z.object({
        currency: z
          .string()
          .trim()
          .regex(/^[A-Za-z]{3}$/, "Use a 3-letter ISO currency code (e.g. USD)")
          .describe("3-letter ISO currency code (e.g. USD, EUR, GBP)"),
        fiscalYearStart: z
          .number()
          .int()
          .min(1)
          .max(12)
          .describe("Fiscal year start month (1 to 12)"),
        salesThresholdCents: z
          .number()
          .int()
          .min(0)
          .max(1_000_000_000)
          .describe("Sales alert threshold in cents"),
      }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async (args) => {
      if (!isAdmin(caller)) {
        return toolError(
          `Forbidden (403): Only company admins can update company settings. Your current role is "${caller.role}".`,
        );
      }
      const limited = await enforceWriteRateLimit(env, caller);
      if (limited) return limited;
      try {
        const updated = await updateCompanySettings(env, caller, args);
        return {
          content: [
            {
              type: "text",
              text: `Updated settings for ${caller.orgName}: currency=${updated.currency}, fiscalYearStart=${updated.fiscalYearStart}, salesThresholdCents=${updated.salesThresholdCents}.`,
            },
          ],
          structuredContent: { ...updated },
        };
      } catch (err) {
        return toolError(safeErrorMessage(err));
      }
    },
  );

  server.registerTool(
    "invite_member",
    {
      title: "Invite Company Member",
      description:
        "Admin-only tool to invite or add a user by email to your current company with a role (member or admin).",
      inputSchema: z.object({
        email: z
          .string()
          .trim()
          .email("Valid email address required")
          .max(254)
          .describe("Email address of the person to invite"),
        role: z
          .enum(["member", "admin"])
          .default("member")
          .describe("Role inside the company"),
      }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async ({ email, role }) => {
      if (!isAdmin(caller)) {
        return toolError(
          `Forbidden (403): Only company admins can invite members. Your current role is "${caller.role}".`,
        );
      }
      const limited = await enforceWriteRateLimit(env, caller);
      if (limited) return limited;

      const normalizedEmail = email.toLowerCase();
      const existingUser = await env.DB.prepare(
        `SELECT id, name FROM user WHERE LOWER(email) = ? LIMIT 1`,
      )
        .bind(normalizedEmail)
        .first<{ id: string; name: string }>();

      if (existingUser) {
        const existingMember = await env.DB.prepare(
          `SELECT id, role FROM member WHERE organizationId = ? AND userId = ? LIMIT 1`,
        )
          .bind(caller.orgId, existingUser.id)
          .first<{ id: string; role: string }>();

        if (existingMember) {
          return toolError(
            `${normalizedEmail} is already a member of ${caller.orgName} with role "${existingMember.role}".`,
          );
        }

        const now = new Date().toISOString();
        await env.DB.prepare(
          `INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?, ?, ?, ?, ?)`,
        )
          .bind(crypto.randomUUID(), caller.orgId, existingUser.id, role, now)
          .run();

        return {
          content: [
            {
              type: "text",
              text: `Added ${normalizedEmail} to ${caller.orgName} as ${role}.`,
            },
          ],
          structuredContent: {
            status: "added",
            email: normalizedEmail,
            role,
            orgId: caller.orgId,
          },
        };
      }

      const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();
      const invitationId = crypto.randomUUID();
      await env.DB.prepare(
        `INSERT INTO invitation (id, organizationId, email, role, status, expiresAt, inviterId)
         VALUES (?, ?, ?, ?, 'pending', ?, ?)`,
      )
        .bind(invitationId, caller.orgId, normalizedEmail, role, expiresAt, caller.userId)
        .run();

      return {
        content: [
          {
            type: "text",
            text: `Created invitation ${invitationId} for ${normalizedEmail} (${role}) in ${caller.orgName}.`,
          },
        ],
        structuredContent: {
          status: "invited",
          invitationId,
          email: normalizedEmail,
          role,
          orgId: caller.orgId,
        },
      };
    },
  );

  server.registerTool(
    "remove_member",
    {
      title: "Remove Company Member",
      description:
        "Admin-only tool to remove a member by email from your current company. Their access stops on their very next request.",
      inputSchema: z.object({
        email: z
          .string()
          .trim()
          .email("Valid email address required")
          .max(254)
          .describe("Email address of the member to remove"),
      }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async ({ email }) => {
      if (!isAdmin(caller)) {
        return toolError(
          `Forbidden (403): Only company admins can remove members. Your current role is "${caller.role}".`,
        );
      }
      const limited = await enforceWriteRateLimit(env, caller);
      if (limited) return limited;

      const normalizedEmail = email.toLowerCase();
      const target = await env.DB.prepare(
        `SELECT m.id AS memberId, u.id AS userId, m.role AS role
         FROM member m
         JOIN user u ON u.id = m.userId
         WHERE m.organizationId = ? AND LOWER(u.email) = ?
         LIMIT 1`,
      )
        .bind(caller.orgId, normalizedEmail)
        .first<{ memberId: string; userId: string; role: string }>();

      if (!target) {
        return toolError(`Member "${normalizedEmail}" was not found in ${caller.orgName}.`);
      }

      if (target.userId === caller.userId) {
        return toolError("You cannot remove yourself from your own active company.");
      }

      await env.DB.prepare(
        `DELETE FROM member WHERE id = ? AND organizationId = ?`,
      )
        .bind(target.memberId, caller.orgId)
        .run();

      return {
        content: [
          {
            type: "text",
            text: `Removed ${normalizedEmail} from ${caller.orgName}. Their token will be rejected on the next call.`,
          },
        ],
        structuredContent: {
          status: "removed",
          email: normalizedEmail,
          orgId: caller.orgId,
        },
      };
    },
  );

  server.registerTool(
    "search_sales_policy",
    {
      title: "Search Sales Policy",
      description:
        "Search your company's sales policies (discounts, returns, credit terms) by meaning. Always cite the returned documentId and line in your answer, or state plainly that the policies do not cover the question when abstained is true.",
      inputSchema: z.object({
        question: z
          .string()
          .trim()
          .min(3, "Question must be at least 3 characters")
          .max(500)
          .describe("Natural-language policy question"),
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
        const result = await searchSalesPolicy(env, caller, question);
        if (result.abstained) {
          return {
            content: [
              {
                type: "text",
                text:
                  result.message ??
                  "No matching policy found. Tell the user the policies do not cover this.",
              },
            ],
            structuredContent: { ...result },
          };
        }
        const summary = result.matches
          .map(
            (m) =>
              `- [${m.documentId}:${m.line}] (similarity ${m.similarity}): ${m.content}`,
          )
          .join("\n");
        return {
          content: [
            {
              type: "text",
              text: `Matching policy passages for ${caller.orgName}:\n${summary}`,
            },
          ],
          structuredContent: { ...result },
        };
      } catch (err) {
        return toolError(safeErrorMessage(err));
      }
    },
  );

  server.registerTool(
    "find_products",
    {
      title: "Find Products by Meaning",
      description:
        "Search your company's product catalog by meaning (e.g. 'something for keeping vaccines cold'). Cite matching product names and IDs.",
      inputSchema: z.object({
        query: z
          .string()
          .trim()
          .min(2, "Query must be at least 2 characters")
          .max(300)
          .describe("Natural-language description of what you are looking for"),
        limit: z
          .number()
          .int()
          .min(1)
          .max(10)
          .default(5)
          .describe("Maximum number of products to return"),
      }),
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ query, limit }) => {
      try {
        const result = await findProductsByMeaning(env, caller, query, limit);
        const summary =
          result.count === 0
            ? "No matching products found for your company."
            : result.products
                .map(
                  (p) =>
                    `- ${p.name} (${p.productId}, ${p.catalogPriceCents} cents, similarity ${p.similarity}): ${p.description ?? ""}`,
                )
                .join("\n");
        return {
          content: [{ type: "text", text: summary }],
          structuredContent: { ...result },
        };
      } catch (err) {
        return toolError(safeErrorMessage(err));
      }
    },
  );

  server.registerTool(
    "add_policy_document",
    {
      title: "Add Policy Document",
      description:
        "Admin-only tool to add or replace a company policy document. Splits the text into one passage per non-empty line, embeds each passage, and stores it under your company.",
      inputSchema: z.object({
        documentId: z
          .string()
          .trim()
          .min(1)
          .max(80)
          .regex(/^[a-zA-Z0-9._-]+$/, "Use letters, numbers, '.', '_' or '-'")
          .describe("Document filename/ID (e.g. 'discount-policy.md')"),
        title: z
          .string()
          .trim()
          .min(1)
          .max(120)
          .describe("Human-readable document title"),
        content: z
          .string()
          .trim()
          .min(5)
          .max(10000)
          .describe("Policy rules, one rule per line"),
      }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async (args) => {
      if (!isAdmin(caller)) {
        return toolError(
          `Forbidden (403): Only company admins can add or update policy documents. Your current role is "${caller.role}".`,
        );
      }
      const limited = await enforceWriteRateLimit(env, caller);
      if (limited) return limited;
      try {
        const saved = await addPolicyDocument(env, caller, args);
        return {
          content: [
            {
              type: "text",
              text: `Saved ${saved.documentId} (${saved.passageCount} passages) for ${caller.orgName}.`,
            },
          ],
          structuredContent: { ...saved },
        };
      } catch (err) {
        return toolError(safeErrorMessage(err));
      }
    },
  );

  server.registerTool(
    "update_company_playbook",
    {
      title: "Update Company Playbook",
      description:
        "Admin-only tool to update your company's sales target, product terms, and sign-off steps stored in Neon and served in the company-playbook skill.",
      inputSchema: z.object({
        monthlyTargetCents: z
          .number()
          .int()
          .min(0)
          .max(100_000_000_000)
          .describe("Monthly revenue target in cents"),
        productTerms: z
          .string()
          .trim()
          .min(3)
          .max(500)
          .describe("Short product/pricing terms summary (max 500 chars)"),
        signoffSteps: z
          .string()
          .trim()
          .min(3)
          .max(500)
          .describe("Short discount/order sign-off steps (max 500 chars)"),
      }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async (args) => {
      if (!isAdmin(caller)) {
        return toolError(
          `Forbidden (403): Only company admins can update the company playbook. Your current role is "${caller.role}".`,
        );
      }
      const limited = await enforceWriteRateLimit(env, caller);
      if (limited) return limited;
      try {
        const updated = await updateCompanyPlaybook(env, caller, args);
        return {
          content: [
            {
              type: "text",
              text: `Updated company playbook for ${caller.orgName} to v${updated.version}.0.0 (target: ${updated.monthlyTargetCents} cents).`,
            },
          ],
          structuredContent: { ...updated },
        };
      } catch (err) {
        return toolError(safeErrorMessage(err));
      }
    },
  );

  server.registerTool(
    "add_to_draft",
    {
      title: "Add to Draft Order",
      description:
        "Add a customer, status, or line items to your per-user draft order stored in a Durable Object. Drafts persist across messages and auto-expire after 24 hours.",
      inputSchema: z.object({
        customerId: z
          .string()
          .trim()
          .min(1)
          .max(64)
          .optional()
          .describe("Customer ID for the draft order (e.g. 'cust-1')"),
        status: z
          .enum(["pending", "fulfilled"])
          .optional()
          .describe("Order status when submitted"),
        items: z
          .array(
            z.object({
              productId: z.string().trim().min(1).max(64),
              quantity: z.number().int().min(1).max(10000),
            }),
          )
          .max(20)
          .optional()
          .describe("Line items to add to the draft"),
      }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async (args) => {
      const limited = await enforceWriteRateLimit(env, caller);
      if (limited) return limited;
      const draft = await getUserStateStub(env, caller).addToDraft(args);
      return {
        content: [
          {
            type: "text",
            text: `Updated draft order (customer: ${draft.customerId ?? "not set"}, status: ${draft.status}, ${draft.items.length} product line(s)).`,
          },
        ],
        structuredContent: { orgId: caller.orgId, draft },
      };
    },
  );

  server.registerTool(
    "view_draft",
    {
      title: "View Draft Order",
      description:
        "Inspect your current per-user draft order stored in your Durable Object.",
      inputSchema: z.object({}),
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async () => {
      const draft = await getUserStateStub(env, caller).viewDraft();
      if (!draft) {
        return {
          content: [{ type: "text", text: "You have no active draft order." }],
          structuredContent: { orgId: caller.orgId, draft: null },
        };
      }
      return {
        content: [
          {
            type: "text",
            text: `Draft order for ${caller.orgName}: customer=${draft.customerId ?? "not set"}, status=${draft.status}, items=${JSON.stringify(draft.items)}`,
          },
        ],
        structuredContent: { orgId: caller.orgId, draft },
      };
    },
  );

  server.registerTool(
    "clear_draft",
    {
      title: "Clear Draft Order",
      description: "Discard your current per-user draft order.",
      inputSchema: z.object({}),
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async () => {
      const limited = await enforceWriteRateLimit(env, caller);
      if (limited) return limited;
      const res = await getUserStateStub(env, caller).clearDraft();
      return {
        content: [
          {
            type: "text",
            text: res.cleared
              ? "Cleared your draft order."
              : "No active draft order to clear.",
          },
        ],
        structuredContent: { orgId: caller.orgId, ...res },
      };
    },
  );

  server.registerTool(
    "submit_draft",
    {
      title: "Submit Draft Order",
      description:
        "Validate your current per-user draft order, save it to Neon via create_order, and clear the draft only after it succeeds.",
      _meta: {
        ui: {
          resourceUri: "ui://widgets/order-form.html",
        },
      },
      inputSchema: z.object({}),
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async () => {
      const limited = await enforceWriteRateLimit(env, caller);
      if (limited) return limited;

      const stub = getUserStateStub(env, caller);
      const draft = await stub.viewDraft();
      if (!draft || !draft.customerId || draft.items.length === 0) {
        return toolError(
          "Your draft order is incomplete. Set a customerId and at least one item with add_to_draft before submitting.",
        );
      }

      try {
        const created = await createOrder(env, caller, {
          customerId: draft.customerId,
          status: draft.status,
          items: draft.items,
        });
        await stub.clearDraft();
        const eventResult = await emitOrderCreatedAndCheckThreshold(
          env,
          caller,
          created,
        );
        return {
          content: [
            {
              type: "text",
              text:
                `Submitted draft as order ${created.orderId} for ${created.customerName} (${created.status}), total ${created.totalCents} cents. Draft cleared.` +
                (eventResult.thresholdReached
                  ? " Monthly sales threshold reached — emitted order.created and sales.threshold_reached events."
                  : ` Emitted order.created event (${eventResult.emittedEventIds[0]}).`),
            },
          ],
          structuredContent: {
            ...created,
            events: eventResult,
          },
        };
      } catch (err) {
        return toolError(safeErrorMessage(err));
      }
    },
  );

  server.registerTool(
    "bulk_import_orders",
    {
      title: "Bulk Import Orders (CSV)",
      description:
        "Queue a CSV of orders (columns: customer_id,product_id,quantity,status) for background processing via Cloudflare Queues. Returns an importId immediately.",
      inputSchema: z.object({
        csvText: z
          .string()
          .trim()
          .min(10, "CSV text is required")
          .max(102400, "CSV exceeds 100 KiB limit")
          .describe("CSV text with header row: customer_id,product_id,quantity,status"),
      }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async ({ csvText }) => {
      const limited = await enforceWriteRateLimit(env, caller);
      if (limited) return limited;
      try {
        const queued = await enqueueOrderImport(env, caller, csvText);
        return {
          content: [
            {
              type: "text",
              text: `Queued bulk import ${queued.importId} (${queued.totalRows} rows in ${queued.batchCount} batch(es)). Check progress with get_import_status.`,
            },
          ],
          structuredContent: queued,
        };
      } catch (err) {
        return toolError(safeErrorMessage(err));
      }
    },
  );

  server.registerTool(
    "get_import_status",
    {
      title: "Get Bulk Import Status",
      description:
        "Check the progress and row-level failures of one of your queued bulk order imports.",
      inputSchema: z.object({
        importId: z
          .string()
          .trim()
          .min(4)
          .max(64)
          .describe("Import ID returned by bulk_import_orders"),
      }),
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ importId }) => {
      try {
        const status = await getImportStatus(env, caller, importId);
        const failSummary =
          status.failures.length > 0
            ? `\nFailures (showing up to 20):\n${status.failures.map((f) => `- Row ${f.rowNumber}: ${f.reason}`).join("\n")}`
            : "";
        return {
          content: [
            {
              type: "text",
              text: `Import ${status.importId}: status=${status.status}, processed=${status.processedRows}/${status.totalRows}, failed=${status.failedRows}${status.refusedReason ? `, refusedReason=${status.refusedReason}` : ""}${failSummary}`,
            },
          ],
          structuredContent: status,
        };
      } catch (err) {
        return toolError(safeErrorMessage(err));
      }
    },
  );

  server.registerTool(
    "generate_sales_report",
    {
      title: "Generate Sales Report (Task)",
      description:
        "Start a long-running sales report task backed by a Cloudflare Workflow. Returns a taskId handle immediately; clients poll with tasks/get (or fallback get_report_status). Reports > 1 year pause in input_required for confirmation.",
      _meta: {
        ui: {
          resourceUri: "ui://widgets/task-status.html",
        },
        taskSupport: "optional",
      },
      inputSchema: z.object({
        periodLabel: z.string().trim().min(2).max(64).default("FY 2026"),
        fromDate: z
          .string()
          .regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD format")
          .default("2026-01-01"),
        toDate: z
          .string()
          .regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD format")
          .default("2026-12-31"),
      }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async (args) => {
      const limited = await enforceWriteRateLimit(env, caller);
      if (limited) return limited;
      try {
        const started = await startSalesReport(env, caller, args);
        return {
          content: [
            {
              type: "text",
              text:
                started.status === "input_required"
                  ? `Task ${started.taskId} requires confirmation: ${started.inputPrompt?.message}`
                  : `Started report task ${started.taskId} (${started.periodLabel}). Poll via tasks/get or get_report_status.`,
            },
          ],
          structuredContent: started,
        };
      } catch (err) {
        return toolError(safeErrorMessage(err));
      }
    },
  );

  server.registerTool(
    "start_sales_report",
    {
      title: "Start Sales Report Workflow",
      description:
        "Fallback tool to start a durable Cloudflare Workflow sales report. Returns a runId immediately.",
      _meta: {
        ui: {
          resourceUri: "ui://widgets/task-status.html",
        },
      },
      inputSchema: z.object({
        periodLabel: z
          .string()
          .trim()
          .min(2)
          .max(64)
          .default("FY 2026")
          .describe("Label for the report period (e.g. 'FY 2026' or 'Q4 2026')"),
        fromDate: z
          .string()
          .regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD format")
          .default("2026-01-01")
          .describe("Start date (YYYY-MM-DD)"),
        toDate: z
          .string()
          .regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD format")
          .default("2026-12-31")
          .describe("End date (YYYY-MM-DD)"),
      }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async (args) => {
      const limited = await enforceWriteRateLimit(env, caller);
      if (limited) return limited;
      try {
        const started = await startSalesReport(env, caller, args);
        return {
          content: [
            {
              type: "text",
              text: `Started sales report Workflow ${started.runId} (${started.periodLabel}). Check progress with get_report_status.`,
            },
          ],
          structuredContent: started,
        };
      } catch (err) {
        return toolError(safeErrorMessage(err));
      }
    },
  );

  server.registerTool(
    "get_report_status",
    {
      title: "Get Sales Report Status",
      description:
        "Check the current step and summary of a durable sales report Workflow run for your company.",
      _meta: {
        ui: {
          resourceUri: "ui://widgets/task-status.html",
        },
      },
      inputSchema: z.object({
        runId: z
          .string()
          .trim()
          .min(4)
          .max(64)
          .describe("Run ID returned by start_sales_report"),
      }),
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ runId }) => {
      try {
        const report = await getReportStatus(env, caller, runId);
        return {
          content: [
            {
              type: "text",
              text: `Report ${report.runId} (${report.periodLabel}): status=${report.status}, step=${report.currentStep}${report.refusedReason ? `, refusedReason=${report.refusedReason}` : ""}${report.summary ? `, orders=${report.summary.orderCount}, revenueCents=${report.summary.totalRevenueCents}` : ""}`,
            },
          ],
          structuredContent: report,
        };
      } catch (err) {
        return toolError(safeErrorMessage(err));
      }
    },
  );

  server.registerTool(
    "approve_report",
    {
      title: "Approve Sales Report",
      description:
        "Admin-only tool to approve a sales report that is awaiting_approval, sending the approval event to resume and publish the Workflow.",
      inputSchema: z.object({
        runId: z
          .string()
          .trim()
          .min(4)
          .max(64)
          .describe("Run ID of the report awaiting approval"),
      }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ runId }) => {
      if (!isAdmin(caller)) {
        return toolError(
          `Forbidden (403): Only company admins can approve sales reports. Your current role is "${caller.role}".`,
        );
      }
      const limited = await enforceWriteRateLimit(env, caller);
      if (limited) return limited;
      try {
        const res = await approveReport(env, caller, runId);
        return {
          content: [
            {
              type: "text",
              text: `Approval event sent for report ${res.runId} (${res.status}). Check get_report_status to confirm publication.`,
            },
          ],
          structuredContent: res,
        };
      } catch (err) {
        return toolError(safeErrorMessage(err));
      }
    },
  );

  server.registerTool(
    "subscribe_events",
    {
      title: "Subscribe to Events",
      description:
        "Subscribe your user session in this company to Stockroom MCP events (order.created or sales.threshold_reached) via poll, push, or webhook delivery.",
      inputSchema: z.object({
        eventName: z
          .enum(["order.created", "sales.threshold_reached"])
          .describe("Event type to subscribe to"),
        delivery: z
          .enum(["poll", "push", "webhook"])
          .default("poll")
          .describe("Delivery mode: poll (default), push, or webhook"),
        webhookUrl: z
          .string()
          .url()
          .optional()
          .describe("Required HTTPS callback URL when delivery is 'webhook'"),
        filter: z
          .object({
            status: z.enum(["pending", "fulfilled"]).optional(),
            minTotalCents: z.number().int().min(0).optional(),
            month: z
              .string()
              .regex(/^\d{4}-\d{2}$/, "Use YYYY-MM format")
              .optional(),
          })
          .optional()
          .describe("Optional event filter"),
      }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async (args) => {
      try {
        const sub = await subscribeForCaller(env, caller, args);
        return {
          content: [
            {
              type: "text",
              text: `Subscribed to ${sub.eventName} (${sub.delivery}) with subscriptionId ${sub.subscriptionId}.`,
            },
          ],
          structuredContent: sub,
        };
      } catch (err) {
        return toolError(safeErrorMessage(err));
      }
    },
  );

  server.registerTool(
    "unsubscribe_events",
    {
      title: "Unsubscribe from Events",
      description: "Remove an active Stockroom event subscription by subscriptionId.",
      inputSchema: z.object({
        subscriptionId: z
          .string()
          .trim()
          .min(4)
          .max(64)
          .describe("Subscription ID returned by subscribe_events"),
      }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ subscriptionId }) => {
      try {
        const res = await unsubscribeForCaller(env, caller, subscriptionId);
        return {
          content: [
            {
              type: "text",
              text: res.unsubscribed
                ? `Unsubscribed ${res.subscriptionId}.`
                : `Subscription ${res.subscriptionId} was not found.`,
            },
          ],
          structuredContent: res,
        };
      } catch (err) {
        return toolError(safeErrorMessage(err));
      }
    },
  );

  server.registerTool(
    "list_recent_events",
    {
      title: "List Recent Events",
      description:
        "Fallback tool returning recent Stockroom events (order.created, sales.threshold_reached) for your company when the client does not yet support io.modelcontextprotocol/events.",
      inputSchema: z.object({
        eventName: z
          .enum(["order.created", "sales.threshold_reached"])
          .optional()
          .describe("Optional event name filter"),
        cursor: z
          .string()
          .trim()
          .min(1)
          .max(64)
          .optional()
          .describe("Optional cursor from a previous list_recent_events or events/poll call"),
        limit: z
          .number()
          .int()
          .min(1)
          .max(50)
          .default(10)
          .describe("Maximum number of events to return (1 to 50)"),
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
        const res = await pollEventsForCaller(env, caller, args);
        const summary =
          res.events.length === 0
            ? "No recent events found. Subscribe with subscribe_events and create an order to trigger order.created or sales.threshold_reached."
            : res.events
                .map((e) => {
                  const hint = e.suggestedAction
                    ? ` -> Suggested next step: ${e.suggestedAction.tool} (${e.suggestedAction.reason})`
                    : "";
                  return `- [${e.eventId}] ${e.name} @ ${e.occurredAt}: ${JSON.stringify(e.data)}${hint}`;
                })
                .join("\n");

        return {
          content: [{ type: "text", text: summary }],
          structuredContent: {
            ...res,
            extension: "io.modelcontextprotocol/events",
            clientSupportNote:
              "Fallback polling tool for clients without native io.modelcontextprotocol/events support.",
          },
        };
      } catch (err) {
        return toolError(safeErrorMessage(err));
      }
    },
  );

  server.registerTool(
    "cancel_order",
    {
      title: "Cancel Order",
      description:
        "Destructive action: cancel a Stockroom order in your company. First call returns an input_required form-mode elicitation (and sealed confirmationToken fallback) asking the user to type the orderId to confirm.",
      inputSchema: z.object({
        orderId: z
          .string()
          .trim()
          .min(3)
          .max(64)
          .describe("Order ID to cancel (e.g. 'ord-1234abcd')"),
        confirmText: z
          .string()
          .trim()
          .max(64)
          .optional()
          .describe("Must match orderId on the confirmation retry"),
        confirmationToken: z
          .string()
          .trim()
          .max(1024)
          .optional()
          .describe("Sealed requestState / confirmationToken returned by the first call"),
      }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async (args) => {
      const denied = enforceScope(caller, "mcp:write");
      if (denied) {
        await recordAuditLog(env, caller, {
          toolName: "cancel_order",
          status: "denied",
          summary: `Missing mcp:write scope for ${args.orderId}`,
        });
        return denied;
      }
      const limited = await enforceWriteRateLimit(env, caller);
      if (limited) return limited;

      if (!args.confirmationToken) {
        const requestState = await sealRequestState(
          env,
          caller,
          "cancel_order",
          { orderId: args.orderId },
        );
        await recordAuditLog(env, caller, {
          toolName: "cancel_order",
          status: "confirmation_required",
          summary: `Issued confirmation challenge for ${args.orderId}`,
        });
        return {
          content: [
            {
              type: "text" as const,
              text:
                `Confirmation required to cancel order ${args.orderId}. ` +
                `Type "${args.orderId}" as confirmText and pass the confirmationToken (requestState) to proceed.`,
            },
          ],
          structuredContent: {
            status: "input_required",
            requestState,
            confirmationToken: requestState,
            elicitation: {
              mode: "form",
              message: `This will permanently mark order ${args.orderId} as cancelled. Type "${args.orderId}" to confirm.`,
              requestedSchema: {
                type: "object",
                properties: {
                  confirmText: {
                    type: "string",
                    title: `Type ${args.orderId} to confirm`,
                  },
                },
                required: ["confirmText"],
              },
            },
          },
        };
      }

      try {
        await verifyRequestState(
          env,
          caller,
          "cancel_order",
          { orderId: args.orderId },
          args.confirmationToken,
        );
        if (args.confirmText !== args.orderId) {
          throw new DomainError(
            `Confirmation refused: confirmText must exactly match "${args.orderId}".`,
          );
        }

        const cancelled = await cancelOrder(env, caller, args.orderId);
        await recordAuditLog(env, caller, {
          toolName: "cancel_order",
          status: "ok",
          summary: `Cancelled order ${cancelled.orderId} (was ${cancelled.previousStatus})`,
        });
        return {
          content: [
            {
              type: "text" as const,
              text: `Cancelled order ${cancelled.orderId} (previous status: ${cancelled.previousStatus}).`,
            },
          ],
          structuredContent: cancelled,
        };
      } catch (err) {
        await recordAuditLog(env, caller, {
          toolName: "cancel_order",
          status: "error",
          summary: safeErrorMessage(err),
        });
        return toolError(safeErrorMessage(err));
      }
    },
  );

  server.registerTool(
    "list_audit_logs",
    {
      title: "List Audit Logs",
      description:
        "Admin-only tool returning recent security and tool-call audit log entries for your company (never secrets or full PII).",
      inputSchema: z.object({
        limit: z.number().int().min(1).max(50).default(20),
      }),
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ limit }) => {
      const denied = enforceScope(caller, "mcp:admin");
      if (denied) {
        await recordAuditLog(env, caller, {
          toolName: "list_audit_logs",
          status: "denied",
          summary: `Role ${caller.role} denied access to audit logs`,
        });
        return denied;
      }
      try {
        const rows = await listAuditLogs(env, caller, limit);
        const safeRows = rows.map((r) => ({
          ...r,
          summary: sanitizeUntrustedData(r.summary, 300),
        }));
        return {
          content: [
            {
              type: "text" as const,
              text:
                safeRows.length === 0
                  ? "No audit log entries recorded yet."
                  : safeRows
                      .map(
                        (r) =>
                          `- [${r.created_at}] ${r.tool_name} (${r.status}) by ${r.user_id}: ${r.summary}`,
                      )
                      .join("\n"),
            },
          ],
          structuredContent: {
            untrustedData: true,
            entries: safeRows,
          },
        };
      } catch (err) {
        return toolError(safeErrorMessage(err));
      }
    },
  );

  server.registerTool(
    "get_my_plan",
    {
      title: "Get My Plan & Usage",
      description:
        "Show your company's current Stockroom subscription plan (free, pro, or team), monthly usage vs. limit, and remaining quota, rendered in the Plan & Usage widget.",
      _meta: {
        ui: {
          resourceUri: "ui://widgets/plan-widget.html",
        },
      },
      inputSchema: z.object({}),
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async () => {
      try {
        const plan = await getCompanyPlan(env, caller);
        return {
          content: [
            {
              type: "text" as const,
              text: `${plan.orgName} is on the ${plan.planName} plan (${plan.status}): ${plan.monthlyUsed}/${plan.monthlyLimit} calls used in ${plan.periodMonth} (${plan.monthlyRemaining} remaining).`,
            },
          ],
          structuredContent: plan,
        };
      } catch (err) {
        return toolError(safeErrorMessage(err));
      }
    },
  );

  server.registerTool(
    "upgrade_plan",
    {
      title: "Upgrade Company Plan",
      description:
        "Admin/owner-only tool to upgrade your company's Stockroom plan (pro or team) via Stripe Checkout in test mode. Returns a URL-mode elicitation (and fallback checkoutUrl) that opens Stripe outside the chat.",
      inputSchema: z.object({
        planId: z
          .enum(["pro", "team"])
          .describe("Target paid plan: 'pro' ($29/mo, 2,000 calls) or 'team' ($99/mo, 15,000 calls)"),
      }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: true,
      },
    },
    async ({ planId }) => {
      const denied = enforceScope(caller, "mcp:admin");
      if (denied) {
        await recordAuditLog(env, caller, {
          toolName: "upgrade_plan",
          status: "denied",
          summary: `Non-admin role ${caller.role} attempted plan upgrade`,
        });
        return denied;
      }
      try {
        const baseUrl =
          (env as unknown as Record<string, string | undefined>).BETTER_AUTH_URL ||
          "https://learn-mcp-step-20.uabdm.workers.dev";
        const session = await createCheckoutSessionForCompany(
          env,
          caller,
          planId,
          baseUrl,
        );
        await recordAuditLog(env, caller, {
          toolName: "upgrade_plan",
          status: "confirmation_required",
          summary: `Created Stripe Checkout session ${session.sessionId} for ${planId}`,
        });
        return {
          content: [
            {
              type: "text" as const,
              text:
                `To upgrade ${caller.orgName} to the ${planId} plan ($${(session.priceCents / 100).toFixed(2)}/mo), complete payment on Stripe Checkout:\n${session.checkoutUrl}\n\n` +
                `Your plan updates automatically once Stripe confirms payment via webhook.`,
            },
          ],
          structuredContent: {
            status: "input_required",
            sessionId: session.sessionId,
            checkoutUrl: session.checkoutUrl,
            planId: session.planId,
            elicitation: {
              mode: "url",
              url: session.checkoutUrl,
              message: `Complete your ${planId} plan upgrade ($${(session.priceCents / 100).toFixed(2)}/mo) on Stripe Checkout.`,
            },
          },
        };
      } catch (err) {
        return toolError(safeErrorMessage(err));
      }
    },
  );

  server.registerTool(
    "get_inventory_dashboard",
    {
      title: "Get Inventory KPI Dashboard",
      description:
        "Show Stockroom Inventory KPIs (total stock value, SKU count, low-stock alerts, pending purchase orders), rendered in the Inventory KPI Dashboard widget.",
      _meta: { ui: { resourceUri: "ui://widgets/inventory-kpi.html" } },
      inputSchema: z.object({}),
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async () => {
      const quotaErr = await enforcePlanQuota(env, caller, 1);
      if (quotaErr) return quotaErr;
      try {
        const dash = await getInventoryDashboard(env, caller);
        return {
          content: [
            {
              type: "text" as const,
              text: `${dash.orgName} Inventory: ${dash.totalSkus} SKUs, stock value $${(dash.totalStockValueCents / 100).toFixed(2)}, ${dash.lowStockCount} low-stock item(s), ${dash.pendingApprovalPOs} PO(s) pending approval.`,
            },
          ],
          structuredContent: dash,
        };
      } catch (err) {
        return toolError(safeErrorMessage(err));
      }
    },
  );

  server.registerTool(
    "list_stock_levels",
    {
      title: "List Stock Levels",
      description:
        "List inventory items, on-hand quantities, reorder points, and suppliers for your company, rendered in the Stock Levels Table widget.",
      _meta: { ui: { resourceUri: "ui://widgets/stock-table.html" } },
      inputSchema: z.object({
        lowStockOnly: z.boolean().optional().describe("Only show items at or below reorder_point"),
        supplierId: z.string().trim().max(64).optional(),
        search: z.string().trim().max(100).optional(),
      }),
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async (args) => {
      const quotaErr = await enforcePlanQuota(env, caller, 1);
      if (quotaErr) return quotaErr;
      try {
        const res = await listStockLevels(env, caller, args);
        return {
          content: [
            {
              type: "text" as const,
              text: res.items.map((i) => `- ${i.sku} (${i.name}): ${i.on_hand_qty} on hand (reorder at ${i.reorder_point})`).join("\n") || "No matching inventory items.",
            },
          ],
          structuredContent: res,
        };
      } catch (err) {
        return toolError(safeErrorMessage(err));
      }
    },
  );

  server.registerTool(
    "adjust_stock",
    {
      title: "Adjust Stock Level",
      description: "Record an inventory adjustment (positive or negative deltaQty) with a reason and immutable stock movement.",
      inputSchema: z.object({
        sku: z.string().trim().min(2).max(64),
        deltaQty: z.number().int().refine((n) => n !== 0, "deltaQty cannot be 0"),
        reason: z.string().trim().min(2).max(200),
        referenceId: z.string().trim().max(64).optional(),
      }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async (args) => {
      const denied = enforceScope(caller, "mcp:write");
      if (denied) return denied;
      const limited = await enforceWriteRateLimit(env, caller);
      if (limited) return limited;
      try {
        const res = await adjustStock(env, caller, args);
        await recordAuditLog(env, caller, {
          toolName: "adjust_stock",
          status: "ok",
          summary: `Adjusted ${res.sku} from ${res.previousQty} to ${res.newQty}`,
        });
        return {
          content: [
            {
              type: "text" as const,
              text: `Adjusted ${res.name} (${res.sku}): ${res.previousQty} -> ${res.newQty}${res.isLowStock ? " (LOW STOCK ALERT)" : ""}.`,
            },
          ],
          structuredContent: res,
        };
      } catch (err) {
        return toolError(safeErrorMessage(err));
      }
    },
  );

  server.registerTool(
    "list_suppliers",
    {
      title: "List Suppliers",
      description: "List approved wholesale suppliers, lead times, and payment terms for your company.",
      inputSchema: z.object({}),
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async () => {
      try {
        const res = await listSuppliers(env, caller);
        return {
          content: [
            {
              type: "text" as const,
              text: res.suppliers.map((s) => `- ${s.supplier_id}: ${s.name} (${s.lead_time_days}d lead, ${s.payment_terms})`).join("\n"),
            },
          ],
          structuredContent: res,
        };
      } catch (err) {
        return toolError(safeErrorMessage(err));
      }
    },
  );

  server.registerTool(
    "list_purchase_orders",
    {
      title: "List Purchase Orders",
      description: "List purchase orders for your company with status and total cost, rendered in the Purchase Orders widget.",
      _meta: { ui: { resourceUri: "ui://widgets/po-list.html" } },
      inputSchema: z.object({
        status: z.enum(["draft", "pending_approval", "approved", "received", "cancelled"]).optional(),
        supplierId: z.string().trim().max(64).optional(),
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
        const res = await listPurchaseOrders(env, caller, args);
        return {
          content: [
            {
              type: "text" as const,
              text: res.purchaseOrders.map((p) => `- ${p.po_id} (${p.status}) ${p.supplier_name}: $${(p.total_cost_cents / 100).toFixed(2)}`).join("\n") || "No purchase orders found.",
            },
          ],
          structuredContent: { ...res, untrustedData: true },
        };
      } catch (err) {
        return toolError(safeErrorMessage(err));
      }
    },
  );

  server.registerTool(
    "create_purchase_order",
    {
      title: "Create Purchase Order",
      description: "Create a new purchase order (pending_approval) for a supplier in your company.",
      _meta: { ui: { resourceUri: "ui://widgets/po-list.html" } },
      inputSchema: z.object({
        supplierId: z.string().trim().min(2).max(64),
        items: z.array(z.object({
          sku: z.string().trim().min(2).max(64),
          quantity: z.number().int().min(1).max(10000),
        })).min(1).max(20),
        note: z.string().trim().max(300).optional(),
      }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async (args) => {
      const denied = enforceScope(caller, "mcp:write");
      if (denied) return denied;
      const limited = await enforceWriteRateLimit(env, caller);
      if (limited) return limited;
      try {
        const res = await createPurchaseOrder(env, caller, args);
        await recordAuditLog(env, caller, {
          toolName: "create_purchase_order",
          status: "ok",
          summary: `Created PO ${res.poId} for ${res.supplierName} (${res.totalCostCents} cents)`,
        });
        return {
          content: [
            {
              type: "text" as const,
              text: `Created purchase order ${res.poId} for ${res.supplierName} (${res.status}), total $${(res.totalCostCents / 100).toFixed(2)}.`,
            },
          ],
          structuredContent: { ...res, untrustedData: true },
        };
      } catch (err) {
        return toolError(safeErrorMessage(err));
      }
    },
  );

  server.registerTool(
    "approve_purchase_order",
    {
      title: "Approve Purchase Order",
      description: "Manager/admin-only tool to approve a pending_approval purchase order.",
      inputSchema: z.object({
        poId: z.string().trim().min(3).max(64),
      }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ poId }) => {
      const denied = enforceScope(caller, "mcp:admin");
      if (denied) return denied;
      try {
        const res = await approvePurchaseOrder(env, caller, poId);
        await recordAuditLog(env, caller, {
          toolName: "approve_purchase_order",
          status: "ok",
          summary: `Approved PO ${res.poId}`,
        });
        return {
          content: [{ type: "text" as const, text: `Approved purchase order ${res.poId}.` }],
          structuredContent: res,
        };
      } catch (err) {
        return toolError(safeErrorMessage(err));
      }
    },
  );

  server.registerTool(
    "receive_purchase_order",
    {
      title: "Receive Purchase Order",
      description: "Mark an approved purchase order as received and increment inventory on-hand quantities atomically.",
      inputSchema: z.object({
        poId: z.string().trim().min(3).max(64),
      }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async ({ poId }) => {
      const denied = enforceScope(caller, "mcp:write");
      if (denied) return denied;
      try {
        const res = await receivePurchaseOrder(env, caller, poId);
        await recordAuditLog(env, caller, {
          toolName: "receive_purchase_order",
          status: "ok",
          summary: `Received PO ${res.poId} (${res.itemsReceived} lines)`,
        });
        return {
          content: [{ type: "text" as const, text: `Received purchase order ${res.poId} (${res.itemsReceived} line item(s) added to stock).` }],
          structuredContent: res,
        };
      } catch (err) {
        return toolError(safeErrorMessage(err));
      }
    },
  );

  server.registerTool(
    "cancel_purchase_order",
    {
      title: "Cancel Purchase Order",
      description:
        "Destructive action: cancel a purchase order. First call returns input_required form-mode elicitation + sealed confirmationToken asking to type poId.",
      inputSchema: z.object({
        poId: z.string().trim().min(3).max(64),
        confirmText: z.string().trim().max(64).optional(),
        confirmationToken: z.string().trim().max(1024).optional(),
      }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async (args) => {
      const denied = enforceScope(caller, "mcp:write");
      if (denied) return denied;
      if (!args.confirmationToken) {
        const requestState = await sealRequestState(env, caller, "cancel_purchase_order", { poId: args.poId });
        return {
          content: [{ type: "text" as const, text: `Confirmation required to cancel PO ${args.poId}. Type "${args.poId}" as confirmText with confirmationToken.` }],
          structuredContent: {
            status: "input_required",
            requestState,
            confirmationToken: requestState,
            elicitation: {
              mode: "form",
              message: `Cancel purchase order ${args.poId}? Type "${args.poId}" to confirm.`,
              requestedSchema: {
                type: "object",
                properties: { confirmText: { type: "string", title: `Type ${args.poId}` } },
                required: ["confirmText"],
              },
            },
          },
        };
      }
      try {
        await verifyRequestState(env, caller, "cancel_purchase_order", { poId: args.poId }, args.confirmationToken);
        if (args.confirmText !== args.poId) {
          throw new DomainError(`Confirmation refused: confirmText must exactly match "${args.poId}".`);
        }
        const res = await cancelPurchaseOrder(env, caller, args.poId);
        return {
          content: [{ type: "text" as const, text: `Cancelled purchase order ${res.poId}.` }],
          structuredContent: res,
        };
      } catch (err) {
        return toolError(safeErrorMessage(err));
      }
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

    if (url.pathname === "/webhooks/stripe" && request.method === "POST") {
      const rawBody = await request.text();
      const sigHeader = request.headers.get("Stripe-Signature");
      const webhookSecret =
        (envArg as unknown as Record<string, string | undefined>)
          .STRIPE_WEBHOOK_SECRET || "";
      const valid = await verifyStripeSignature(
        rawBody,
        sigHeader,
        webhookSecret,
      );
      if (!valid) {
        return Response.json(
          { error: "Invalid Stripe webhook signature" },
          { status: 400 },
        );
      }
      const event = JSON.parse(rawBody) as StripeWebhookEvent;
      const outcome = await processStripeWebhookEvent(envArg, event);
      return Response.json({ received: true, ...outcome });
    }

    if (url.pathname === "/billing/success") {
      return new Response(
        "<h1>Payment received!</h1><p>Your Stockroom plan will update via Stripe webhook. You can return to Claude or ChatGPT now.</p>",
        { headers: { "Content-Type": "text/html; charset=utf-8" } },
      );
    }

    if (url.pathname === "/billing/cancel") {
      return new Response(
        "<h1>Upgrade cancelled</h1><p>No changes were made to your Stockroom plan.</p>",
        { headers: { "Content-Type": "text/html; charset=utf-8" } },
      );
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

      if (request.method === "POST") {
        const cloned = request.clone();
        const body = (await cloned.json().catch(() => null)) as {
          id?: string | number | null;
          method?: string;
          params?: {
            name?: string;
            uri?: string;
            taskId?: string;
            input?: { confirm?: boolean };
            eventName?: "order.created" | "sales.threshold_reached";
            delivery?: "poll" | "push" | "webhook";
            webhookUrl?: string;
            filter?: {
              status?: "pending" | "fulfilled";
              minTotalCents?: number;
              month?: string;
            };
            subscriptionId?: string;
            cursor?: string;
            limit?: number;
          };
        } | null;

        if (body?.method === "events/list") {
          return withCors(
            Response.json({
              jsonrpc: "2.0",
              id: body.id ?? null,
              result: listEventDefinitions(),
            }),
          );
        }

        if (body?.method === "events/subscribe") {
          try {
            const sub = await subscribeForCaller(envArg, caller, {
              eventName: body.params?.eventName ?? "order.created",
              delivery: body.params?.delivery,
              webhookUrl: body.params?.webhookUrl,
              filter: body.params?.filter,
            });
            return withCors(
              Response.json({
                jsonrpc: "2.0",
                id: body.id ?? null,
                result: { subscription: sub },
              }),
            );
          } catch (err) {
            return withCors(
              Response.json({
                jsonrpc: "2.0",
                id: body.id ?? null,
                error: { code: -32602, message: safeErrorMessage(err) },
              }),
            );
          }
        }

        if (body?.method === "events/unsubscribe") {
          const res = await unsubscribeForCaller(
            envArg,
            caller,
            body.params?.subscriptionId ?? "",
          );
          return withCors(
            Response.json({
              jsonrpc: "2.0",
              id: body.id ?? null,
              result: res,
            }),
          );
        }

        if (body?.method === "events/subscriptions/list") {
          const subscriptions = await listSubscriptionsForCaller(envArg, caller);
          return withCors(
            Response.json({
              jsonrpc: "2.0",
              id: body.id ?? null,
              result: { subscriptions },
            }),
          );
        }

        if (body?.method === "events/poll") {
          const res = await pollEventsForCaller(envArg, caller, {
            cursor: body.params?.cursor,
            limit: body.params?.limit,
            eventName: body.params?.eventName,
          });
          return withCors(
            Response.json({
              jsonrpc: "2.0",
              id: body.id ?? null,
              result: res,
            }),
          );
        }

        if (body?.method === "events/stream") {
          const res = await pollEventsForCaller(envArg, caller, {
            cursor: body.params?.cursor,
            limit: body.params?.limit ?? 20,
            eventName: body.params?.eventName,
          });
          const sseBody = res.events
            .map(
              (ev) =>
                `id: ${ev.eventId}\nevent: ${ev.name}\ndata: ${JSON.stringify(ev)}\n\n`,
            )
            .join("");
          return withCors(
            new Response(sseBody || ": no pending events\n\n", {
              headers: {
                "Content-Type": "text/event-stream",
                "Cache-Control": "no-cache",
              },
            }),
          );
        }

        if (body?.method === "tasks/get") {
          try {
            const task = await getTaskForCaller(
              envArg,
              caller,
              body.params?.taskId ?? "",
            );
            return withCors(
              Response.json({
                jsonrpc: "2.0",
                id: body.id ?? null,
                result: { task },
              }),
            );
          } catch (err) {
            return withCors(
              Response.json({
                jsonrpc: "2.0",
                id: body.id ?? null,
                error: { code: -32602, message: safeErrorMessage(err) },
              }),
            );
          }
        }

        if (body?.method === "tasks/cancel") {
          try {
            const task = await cancelTaskForCaller(
              envArg,
              caller,
              body.params?.taskId ?? "",
            );
            return withCors(
              Response.json({
                jsonrpc: "2.0",
                id: body.id ?? null,
                result: { task },
              }),
            );
          } catch (err) {
            return withCors(
              Response.json({
                jsonrpc: "2.0",
                id: body.id ?? null,
                error: { code: -32602, message: safeErrorMessage(err) },
              }),
            );
          }
        }

        if (body?.method === "tasks/update") {
          try {
            const task = await updateTaskForCaller(
              envArg,
              caller,
              body.params?.taskId ?? "",
              { confirm: Boolean(body.params?.input?.confirm) },
            );
            return withCors(
              Response.json({
                jsonrpc: "2.0",
                id: body.id ?? null,
                result: { task },
              }),
            );
          } catch (err) {
            return withCors(
              Response.json({
                jsonrpc: "2.0",
                id: body.id ?? null,
                error: { code: -32602, message: safeErrorMessage(err) },
              }),
            );
          }
        }

        if (body?.method === "skills/list") {
          const result = await listSkillsForTenant(envArg, caller);
          return withCors(
            Response.json({
              jsonrpc: "2.0",
              id: body.id ?? null,
              result,
            }),
          );
        }

        if (body?.method === "skills/get") {
          const target = body.params?.name ?? body.params?.uri ?? "";
          const result = await getSkillForTenant(envArg, caller, target);
          if (!result) {
            return withCors(
              Response.json({
                jsonrpc: "2.0",
                id: body.id ?? null,
                error: {
                  code: -32602,
                  message: `Skill "${target}" was not found.`,
                },
              }),
            );
          }
          return withCors(
            Response.json({
              jsonrpc: "2.0",
              id: body.id ?? null,
              result,
            }),
          );
        }
      }

      return requestStorage.run({ caller, env: envArg }, () =>
        mcpHandler(request, envArg, ctx),
      );
    }

    return new Response("Not found. Connect an MCP client to /mcp.", {
      status: 404,
    });
  },
  async queue(
    batch: MessageBatch<ImportBatchMessage | DomainEventMessage>,
    envArg: Env,
  ): Promise<void> {
    for (const msg of batch.messages) {
      try {
        const body = msg.body as ImportBatchMessage | DomainEventMessage;
        if ("kind" in body && body.kind === "domain_event") {
          await processEventMessage(envArg, body);
        } else {
          await processImportBatch(envArg, body as ImportBatchMessage);
        }
        msg.ack();
      } catch {
        msg.retry();
      }
    }
  },
};
