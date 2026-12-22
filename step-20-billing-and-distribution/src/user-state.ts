import { DurableObject } from "cloudflare:workers";
import type { CallerContext } from "./auth";
import { tenantObjectName } from "./tenant";

export const DRAFT_TTL_MS = 24 * 60 * 60 * 1000;
export const WRITE_RATE_LIMIT = 20;
export const WRITE_RATE_WINDOW_MS = 60_000;

export interface DraftItem {
  productId: string;
  quantity: number;
}

export interface DraftOrder {
  customerId?: string;
  status: "pending" | "fulfilled";
  items: DraftItem[];
  updatedAt: string;
}

export interface RateLimitResult {
  allowed: boolean;
  count: number;
  limit: number;
  retryAfterSeconds: number;
}

export type EventName = "order.created" | "sales.threshold_reached";
export type DeliveryMode = "poll" | "push" | "webhook";

export interface EventFilter {
  status?: "pending" | "fulfilled";
  minTotalCents?: number;
  month?: string;
}

export interface EventSubscription {
  subscriptionId: string;
  orgId: string;
  userId: string;
  eventName: EventName;
  delivery: DeliveryMode;
  filter?: EventFilter;
  webhookUrl?: string;
  createdAt: string;
}

export type EventPrimitive = string | number | boolean | null;
export type EventPayload = Record<string, EventPrimitive>;

export interface StoredEvent {
  seq: number;
  eventId: string;
  name: EventName;
  occurredAt: string;
  cursor: string;
  orgId: string;
  data: EventPayload;
  suggestedAction?: {
    tool: string;
    reason: string;
    arguments?: EventPayload;
  };
}

const MAX_STORED_EVENTS = 100;
const MAX_SEEN_EVENT_IDS = 500;

/**
 * Per-user Durable Object (named `org:<orgId>:user:<userId>`) holding
 * strongly consistent draft orders and write-tool rate limits.
 */
export class UserState extends DurableObject<Env> {
  async addToDraft(input: {
    customerId?: string;
    status?: "pending" | "fulfilled";
    items?: DraftItem[];
  }): Promise<DraftOrder> {
    const existing = (await this.ctx.storage.get<DraftOrder>("draft")) ?? {
      status: "pending" as const,
      items: [],
      updatedAt: new Date().toISOString(),
    };

    if (input.customerId !== undefined) {
      existing.customerId = input.customerId;
    }
    if (input.status !== undefined) {
      existing.status = input.status;
    }
    if (input.items && input.items.length > 0) {
      for (const incoming of input.items) {
        const found = existing.items.find(
          (i) => i.productId === incoming.productId,
        );
        if (found) {
          found.quantity += incoming.quantity;
        } else {
          existing.items.push({
            productId: incoming.productId,
            quantity: incoming.quantity,
          });
        }
      }
    }

    existing.updatedAt = new Date().toISOString();
    await this.ctx.storage.put("draft", existing);
    await this.ctx.storage.setAlarm(Date.now() + DRAFT_TTL_MS);
    return existing;
  }

  async viewDraft(): Promise<DraftOrder | null> {
    return (await this.ctx.storage.get<DraftOrder>("draft")) ?? null;
  }

  async clearDraft(): Promise<{ cleared: boolean }> {
    const existed = Boolean(await this.ctx.storage.get<DraftOrder>("draft"));
    await this.ctx.storage.delete("draft");
    await this.ctx.storage.deleteAlarm();
    return { cleared: existed };
  }

  async checkRateLimit(
    limit: number = WRITE_RATE_LIMIT,
    windowMs: number = WRITE_RATE_WINDOW_MS,
  ): Promise<RateLimitResult> {
    const now = Date.now();
    const stored =
      (await this.ctx.storage.get<{ timestamps: number[] }>("rateLimit")) ?? {
        timestamps: [],
      };
    const recent = stored.timestamps.filter((ts) => ts > now - windowMs);

    if (recent.length >= limit) {
      const oldest = recent[0];
      const retryAfterSeconds = Math.max(
        1,
        Math.ceil((oldest + windowMs - now) / 1000),
      );
      return {
        allowed: false,
        count: recent.length,
        limit,
        retryAfterSeconds,
      };
    }

    recent.push(now);
    await this.ctx.storage.put("rateLimit", { timestamps: recent });
    return {
      allowed: true,
      count: recent.length,
      limit,
      retryAfterSeconds: 0,
    };
  }

  async alarm(): Promise<void> {
    await this.ctx.storage.delete("draft");
  }

  async addSubscription(sub: EventSubscription): Promise<EventSubscription> {
    const subs =
      (await this.ctx.storage.get<EventSubscription[]>("eventSubscriptions")) ??
      [];
    const next = subs.filter(
      (s) =>
        !(
          s.eventName === sub.eventName &&
          s.delivery === sub.delivery &&
          s.webhookUrl === sub.webhookUrl
        ),
    );
    next.push(sub);
    await this.ctx.storage.put("eventSubscriptions", next);
    return sub;
  }

  async removeSubscription(subscriptionId: string): Promise<boolean> {
    const subs =
      (await this.ctx.storage.get<EventSubscription[]>("eventSubscriptions")) ??
      [];
    const next = subs.filter((s) => s.subscriptionId !== subscriptionId);
    if (next.length === subs.length) {
      return false;
    }
    await this.ctx.storage.put("eventSubscriptions", next);
    return true;
  }

  async listSubscriptions(): Promise<EventSubscription[]> {
    return (
      (await this.ctx.storage.get<EventSubscription[]>("eventSubscriptions")) ??
      []
    );
  }

  /**
   * Records a delivered event idempotently. Returns `{ delivered: false, duplicate: true }`
   * if `event.eventId` was already seen by this user's Durable Object.
   */
  async deliverEvent(event: {
    eventId: string;
    name: EventName;
    occurredAt: string;
    orgId: string;
    data: EventPayload;
    suggestedAction?: {
      tool: string;
      reason: string;
      arguments?: EventPayload;
    };
  }): Promise<{ delivered: boolean; duplicate: boolean; stored?: StoredEvent }> {
    const seen =
      (await this.ctx.storage.get<string[]>("seenEventIds")) ?? [];
    if (seen.includes(event.eventId)) {
      return { delivered: false, duplicate: true };
    }

    const nextSeq =
      ((await this.ctx.storage.get<number>("eventSeq")) ?? 0) + 1;
    const stored: StoredEvent = {
      seq: nextSeq,
      eventId: event.eventId,
      name: event.name,
      occurredAt: event.occurredAt,
      cursor: String(nextSeq),
      orgId: event.orgId,
      data: event.data,
      suggestedAction: event.suggestedAction,
    };

    const events =
      (await this.ctx.storage.get<StoredEvent[]>("recentEvents")) ?? [];
    events.push(stored);
    if (events.length > MAX_STORED_EVENTS) {
      events.splice(0, events.length - MAX_STORED_EVENTS);
    }

    seen.push(event.eventId);
    if (seen.length > MAX_SEEN_EVENT_IDS) {
      seen.splice(0, seen.length - MAX_SEEN_EVENT_IDS);
    }

    await this.ctx.storage.put("eventSeq", nextSeq);
    await this.ctx.storage.put("recentEvents", events);
    await this.ctx.storage.put("seenEventIds", seen);

    return { delivered: true, duplicate: false, stored };
  }

  async pollEvents(options?: {
    cursor?: string;
    limit?: number;
    eventName?: EventName;
  }): Promise<{
    events: StoredEvent[];
    nextCursor: string | null;
    hasMore: boolean;
  }> {
    const all =
      (await this.ctx.storage.get<StoredEvent[]>("recentEvents")) ?? [];
    const afterSeq = options?.cursor ? Number(options.cursor) : 0;
    const limit = Math.min(Math.max(options?.limit ?? 10, 1), 50);

    let filtered = Number.isFinite(afterSeq) && afterSeq > 0
      ? all.filter((e) => e.seq > afterSeq)
      : all;

    if (options?.eventName) {
      filtered = filtered.filter((e) => e.name === options.eventName);
    }

    const slice = filtered.slice(0, limit);
    const hasMore = filtered.length > slice.length;
    const nextCursor =
      slice.length > 0 ? slice[slice.length - 1].cursor : (options?.cursor ?? null);

    return {
      events: slice,
      nextCursor,
      hasMore,
    };
  }

  /**
   * Ensures `sales.threshold_reached` is emitted at most once per month+threshold
   * for this user/company state.
   */
  async claimThresholdNotification(
    month: string,
    thresholdCents: number,
  ): Promise<boolean> {
    const sent =
      (await this.ctx.storage.get<Record<string, number>>(
        "lastThresholdSent",
      )) ?? {};
    if (sent[month] !== undefined && sent[month] >= thresholdCents) {
      return false;
    }
    sent[month] = thresholdCents;
    await this.ctx.storage.put("lastThresholdSent", sent);
    return true;
  }

  // Company-scoped subscriber registry methods (used on `org:<orgId>:company` DO)
  async addCompanySubscriber(sub: EventSubscription): Promise<void> {
    const subs =
      (await this.ctx.storage.get<EventSubscription[]>("companySubscribers")) ??
      [];
    const next = subs.filter(
      (s) =>
        !(
          s.userId === sub.userId &&
          s.eventName === sub.eventName &&
          s.delivery === sub.delivery &&
          s.webhookUrl === sub.webhookUrl
        ),
    );
    next.push(sub);
    await this.ctx.storage.put("companySubscribers", next);
  }

  async removeCompanySubscriber(subscriptionId: string): Promise<void> {
    const subs =
      (await this.ctx.storage.get<EventSubscription[]>("companySubscribers")) ??
      [];
    const next = subs.filter((s) => s.subscriptionId !== subscriptionId);
    await this.ctx.storage.put("companySubscribers", next);
  }

  async listCompanySubscribers(): Promise<EventSubscription[]> {
    return (
      (await this.ctx.storage.get<EventSubscription[]>("companySubscribers")) ??
      []
    );
  }

  // Company-scoped monthly usage metering (used on `org:<orgId>:company` DO)
  async getMonthlyUsage(periodMonth: string): Promise<number> {
    const key = `usage:${periodMonth}`;
    return (await this.ctx.storage.get<number>(key)) ?? 0;
  }

  async consumeMonthlyUsage(
    periodMonth: string,
    limit: number,
    cost: number = 1,
  ): Promise<{
    allowed: boolean;
    used: number;
    limit: number;
    remaining: number;
  }> {
    const key = `usage:${periodMonth}`;
    const current = (await this.ctx.storage.get<number>(key)) ?? 0;
    if (current + cost > limit) {
      return {
        allowed: false,
        used: current,
        limit,
        remaining: Math.max(0, limit - current),
      };
    }
    const next = current + cost;
    await this.ctx.storage.put(key, next);
    return {
      allowed: true,
      used: next,
      limit,
      remaining: Math.max(0, limit - next),
    };
  }
}

/**
 * Resolves the caller's UserState Durable Object stub using the verified
 * company and user IDs (`org:<orgId>:user:<userId>`), never from tool input.
 */
export function getUserStateStub(
  env: Env,
  caller: Pick<CallerContext, "orgId" | "userId">,
) {
  const name = tenantObjectName(caller, "user");
  const id = env.USER_STATE.idFromName(name);
  return env.USER_STATE.get(id);
}

/**
 * Resolves the company-scoped Durable Object stub (`org:<orgId>:company`)
 * for indexing event subscribers within a single company.
 */
export function getCompanyStateStub(
  env: Env,
  caller: Pick<CallerContext, "orgId" | "userId">,
) {
  const name = tenantObjectName(caller, "company");
  const id = env.USER_STATE.idFromName(name);
  return env.USER_STATE.get(id);
}
