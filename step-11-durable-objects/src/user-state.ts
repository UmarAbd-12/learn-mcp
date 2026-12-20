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
