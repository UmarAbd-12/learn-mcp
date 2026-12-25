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
  DomainError,
  findProductsByMeaning,
  getCompanySettings,
  searchSalesPolicy,
  updateCompanySettings,
} from "./db";
import {
  processEventMessage,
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
  planWidgetHtml,
  poListHtml,
  stockTableHtml,
} from "./widgets/dist";
import {
  GenerateSalesReportWorkflow,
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
