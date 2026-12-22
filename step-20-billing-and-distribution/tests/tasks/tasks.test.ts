import { env, SELF } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import authMigrationSql from "../../migrations/0001_better_auth.sql?raw";
import tenantsMigrationSql from "../../migrations/0002_tenants.sql?raw";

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
      client_name: `Tasks Test Client for ${name}`,
      redirect_uris: ["https://example.com/callback"],
      grant_types: ["authorization_code"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
    }),
  });
  expect(regRes.status).toBe(201);
  const client = (await regRes.json()) as { client_id: string };

  const verifier = "tasks-pkce-verifier-0123456789abcdef0123456789abcdef01";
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
    error?: { code: number; message: string };
  };
}

describe("step-14 MCP Tasks lifecycle, isolation, and authority at run time", () => {
  beforeAll(async () => {
    await applyD1Migrations();
  });

  it("handles tasks/get, cross-company refusal, tasks/cancel, and input_required removal cancellation", async () => {
    const alice = await createUserAndAccessToken(
      "Alice Tasks",
      "alice-t14@stockroom.example",
    );
    const bob = await createUserAndAccessToken(
      "Bob Tasks",
      "bob-t14@stockroom.example",
    );

    // 1. Verify TaskStatus widget resource is registered
    const uiRes = await callMcp(
      alice.accessToken,
      "resources/read",
      { uri: "ui://widgets/task-status.html" },
      1,
    );
    expect((uiRes.result?.contents as Array<{ mimeType: string }>)[0].mimeType).toBe(
      "text/html;profile=mcp-app",
    );

    // 2. Start a standard (< 1 year) task and check via tasks/get
    const startRes = await callMcp(
      alice.accessToken,
      "tools/call",
      {
        name: "generate_sales_report",
        arguments: {
          periodLabel: "H1 2026",
          fromDate: "2026-01-01",
          toDate: "2026-06-30",
        },
      },
      2,
    );
    const taskId = startRes.result?.structuredContent?.taskId as string;
    expect(taskId).toMatch(/^rpt-/);

    const getA = await callMcp(alice.accessToken, "tasks/get", { taskId }, 3);
    expect((getA.result?.task as { taskId: string }).taskId).toBe(taskId);

    // 3. Tenant isolation: Bob cannot tasks/get or tasks/cancel Alice's task
    const getB = await callMcp(bob.accessToken, "tasks/get", { taskId }, 4);
    expect(getB.error?.message).toContain("was not found");

    const cancelB = await callMcp(bob.accessToken, "tasks/cancel", { taskId }, 5);
    expect(cancelB.error?.message).toContain("was not found");

    // 4. Alice cancels her own task -> status becomes cancelled
    const cancelA = await callMcp(alice.accessToken, "tasks/cancel", { taskId }, 6);
    expect((cancelA.result?.task as { status: string }).status).toBe("cancelled");

    // 5. Large (> 1 year) report enters input_required; removing user mid-wait cancels it
    const largeRes = await callMcp(
      alice.accessToken,
      "tools/call",
      {
        name: "generate_sales_report",
        arguments: {
          periodLabel: "2025-2026",
          fromDate: "2025-01-01",
          toDate: "2026-12-31",
        },
      },
      7,
    );
    const largeTaskId = largeRes.result?.structuredContent?.taskId as string;
    const largeGet = await callMcp(
      alice.accessToken,
      "tasks/get",
      { taskId: largeTaskId },
      8,
    );
    expect((largeGet.result?.task as { status: string }).status).toBe(
      "input_required",
    );

    // Remove Alice from her company in D1 while the task waits in input_required
    await env.DB.prepare(`DELETE FROM member WHERE userId = ?`)
      .bind(alice.userId)
      .run();

    // Update via tasks/update (or direct helper if token is now rejected at /mcp)
    const { updateTaskForCaller } = await import("../../src/tasks");
    const aliceOrg = (
      await env.DB.prepare(
        `SELECT org_id FROM reports WHERE run_id = ? LIMIT 1`,
      ).bind(largeTaskId).first<{ org_id: string }>().catch(() => null)
    )?.org_id;
    const callerOrg =
      aliceOrg ??
      (largeRes.result?.structuredContent?.orgId as string);

    const updated = await updateTaskForCaller(
      env,
      {
        orgId: callerOrg,
        userId: alice.userId,
        orgName: "Alice's Company",
        role: "admin",
        tier: "shared",
        dbBinding: "HYPERDRIVE",
      },
      largeTaskId,
      { confirm: true },
    );
    expect(updated.status).toBe("cancelled");
    expect(updated.refusedReason).toContain("no longer a member");
  }, 60000);
});
