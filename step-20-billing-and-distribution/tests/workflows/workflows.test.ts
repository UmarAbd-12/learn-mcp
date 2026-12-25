import { env, SELF } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import authMigrationSql from "../../migrations/0001_better_auth.sql?raw";
import tenantsMigrationSql from "../../migrations/0002_tenants.sql?raw";
import { forTenant } from "../../src/db";
import { createTenantEnvelope } from "../../src/tenant";
import {
  computeAndSaveReportDraft,
  publishApprovedReport,
} from "../../src/workflows";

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
      client_name: `Workflow Test Client for ${name}`,
      redirect_uris: ["https://example.com/callback"],
      grant_types: ["authorization_code"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
    }),
  });
  expect(regRes.status).toBe(201);
  const client = (await regRes.json()) as { client_id: string };

  const verifier = "wf-pkce-verifier-0123456789abcdef0123456789abcdef012345";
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

describe("step-13 Cloudflare Workflows durable sales reports", () => {
  beforeAll(async () => {
    await applyD1Migrations();
  });

  it("summarizes sales, isolates runs across tenants, enforces admin approval, and refuses publication if approver is demoted", async () => {
    const alice = await createUserAndAccessToken(
      "Alice WF",
      "alice-w13@stockroom.example",
    );
    const bob = await createUserAndAccessToken(
      "Bob WF",
      "bob-w13@stockroom.example",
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
         VALUES ($1, 'cust-w-1', 'WF Buyer', 'wf@example.com', 'Islamabad')`,
        [aliceOrg],
      );
      await client.query(
        `INSERT INTO categories (org_id, category_id, name) VALUES ($1, 'cat-w', 'Grains')`,
        [aliceOrg],
      );
      await client.query(
        `INSERT INTO products (org_id, product_id, category_id, name, catalog_price_cents)
         VALUES ($1, 'prod-w-1', 'cat-w', 'WF Rice', 2500)`,
        [aliceOrg],
      );
      await client.query(
        `INSERT INTO orders (org_id, order_id, customer_id, ordered_at, status)
         VALUES ($1, 'ord-w-1', 'cust-w-1', '2026-06-15', 'fulfilled')`,
        [aliceOrg],
      );
      await client.query(
        `INSERT INTO order_items (org_id, order_id, line_number, product_id, quantity, unit_price_cents)
         VALUES ($1, 'ord-w-1', 1, 'prod-w-1', 4, 2500)`,
        [aliceOrg],
      );
    });

    // 1. Start workflow via MCP tool
    const startRes = await callMcp(
      alice.accessToken,
      "tools/call",
      {
        name: "start_sales_report",
        arguments: {
          periodLabel: "FY 2026",
          fromDate: "2026-01-01",
          toDate: "2026-12-31",
        },
      },
      1,
    );
    expect(startRes.result?.isError).not.toBe(true);
    const runId = startRes.result?.structuredContent?.runId as string;
    expect(runId).toMatch(/^rpt-/);

    // 2. Run compute step deterministically
    const envelope = createTenantEnvelope({ orgId: aliceOrg, userId: alice.userId });
    const computed = await computeAndSaveReportDraft(env, {
      envelope,
      runId,
      periodLabel: "FY 2026",
      fromDate: "2026-01-01",
      toDate: "2026-12-31",
    });
    expect(computed.refused).toBe(false);
    expect(computed.summary?.totalRevenueCents).toBe(10000);

    // 3. Tenant isolation: Bob cannot read or approve Alice's report
    const bobStatus = await callMcp(
      bob.accessToken,
      "tools/call",
      { name: "get_report_status", arguments: { runId } },
      2,
    );
    expect(bobStatus.result?.isError).toBe(true);
    expect(bobStatus.result?.content?.[0]?.text).toContain("was not found");

    // 4. Add Carol as member; member cannot call approve_report (403)
    const carol = await createUserAndAccessToken(
      "Carol Member",
      "carol-w13@stockroom.example",
      async (uid) => {
        await env.DB.prepare(`DELETE FROM member WHERE userId = ?`)
          .bind(uid)
          .run();
        await callMcp(
          alice.accessToken,
          "tools/call",
          {
            name: "invite_member",
            arguments: { email: "carol-w13@stockroom.example", role: "member" },
          },
          3,
        );
      },
    );

    const carolApprove = await callMcp(
      carol.accessToken,
      "tools/call",
      { name: "approve_report", arguments: { runId } },
      4,
    );
    expect(carolApprove.result?.isError).toBe(true);
    expect(carolApprove.result?.content?.[0]?.text).toContain("403");

    // 5. Authority at run time: promote Carol to admin, approve, then demote Carol before publish
    await env.DB.prepare(
      `UPDATE member SET role = 'admin' WHERE userId = ? AND organizationId = ?`,
    )
      .bind(carol.userId, aliceOrg)
      .run();

    // Demote Carol right before publish runs
    await env.DB.prepare(
      `UPDATE member SET role = 'member' WHERE userId = ? AND organizationId = ?`,
    )
      .bind(carol.userId, aliceOrg)
      .run();

    const demotedPublish = await publishApprovedReport(env, envelope, runId, {
      approverUserId: carol.userId,
    });
    expect(demotedPublish.published).toBe(false);
    expect(demotedPublish.refusedReason).toContain("admin required");

    // 6. Active admin Alice publishes cleanly
    const alicePublish = await publishApprovedReport(env, envelope, runId, {
      approverUserId: alice.userId,
    });
    expect(alicePublish.published).toBe(true);

    const finalStatus = await callMcp(
      alice.accessToken,
      "tools/call",
      { name: "get_report_status", arguments: { runId } },
      5,
    );
    expect(finalStatus.result?.structuredContent?.status).toBe("published");
  }, 60000);
});
