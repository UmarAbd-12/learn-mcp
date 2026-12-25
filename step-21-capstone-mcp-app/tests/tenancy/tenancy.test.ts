import { env, SELF } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import authMigrationSql from "../../migrations/0001_better_auth.sql?raw";
import tenantsMigrationSql from "../../migrations/0002_tenants.sql?raw";
import { forTenant } from "../../src/db";
import {
  createTenantEnvelope,
  isAdmin,
  resolveTenantMembership,
  tenantKey,
  tenantObjectName,
} from "../../src/tenant";
import { resolveTenantConnectionString } from "../../src/tenant-router";

interface ToolMeta {
  name: string;
  inputSchema?: {
    properties?: Record<string, unknown>;
  };
  annotations?: {
    readOnlyHint?: boolean;
    destructiveHint?: boolean;
  };
}

interface JsonRpcResult {
  jsonrpc: string;
  id: number | string;
  result?: {
    content?: Array<{ type: string; text?: string }>;
    structuredContent?: Record<string, unknown>;
    isError?: boolean;
    tools?: ToolMeta[];
  };
  error?: { code: number; message: string };
}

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
    body: JSON.stringify({
      name,
      email,
      password: "Password1234!",
    }),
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
      client_name: `Tenancy Test Client for ${name}`,
      redirect_uris: ["https://example.com/callback"],
      grant_types: ["authorization_code"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
    }),
  });
  expect(regRes.status).toBe(201);
  const client = (await regRes.json()) as { client_id: string };

  const verifier = "tenancy-pkce-verifier-0123456789abcdef0123456789abcdef";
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

async function callMcpRaw(
  token: string,
  method: string,
  params: Record<string, unknown>,
  id: number,
): Promise<Response> {
  return SELF.fetch("http://localhost/mcp", {
    method: "POST",
    headers: {
      Host: "localhost",
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      "MCP-Protocol-Version": "2026-07-28",
      "Mcp-Method": method,
      ...(typeof params.name === "string" ? { "Mcp-Name": params.name } : {}),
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
}

async function callMcp(
  token: string,
  method: string,
  params: Record<string, unknown>,
  id: number,
): Promise<JsonRpcResult> {
  const res = await callMcpRaw(token, method, params, id);
  expect(res.status).toBe(200);
  return (await res.json()) as JsonRpcResult;
}

describe("step-07 multi-tenancy & cross-tenant isolation", () => {
  beforeAll(async () => {
    await applyD1Migrations();
  });

  it("builds tenant-scoped KV keys, DO names, and TenantEnvelopes", () => {
    const ctx = { orgId: "org-alpha", userId: "user-1", role: "admin" };
    expect(tenantKey(ctx, "settings")).toBe("org:org-alpha:settings");
    expect(tenantKey(ctx, "cache", "orders")).toBe("org:org-alpha:cache:orders");
    expect(tenantObjectName(ctx, "user")).toBe("org:org-alpha:user:user-1");
    expect(tenantObjectName(ctx, "company")).toBe("org:org-alpha:company");

    const envlp = createTenantEnvelope(ctx, "req-123");
    expect(envlp).toEqual({
      orgId: "org-alpha",
      userId: "user-1",
      requestId: "req-123",
    });

    expect(() => tenantKey({ orgId: "bad:id" }, "settings")).toThrow();
    expect(() => tenantKey(ctx)).toThrow();
    expect(isAdmin({ role: "admin" })).toBe(true);
    expect(isAdmin({ role: "member" })).toBe(false);
  });

  it("routes shared vs dedicated tenants and never falls back for dedicated", () => {
    const fakeEnv = {
      HYPERDRIVE: { connectionString: "postgres://shared-pool/db" },
      HYPERDRIVE_ENTERPRISE: { connectionString: "postgres://enterprise-db/db" },
    } as unknown as Env;

    expect(
      resolveTenantConnectionString(fakeEnv, {
        tier: "shared",
        dbBinding: "HYPERDRIVE",
      }),
    ).toBe("postgres://shared-pool/db");

    expect(
      resolveTenantConnectionString(fakeEnv, {
        tier: "dedicated",
        dbBinding: "HYPERDRIVE_ENTERPRISE",
      }),
    ).toBe("postgres://enterprise-db/db");

    expect(() =>
      resolveTenantConnectionString(fakeEnv, {
        tier: "dedicated",
        dbBinding: "HYPERDRIVE_MISSING",
      }),
    ).toThrow(/not configured/i);
  });

  it("enforces no org_id/user_id tool inputs, KV scoping, role checks, and removal revocation", async () => {
    const alice = await createUserAndAccessToken(
      "Alice Shared",
      "alice-t7@stockroom.example",
    );
    const bob = await createUserAndAccessToken(
      "Bob Dedicated",
      "bob-t7@stockroom.example",
    );

    // 1. No tool accepts org_id or user_id as input
    const listed = await callMcp(alice.accessToken, "tools/list", {}, 1);
    const tools = listed.result?.tools ?? [];
    for (const tool of tools) {
      const props = Object.keys(tool.inputSchema?.properties ?? {});
      expect(props).not.toContain("org_id");
      expect(props).not.toContain("orgId");
      expect(props).not.toContain("user_id");
      expect(props).not.toContain("userId");
    }

    // 2. Register Bob's company as dedicated tier in D1 tenants table
    const bobMembership = await resolveTenantMembership(env.DB, bob.userId);
    expect(bobMembership).not.toBeNull();
    await env.DB.prepare(
      `INSERT OR REPLACE INTO tenants (org_id, tier, db_binding) VALUES (?, 'dedicated', 'HYPERDRIVE')`,
    )
      .bind(bobMembership!.orgId)
      .run();

    const bobUpdatedMembership = await resolveTenantMembership(env.DB, bob.userId);
    expect(bobUpdatedMembership?.tier).toBe("dedicated");

    // 3. Attempting to resolve Alice into Bob's company fails (returns null)
    const crossCompany = await resolveTenantMembership(
      env.DB,
      alice.userId,
      bobMembership!.orgId,
    );
    expect(crossCompany).toBeNull();

    // 4. Alice invites Carol as a member; Carol cannot update settings (403)
    const carol = await createUserAndAccessToken(
      "Carol Member",
      "carol-t7@stockroom.example",
      async (uid) => {
        // Remove Carol's auto-created personal org so she only belongs to Alice's org
        await env.DB.prepare(`DELETE FROM member WHERE userId = ?`)
          .bind(uid)
          .run();

        const inviteRes = await callMcp(
          alice.accessToken,
          "tools/call",
          {
            name: "invite_member",
            arguments: { email: "carol-t7@stockroom.example", role: "member" },
          },
          2,
        );
        expect(inviteRes.result?.isError).not.toBe(true);
      },
    );

    const forbiddenUpdate = await callMcp(
      carol.accessToken,
      "tools/call",
      {
        name: "update_company_settings",
        arguments: {
          currency: "EUR",
          fiscalYearStart: 4,
          salesThresholdCents: 50000,
        },
      },
      3,
    );
    expect(forbiddenUpdate.result?.isError).toBe(true);
    expect(forbiddenUpdate.result?.content?.[0]?.text).toContain("403");

    // 5. Alice removes Carol; Carol's next MCP call fails immediately (401)
    const removeRes = await callMcp(
      alice.accessToken,
      "tools/call",
      {
        name: "remove_member",
        arguments: { email: "carol-t7@stockroom.example" },
      },
      4,
    );
    expect(removeRes.result?.isError).not.toBe(true);

    const afterRemoval = await callMcpRaw(
      carol.accessToken,
      "tools/call",
      { name: "list_my_companies", arguments: {} },
      5,
    );
    expect(afterRemoval.status).toBe(401);

    // 6. Query with NO WHERE clause inside forTenant(Alice) sees 0 demo-org rows
    const aliceMembership = await resolveTenantMembership(env.DB, alice.userId);
    await forTenant(env, aliceMembership!, async (client) => {
      const res = await client.query(`SELECT COUNT(*)::INTEGER AS cnt FROM orders`);
      expect(res.rows[0].cnt).toBe(0);
    });
  });
});
