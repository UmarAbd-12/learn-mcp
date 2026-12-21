import { env, SELF } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import authMigrationSql from "../../migrations/0001_better_auth.sql?raw";
import tenantsMigrationSql from "../../migrations/0002_tenants.sql?raw";
import { forTenant } from "../../src/db";
import { getUserStateStub, WRITE_RATE_LIMIT } from "../../src/user-state";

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
      client_name: `DO Test Client for ${name}`,
      redirect_uris: ["https://example.com/callback"],
      grant_types: ["authorization_code"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
    }),
  });
  expect(regRes.status).toBe(201);
  const client = (await regRes.json()) as { client_id: string };

  const verifier = "do-pkce-verifier-0123456789abcdef0123456789abcdef0123";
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

async function callMcp(
  token: string,
  method: string,
  params: Record<string, unknown>,
  id: number,
) {
  const res = await SELF.fetch("http://localhost/mcp", {
    method: "POST",
    headers: {
      Host: "localhost",
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      "MCP-Protocol-Version": "2026-07-28",
      "Mcp-Method": method,
      ...(typeof (params.name ?? params.uri) === "string"
        ? { "Mcp-Name": String(params.name ?? params.uri) }
        : {}),
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id,
      method,
      params: {
        ...params,
        _meta: {
          "io.modelcontextprotocol/protocolVersion": "2026-07-28",
          "io.modelcontextprotocol/clientCapabilities": {},
        },
      },
    }),
  });
  expect(res.status).toBe(200);
  return (await res.json()) as {
    result?: Record<string, unknown> & {
      isError?: boolean;
      content?: Array<{ type: string; text?: string }>;
      structuredContent?: Record<string, unknown>;
    };
  };
}

describe("step-11 UserState Durable Object", () => {
  beforeAll(async () => {
    await applyD1Migrations();
  });

  it("isolates UserState objects by orgId + userId even when userId is identical", async () => {
    const stubA = getUserStateStub(env, { orgId: "org-alpha", userId: "same-user" });
    const stubB = getUserStateStub(env, { orgId: "org-beta", userId: "same-user" });

    await stubA.addToDraft({
      customerId: "cust-alpha",
      items: [{ productId: "prod-1", quantity: 2 }],
    });

    const draftA = await stubA.viewDraft();
    const draftB = await stubB.viewDraft();

    expect(draftA?.customerId).toBe("cust-alpha");
    expect(draftB).toBeNull();
  });

  it("builds a draft order across calls, submits to Neon, and enforces the 20/min write rate limit", async () => {
    const user = await createUserAndAccessToken(
      "DO Draft User",
      "do-user-s11@stockroom.example",
    );

    const membership = await env.DB.prepare(
      `SELECT organizationId AS orgId FROM member WHERE userId = ? LIMIT 1`,
    )
      .bind(user.userId)
      .first<{ orgId: string }>();
    const orgId = membership!.orgId;

    // Seed one customer and one product into this test user's Neon org
    await forTenant(env, orgId, async (client) => {
      await client.query(
        `INSERT INTO customers (org_id, customer_id, name, email, city)
         VALUES ($1, 'cust-do-1', 'DO Test Buyer', 'buyer@do.example', 'Lahore')`,
        [orgId],
      );
      await client.query(
        `INSERT INTO categories (org_id, category_id, name) VALUES ($1, 'cat-do', 'Test')`,
        [orgId],
      );
      await client.query(
        `INSERT INTO products (org_id, product_id, category_id, name, catalog_price_cents)
         VALUES ($1, 'prod-do-1', 'cat-do', 'DO Product', 1500)`,
        [orgId],
      );
    });

    // Build draft over multiple calls
    await callMcp(
      user.accessToken,
      "tools/call",
      {
        name: "add_to_draft",
        arguments: { customerId: "cust-do-1", status: "fulfilled" },
      },
      1,
    );
    await callMcp(
      user.accessToken,
      "tools/call",
      {
        name: "add_to_draft",
        arguments: { items: [{ productId: "prod-do-1", quantity: 3 }] },
      },
      2,
    );

    const view1 = await callMcp(
      user.accessToken,
      "tools/call",
      { name: "view_draft", arguments: {} },
      3,
    );
    expect((view1.result?.structuredContent?.draft as { customerId: string }).customerId).toBe(
      "cust-do-1",
    );

    // Submit draft -> creates order in Neon & clears draft
    const submitRes = await callMcp(
      user.accessToken,
      "tools/call",
      { name: "submit_draft", arguments: {} },
      4,
    );
    expect(submitRes.result?.isError).not.toBe(true);
    expect(submitRes.result?.structuredContent?.totalCents).toBe(4500);

    const viewAfter = await callMcp(
      user.accessToken,
      "tools/call",
      { name: "view_draft", arguments: {} },
      5,
    );
    expect(viewAfter.result?.structuredContent?.draft).toBeNull();

    // Exhaust remaining write-tool quota (already used 3 writes: 2 add_to_draft + 1 submit_draft)
    for (let i = 3; i < WRITE_RATE_LIMIT; i++) {
      const okRes = await callMcp(
        user.accessToken,
        "tools/call",
        { name: "clear_draft", arguments: {} },
        100 + i,
      );
      expect(okRes.result?.isError).not.toBe(true);
    }

    // 21st write call in the minute must be rate-limited
    const limitedRes = await callMcp(
      user.accessToken,
      "tools/call",
      { name: "clear_draft", arguments: {} },
      999,
    );
    expect(limitedRes.result?.isError).toBe(true);
    expect(limitedRes.result?.content?.[0]?.text).toContain("Rate limit exceeded");
  });
});
