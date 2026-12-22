import { env, SELF } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import authMigrationSql from "../../migrations/0001_better_auth.sql?raw";
import tenantsMigrationSql from "../../migrations/0002_tenants.sql?raw";
import type { CallerContext } from "../../src/auth";
import {
  pollEventsForCaller,
  processEventMessage,
  subscribeForCaller,
  type DomainEventMessage,
} from "../../src/events";
import { createTenantEnvelope } from "../../src/tenant";
import { getUserStateStub } from "../../src/user-state";

async function applyD1Migrations() {
  for (const sql of [authMigrationSql, tenantsMigrationSql]) {
    const statements = sql
      .split(";")
      .map((s: string) => s.trim())
      .filter((s: string) => s.length > 0);
    for (const stmt of statements) {
      await env.DB.prepare(stmt).run();
    }
  }
}

async function createUserAndAccessToken(
  name: string,
  email: string,
): Promise<{ userId: string; accessToken: string }> {
  const signUpRes = await SELF.fetch("http://localhost/api/auth/sign-up/email", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name, email, password: "Password1234!" }),
  });
  expect(signUpRes.status).toBe(200);
  const signUpJson = (await signUpRes.json()) as { user: { id: string } };
  const rawCookie = signUpRes.headers.get("set-cookie") ?? "";
  const cookie = rawCookie
    .split(/,(?=\s*[^;]+=[^;]+)/)
    .map((c) => c.split(";")[0].trim())
    .join("; ");

  const regRes = await SELF.fetch("http://localhost/api/auth/oauth2/register", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      client_name: `Events Test Client for ${name}`,
      redirect_uris: ["https://example.com/callback"],
      grant_types: ["authorization_code"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
    }),
  });
  expect(regRes.status).toBe(201);
  const client = (await regRes.json()) as { client_id: string };

  const verifier = "events-pkce-verifier-0123456789abcdef0123456789abcdef01";
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(verifier),
  );
  const challenge = btoa(String.fromCharCode(...new Uint8Array(digest)))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");

  const authUrl = new URL("http://localhost/api/auth/oauth2/authorize");
  authUrl.searchParams.set("client_id", client.client_id);
  authUrl.searchParams.set("redirect_uri", "https://example.com/callback");
  authUrl.searchParams.set("response_type", "code");
  authUrl.searchParams.set("scope", "openid profile email");
  authUrl.searchParams.set("code_challenge", challenge);
  authUrl.searchParams.set("code_challenge_method", "S256");
  authUrl.searchParams.set("resource", "http://localhost/mcp");

  const authRes = await SELF.fetch(authUrl.toString(), {
    headers: { Cookie: cookie },
    redirect: "manual",
  });

  let callbackLocation = authRes.headers.get("location") ?? "";
  if (callbackLocation.includes("/consent")) {
    const consentCookie = authRes.headers.get("set-cookie") ?? cookie;
    const consentRes = await SELF.fetch(
      "http://localhost/api/auth/oauth2/consent",
      {
        method: "POST",
        headers: {
          Origin: "http://localhost",
          "Content-Type": "application/json",
          Cookie: `${cookie}; ${consentCookie}`,
        },
        body: JSON.stringify({
          accept: true,
          oauth_query: new URL(callbackLocation, "http://localhost").search.slice(1),
        }),
      },
    );
    expect(consentRes.status).toBe(200);
    const consentJson = (await consentRes.json()) as {
      redirectURI?: string;
      url?: string;
    };
    callbackLocation = consentJson.redirectURI ?? consentJson.url ?? "";
  }

  const code = new URL(callbackLocation, "http://localhost").searchParams.get("code");
  expect(code).toBeTruthy();

  const tokenRes = await SELF.fetch("http://localhost/api/auth/oauth2/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      code: code!,
      redirect_uri: "https://example.com/callback",
      client_id: client.client_id,
      code_verifier: verifier,
      resource: "http://localhost/mcp",
    }),
  });
  expect(tokenRes.status).toBe(200);
  const tokenJson = (await tokenRes.json()) as { access_token: string };
  return { userId: signUpJson.user.id, accessToken: tokenJson.access_token };
}

async function seedMembership(
  orgId: string,
  orgName: string,
  userId: string,
  role: string,
) {
  const now = Date.now();
  await env.DB.prepare(
    `INSERT OR IGNORE INTO organization (id, name, slug, createdAt) VALUES (?, ?, ?, ?)`,
  )
    .bind(orgId, orgName, orgId, now)
    .run();
  await env.DB.prepare(
    `INSERT OR REPLACE INTO member (id, organizationId, userId, role, createdAt) VALUES (?, ?, ?, ?, ?)`,
  )
    .bind(`mem-${orgId}-${userId}`, orgId, userId, role, now)
    .run();
  await env.DB.prepare(
    `INSERT OR IGNORE INTO tenants (org_id, tier, db_binding, created_at) VALUES (?, 'shared', 'HYPERDRIVE', ?)`,
  )
    .bind(orgId, now)
    .run();
}

describe("MCP Events extension, tenant isolation, and deduplication", () => {
  let userA: { userId: string; accessToken: string };
  let userB: { userId: string; accessToken: string };
  let callerA: CallerContext;
  let callerB: CallerContext;

  beforeAll(async () => {
    await applyD1Migrations();
    userA = await createUserAndAccessToken("Alice Events", "alice-events@example.com");
    userB = await createUserAndAccessToken("Bob Events", "bob-events@example.com");

    await seedMembership("org-events-a", "Events Corp A", userA.userId, "admin");
    await seedMembership("org-events-b", "Events Corp B", userB.userId, "admin");

    callerA = {
      orgId: "org-events-a",
      orgName: "Events Corp A",
      userId: userA.userId,
      role: "admin",
      tier: "shared",
      dbBinding: "HYPERDRIVE",
    };

    callerB = {
      orgId: "org-events-b",
      orgName: "Events Corp B",
      userId: userB.userId,
      role: "admin",
      tier: "shared",
      dbBinding: "HYPERDRIVE",
    };
  });

  it("lists event definitions over JSON-RPC events/list", async () => {
    const res = await SELF.fetch("http://localhost/mcp", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${userA.accessToken}`,
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "events/list",
      }),
    });
    expect(res.status).toBe(200);
    const json = (await res.json()) as {
      result: { events: Array<{ name: string }> };
    };
    const names = json.result.events.map((e) => e.name);
    expect(names).toContain("order.created");
    expect(names).toContain("sales.threshold_reached");
  });

  it("isolates events by company and ignores duplicate deliveries", async () => {
    await subscribeForCaller(env, callerA, {
      eventName: "order.created",
      delivery: "poll",
    });
    await subscribeForCaller(env, callerB, {
      eventName: "order.created",
      delivery: "poll",
    });

    const eventId = `evt-test-${crypto.randomUUID().slice(0, 8)}`;
    const msg: DomainEventMessage = {
      kind: "domain_event",
      eventId,
      eventName: "order.created",
      occurredAt: new Date().toISOString(),
      envelope: createTenantEnvelope(callerA),
      data: {
        orderId: "ord-1234",
        customerName: "Acme Retail",
        totalCents: 25000,
        status: "fulfilled",
        orderedAt: "2026-12-22",
      },
    };

    // First delivery
    const first = await processEventMessage(env, msg);
    expect(first.refused).toBe(false);
    expect(first.deliveredCount).toBe(1);
    expect(first.duplicateCount).toBe(0);

    // Duplicate delivery of the exact same eventId
    const duplicate = await processEventMessage(env, msg);
    expect(duplicate.refused).toBe(false);
    expect(duplicate.deliveredCount).toBe(0);
    expect(duplicate.duplicateCount).toBe(1);

    // Company A receives exactly 1 copy; Company B receives 0
    const pollA = await pollEventsForCaller(env, callerA);
    const pollB = await pollEventsForCaller(env, callerB);

    expect(pollA.events.filter((e) => e.eventId === eventId)).toHaveLength(1);
    expect(pollB.events.filter((e) => e.eventId === eventId)).toHaveLength(0);
  });

  it("claims monthly threshold notifications at most once per month+threshold", async () => {
    const stub = getUserStateStub(env, callerA);
    const first = await stub.claimThresholdNotification("2026-12", 100000);
    const second = await stub.claimThresholdNotification("2026-12", 100000);
    const higher = await stub.claimThresholdNotification("2026-12", 200000);

    expect(first).toBe(true);
    expect(second).toBe(false);
    expect(higher).toBe(true);
  });

  it("refuses event delivery when originating user is removed from the company", async () => {
    const removedUser = await createUserAndAccessToken(
      "Removed User",
      "removed-events@example.com",
    );
    await seedMembership(
      "org-events-a",
      "Events Corp A",
      removedUser.userId,
      "member",
    );

    // Remove membership before queue consumer runs
    await env.DB.prepare(
      `DELETE FROM member WHERE organizationId = ? AND userId = ?`,
    )
      .bind("org-events-a", removedUser.userId)
      .run();

    const msg: DomainEventMessage = {
      kind: "domain_event",
      eventId: `evt-removed-${crypto.randomUUID().slice(0, 8)}`,
      eventName: "order.created",
      occurredAt: new Date().toISOString(),
      envelope: createTenantEnvelope({
        orgId: "org-events-a",
        userId: removedUser.userId,
      }),
      data: {
        orderId: "ord-9999",
        customerName: "Ghost Co",
        totalCents: 1000,
        status: "pending",
        orderedAt: "2026-12-22",
      },
    };

    const res = await processEventMessage(env, msg);
    expect(res.refused).toBe(true);
    expect(res.deliveredCount).toBe(0);
  });
});
