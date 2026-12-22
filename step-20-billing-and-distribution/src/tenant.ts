export type TenantTier = "shared" | "dedicated";

export interface TenantContext {
  orgId: string;
  userId: string;
  orgName: string;
  role: string;
  tier: TenantTier;
  dbBinding: string;
  scopes?: string[];
}

export interface TenantEnvelope {
  orgId: string;
  userId: string;
  requestId: string;
}

function assertSegment(value: string, label: string): string {
  const trimmed = value.trim();
  if (!trimmed) {
    throw new Error(`${label} must be a non-empty string`);
  }
  if (trimmed.includes(":")) {
    throw new Error(`${label} must not contain ':'`);
  }
  return trimmed;
}

/**
 * Builds a company-scoped KV or cache key: `org:<orgId>:<part1>:<part2>...`
 */
export function tenantKey(
  tenant: Pick<TenantContext, "orgId">,
  ...parts: string[]
): string {
  const orgId = assertSegment(tenant.orgId, "orgId");
  if (parts.length === 0) {
    throw new Error("tenantKey requires at least one key part");
  }
  const cleanParts = parts.map((p, idx) => assertSegment(p, `parts[${idx}]`));
  return `org:${orgId}:${cleanParts.join(":")}`;
}

/**
 * Builds a company-scoped (or company+user-scoped) Durable Object name.
 */
export function tenantObjectName(
  tenant: Pick<TenantContext, "orgId" | "userId">,
  scope: "user" | "company" = "user",
): string {
  const orgId = assertSegment(tenant.orgId, "orgId");
  if (scope === "company") {
    return `org:${orgId}:company`;
  }
  const userId = assertSegment(tenant.userId, "userId");
  return `org:${orgId}:user:${userId}`;
}

/**
 * Builds a TenantEnvelope for background Queues, Workflows, Tasks, and Events.
 */
export function createTenantEnvelope(
  tenant: Pick<TenantContext, "orgId" | "userId">,
  requestId: string = crypto.randomUUID(),
): TenantEnvelope {
  return {
    orgId: assertSegment(tenant.orgId, "orgId"),
    userId: assertSegment(tenant.userId, "userId"),
    requestId: assertSegment(requestId, "requestId"),
  };
}

/**
 * Checks whether the current caller has admin privileges in their company.
 */
export function isAdmin(tenant: Pick<TenantContext, "role">): boolean {
  return tenant.role === "admin" || tenant.role === "owner";
}

/**
 * Resolves a verified user's active membership, current role, and tenant tier from D1.
 * Returns null if the user is not a member of the requested/active organization,
 * ensuring removed members lose access on their very next request.
 */
export async function resolveTenantMembership(
  db: D1Database,
  userId: string,
  tokenOrgId?: string | null,
): Promise<TenantContext | null> {
  const cleanUserId = userId.trim();
  if (!cleanUserId) {
    return null;
  }

  const row = tokenOrgId
    ? await db
        .prepare(
          `SELECT m.organizationId AS orgId,
                  o.name AS orgName,
                  m.role AS role,
                  COALESCE(t.tier, 'shared') AS tier,
                  COALESCE(t.db_binding, 'HYPERDRIVE') AS dbBinding
           FROM member m
           JOIN organization o ON o.id = m.organizationId
           LEFT JOIN tenants t ON t.org_id = m.organizationId
           WHERE m.userId = ? AND m.organizationId = ?
           LIMIT 1`,
        )
        .bind(cleanUserId, tokenOrgId)
        .first<{
          orgId: string;
          orgName: string;
          role: string;
          tier: string;
          dbBinding: string;
        }>()
    : await db
        .prepare(
          `SELECT m.organizationId AS orgId,
                  o.name AS orgName,
                  m.role AS role,
                  COALESCE(t.tier, 'shared') AS tier,
                  COALESCE(t.db_binding, 'HYPERDRIVE') AS dbBinding
           FROM member m
           JOIN organization o ON o.id = m.organizationId
           LEFT JOIN tenants t ON t.org_id = m.organizationId
           WHERE m.userId = ?
           ORDER BY m.createdAt ASC
           LIMIT 1`,
        )
        .bind(cleanUserId)
        .first<{
          orgId: string;
          orgName: string;
          role: string;
          tier: string;
          dbBinding: string;
        }>();

  if (!row) {
    return null;
  }

  return {
    orgId: row.orgId,
    userId: cleanUserId,
    orgName: row.orgName,
    role: row.role,
    tier: row.tier === "dedicated" ? "dedicated" : "shared",
    dbBinding: row.dbBinding || "HYPERDRIVE",
  };
}
