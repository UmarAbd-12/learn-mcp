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
      client_name: `Skill Test Client for ${name}`,
      redirect_uris: ["https://example.com/callback"],
      grant_types: ["authorization_code"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
    }),
  });
  expect(regRes.status).toBe(201);
  const client = (await regRes.json()) as { client_id: string };

  const verifier = "skills-pkce-verifier-0123456789abcdef0123456789abcdef";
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
  if (res.status !== 200) {
    throw new Error(`HTTP ${res.status}: ${await res.text()}`);
  }
  return (await res.json()) as {
    result?: Record<string, unknown> & {
      isError?: boolean;
      content?: Array<{ type: string; text?: string }>;
    };
    error?: { code: number; message: string };
  };
}

describe("step-10 Skills over MCP & per-company playbooks", () => {
  beforeAll(async () => {
    await applyD1Migrations();
  });

  it("serves shared and per-company skills privately, increments version on update, and enforces admin role", async () => {
    const alice = await createUserAndAccessToken(
      "Alice Skill",
      "alice-s10@stockroom.example",
    );
    const bob = await createUserAndAccessToken(
      "Bob Skill",
      "bob-s10@stockroom.example",
    );

    // 1. skills/list returns shared + company-playbook with cacheScope: private
    const listA = await callMcp(alice.accessToken, "skills/list", {}, 1);
    expect((listA.result?._meta as { cacheScope?: string })?.cacheScope).toBe("private");
    const skillsA = listA.result?.skills as Array<{ name: string; version: string }>;
    expect(skillsA.map((s) => s.name)).toEqual([
      "monthly-sales-review",
      "company-playbook",
    ]);

    // 2. Shared skill contains no company-specific data
    const sharedRes = await callMcp(
      alice.accessToken,
      "skills/get",
      { name: "monthly-sales-review" },
      2,
    );
    const sharedContent = (sharedRes.result?.skill as { content: string }).content;
    expect(sharedContent).toContain("Monthly Sales Review Playbook");
    expect(sharedContent).not.toContain("Alice");

    // 3. Alice updates her company playbook -> version increments & data is quoted
    const updateRes = await callMcp(
      alice.accessToken,
      "tools/call",
      {
        name: "update_company_playbook",
        arguments: {
          monthlyTargetCents: 1250000,
          productTerms: "ALICE-SECRET-NET45",
          signoffSteps: "VP Finance approval above 12%.",
        },
      },
      3,
    );
    expect(updateRes.result?.isError).not.toBe(true);

    const listA2 = await callMcp(alice.accessToken, "skills/list", {}, 4);
    const playbookMetaA = (
      listA2.result?.skills as Array<{ name: string; version: string }>
    ).find((s) => s.name === "company-playbook");
    expect(playbookMetaA?.version).toBe("1.0.0");

    // Update a second time to verify version increments to 2.0.0
    await callMcp(
      alice.accessToken,
      "tools/call",
      {
        name: "update_company_playbook",
        arguments: {
          monthlyTargetCents: 1500000,
          productTerms: "ALICE-SECRET-NET45-V2",
          signoffSteps: "CFO approval above 12%.",
        },
      },
      5,
    );

    const getA = await callMcp(
      alice.accessToken,
      "skills/get",
      { name: "company-playbook" },
      6,
    );
    expect((getA.result?._meta as { cacheScope?: string })?.cacheScope).toBe("private");
    expect((getA.result?.skill as { version: string }).version).toBe("2.0.0");
    expect((getA.result?.skill as { content: string }).content).toContain(
      "ALICE-SECRET-NET45-V2",
    );

    // 4. Bob never sees Alice's playbook via skills/list, skills/get, or resources/read
    const getB = await callMcp(
      bob.accessToken,
      "skills/get",
      { name: "company-playbook" },
      7,
    );
    expect((getB.result?.skill as { content: string }).content).not.toContain(
      "ALICE-SECRET-NET45",
    );

    const readB = await callMcp(
      bob.accessToken,
      "resources/read",
      { uri: "skill://company-playbook/SKILL.md" },
      8,
    );
    const readTextB = (readB.result?.contents as Array<{ text: string }>)[0].text;
    expect(readTextB).not.toContain("ALICE-SECRET-NET45");

    // 5. Non-admin member cannot call update_company_playbook (403)
    const carol = await createUserAndAccessToken(
      "Carol Member",
      "carol-s10@stockroom.example",
      async (uid) => {
        await env.DB.prepare(`DELETE FROM member WHERE userId = ?`)
          .bind(uid)
          .run();
        await callMcp(
          alice.accessToken,
          "tools/call",
          {
            name: "invite_member",
            arguments: { email: "carol-s10@stockroom.example", role: "member" },
          },
          9,
        );
      },
    );

    const carolUpdate = await callMcp(
      carol.accessToken,
      "tools/call",
      {
        name: "update_company_playbook",
        arguments: {
          monthlyTargetCents: 100,
          productTerms: "Tampered",
          signoffSteps: "None",
        },
      },
      10,
    );
    expect(carolUpdate.result?.isError).toBe(true);
    expect(carolUpdate.result?.content?.[0]?.text).toContain("403");
  });
});
