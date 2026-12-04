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
  // 1. Sign up user via Better Auth (creates personal org + admin role via hook)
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
  const signUpJson = (await signUpRes.json()) as {
    user: { id: string };
  };
  const rawCookie = signUpRes.headers.get("set-cookie") ?? "";
  const cookie = rawCookie
    .split(/,(?=\s*[^;]+=[^;]+)/)
    .map((c) => c.split(";")[0].trim())
    .join("; ");

  // 2. Register an OAuth client via Dynamic Client Registration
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
  if (regRes.status !== 201) {
    throw new Error(`DCR failed ${regRes.status}: ${await regRes.text()}`);
  }
  const client = (await regRes.json()) as { client_id: string };

  // 3. PKCE challenge
  const verifier = "test-pkce-verifier-0123456789abcdef0123456789abcdef";
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(verifier),
  );
  const challenge = btoa(String.fromCharCode(...new Uint8Array(digest)))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");

  // 4. Authorize (redirects to /consent or returns code)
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
    if (consentRes.status !== 200) {
      throw new Error(`Consent failed ${consentRes.status}: ${await consentRes.text()}`);
    }
    const consentJson = (await consentRes.json()) as {
      redirectURI?: string;
      url?: string;
    };
    callbackLocation = consentJson.redirectURI ?? consentJson.url ?? "";
  }

  const code = callbackLocation
    ? new URL(callbackLocation, "http://localhost").searchParams.get("code")
    : null;
  if (!code) {
    throw new Error(
      `Missing auth code. authorize status=${authRes.status}, location=${callbackLocation}, body=${await authRes.text()}`,
    );
  }

  // 5. Exchange code for JWT access token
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
  expect(tokenJson.access_token).toBeTruthy();

  return {
    userId: signUpJson.user.id,
    accessToken: tokenJson.access_token,
  };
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

describe("learn-mcp-step-04 auth & isolation", () => {
  beforeAll(async () => {
    await applyMigrations();
  });

  it("rejects unauthenticated /mcp requests with 401 and discovery metadata", async () => {
    const res = await SELF.fetch("http://localhost/mcp", {
      method: "POST",
      headers: { Host: "localhost", "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
    });
    expect(res.status).toBe(401);
    expect(res.headers.get("WWW-Authenticate")).toContain(
      "/.well-known/oauth-protected-resource",
    );

    const prm = await SELF.fetch(
      "http://localhost/.well-known/oauth-protected-resource",
    );
    expect(prm.status).toBe(200);
    const prmJson = (await prm.json()) as {
      resource: string;
      authorization_servers: string[];
    };
    expect(prmJson.resource).toBe("http://localhost/mcp");

    const asMeta = await SELF.fetch(
      "http://localhost/.well-known/oauth-authorization-server",
    );
    expect(asMeta.status).toBe(200);
    const asJson = (await asMeta.json()) as {
      client_id_metadata_document_supported?: boolean;
      registration_endpoint?: string;
    };
    expect(asJson.client_id_metadata_document_supported).toBe(true);
    expect(asJson.registration_endpoint).toContain("/oauth2/register");
  });

  it("isolates notes per user and enforces admin role on list_company_members", async () => {
    const alice = await createUserAndAccessToken(
      "Alice",
      "alice@stockroom.example",
    );
    const bob = await createUserAndAccessToken("Bob", "bob@stockroom.example");

    // Alice creates a note
    const created = await callMcpWithToken(
      alice.accessToken,
      "tools/call",
      {
        name: "create_note",
        arguments: {
          accountName: "Karachi Foods",
          title: "Alice private note",
          body: "Confidential pricing",
          priority: "high",
        },
      },
      1,
    );
    const noteId = (
      created.result?.structuredContent?.note as { id: string }
    ).id;
    expect(noteId).toBeTruthy();

    // Bob cannot list or read Alice's note
    const bobList = await callMcpWithToken(
      bob.accessToken,
      "tools/call",
      { name: "list_notes", arguments: {} },
      2,
    );
    expect(bobList.result?.structuredContent?.count).toBe(0);

    const bobGet = await callMcpWithToken(
      bob.accessToken,
      "tools/call",
      { name: "get_note", arguments: { id: noteId } },
      3,
    );
    expect(bobGet.result?.isError).toBe(true);

    // Alice (admin) can list company members
    const aliceMembers = await callMcpWithToken(
      alice.accessToken,
      "tools/call",
      { name: "list_company_members", arguments: {} },
      4,
    );
    expect(aliceMembers.result?.isError).not.toBe(true);
    expect(aliceMembers.result?.content?.[0]?.text).toContain("alice@stockroom.example");

    // Demote Bob to regular 'member' in D1 and verify he gets 403 error
    await env.DB.prepare(`UPDATE member SET role = 'member' WHERE userId = ?`)
      .bind(bob.userId)
      .run();

    const bobMembers = await callMcpWithToken(
      bob.accessToken,
      "tools/call",
      { name: "list_company_members", arguments: {} },
      5,
    );
    expect(bobMembers.result?.isError).toBe(true);
    expect(bobMembers.result?.content?.[0]?.text).toContain("Forbidden (403)");
  });
});
