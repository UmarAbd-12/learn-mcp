import { env, SELF } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import authMigrationSql from "../../migrations/0001_better_auth.sql?raw";
import tenantsMigrationSql from "../../migrations/0002_tenants.sql?raw";
import { forTenant } from "../../src/db";
import { processImportBatch, type ImportBatchMessage } from "../../src/queues";
import { createTenantEnvelope } from "../../src/tenant";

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
      client_name: `Queue Test Client for ${name}`,
      redirect_uris: ["https://example.com/callback"],
      grant_types: ["authorization_code"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
    }),
  });
  expect(regRes.status).toBe(201);
  const client = (await regRes.json()) as { client_id: string };

  const verifier = "queue-pkce-verifier-0123456789abcdef0123456789abcdef01";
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

describe("step-12 Cloudflare Queues bulk import & authority at run time", () => {
  beforeAll(async () => {
    await applyD1Migrations();
  });

  it("imports valid rows, records failed rows idempotently, isolates tenants, and refuses mid-import on user removal", async () => {
    const alice = await createUserAndAccessToken(
      "Alice Queue",
      "alice-q12@stockroom.example",
    );
    const bob = await createUserAndAccessToken(
      "Bob Queue",
      "bob-q12@stockroom.example",
    );

    const aliceOrg = (
      await env.DB.prepare(
        `SELECT organizationId AS orgId FROM member WHERE userId = ? LIMIT 1`,
      )
        .bind(alice.userId)
        .first<{ orgId: string }>()
    )!.orgId;

    await forTenant(env, aliceOrg, async (client) => {
      await client.query(
        `INSERT INTO customers (org_id, customer_id, name, email, city)
         VALUES ($1, 'cust-q-1', 'Queue Buyer', 'qbuyer@example.com', 'Karachi')`,
        [aliceOrg],
      );
      await client.query(
        `INSERT INTO categories (org_id, category_id, name) VALUES ($1, 'cat-q', 'Grains')`,
        [aliceOrg],
      );
      await client.query(
        `INSERT INTO products (org_id, product_id, category_id, name, catalog_price_cents)
         VALUES ($1, 'prod-q-1', 'cat-q', 'Queue Rice', 2000)`,
        [aliceOrg],
      );
    });

    // 1. Enqueue via bulk_import_orders (verifies producer + get_import_status)
    const csv = [
      "customer_id,product_id,quantity,status",
      "cust-q-1,prod-q-1,2,fulfilled",
      "missing-cust,prod-q-1,1,pending",
    ].join("\n");

    const enqueueRes = await callMcp(
      alice.accessToken,
      "tools/call",
      { name: "bulk_import_orders", arguments: { csvText: csv } },
      1,
    );
    expect(enqueueRes.result?.isError).not.toBe(true);
    const queuedImportId = enqueueRes.result?.structuredContent?.importId as string;
    expect(queuedImportId).toMatch(/^imp-/);

    const bobCheck = await callMcp(
      bob.accessToken,
      "tools/call",
      { name: "get_import_status", arguments: { importId: queuedImportId } },
      2,
    );
    expect(bobCheck.result?.isError).toBe(true);
    expect(bobCheck.result?.content?.[0]?.text).toContain("was not found");

    // 2. Test idempotent batch processing + mid-import user removal on a controlled 3-row import
    const importId = `imp-mid-${crypto.randomUUID().slice(0, 8)}`;
    await forTenant(env, aliceOrg, async (client) => {
      await client.query(
        `INSERT INTO imports (org_id, import_id, user_id, status, total_rows)
         VALUES ($1, $2, $3, 'queued', 3)`,
        [aliceOrg, importId, alice.userId],
      );
    });

    const batch1: ImportBatchMessage = {
      envelope: createTenantEnvelope({ orgId: aliceOrg, userId: alice.userId }),
      importId,
      rows: [
        {
          rowNumber: 1,
          customerId: "cust-q-1",
          productId: "prod-q-1",
          quantityRaw: "2",
          statusRaw: "fulfilled",
        },
        {
          rowNumber: 2,
          customerId: "missing-cust",
          productId: "prod-q-1",
          quantityRaw: "1",
          statusRaw: "pending",
        },
      ],
    };

    const res1 = await processImportBatch(env, batch1);
    expect(res1.refused).toBe(false);
    // Duplicate delivery of batch1 must be idempotent
    await processImportBatch(env, batch1);

    const status1 = await callMcp(
      alice.accessToken,
      "tools/call",
      { name: "get_import_status", arguments: { importId } },
      3,
    );
    expect(status1.result?.structuredContent?.processedRows).toBe(1);
    expect(status1.result?.structuredContent?.failedRows).toBe(1);
    expect(status1.result?.structuredContent?.status).toBe("processing");

    // 3. Authority at run time: remove Alice mid-import -> batch 2 is refused!
    await env.DB.prepare(
      `DELETE FROM member WHERE userId = ? AND organizationId = ?`,
    )
      .bind(alice.userId, aliceOrg)
      .run();

    const batch2: ImportBatchMessage = {
      envelope: createTenantEnvelope({ orgId: aliceOrg, userId: alice.userId }),
      importId,
      rows: [
        {
          rowNumber: 3,
          customerId: "cust-q-1",
          productId: "prod-q-1",
          quantityRaw: "3",
          statusRaw: "pending",
        },
      ],
    };

    const res2 = await processImportBatch(env, batch2);
    expect(res2.refused).toBe(true);
    expect(res2.reason).toContain("no longer a member");

    // Verify row 3 was NOT written to orders for this import
    await forTenant(env, aliceOrg, async (client) => {
      const impRes = await client.query<{ status: string; processed_rows: number }>(
        `SELECT status, processed_rows FROM imports WHERE org_id = $1 AND import_id = $2`,
        [aliceOrg, importId],
      );
      expect(impRes.rows[0].status).toBe("refused");
      expect(impRes.rows[0].processed_rows).toBe(1);

      const row3Res = await client.query<{ cnt: number }>(
        `SELECT COUNT(*)::INTEGER AS cnt FROM import_row_results
         WHERE org_id = $1 AND import_id = $2 AND row_number = 3`,
        [aliceOrg, importId],
      );
      expect(row3Res.rows[0].cnt).toBe(0);
    });
  }, 60000);
});
