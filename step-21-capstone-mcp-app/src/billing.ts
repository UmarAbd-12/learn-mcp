import { Pool } from "@neondatabase/serverless";
import type { CallerContext } from "./auth";
import { DomainError, forTenant } from "./db";
import { isAdmin, tenantKey } from "./tenant";
import { getCompanyStateStub } from "./user-state";

export type PlanId = "free" | "pro" | "team";

export interface PlanDefinition {
  planId: PlanId;
  name: string;
  monthlyLimit: number;
  priceCents: number;
}

export const PLANS: Record<PlanId, PlanDefinition> = {
  free: { planId: "free", name: "Free", monthlyLimit: 100, priceCents: 0 },
  pro: { planId: "pro", name: "Pro", monthlyLimit: 2000, priceCents: 2900 },
  team: { planId: "team", name: "Team", monthlyLimit: 15000, priceCents: 9900 },
};

export interface CompanyPlanStatus {
  orgId: string;
  orgName: string;
  planId: PlanId;
  planName: string;
  status: "active" | "cancelled" | "past_due";
  monthlyLimit: number;
  monthlyUsed: number;
  monthlyRemaining: number;
  periodMonth: string;
  priceCents: number;
}

function getServicePool(env: Env): Pool {
  const rec = env as unknown as Record<string, string | undefined>;
  const conn = rec.NEON_URL || env.HYPERDRIVE.connectionString;
  return new Pool({ connectionString: conn });
}

export async function getCompanyPlan(
  env: Env,
  caller: Pick<CallerContext, "orgId" | "orgName" | "userId" | "tier" | "dbBinding">,
  periodMonth: string = new Date().toISOString().slice(0, 7),
): Promise<CompanyPlanStatus> {
  const cacheKey = tenantKey(caller, "subscription");
  const kv = (env as unknown as { KV?: KVNamespace }).KV;

  let sub: {
    plan_id: PlanId;
    status: "active" | "cancelled" | "past_due";
  } | null = null;

  if (kv) {
    const cached = await kv.get<{
      plan_id: PlanId;
      status: "active" | "cancelled" | "past_due";
    }>(cacheKey, "json");
    if (cached && cached.plan_id) {
      sub = cached;
    }
  }

  if (!sub) {
    const fromDb = await forTenant(env, caller, async (client) => {
      const res = await client.query<{
        plan_id: PlanId;
        status: "active" | "cancelled" | "past_due";
      }>(
        `SELECT plan_id, status
         FROM company_subscriptions
         WHERE org_id = $1
         LIMIT 1`,
        [caller.orgId],
      );
      return res.rows[0] ?? null;
    });
    sub = fromDb ?? { plan_id: "free", status: "active" };
    if (kv) {
      await kv.put(cacheKey, JSON.stringify(sub), { expirationTtl: 60 });
    }
  }

  const planId: PlanId = sub?.plan_id && PLANS[sub.plan_id] ? sub.plan_id : "free";
  const plan = PLANS[planId];
  const status = sub?.status ?? "active";
  const effectiveLimit = status === "active" ? plan.monthlyLimit : 0;
  const monthlyUsed = await getCompanyStateStub(env, caller).getMonthlyUsage(periodMonth);

  return {
    orgId: caller.orgId,
    orgName: caller.orgName,
    planId,
    planName: plan.name,
    status,
    monthlyLimit: effectiveLimit,
    monthlyUsed,
    monthlyRemaining: Math.max(0, effectiveLimit - monthlyUsed),
    periodMonth,
    priceCents: plan.priceCents,
  };
}

/**
 * Checks the company's plan and atomically increments its monthly usage counter
 * in the company-scoped Durable Object (`org:<orgId>:company`).
 */
export async function enforceAndConsumePlanQuota(
  env: Env,
  caller: CallerContext,
  cost: number = 1,
): Promise<
  | { allowed: true; plan: CompanyPlanStatus }
  | { allowed: false; plan: CompanyPlanStatus; message: string }
> {
  const periodMonth = new Date().toISOString().slice(0, 7);
  const plan = await getCompanyPlan(env, caller, periodMonth);

  if (plan.status !== "active") {
    return {
      allowed: false,
      plan,
      message: `Subscription for ${caller.orgName} is ${plan.status}. Ask a company admin to run upgrade_plan to reactivate.`,
    };
  }

  const usage = await getCompanyStateStub(env, caller).consumeMonthlyUsage(
    periodMonth,
    plan.monthlyLimit,
    cost,
  );

  const updatedPlan: CompanyPlanStatus = {
    ...plan,
    monthlyUsed: usage.used,
    monthlyRemaining: usage.remaining,
  };

  if (!usage.allowed) {
    return {
      allowed: false,
      plan: updatedPlan,
      message: `Monthly plan limit reached (${usage.used}/${usage.limit} calls on ${plan.planName} plan for ${periodMonth}). Ask a company admin to run upgrade_plan to upgrade.`,
    };
  }

  return { allowed: true, plan: updatedPlan };
}

/**
 * Checks whether a background job (Queue or Workflow) still has an active plan.
 */
export async function isCompanySubscriptionActive(
  env: Env,
  orgId: string,
): Promise<boolean> {
  const pool = getServicePool(env);
  try {
    const res = await pool.query<{ status: string }>(
      `SELECT status FROM company_subscriptions WHERE org_id = $1 LIMIT 1`,
      [orgId],
    );
    const status = res.rows[0]?.status ?? "active";
    return status === "active";
  } finally {
    await pool.end();
  }
}

/**
 * Creates a Stripe Checkout Session in test mode for an admin/owner and records
 * the session_id -> org_id mapping in Neon.
 */
export async function createCheckoutSessionForCompany(
  env: Env,
  caller: CallerContext,
  planId: Exclude<PlanId, "free">,
  baseUrl: string,
): Promise<{
  sessionId: string;
  checkoutUrl: string;
  planId: Exclude<PlanId, "free">;
  orgId: string;
  priceCents: number;
}> {
  if (!isAdmin(caller)) {
    throw new DomainError(
      `Forbidden (403): Only company owners or admins can upgrade the plan. Your role is "${caller.role}".`,
    );
  }

  const plan = PLANS[planId];
  const rec = env as unknown as Record<string, string | undefined>;
  const stripeKey = rec.STRIPE_SECRET_KEY;

  if (!stripeKey || !stripeKey.startsWith("sk_test_")) {
    throw new DomainError(
      "Stripe test-mode key (STRIPE_SECRET_KEY) is not configured. Cannot create a Checkout session.",
    );
  }

  const body = new URLSearchParams({
    mode: "subscription",
    success_url: `${baseUrl}/billing/success?session_id={CHECKOUT_SESSION_ID}`,
    cancel_url: `${baseUrl}/billing/cancel`,
    "line_items[0][quantity]": "1",
    "line_items[0][price_data][currency]": "usd",
    "line_items[0][price_data][unit_amount]": String(plan.priceCents),
    "line_items[0][price_data][recurring][interval]": "month",
    "line_items[0][price_data][product_data][name]": `Stockroom Inventory MCP — ${plan.name} Plan`,
  });

  const resp = await fetch("https://api.stripe.com/v1/checkout/sessions", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${stripeKey}`,
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body,
  });

  if (!resp.ok) {
    const errText = await resp.text().catch(() => "");
    throw new DomainError(
      `Stripe Checkout session creation failed (HTTP ${resp.status})${errText ? `: ${errText.slice(0, 120)}` : "."}`,
    );
  }

  const json = (await resp.json()) as { id?: string; url?: string };
  if (!json.id || !json.url) {
    throw new DomainError("Stripe Checkout returned an incomplete session response.");
  }
  const sessionId = json.id;
  const checkoutUrl = json.url;

  const pool = getServicePool(env);
  try {
    await pool.query(
      `INSERT INTO checkout_sessions (session_id, org_id, plan_id, created_by_user_id, status)
       VALUES ($1, $2, $3, $4, 'open')`,
      [sessionId, caller.orgId, planId, caller.userId],
    );
  } finally {
    await pool.end();
  }

  return {
    sessionId,
    checkoutUrl,
    planId,
    orgId: caller.orgId,
    priceCents: plan.priceCents,
  };
}

/**
 * Verifies a Stripe `Stripe-Signature` header (`t=...,v1=...`) using HMAC-SHA256.
 */
export async function verifyStripeSignature(
  rawBody: string,
  sigHeader: string | null,
  webhookSecret: string,
): Promise<boolean> {
  if (!sigHeader || !webhookSecret) return false;
  const parts = Object.fromEntries(
    sigHeader.split(",").map((kv) => {
      const idx = kv.indexOf("=");
      return idx > 0 ? [kv.slice(0, idx).trim(), kv.slice(idx + 1).trim()] : ["", ""];
    }),
  );

  const timestamp = parts.t;
  const v1 = parts.v1;
  if (!timestamp || !v1) return false;

  const tsSec = Number(timestamp);
  if (!Number.isFinite(tsSec) || Math.abs(Date.now() / 1000 - tsSec) > 300) {
    return false;
  }

  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(webhookSecret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const signed = new Uint8Array(
    await crypto.subtle.sign(
      "HMAC",
      key,
      new TextEncoder().encode(`${timestamp}.${rawBody}`),
    ),
  );
  const expectedHex = Array.from(signed)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");

  if (expectedHex.length !== v1.length) return false;
  let diff = 0;
  for (let i = 0; i < expectedHex.length; i++) {
    diff |= expectedHex.charCodeAt(i) ^ v1.charCodeAt(i);
  }
  return diff === 0;
}

export interface StripeWebhookEvent {
  id: string;
  type: string;
  created: number;
  data: {
    object: {
      id?: string;
      customer?: string;
      subscription?: string;
      status?: string;
      metadata?: Record<string, string>;
    };
  };
}

/**
 * Processes a verified Stripe webhook event idempotently:
 * - Resolves `org_id` ONLY from `checkout_sessions` / `company_subscriptions`, never from client metadata.
 * - Deduplicates by `event.id`.
 * - Ignores out-of-order events older than `last_event_created_at`.
 */
export async function processStripeWebhookEvent(
  env: Env,
  event: StripeWebhookEvent,
): Promise<{ processed: boolean; reason?: string; orgId?: string; planId?: string }> {
  const pool = getServicePool(env);
  try {
    const dup = await pool.query<{ event_id: string }>(
      `SELECT event_id FROM stripe_webhook_events WHERE event_id = $1 LIMIT 1`,
      [event.id],
    );
    if (dup.rows.length > 0) {
      return { processed: false, reason: "duplicate_event" };
    }

    let targetOrgId: string | null = null;
    let targetPlanId: PlanId | null = null;
    let newStatus: "active" | "cancelled" | "past_due" = "active";
    let stripeSubId: string | null = null;
    let stripeCustId: string | null = null;

    if (event.type === "checkout.session.completed") {
      const sessionId = event.data.object.id ?? "";
      const sessRes = await pool.query<{
        org_id: string;
        plan_id: PlanId;
      }>(
        `SELECT org_id, plan_id FROM checkout_sessions WHERE session_id = $1 LIMIT 1`,
        [sessionId],
      );
      const sess = sessRes.rows[0];
      if (!sess) {
        return { processed: false, reason: "unknown_checkout_session" };
      }
      // Always trust the stored session's org_id, NEVER event.data.object.metadata
      targetOrgId = sess.org_id;
      targetPlanId = sess.plan_id;
      stripeSubId = event.data.object.subscription ?? null;
      stripeCustId = event.data.object.customer ?? null;

      await pool.query(
        `UPDATE checkout_sessions SET status = 'completed' WHERE session_id = $1`,
        [sessionId],
      );
    } else if (
      event.type === "customer.subscription.deleted" ||
      event.type === "customer.subscription.updated"
    ) {
      const subId = event.data.object.id ?? "";
      const subRes = await pool.query<{ org_id: string; plan_id: PlanId }>(
        `SELECT org_id, plan_id FROM company_subscriptions WHERE stripe_subscription_id = $1 LIMIT 1`,
        [subId],
      );
      const existing = subRes.rows[0];
      if (!existing) {
        return { processed: false, reason: "unknown_subscription" };
      }
      targetOrgId = existing.org_id;
      if (event.type === "customer.subscription.deleted") {
        targetPlanId = "free";
        newStatus = "cancelled";
      } else {
        targetPlanId = existing.plan_id;
        newStatus =
          event.data.object.status === "past_due"
            ? "past_due"
            : event.data.object.status === "canceled"
              ? "cancelled"
              : "active";
      }
      stripeSubId = subId;
    } else {
      await pool.query(
        `INSERT INTO stripe_webhook_events (event_id, event_type, org_id) VALUES ($1, $2, NULL) ON CONFLICT DO NOTHING`,
        [event.id, event.type],
      );
      return { processed: false, reason: "unhandled_event_type" };
    }

    const currentRes = await pool.query<{ last_event_created_at: string | number }>(
      `SELECT last_event_created_at FROM company_subscriptions WHERE org_id = $1 LIMIT 1`,
      [targetOrgId],
    );
    const lastCreated = Number(currentRes.rows[0]?.last_event_created_at ?? 0);
    if (event.created < lastCreated) {
      await pool.query(
        `INSERT INTO stripe_webhook_events (event_id, event_type, org_id) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`,
        [event.id, event.type, targetOrgId],
      );
      return { processed: false, reason: "out_of_order_older_event", orgId: targetOrgId };
    }

    await pool.query(
      `INSERT INTO company_subscriptions (
         org_id, plan_id, status, stripe_customer_id, stripe_subscription_id, last_event_created_at, updated_at
       )
       VALUES ($1, $2, $3, $4, $5, $6, NOW())
       ON CONFLICT (org_id) DO UPDATE SET
         plan_id = EXCLUDED.plan_id,
         status = EXCLUDED.status,
         stripe_customer_id = COALESCE(EXCLUDED.stripe_customer_id, company_subscriptions.stripe_customer_id),
         stripe_subscription_id = COALESCE(EXCLUDED.stripe_subscription_id, company_subscriptions.stripe_subscription_id),
         last_event_created_at = GREATEST(company_subscriptions.last_event_created_at, EXCLUDED.last_event_created_at),
         updated_at = NOW()`,
      [targetOrgId, targetPlanId, newStatus, stripeCustId, stripeSubId, event.created],
    );

    await pool.query(
      `INSERT INTO stripe_webhook_events (event_id, event_type, org_id) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`,
      [event.id, event.type, targetOrgId],
    );

    const kv = (env as unknown as { KV?: KVNamespace }).KV;
    if (kv && targetOrgId) {
      await kv.delete(tenantKey({ orgId: targetOrgId }, "subscription"));
    }

    return { processed: true, orgId: targetOrgId, planId: targetPlanId };
  } finally {
    await pool.end();
  }
}
