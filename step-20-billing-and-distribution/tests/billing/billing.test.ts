import { env, SELF } from "cloudflare:test";
import { beforeAll, describe, expect, it, vi } from "vitest";
import authMigrationSql from "../../migrations/0001_better_auth.sql?raw";
import tenantsMigrationSql from "../../migrations/0002_tenants.sql?raw";
import type { CallerContext } from "../../src/auth";
import {
  createCheckoutSessionForCompany,
  getCompanyPlan,
  processStripeWebhookEvent,
  verifyStripeSignature,
  type StripeWebhookEvent,
} from "../../src/billing";
import { processImportBatch, type ImportBatchMessage } from "../../src/queues";
import { createTenantEnvelope } from "../../src/tenant";
import { getCompanyStateStub } from "../../src/user-state";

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
  beforeToken?: (userId: string) => Promise<void>,
): Promise<{ userId: string; accessToken: string }> {
  const signUpRes = await SELF.fetch("http://localhost/api/auth/sign-up/email", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name, email, password: "Password1234!" }),
  });
  expect(signUpRes.status).toBe(200);
  const signUpJson = (await signUpRes.json()) as { user: { id: string } };
  if (beforeToken) {
    await beforeToken(signUpJson.user.id);
  }
  const rawCookie = signUpRes.headers.get("set-cookie") ?? "";
  const cookie = rawCookie
    .split(/,(?=\s*[^;]+=[^;]+)/)
    .map((c) => c.split(";")[0].trim())
    .join("; ");

  const regRes = await SELF.fetch("http://localhost/api/auth/oauth2/register", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      client_name: `Billing Test Client for ${name}`,
      redirect_uris: ["https://example.com/callback"],
      grant_types: ["authorization_code"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
    }),
  });
  expect(regRes.status).toBe(201);
  const client = (await regRes.json()) as { client_id: string };

  const verifier = "bill-pkce-verifier-0123456789abcdef0123456789abcdef012";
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

async function callMcpTool(
  accessToken: string,
  name: string,
  args: Record<string, unknown>,
) {
  const res = await SELF.fetch("http://localhost/mcp", {
    method: "POST",
    headers: {
      Host: "localhost",
      Authorization: `Bearer ${accessToken}`,
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      "MCP-Protocol-Version": "2026-07-28",
      "Mcp-Method": "tools/call",
      "Mcp-Name": name,
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: Math.floor(Math.random() * 10000),
      method: "tools/call",
      params: {
        name,
        arguments: args,
        _meta: {
          "io.modelcontextprotocol/protocolVersion": "2026-07-28",
          "io.modelcontextprotocol/clientCapabilities": {},
        },
      },
    }),
  });
  expect(res.status).toBe(200);
  const text = await res.text();
  const dataLine = text.split(/\r?\n/).find((l) => l.startsWith("data: "));
  const json = JSON.parse(dataLine ? dataLine.slice(6) : text) as {
    result?: {
      isError?: boolean;
      content?: Array<{ text: string }>;
      structuredContent?: Record<string, unknown>;
    };
  };
  return json.result!;
}

describe("step-20 billing, Stripe webhooks, and quota isolation", () => {
  let adminA: { userId: string; accessToken: string };
  let memberA: { userId: string; accessToken: string };
  let adminB: { userId: string; accessToken: string };
  let callerA: CallerContext;
  let callerB: CallerContext;

  beforeAll(async () => {
    await applyD1Migrations();
    const orgA = `org-bill-a-${crypto.randomUUID().slice(0, 6)}`;
    const orgB = `org-bill-b-${crypto.randomUUID().slice(0, 6)}`;

    adminA = await createUserAndAccessToken("Admin Bill A", "admin-bill-a@example.com", async (uid) => {
      await env.DB.prepare(`DELETE FROM member WHERE userId = ?`).bind(uid).run();
      await seedMembership(orgA, "Billing Corp A", uid, "admin");
    });
    memberA = await createUserAndAccessToken("Member Bill A", "member-bill-a@example.com", async (uid) => {
      await env.DB.prepare(`DELETE FROM member WHERE userId = ?`).bind(uid).run();
      await seedMembership(orgA, "Billing Corp A", uid, "member");
    });
    adminB = await createUserAndAccessToken("Admin Bill B", "admin-bill-b@example.com", async (uid) => {
      await env.DB.prepare(`DELETE FROM member WHERE userId = ?`).bind(uid).run();
      await seedMembership(orgB, "Billing Corp B", uid, "admin");
    });

    callerA = {
      orgId: orgA,
      orgName: "Billing Corp A",
      userId: adminA.userId,
      role: "admin",
      tier: "shared",
      dbBinding: "HYPERDRIVE",
    };
    callerB = {
      orgId: orgB,
      orgName: "Billing Corp B",
      userId: adminB.userId,
      role: "admin",
      tier: "shared",
      dbBinding: "HYPERDRIVE",
    };
  }, 30000);

  it("refuses upgrade_plan for a non-admin member", async () => {
    const res = await callMcpTool(memberA.accessToken, "upgrade_plan", {
      planId: "pro",
    });
    expect(res.isError).toBe(true);
    expect(res.content?.[0]?.text).toContain("Forbidden (403)");
  });

  it("throws DomainError when STRIPE_SECRET_KEY is missing instead of returning a fake checkout URL", async () => {
    await expect(
      createCheckoutSessionForCompany(
        { ...env, STRIPE_SECRET_KEY: "" },
        callerA,
        "pro",
        "http://localhost:8787",
      ),
    ).rejects.toThrow(/STRIPE_SECRET_KEY/i);
  });

  it("ignores forged webhook metadata, deduplicates events, and ignores older out-of-order events", async () => {
    const mockSessionId = `cs_test_mock_${crypto.randomUUID().slice(0, 10)}`;
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          id: mockSessionId,
          url: `https://checkout.stripe.com/c/pay/${mockSessionId}`,
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );
    const session = await createCheckoutSessionForCompany(
      { ...env, STRIPE_SECRET_KEY: "sk_test_mock_key" },
      callerA,
      "pro",
      "http://localhost:8787",
    );
    fetchSpy.mockRestore();

    const subId = `sub_test_${crypto.randomUUID().slice(0, 10)}`;
    const eventId = `evt_test_${crypto.randomUUID().slice(0, 10)}`;
    const nowSec = Math.floor(Date.now() / 1000);

    // Webhook carries forged metadata naming orgB, but session belongs to orgA
    const completedEvent: StripeWebhookEvent = {
      id: eventId,
      type: "checkout.session.completed",
      created: nowSec,
      data: {
        object: {
          id: session.sessionId,
          customer: "cus_test_a",
          subscription: subId,
          metadata: { orgId: callerB.orgId },
        },
      },
    };

    const first = await processStripeWebhookEvent(env, completedEvent);
    expect(first.processed).toBe(true);
    expect(first.orgId).toBe(callerA.orgId);
    expect(first.planId).toBe("pro");

    // Duplicate delivery of the exact same event.id is ignored
    const dup = await processStripeWebhookEvent(env, completedEvent);
    expect(dup.processed).toBe(false);
    expect(dup.reason).toBe("duplicate_event");

    // Company B must remain on free plan
    const planA = await getCompanyPlan(env, callerA);
    const planB = await getCompanyPlan(env, callerB);
    expect(planA.planId).toBe("pro");
    expect(planB.planId).toBe("free");

    // Out-of-order older event must not undo the newer pro plan
    const olderEvent: StripeWebhookEvent = {
      id: `evt_old_${crypto.randomUUID().slice(0, 10)}`,
      type: "customer.subscription.deleted",
      created: nowSec - 600,
      data: { object: { id: subId } },
    };
    const outOfOrder = await processStripeWebhookEvent(env, olderEvent);
    expect(outOfOrder.processed).toBe(false);
    expect(outOfOrder.reason).toBe("out_of_order_older_event");
    expect((await getCompanyPlan(env, callerA)).planId).toBe("pro");

    // Valid newer cancellation marks subscription cancelled and stops queued imports
    const cancelEvent: StripeWebhookEvent = {
      id: `evt_cancel_${crypto.randomUUID().slice(0, 10)}`,
      type: "customer.subscription.deleted",
      created: nowSec + 10,
      data: { object: { id: subId } },
    };
    const cancelled = await processStripeWebhookEvent(env, cancelEvent);
    expect(cancelled.processed).toBe(true);

    const importMsg: ImportBatchMessage = {
      envelope: createTenantEnvelope(callerA),
      importId: `imp-${crypto.randomUUID().slice(0, 8)}`,
      rows: [],
    };
    const importRes = await processImportBatch(env, importMsg);
    expect(importRes.refused).toBe(true);
    expect(importRes.reason).toContain("subscription is no longer active");
  });

  it("enforces atomic Durable Object usage limit under 20 concurrent calls", async () => {
    const stub = getCompanyStateStub(env, callerB);
    const month = "2099-01";
    const limit = 5;

    const results = await Promise.all(
      Array.from({ length: 20 }, () => stub.consumeMonthlyUsage(month, limit, 1)),
    );
    const allowedCount = results.filter((r) => r.allowed).length;
    const deniedCount = results.filter((r) => !r.allowed).length;

    expect(allowedCount).toBe(5);
    expect(deniedCount).toBe(15);
  });

  it("verifies Stripe-Signature HMAC-SHA256 headers", async () => {
    const secret = "whsec_test_secret_12345";
    const payload = JSON.stringify({ id: "evt_1", type: "ping" });
    const ts = Math.floor(Date.now() / 1000);

    const key = await crypto.subtle.importKey(
      "raw",
      new TextEncoder().encode(secret),
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["sign"],
    );
    const sig = new Uint8Array(
      await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${ts}.${payload}`)),
    );
    const hex = Array.from(sig)
      .map((b) => b.toString(16).padStart(2, "0"))
      .join("");

    expect(await verifyStripeSignature(payload, `t=${ts},v1=${hex}`, secret)).toBe(true);
    expect(await verifyStripeSignature(payload, `t=${ts},v1=deadbeef`, secret)).toBe(false);
  });
});
