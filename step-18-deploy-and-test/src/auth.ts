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
import { resolveTenantMembership, type TenantContext } from "./tenant";

export type CallerContext = TenantContext;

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
        customAccessTokenClaims: async ({ user, referenceId }) => {
          if (referenceId) {
            return { org_id: referenceId };
          }
          if (!user?.id) {
            return {};
          }
          const activeSession = await env.DB.prepare(
            `SELECT activeOrganizationId FROM session WHERE userId = ? AND activeOrganizationId IS NOT NULL ORDER BY updatedAt DESC LIMIT 1`,
          )
            .bind(user.id)
            .first<{ activeOrganizationId: string }>();
          if (activeSession?.activeOrganizationId) {
            return { org_id: activeSession.activeOrganizationId };
          }
          const memberRow = await env.DB.prepare(
            `SELECT organizationId FROM member WHERE userId = ? ORDER BY createdAt DESC LIMIT 1`,
          )
            .bind(user.id)
            .first<{ organizationId: string }>();
          return memberRow?.organizationId ? { org_id: memberRow.organizationId } : {};
        },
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

    // Explicit expiry check (in addition to JWT signature verification)
    if (typeof payload.exp === "number" && payload.exp * 1000 <= Date.now()) {
      return null;
    }

    // Explicit issuer check when `iss` claim is present
    if (typeof payload.iss === "string" && payload.iss.length > 0) {
      const expectedOrigin = new URL(baseURL).origin;
      try {
        if (new URL(payload.iss).origin !== expectedOrigin) {
          return null;
        }
      } catch {
        return null;
      }
    }

    const rawScope = (payload as Record<string, unknown>).scope;
    const rawScopesArr = (payload as Record<string, unknown>).scopes;
    const scopes = Array.isArray(rawScopesArr)
      ? rawScopesArr.filter((s): s is string => typeof s === "string")
      : typeof rawScope === "string"
        ? rawScope.split(/\s+/).filter(Boolean)
        : [];

    const rawTokenOrg =
      (payload as Record<string, unknown>).org_id ??
      (payload as Record<string, unknown>).orgId ??
      (payload as Record<string, unknown>).organization_id;
    const tokenOrgId =
      typeof rawTokenOrg === "string" && rawTokenOrg.trim()
        ? rawTokenOrg.trim()
        : null;

    const tenant = await resolveTenantMembership(env.DB, userId, tokenOrgId);
    if (!tenant) {
      return null;
    }
    return { ...tenant, scopes };
  } catch {
    return null;
  }
}

export type ToolScope = "mcp:read" | "mcp:write" | "mcp:admin";

/**
 * Checks whether the caller's token grants the required scope.
 * Standard OAuth tokens (`openid profile email` without explicit `mcp:*` restrictions)
 * are allowed for `mcp:read` / `mcp:write`, while narrow `mcp:*` tokens are strictly checked.
 */
export function hasScope(
  caller: Pick<CallerContext, "scopes" | "role">,
  required: ToolScope,
): boolean {
  if (required === "mcp:admin" && caller.role !== "admin" && caller.role !== "owner") {
    return false;
  }
  const scopes = caller.scopes;
  if (!scopes || scopes.length === 0) {
    return true;
  }
  if (scopes.includes(required)) {
    return true;
  }
  const hasExplicitMcpScopes = scopes.some((s) => s.startsWith("mcp:"));
  if (hasExplicitMcpScopes) {
    return false;
  }
  return scopes.includes("openid");
}
