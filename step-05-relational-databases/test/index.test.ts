import { env, SELF } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import migrationSql from "../migrations/0001_better_auth.sql?raw";

interface JsonRpcResult {
  jsonrpc: string;
  id: number | string;
  result?: {
    content?: Array<{ type: string; text?: string }>;
    structuredContent?: Record<string, unknown>;
    isError?: boolean;
    tools?: Array<{
      name: string;
      annotations?: { readOnlyHint?: boolean };
    }>;
  };
  error?: { code: number; message: string };
}

async function applyMigrations() {
  const statements = migrationSql
    .split(";")
    .map((s: string) => s.trim())
    .filter((s: string) => s.length > 0);
  for (const stmt of statements) {
    await env.DB.prepare(stmt).run();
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
  allowError = false,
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

  if (!allowError && response.status !== 200) {
    throw new Error(`HTTP ${response.status}: ${await response.text()}`);
  }
  return (await response.json()) as JsonRpcResult;
}

describe("learn-mcp-step-05 relational databases", () => {
  beforeAll(async () => {
    await applyMigrations();
  });

  it("exposes read-only sales tools and describes the 3NF schema", async () => {
    const alice = await createUserAndAccessToken(
      "Alice",
      "alice-step5@stockroom.example",
    );

    const listed = await callMcpWithToken(alice.accessToken, "tools/list", {}, 1);
    const tools = listed.result?.tools ?? [];
    const names = tools.map((t) => t.name);
    expect(names).toEqual(
      expect.arrayContaining([
        "describe_schema",
        "answer_business_question",
        "compare_designs",
        "list_company_members",
      ]),
    );
    for (const t of tools) {
      expect(t.annotations?.readOnlyHint).toBe(true);
    }

    const schemaRes = await callMcpWithToken(
      alice.accessToken,
      "tools/call",
      { name: "describe_schema", arguments: {} },
      2,
    );
    expect(schemaRes.result?.content?.[0]?.text).toContain("order_items");
    expect(schemaRes.result?.content?.[0]?.text).toContain("unit_price_cents");

    // Rejects arbitrary SQL / unknown question name via Zod enum
    const invalidQ = await callMcpWithToken(
      alice.accessToken,
      "tools/call",
      {
        name: "answer_business_question",
        arguments: { question: "DROP TABLE orders;" },
      },
      3,
      true,
    );
    expect(invalidQ.error ?? invalidQ.result?.isError).toBeTruthy();
  });
});
