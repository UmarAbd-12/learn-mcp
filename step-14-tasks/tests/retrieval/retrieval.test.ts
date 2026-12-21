import { env, SELF } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import authMigrationSql from "../../migrations/0001_better_auth.sql?raw";
import tenantsMigrationSql from "../../migrations/0002_tenants.sql?raw";
import {
  findProductsByMeaning,
  searchSalesPolicy,
} from "../../src/db";
import {
  assertEmbeddingDimensions,
  EMBEDDING_DIMENSIONS,
  embed,
} from "../../src/embeddings";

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
      client_name: `Retrieval Test Client for ${name}`,
      redirect_uris: ["https://example.com/callback"],
      grant_types: ["authorization_code"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
    }),
  });
  expect(regRes.status).toBe(201);
  const client = (await regRes.json()) as { client_id: string };

  const verifier = "retrieval-pkce-verifier-0123456789abcdef0123456789abc";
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
  expect(res.status).toBe(200);
  return (await res.json()) as {
    result?: {
      isError?: boolean;
      content?: Array<{ type: string; text?: string }>;
      structuredContent?: Record<string, unknown>;
    };
  };
}

describe("step-08 pgvector semantic search & retrieval", () => {
  beforeAll(async () => {
    await applyD1Migrations();
  });

  it("produces 1,024-dimension vectors and fails loudly on wrong dimensions", async () => {
    const vectors = await embed(env, ["New customer discount rule"]);
    expect(vectors).toHaveLength(1);
    expect(vectors[0]).toHaveLength(EMBEDDING_DIMENSIONS);
    expect(() => assertEmbeddingDimensions([[0.1, 0.2]])).toThrow(/1024/);
  });

  it("returns cited passages per company, abstains off-topic, and isolates tenants", async () => {
    const demoDiscount = await searchSalesPolicy(
      env,
      "demo-org",
      "Can I give a 15% introductory discount to a first-time buyer?",
    );
    expect(demoDiscount.abstained).toBe(false);
    expect(demoDiscount.matches[0]?.documentId).toBe("discount-policy.md");
    expect(demoDiscount.matches[0]?.content).toContain("10%");

    const betaDiscount = await searchSalesPolicy(
      env,
      "beta-org",
      "What is the maximum introductory discount for a new customer?",
    );
    expect(betaDiscount.abstained).toBe(false);
    expect(betaDiscount.matches[0]?.content).toContain("5%");

    // Off-topic question must abstain
    const offTopic = await searchSalesPolicy(
      env,
      "demo-org",
      "Can customers pay us in Bitcoin or cryptocurrency?",
    );
    expect(offTopic.abstained).toBe(true);
    expect(offTopic.matches).toHaveLength(0);

    // Unrelated tenant sees zero passages from demo-org or beta-org
    const isolated = await searchSalesPolicy(
      env,
      "isolated-org-step8",
      "What is the introductory discount for a new customer?",
    );
    expect(isolated.abstained).toBe(true);
    expect(isolated.matches).toHaveLength(0);

    // Product search by meaning
    const products = await findProductsByMeaning(
      env,
      "demo-org",
      "something for keeping vaccines cold",
    );
    expect(products.count).toBeGreaterThan(0);
    expect(products.products[0]?.productId).toBe("prod-cold-chain-box");
  });

  it("lets admins add policy documents and searches only their own company via MCP", async () => {
    const admin = await createUserAndAccessToken(
      "Step8 Admin",
      "admin-step8@stockroom.example",
    );

    const addRes = await callMcp(
      admin.accessToken,
      "tools/call",
      {
        name: "add_policy_document",
        arguments: {
          documentId: "shipping-policy.md",
          title: "Shipping Policy",
          content:
            "1. Overnight cold-chain courier delivery is free on orders above $500.\n2. Standard ground shipping takes 3 to 5 business days.",
        },
      },
      1,
    );
    expect(addRes.result?.isError).not.toBe(true);
    expect(addRes.result?.structuredContent?.passageCount).toBe(2);

    const searchRes = await callMcp(
      admin.accessToken,
      "tools/call",
      {
        name: "search_sales_policy",
        arguments: {
          question: "When is overnight cold-chain delivery free?",
        },
      },
      2,
    );
    expect(searchRes.result?.isError).not.toBe(true);
    expect(searchRes.result?.structuredContent?.abstained).toBe(false);
    expect(searchRes.result?.content?.[0]?.text).toContain("shipping-policy.md:1");
  });
});
