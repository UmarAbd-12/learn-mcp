import { cimd, validateClientIdUrl } from "@better-auth/cimd";
import {
  oauthProvider,
  type ClientMetadataResourceFetch,
} from "@better-auth/oauth-provider";
import { oauthProviderResourceClient } from "@better-auth/oauth-provider/resource-client";
import { betterAuth } from "better-auth";
import { jwt, organization } from "better-auth/plugins";
import { Kysely } from "kysely";
import { D1Dialect } from "kysely-d1";

export interface CallerContext {
  userId: string;
  orgId: string;
  orgName: string;
  role: string;
}

const fetchClientMetadataResource: ClientMetadataResourceFetch = async (
  url,
  init,
) => {
  const targetUrl =
    typeof url === "string" ? url : url instanceof URL ? url.href : url.url;
  const urlError = validateClientIdUrl(targetUrl);
  if (urlError) {
    throw new Error(`Invalid client metadata URL: ${urlError}`);
  }
  const headers = new Headers(init?.headers);
  if (!headers.has("User-Agent")) {
    headers.set("User-Agent", "Stockroom-MCP/1.0");
  }
  return fetch(targetUrl, {
    ...init,
    headers,
    redirect: init?.redirect ?? "manual",
  });
};

function getAuthSecret(env: Env): string {
  const secret = (env as unknown as Record<string, string | undefined>)
    .BETTER_AUTH_SECRET;
  if (secret && secret.length >= 16) {
    return secret;
  }
  return "dev-only-fallback-secret-change-in-production-32bytes";
}

function getBaseUrl(env: Env, requestUrl?: string): string {
  const configured = (env as unknown as Record<string, string | undefined>)
    .BETTER_AUTH_URL;
  if (configured && configured.startsWith("http")) {
    if (
      requestUrl &&
      configured.includes("localhost") &&
      new URL(requestUrl).hostname === "localhost"
    ) {
      return new URL(requestUrl).origin;
    }
    return configured.replace(/\/+$/, "");
  }
  if (requestUrl) {
    return new URL(requestUrl).origin;
  }
  return "http://localhost:8787";
}

export async function ensurePersonalOrganization(
  db: D1Database,
  userId: string,
  userName?: string | null,
): Promise<{ orgId: string; orgName: string; role: string }> {
  const existing = await db
    .prepare(
      `SELECT m.organizationId AS orgId, o.name AS orgName, m.role AS role
       FROM member m
       JOIN organization o ON o.id = m.organizationId
       WHERE m.userId = ?
       ORDER BY m.createdAt ASC
       LIMIT 1`,
    )
    .bind(userId)
    .first<{ orgId: string; orgName: string; role: string }>();

  if (existing) {
    return existing;
  }

  const orgId = crypto.randomUUID();
  const displayName = userName?.trim() || "Personal";
  const orgName = `${displayName}'s Company`;
  const slug = `personal-${userId.slice(0, 8)}-${crypto.randomUUID().slice(0, 4)}`.toLowerCase();
  const now = new Date().toISOString();

  await db
    .prepare(
      `INSERT INTO organization (id, name, slug, createdAt) VALUES (?, ?, ?, ?)`,
    )
    .bind(orgId, orgName, slug, now)
    .run();

  await db
    .prepare(
      `INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?, ?, ?, ?, ?)`,
    )
    .bind(crypto.randomUUID(), orgId, userId, "admin", now)
    .run();

  return { orgId, orgName, role: "admin" };
}

export function createAuth(env: Env, requestUrl?: string) {
  const baseURL = getBaseUrl(env, requestUrl);
  const db = new Kysely({
    dialect: new D1Dialect({ database: env.DB }),
  });

  return betterAuth({
    appName: "Stockroom MCP",
    baseURL,
    secret: getAuthSecret(env),
    database: {
      db,
      type: "sqlite",
    },
    emailAndPassword: {
      enabled: true,
    },
    databaseHooks: {
      user: {
        create: {
          after: async (user) => {
            await ensurePersonalOrganization(env.DB, user.id, user.name);
          },
        },
      },
    },
    plugins: [
      jwt(),
      organization({
        allowUserToCreateOrganization: true,
      }),
      oauthProvider({
        loginPage: "/sign-in",
        consentPage: "/consent",
        allowDynamicClientRegistration: true,
        allowUnauthenticatedClientRegistration: true,
        scopes: ["openid", "profile", "email", "offline_access"],
        resources: [`${baseURL}/mcp`],
        clientRegistrationDefaultResources: [`${baseURL}/mcp`],
      }),
      cimd({
        metadataProfile: "mcp-2026-07-28",
        fetchClientMetadataResource,
      }),
    ],
  });
}

/**
 * Verifies the incoming Bearer token and resolves the caller's user ID,
 * company (organization), and current role from D1 on every request.
 */
export async function resolveCallerContext(
  env: Env,
  request: Request,
): Promise<CallerContext | null> {
  const authHeader = request.headers.get("Authorization");
  if (!authHeader?.startsWith("Bearer ")) {
    return null;
  }

  const baseURL = getBaseUrl(env, request.url);
  const auth = createAuth(env, request.url);

  try {
    const resourceClient = oauthProviderResourceClient(auth);
    const payload = await resourceClient
      .getActions()
      .verifyAccessTokenRequest(request, {
        verifyOptions: {
          audience: `${baseURL}/mcp`,
        },
      });

    const userId = typeof payload.sub === "string" ? payload.sub : "";
    if (!userId) {
      return null;
    }

    const userRow = await env.DB.prepare(
      `SELECT name FROM user WHERE id = ? LIMIT 1`,
    )
      .bind(userId)
      .first<{ name: string | null }>();

    const membership = await ensurePersonalOrganization(
      env.DB,
      userId,
      userRow?.name,
    );

    return {
      userId,
      orgId: membership.orgId,
      orgName: membership.orgName,
      role: membership.role,
    };
  } catch {
    return null;
  }
}
