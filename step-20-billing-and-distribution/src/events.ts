import type { CallerContext } from "./auth";
import { DomainError, forTenant, getCompanySettings } from "./db";
import {
  createTenantEnvelope,
  resolveTenantMembership,
  type TenantEnvelope,
} from "./tenant";
import {
  getCompanyStateStub,
  getUserStateStub,
  type DeliveryMode,
  type EventFilter,
  type EventName,
  type EventPayload,
  type EventSubscription,
  type StoredEvent,
} from "./user-state";

export interface EventDefinition {
  name: EventName;
  description: string;
  delivery: DeliveryMode[];
  inputSchema: Record<string, unknown>;
  payloadSchema: Record<string, unknown>;
}

/**
 * Documented MCP Events (`io.modelcontextprotocol/events`) supported by the
 * Stockroom sales server. Payloads carry IDs and summary metrics only—never
 * full personal contact data.
 */
export const EVENT_DEFINITIONS: EventDefinition[] = [
  {
    name: "order.created",
    description:
      "Emitted whenever create_order succeeds. Carries orderId, totalCents, status, orderedAt, and customerName (never full personal data).",
    delivery: ["poll", "push", "webhook"],
    inputSchema: {
      type: "object",
      properties: {
        status: {
          type: "string",
          enum: ["pending", "fulfilled"],
          description: "Optional filter to only receive pending or fulfilled orders.",
        },
        minTotalCents: {
          type: "integer",
          minimum: 0,
          description: "Optional minimum order total in cents.",
        },
      },
      additionalProperties: false,
    },
    payloadSchema: {
      type: "object",
      properties: {
        orderId: { type: "string" },
        customerName: { type: "string" },
        totalCents: { type: "integer" },
        status: { type: "string", enum: ["pending", "fulfilled"] },
        orderedAt: { type: "string" },
      },
      required: ["orderId", "customerName", "totalCents", "status", "orderedAt"],
    },
  },
  {
    name: "sales.threshold_reached",
    description:
      "Emitted once per month+threshold when fulfilled monthly sales cross the company's configured salesThresholdCents.",
    delivery: ["poll", "push", "webhook"],
    inputSchema: {
      type: "object",
      properties: {
        month: {
          type: "string",
          pattern: "^\\d{4}-\\d{2}$",
          description: "Optional YYYY-MM filter.",
        },
      },
      additionalProperties: false,
    },
    payloadSchema: {
      type: "object",
      properties: {
        month: { type: "string" },
        totalCents: { type: "integer" },
        thresholdCents: { type: "integer" },
        currency: { type: "string" },
      },
      required: ["month", "totalCents", "thresholdCents", "currency"],
    },
  },
];

export interface DomainEventMessage {
  kind: "domain_event";
  eventId: string;
  eventName: EventName;
  occurredAt: string;
  envelope: TenantEnvelope;
  data: EventPayload;
  suggestedAction?: {
    tool: string;
    reason: string;
    arguments?: EventPayload;
  };
}

export function listEventDefinitions() {
  return { events: EVENT_DEFINITIONS };
}

export async function subscribeForCaller(
  env: Env,
  caller: CallerContext,
  input: {
    eventName: EventName;
    delivery?: DeliveryMode;
    filter?: EventFilter;
    webhookUrl?: string;
  },
): Promise<EventSubscription> {
  const delivery: DeliveryMode = input.delivery ?? "poll";
  if (delivery === "webhook") {
    if (!input.webhookUrl) {
      throw new DomainError("webhookUrl is required when delivery is 'webhook'.");
    }
    let parsed: URL;
    try {
      parsed = new URL(input.webhookUrl);
    } catch {
      throw new DomainError("webhookUrl must be a valid URL.");
    }
    if (parsed.protocol !== "https:") {
      throw new DomainError("webhookUrl must use https://.");
    }
  }

  const subscription: EventSubscription = {
    subscriptionId: `sub-${crypto.randomUUID().slice(0, 12)}`,
    orgId: caller.orgId,
    userId: caller.userId,
    eventName: input.eventName,
    delivery,
    filter: input.filter,
    webhookUrl: delivery === "webhook" ? input.webhookUrl : undefined,
    createdAt: new Date().toISOString(),
  };

  await getUserStateStub(env, caller).addSubscription(subscription);
  await getCompanyStateStub(env, caller).addCompanySubscriber(subscription);
  return subscription;
}

export async function unsubscribeForCaller(
  env: Env,
  caller: CallerContext,
  subscriptionId: string,
): Promise<{ unsubscribed: boolean; subscriptionId: string }> {
  const removed = await getUserStateStub(env, caller).removeSubscription(
    subscriptionId,
  );
  await getCompanyStateStub(env, caller).removeCompanySubscriber(
    subscriptionId,
  );
  return { unsubscribed: removed, subscriptionId };
}

export async function listSubscriptionsForCaller(
  env: Env,
  caller: CallerContext,
): Promise<EventSubscription[]> {
  return getUserStateStub(env, caller).listSubscriptions();
}

export async function pollEventsForCaller(
  env: Env,
  caller: CallerContext,
  options?: {
    cursor?: string;
    limit?: number;
    eventName?: EventName;
  },
): Promise<{
  events: StoredEvent[];
  nextCursor: string | null;
  hasMore: boolean;
}> {
  return getUserStateStub(env, caller).pollEvents(options);
}

export function matchesEventFilter(
  sub: EventSubscription,
  msg: Pick<DomainEventMessage, "eventName" | "data">,
): boolean {
  if (sub.eventName !== msg.eventName) {
    return false;
  }
  const f = sub.filter;
  if (!f) {
    return true;
  }
  if (msg.eventName === "order.created") {
    if (f.status && msg.data.status !== f.status) {
      return false;
    }
    if (
      f.minTotalCents !== undefined &&
      Number(msg.data.totalCents ?? 0) < f.minTotalCents
    ) {
      return false;
    }
  }
  if (msg.eventName === "sales.threshold_reached") {
    if (f.month && msg.data.month !== f.month) {
      return false;
    }
  }
  return true;
}

async function publishEvent(env: Env, msg: DomainEventMessage): Promise<void> {
  const eventsQueue = (
    env as unknown as { EVENTS_QUEUE?: Queue<DomainEventMessage> }
  ).EVENTS_QUEUE;

  if (!eventsQueue) {
    throw new Error("EVENTS_QUEUE binding is not configured.");
  }

  await eventsQueue.send(msg);
}

/**
 * Publishes `order.created` to `EVENTS_QUEUE` after `create_order` succeeds,
 * and checks whether fulfilled monthly sales crossed the company's configured
 * `salesThresholdCents` to emit `sales.threshold_reached`.
 */
export async function emitOrderCreatedAndCheckThreshold(
  env: Env,
  caller: CallerContext,
  createdOrder: {
    orderId: string;
    customerName: string;
    totalCents: number;
    status: string;
    orderedAt: string;
  },
): Promise<{ emittedEventIds: string[]; thresholdReached: boolean }> {
  const envelope = createTenantEnvelope(caller);
  const emittedEventIds: string[] = [];

  const orderEventId = `evt-${crypto.randomUUID().slice(0, 12)}`;
  const orderEvent: DomainEventMessage = {
    kind: "domain_event",
    eventId: orderEventId,
    eventName: "order.created",
    occurredAt: new Date().toISOString(),
    envelope,
    data: {
      orderId: createdOrder.orderId,
      customerName: createdOrder.customerName,
      totalCents: createdOrder.totalCents,
      status: createdOrder.status,
      orderedAt: createdOrder.orderedAt,
    },
    suggestedAction: {
      tool: "list_orders",
      reason: "View the new order in the Orders Table widget.",
      arguments: { limit: 5 },
    },
  };

  await publishEvent(env, orderEvent);
  emittedEventIds.push(orderEventId);

  let thresholdReached = false;
  if (createdOrder.status === "fulfilled") {
    const month = createdOrder.orderedAt.slice(0, 7);
    const settings = await getCompanySettings(env, caller);
    const monthlyTotalCents = await forTenant(env, caller, async (client) => {
      const res = await client.query<{ total_cents: string | number }>(
        `SELECT COALESCE(SUM(oi.quantity * oi.unit_price_cents), 0) AS total_cents
         FROM orders o
         JOIN order_items oi
           ON oi.org_id = o.org_id AND oi.order_id = o.order_id
         WHERE o.org_id = $1
           AND o.status = 'fulfilled'
           AND TO_CHAR(o.ordered_at, 'YYYY-MM') = $2`,
        [caller.orgId, month],
      );
      return Number(res.rows[0]?.total_cents ?? 0);
    });

    if (monthlyTotalCents >= settings.salesThresholdCents) {
      const claimed = await getUserStateStub(
        env,
        caller,
      ).claimThresholdNotification(month, settings.salesThresholdCents);

      if (claimed) {
        thresholdReached = true;
        const thresholdEventId = `evt-${crypto.randomUUID().slice(0, 12)}`;
        const thresholdEvent: DomainEventMessage = {
          kind: "domain_event",
          eventId: thresholdEventId,
          eventName: "sales.threshold_reached",
          occurredAt: new Date().toISOString(),
          envelope,
          data: {
            month,
            totalCents: monthlyTotalCents,
            thresholdCents: settings.salesThresholdCents,
            currency: settings.currency,
          },
          suggestedAction: {
            tool: "generate_sales_report",
            reason: `Monthly fulfilled sales for ${month} crossed ${settings.salesThresholdCents} cents. Start a sales report task or open get_sales_summary.`,
            arguments: { periodLabel: month },
          },
        };
        await publishEvent(env, thresholdEvent);
        emittedEventIds.push(thresholdEventId);
      }
    }
  }

  return { emittedEventIds, thresholdReached };
}

/**
 * Queue consumer for `EVENTS_QUEUE`.
 * Re-checks both the originating user and each subscriber against D1 before
 * delivering, isolates fan-out to `msg.envelope.orgId`, and deduplicates by `eventId`.
 */
export async function processEventMessage(
  env: Env,
  msg: DomainEventMessage,
): Promise<{
  refused: boolean;
  reason?: string;
  deliveredCount: number;
  duplicateCount: number;
}> {
  const { envelope } = msg;

  const originator = await resolveTenantMembership(
    env.DB,
    envelope.userId,
    envelope.orgId,
  );
  if (!originator) {
    return {
      refused: true,
      reason: "Originating user is no longer an active member of this company.",
      deliveredCount: 0,
      duplicateCount: 0,
    };
  }

  const companyStub = getCompanyStateStub(env, {
    orgId: envelope.orgId,
    userId: envelope.userId,
  });
  const subscribers = await companyStub.listCompanySubscribers();

  let deliveredCount = 0;
  let duplicateCount = 0;

  for (const sub of subscribers) {
    // Defense in depth: never deliver across companies
    if (sub.orgId !== envelope.orgId) {
      continue;
    }
    if (!matchesEventFilter(sub, msg)) {
      continue;
    }

    const activeSubscriber = await resolveTenantMembership(
      env.DB,
      sub.userId,
      envelope.orgId,
    );
    if (!activeSubscriber) {
      await companyStub.removeCompanySubscriber(sub.subscriptionId);
      continue;
    }

    const userStub = getUserStateStub(env, {
      orgId: envelope.orgId,
      userId: sub.userId,
    });
    const res = await userStub.deliverEvent({
      eventId: msg.eventId,
      name: msg.eventName,
      occurredAt: msg.occurredAt,
      orgId: envelope.orgId,
      data: msg.data,
      suggestedAction: msg.suggestedAction,
    });

    if (res.duplicate) {
      duplicateCount += 1;
      continue;
    }

    deliveredCount += 1;

    if (sub.delivery === "webhook" && sub.webhookUrl) {
      try {
        await fetch(sub.webhookUrl, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-MCP-Event-Id": msg.eventId,
            "X-MCP-Event-Name": msg.eventName,
          },
          body: JSON.stringify({
            eventId: msg.eventId,
            name: msg.eventName,
            occurredAt: msg.occurredAt,
            data: msg.data,
            suggestedAction: msg.suggestedAction,
          }),
          signal: AbortSignal.timeout(5000),
        });
      } catch {
        // Webhook failure is non-fatal; the event remains stored in UserState for poll/fallback
      }
    }
  }

  return {
    refused: false,
    deliveredCount,
    duplicateCount,
  };
}
