import { env, SELF } from "cloudflare:test";
import { Client } from "pg";
import { beforeAll, describe, expect, it } from "vitest";
import migrationSql from "../migrations/0001_better_auth.sql?raw";
import tenantsMigrationSql from "../migrations/0002_tenants.sql?raw";
import { forTenant } from "../src/db";

interface ToolMeta {
  name: string;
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

async function applyMigrations() {
  for (const sql of [migrationSql, tenantsMigrationSql]) {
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
    body: JSON.stringify({
      name,
      email,
      password: "Password1234!",
    }),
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
      client_name: `Test Client for ${name}`,
      redirect_uris: ["https://example.com/callback"],
      grant_types: ["authorization_code"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
    }),
  });
  expect(regRes.status).toBe(201);
  const client = (await regRes.json()) as { client_id: string };

  const verifier = "test-pkce-verifier-0123456789abcdef0123456789abcdef";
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

async function callMcpWithToken(
  token: string,
  method: string,
  params: Record<string, unknown>,
  id: number,
): Promise<JsonRpcResult> {
  const response = await SELF.fetch("http://localhost/mcp", {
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

  if (response.status !== 200) {
    throw new Error(`HTTP ${response.status}: ${await response.text()}`);
  }
  return (await response.json()) as JsonRpcResult;
}

describe("learn-mcp-step-06 production Neon + RLS", () => {
  beforeAll(async () => {
    await applyMigrations();
  });

  it("registers production tools and returns identical not-found errors across tenants", async () => {
    const alice = await createUserAndAccessToken(
      "Alice",
      "alice-step6@stockroom.example",
    );

    const listed = await callMcpWithToken(alice.accessToken, "tools/list", {}, 1);
    const tools = listed.result?.tools ?? [];
    const byName = new Map(tools.map((t) => [t.name, t]));

    expect([...byName.keys()]).toEqual(
      expect.arrayContaining([
        "get_inventory_dashboard",
        "list_stock_levels",
        "list_purchase_orders",
        "create_purchase_order",
        "approve_purchase_order",
        "receive_purchase_order",
        "cancel_purchase_order",
        "list_company_members",
      ]),
    );
    expect(byName.has("list_orders")).toBe(false);
    expect(byName.get("list_stock_levels")?.annotations?.readOnlyHint).toBe(true);
    expect(byName.get("create_purchase_order")?.annotations?.readOnlyHint).toBe(false);

    // Identical error whether supplier belongs to demo-org or doesn't exist
    const otherOrgSup = await callMcpWithToken(
      alice.accessToken,
      "tools/call",
      {
        name: "create_purchase_order",
        arguments: {
          supplierId: "sup-1",
          items: [{ sku: "sku-basmati-5kg", quantity: 1 }],
        },
      },
      2,
    );
    const missingSup = await callMcpWithToken(
      alice.accessToken,
      "tools/call",
      {
        name: "create_purchase_order",
        arguments: {
          supplierId: "does-not-exist",
          items: [{ sku: "sku-basmati-5kg", quantity: 1 }],
        },
      },
      3,
    );
    expect(otherOrgSup.result?.isError).toBe(true);
    expect(missingSup.result?.isError).toBe(true);
    expect(otherOrgSup.result?.content?.[0]?.text).toContain("was not found");
    expect(missingSup.result?.content?.[0]?.text).toContain("was not found");
  });

  it("enforces forced RLS across all 5 tables (data matrix + planted-bug checks)", async () => {
    const tables = [
      "customers",
      "categories",
      "products",
      "orders",
      "order_items",
    ] as const;

    // 1. Fail closed when no app.tenant_id is set (outside forTenant)
    const connStr = (env as unknown as Record<string, string | undefined>)
      .NEON_CONNECTOR_URL;
    expect(connStr).toBeTruthy();
    const rawClient = new Client({ connectionString: connStr });
    rawClient.on("error", () => undefined);
    await rawClient.connect();
    try {
      for (const table of tables) {
        const res = await rawClient.query(`SELECT COUNT(*)::INTEGER AS cnt FROM ${table}`);
        expect(res.rows[0].cnt).toBe(0);
      }
    } finally {
      await rawClient.end();
    }

    // 2. Planted bug: query with NO WHERE clause inside forTenant('isolated-org-b')
    //    must still return 0 rows for every table (demo-org data is invisible)
    await forTenant(env, "isolated-org-b", async (client) => {
      for (const table of tables) {
        const res = await client.query(`SELECT COUNT(*)::INTEGER AS cnt FROM ${table}`);
        expect(res.rows[0].cnt).toBe(0);
      }

      // 3. Planted bug: attempting to write a row for 'demo-org' while
      //    app.tenant_id = 'isolated-org-b' must be blocked by RLS WITH CHECK
      await expect(
        client.query(
          `INSERT INTO categories (org_id, category_id, name) VALUES ('demo-org', 'cat-leak', 'Leak')`,
        ),
      ).rejects.toThrow(/row-level security/i);
    });

    // 4. Demo org itself can read its own seeded rows via forTenant
    await forTenant(env, "demo-org", async (client) => {
      const res = await client.query(`SELECT COUNT(*)::INTEGER AS cnt FROM orders`);
      expect(res.rows[0].cnt).toBeGreaterThan(0);
    });
  });
});
