import {
  WorkflowEntrypoint,
  type WorkflowEvent,
  type WorkflowStep,
} from "cloudflare:workers";
import type { CallerContext } from "./auth";
import { DomainError, forTenant } from "./db";
import {
  createTenantEnvelope,
  isAdmin,
  resolveTenantMembership,
  type TenantEnvelope,
} from "./tenant";

export interface SalesReportParams {
  envelope: TenantEnvelope;
  runId: string;
  periodLabel: string;
  fromDate: string;
  toDate: string;
  requiresConfirmation?: boolean;
}

export interface TaskInputPayload {
  userId: string;
  confirm: boolean;
}

export interface ReportApprovalPayload {
  approverUserId: string;
}

export interface SalesReportSummary {
  periodLabel: string;
  fromDate: string;
  toDate: string;
  orderCount: number;
  totalRevenueCents: number;
  byMonth: Array<{ month: string; revenueCents: number }>;
  topProducts: Array<{ product: string; revenueCents: number }>;
  topCustomers: Array<{ customer: string; revenueCents: number }>;
}

export async function computeAndSaveReportDraft(
  env: Env,
  params: SalesReportParams,
): Promise<{ refused: boolean; summary?: SalesReportSummary; reason?: string }> {
  const { envelope, runId, periodLabel, fromDate, toDate } = params;

  const starter = await resolveTenantMembership(
    env.DB,
    envelope.userId,
    envelope.orgId,
  );
  if (!starter) {
    const reason = "Report starter is no longer a member of this company.";
    await forTenant(env, envelope.orgId, async (client) => {
      await client.query(
        `UPDATE reports
         SET status = 'refused', current_step = 'verify-starter', refused_reason = $3, updated_at = NOW()
         WHERE org_id = $1 AND run_id = $2`,
        [envelope.orgId, runId, reason],
      );
    });
    return { refused: true, reason };
  }

  const summary = await forTenant(env, starter, async (client) => {
    const byMonthMap = new Map<string, number>();
    const byProductMap = new Map<string, number>();
    const byCustomerMap = new Map<string, number>();
    const seenOrders = new Set<string>();
    let totalRevenueCents = 0;

    // Page through sales lines in batches of 100
    let offset = 0;
    const pageSize = 100;
    while (true) {
      const pageRes = await client.query<{
        order_id: string;
        month_key: string;
        customer_name: string;
        product_name: string;
        line_cents: number;
      }>(
        `SELECT o.order_id,
                TO_CHAR(o.ordered_at, 'YYYY-MM') AS month_key,
                cu.name AS customer_name,
                p.name AS product_name,
                (oi.quantity * oi.unit_price_cents)::INTEGER AS line_cents
         FROM orders o
         JOIN customers cu ON cu.org_id = o.org_id AND cu.customer_id = o.customer_id
         JOIN order_items oi ON oi.org_id = o.org_id AND oi.order_id = o.order_id
         JOIN products p ON p.org_id = oi.org_id AND p.product_id = oi.product_id
         WHERE o.org_id = $1
           AND o.status = 'fulfilled'
           AND o.ordered_at >= $2::DATE
           AND o.ordered_at <= $3::DATE
         ORDER BY o.ordered_at ASC, o.order_id ASC, oi.line_number ASC
         LIMIT $4 OFFSET $5`,
        [starter.orgId, fromDate, toDate, pageSize, offset],
      );

      for (const row of pageRes.rows) {
        seenOrders.add(row.order_id);
        const cents = Number(row.line_cents);
        totalRevenueCents += cents;
        byMonthMap.set(row.month_key, (byMonthMap.get(row.month_key) ?? 0) + cents);
        byProductMap.set(row.product_name, (byProductMap.get(row.product_name) ?? 0) + cents);
        byCustomerMap.set(row.customer_name, (byCustomerMap.get(row.customer_name) ?? 0) + cents);
      }

      if (pageRes.rows.length < pageSize) {
        break;
      }
      offset += pageSize;
    }

    const reportSummary: SalesReportSummary = {
      periodLabel,
      fromDate,
      toDate,
      orderCount: seenOrders.size,
      totalRevenueCents,
      byMonth: [...byMonthMap.entries()]
        .sort((a, b) => a[0].localeCompare(b[0]))
        .map(([month, revenueCents]) => ({ month, revenueCents })),
      topProducts: [...byProductMap.entries()]
        .sort((a, b) => b[1] - a[1])
        .slice(0, 5)
        .map(([product, revenueCents]) => ({ product, revenueCents })),
      topCustomers: [...byCustomerMap.entries()]
        .sort((a, b) => b[1] - a[1])
        .slice(0, 5)
        .map(([customer, revenueCents]) => ({ customer, revenueCents })),
    };

    await client.query(
      `UPDATE reports
       SET status = 'awaiting_approval',
           current_step = 'awaiting_approval',
           progress_pct = 80,
           input_prompt = NULL,
           summary = $3::JSONB,
           updated_at = NOW()
       WHERE org_id = $1 AND run_id = $2`,
      [starter.orgId, runId, JSON.stringify(reportSummary)],
    );

    return reportSummary;
  });

  return { refused: false, summary };
}

/**
 * Re-checks in D1 that BOTH the approver is still an admin and the starter
 * is still a member of the company right before publishing.
 */
export async function publishApprovedReport(
  env: Env,
  envelope: TenantEnvelope,
  runId: string,
  approval: ReportApprovalPayload,
): Promise<{ published: boolean; refusedReason?: string }> {
  const starter = await resolveTenantMembership(
    env.DB,
    envelope.userId,
    envelope.orgId,
  );
  if (!starter) {
    const reason = "Report starter is no longer a member of this company.";
    await forTenant(env, envelope.orgId, async (client) => {
      await client.query(
        `UPDATE reports
         SET status = 'refused', current_step = 'publish-report', refused_reason = $3, updated_at = NOW()
         WHERE org_id = $1 AND run_id = $2`,
        [envelope.orgId, runId, reason],
      );
    });
    return { published: false, refusedReason: reason };
  }

  const approver = await resolveTenantMembership(
    env.DB,
    approval.approverUserId,
    envelope.orgId,
  );
  if (!approver || !isAdmin(approver)) {
    const reason = !approver
      ? "Approver is no longer a member of this company."
      : `Approver role is now "${approver.role}" (admin required to publish).`;
    await forTenant(env, starter, async (client) => {
      await client.query(
        `UPDATE reports
         SET status = 'refused', current_step = 'publish-report', refused_reason = $3, updated_at = NOW()
         WHERE org_id = $1 AND run_id = $2`,
        [starter.orgId, runId, reason],
      );
    });
    return { published: false, refusedReason: reason };
  }

  await forTenant(env, starter, async (client) => {
    await client.query(
      `UPDATE reports
       SET status = 'published',
           current_step = 'published',
           progress_pct = 100,
           approved_by = $3,
           updated_at = NOW()
       WHERE org_id = $1 AND run_id = $2`,
      [starter.orgId, runId, approver.userId],
    );
  });

  return { published: true };
}

export class GenerateSalesReportWorkflow extends WorkflowEntrypoint<
  Env,
  SalesReportParams
> {
  async run(event: WorkflowEvent<SalesReportParams>, step: WorkflowStep) {
    const params = event.payload;

    if (params.requiresConfirmation) {
      const confirmation = await step.waitForEvent<TaskInputPayload>(
        "wait-for-large-report-confirm",
        {
          type: "task-input",
          timeout: "7 days",
        },
      );

      const confirmed = await step.do("verify-task-confirmation", async () => {
        const active = await resolveTenantMembership(
          this.env.DB,
          params.envelope.userId,
          params.envelope.orgId,
        );
        if (!active || confirmation.payload.userId !== params.envelope.userId || !confirmation.payload.confirm) {
          const reason = !active
            ? "User is no longer a member of this company."
            : "Large report cancelled by user.";
          await forTenant(this.env, params.envelope.orgId, async (client) => {
            await client.query(
              `UPDATE reports
               SET status = 'cancelled', current_step = 'cancelled', refused_reason = $3, updated_at = NOW()
               WHERE org_id = $1 AND run_id = $2`,
              [params.envelope.orgId, params.runId, reason],
            );
          });
          return false;
        }
        return true;
      });

      if (!confirmed) {
        return { status: "cancelled" };
      }
    }

    const computed = await step.do("compute-sales-summary", async () => {
      return await computeAndSaveReportDraft(this.env, params);
    });

    if (computed.refused) {
      return { status: "refused", reason: computed.reason };
    }

    const approval = await step.waitForEvent<ReportApprovalPayload>(
      "wait-for-approval",
      {
        type: "report-approval",
        timeout: "7 days",
      },
    );

    const publishRes = await step.do("publish-report", async () => {
      return await publishApprovedReport(
        this.env,
        params.envelope,
        params.runId,
        approval.payload,
      );
    });

    return publishRes;
  }
}

export function computeRangeDays(fromDate: string, toDate: string): number {
  const start = Date.parse(`${fromDate}T00:00:00Z`);
  const end = Date.parse(`${toDate}T00:00:00Z`);
  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) {
    throw new DomainError("toDate must be on or after fromDate.");
  }
  return Math.floor((end - start) / 86_400_000) + 1;
}

export async function startSalesReport(
  env: Env,
  caller: CallerContext,
  input: { periodLabel: string; fromDate: string; toDate: string },
) {
  const rangeDays = computeRangeDays(input.fromDate, input.toDate);
  const requiresConfirmation = rangeDays > 366;
  const runId = `rpt-${crypto.randomUUID().slice(0, 12)}`;
  const envelope = createTenantEnvelope(caller);
  const initialStatus = requiresConfirmation ? "input_required" : "running";
  const initialStep = requiresConfirmation
    ? "awaiting-large-report-confirmation"
    : "queued";
  const initialProgress = requiresConfirmation ? 10 : 5;
  const inputPrompt = requiresConfirmation
    ? {
        mode: "form",
        message: `This report covers ${rangeDays} days (more than 1 year). Confirm to proceed.`,
        requestedSchema: {
          type: "object",
          properties: {
            confirm: {
              type: "boolean",
              title: "Run large report?",
            },
          },
          required: ["confirm"],
        },
      }
    : null;

  await forTenant(env, caller, async (client) => {
    await client.query(
      `INSERT INTO reports (org_id, run_id, user_id, period_label, status, current_step, progress_pct, input_prompt)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8::JSONB)`,
      [
        caller.orgId,
        runId,
        caller.userId,
        input.periodLabel,
        initialStatus,
        initialStep,
        initialProgress,
        inputPrompt ? JSON.stringify(inputPrompt) : null,
      ],
    );
  });

  const wf = (
    env as unknown as {
      SALES_REPORT_WORKFLOW?: Workflow<SalesReportParams>;
    }
  ).SALES_REPORT_WORKFLOW;

  if (!wf) {
    throw new Error("SALES_REPORT_WORKFLOW binding is not configured.");
  }

  await wf.create({
    id: runId,
    params: {
      envelope,
      runId,
      periodLabel: input.periodLabel,
      fromDate: input.fromDate,
      toDate: input.toDate,
      requiresConfirmation,
    },
  });

  return {
    orgId: caller.orgId,
    runId,
    taskId: runId,
    periodLabel: input.periodLabel,
    status: initialStatus,
    progressPct: initialProgress,
    inputPrompt,
  };
}

export async function getReportStatus(
  env: Env,
  caller: CallerContext,
  runId: string,
) {
  const row = await forTenant(env, caller, async (client) => {
    const res = await client.query<{
      run_id: string;
      period_label: string;
      status: string;
      current_step: string;
      summary: SalesReportSummary | null;
      approved_by: string | null;
      refused_reason: string | null;
      error_message: string | null;
      updated_at: string;
    }>(
      `SELECT run_id, period_label, status, current_step, summary, approved_by, refused_reason, error_message, updated_at::TEXT
       FROM reports
       WHERE org_id = $1 AND run_id = $2
       LIMIT 1`,
      [caller.orgId, runId],
    );
    return res.rows[0] ?? null;
  });

  if (!row) {
    throw new DomainError(`Sales report "${runId}" was not found.`);
  }

  return {
    orgId: caller.orgId,
    runId: row.run_id,
    periodLabel: row.period_label,
    status: row.status,
    currentStep: row.current_step,
    summary: row.summary,
    approvedBy: row.approved_by,
    refusedReason: row.refused_reason,
    errorMessage: row.error_message,
    updatedAt: row.updated_at,
  };
}

export async function approveReport(
  env: Env,
  caller: CallerContext,
  runId: string,
) {
  const report = await getReportStatus(env, caller, runId);
  if (report.status === "published") {
    return { orgId: caller.orgId, runId, status: "published" };
  }
  if (report.status === "refused") {
    throw new DomainError(`Report "${runId}" was refused: ${report.refusedReason}`);
  }
  if (report.status !== "awaiting_approval") {
    throw new DomainError(
      `Report "${runId}" is currently "${report.status}" and is not awaiting approval yet.`,
    );
  }

  const wf = (
    env as unknown as {
      SALES_REPORT_WORKFLOW?: Workflow<SalesReportParams>;
    }
  ).SALES_REPORT_WORKFLOW;
  if (!wf) {
    throw new Error("SALES_REPORT_WORKFLOW binding is not configured.");
  }

  const instance = await wf.get(runId);
  await instance.sendEvent({
    type: "report-approval",
    payload: { approverUserId: caller.userId },
  });

  return {
    orgId: caller.orgId,
    runId,
    status: "approval_sent" as const,
  };
}
