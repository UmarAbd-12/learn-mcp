import type { CallerContext } from "./auth";
import { DomainError, forTenant } from "./db";
import { resolveTenantMembership } from "./tenant";
import type { SalesReportParams, SalesReportSummary } from "./workflows";

export type McpTaskStatus =
  | "working"
  | "input_required"
  | "completed"
  | "failed"
  | "cancelled";

export interface McpTaskView {
  taskId: string;
  orgId: string;
  periodLabel: string;
  status: McpTaskStatus;
  rawStatus: string;
  currentStep: string;
  progress: number;
  statusMessage: string;
  elicitation?: Record<string, unknown> | null;
  result?: SalesReportSummary | null;
  refusedReason?: string | null;
  updatedAt: string;
}

function mapStatus(raw: string): McpTaskStatus {
  if (raw === "input_required") return "input_required";
  if (raw === "published") return "completed";
  if (raw === "cancelled") return "cancelled";
  if (raw === "refused" || raw === "failed") return "failed";
  return "working";
}

export async function getTaskForCaller(
  env: Env,
  caller: CallerContext,
  taskId: string,
): Promise<McpTaskView> {
  const row = await forTenant(env, caller, async (client) => {
    const res = await client.query<{
      run_id: string;
      period_label: string;
      status: string;
      current_step: string;
      progress_pct: number;
      input_prompt: Record<string, unknown> | null;
      summary: SalesReportSummary | null;
      refused_reason: string | null;
      updated_at: string;
    }>(
      `SELECT run_id, period_label, status, current_step, progress_pct, input_prompt, summary, refused_reason, updated_at::TEXT
       FROM reports
       WHERE org_id = $1 AND run_id = $2
       LIMIT 1`,
      [caller.orgId, taskId],
    );
    return res.rows[0] ?? null;
  });

  if (!row) {
    throw new DomainError(`Task "${taskId}" was not found.`);
  }

  const mapped = mapStatus(row.status);
  return {
    taskId: row.run_id,
    orgId: caller.orgId,
    periodLabel: row.period_label,
    status: mapped,
    rawStatus: row.status,
    currentStep: row.current_step,
    progress: Number(row.progress_pct ?? 0),
    statusMessage: row.refused_reason
      ? `${row.status}: ${row.refused_reason}`
      : `Step: ${row.current_step} (${row.status})`,
    elicitation: row.status === "input_required" ? row.input_prompt : null,
    result: row.status === "published" || row.status === "awaiting_approval" ? row.summary : null,
    refusedReason: row.refused_reason,
    updatedAt: row.updated_at,
  };
}

export async function cancelTaskForCaller(
  env: Env,
  caller: CallerContext,
  taskId: string,
  reason: string = "Cancelled by user.",
): Promise<McpTaskView> {
  await getTaskForCaller(env, caller, taskId);

  const wf = (
    env as unknown as {
      SALES_REPORT_WORKFLOW?: Workflow<SalesReportParams>;
    }
  ).SALES_REPORT_WORKFLOW;

  if (wf) {
    try {
      const instance = await wf.get(taskId);
      await instance.terminate();
    } catch {
      // Instance may already be finished or running only in unit-test mode
    }
  }

  await forTenant(env, caller, async (client) => {
    await client.query(
      `UPDATE reports
       SET status = 'cancelled',
           current_step = 'cancelled',
           refused_reason = $3,
           input_prompt = NULL,
           updated_at = NOW()
       WHERE org_id = $1 AND run_id = $2`,
      [caller.orgId, taskId, reason],
    );
  });

  return getTaskForCaller(env, caller, taskId);
}

export async function updateTaskForCaller(
  env: Env,
  caller: CallerContext,
  taskId: string,
  input: { confirm: boolean },
): Promise<McpTaskView> {
  const row = await forTenant(env, caller, async (client) => {
    const res = await client.query<{
      run_id: string;
      user_id: string;
      status: string;
    }>(
      `SELECT run_id, user_id, status
       FROM reports
       WHERE org_id = $1 AND run_id = $2
       LIMIT 1`,
      [caller.orgId, taskId],
    );
    return res.rows[0] ?? null;
  });

  if (!row) {
    throw new DomainError(`Task "${taskId}" was not found.`);
  }
  if (row.user_id !== caller.userId) {
    throw new DomainError(
      `Forbidden: Only the user who started task "${taskId}" may respond to its input prompt.`,
    );
  }

  // Authority at run time: re-check membership in D1 before resuming
  const active = await resolveTenantMembership(
    env.DB,
    caller.userId,
    caller.orgId,
  );
  if (!active) {
    return cancelTaskForCaller(
      env,
      caller,
      taskId,
      "User is no longer a member of this company.",
    );
  }

  if (!input.confirm) {
    return cancelTaskForCaller(env, caller, taskId, "Declined by user.");
  }

  const wf = (
    env as unknown as {
      SALES_REPORT_WORKFLOW?: Workflow<SalesReportParams>;
    }
  ).SALES_REPORT_WORKFLOW;

  if (wf) {
    try {
      const instance = await wf.get(taskId);
      await instance.sendEvent({
        type: "task-input",
        payload: { userId: caller.userId, confirm: true },
      });
    } catch {
      // Ignore if test runner has not spawned the background workflow instance
    }
  }

  await forTenant(env, caller, async (client) => {
    await client.query(
      `UPDATE reports
       SET status = 'running',
           current_step = 'compute-sales-summary',
           progress_pct = 25,
           input_prompt = NULL,
           updated_at = NOW()
       WHERE org_id = $1 AND run_id = $2`,
      [caller.orgId, taskId],
    );
  });

  return getTaskForCaller(env, caller, taskId);
}
