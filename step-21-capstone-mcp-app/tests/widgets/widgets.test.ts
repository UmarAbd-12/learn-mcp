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
      client_name: `Widget Test Client for ${name}`,
      redirect_uris: ["https://example.com/callback"],
      grant_types: ["authorization_code"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
    }),
  });
  expect(regRes.status).toBe(201);
  const client = (await regRes.json()) as { client_id: string };

  const verifier = "widget-pkce-verifier-0123456789abcdef0123456789abcdef";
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
    result?: Record<string, unknown>;
  };
}

describe("step-21 Stockroom Inventory MCP Apps React widgets", () => {
  beforeAll(async () => {
    await applyD1Migrations();
  });

  it("registers ui:// resources and links Inventory tools with _meta.ui.resourceUri", async () => {
    const user = await createUserAndAccessToken(
      "Widget Tester",
      "widget-test@stockroom.example",
    );

    const toolsRes = await callMcp(user.accessToken, "tools/list", {}, 1);
    const tools = (toolsRes.result?.tools ?? []) as Array<{
      name: string;
      _meta?: { ui?: { resourceUri?: string } };
    }>;
    const byName = new Map(tools.map((t) => [t.name, t]));

    expect(byName.get("get_inventory_dashboard")?._meta?.ui?.resourceUri).toBe(
      "ui://widgets/inventory-kpi.html",
    );
    expect(byName.get("list_stock_levels")?._meta?.ui?.resourceUri).toBe(
      "ui://widgets/stock-table.html",
    );
    expect(byName.get("list_purchase_orders")?._meta?.ui?.resourceUri).toBe(
      "ui://widgets/po-list.html",
    );
    expect(byName.get("get_my_plan")?._meta?.ui?.resourceUri).toBe(
      "ui://widgets/plan-widget.html",
    );

    for (const uri of [
      "ui://widgets/inventory-kpi.html",
      "ui://widgets/stock-table.html",
      "ui://widgets/po-list.html",
      "ui://widgets/plan-widget.html",
    ]) {
      const readRes = await callMcp(
        user.accessToken,
        "resources/read",
        { uri },
        2,
      );
      const contents = (readRes.result?.contents ?? []) as Array<{
        uri: string;
        mimeType: string;
        text: string;
      }>;
      expect(contents).toHaveLength(1);
      expect(contents[0].mimeType).toBe("text/html;profile=mcp-app");
      expect(contents[0].text).toContain("<!doctype html>");
      expect(contents[0].text).toContain("<div id=\"root\"></div>");
    }

    // list_stock_levels only returns the caller's own company stock (0 for a fresh company)
    const stockRes = await callMcp(
      user.accessToken,
      "tools/call",
      { name: "list_stock_levels", arguments: {} },
      3,
    );
    const structured = stockRes.result?.structuredContent as {
      items: unknown[];
    };
    expect(structured.items).toHaveLength(0);
  });
});
