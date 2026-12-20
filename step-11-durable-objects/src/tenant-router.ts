import { Client } from "pg";
import type { TenantContext } from "./tenant";

/**
 * Resolves the Postgres connection string for a tenant based on its isolation tier
 * and configured binding name. Dedicated tenants never fall back to the shared pool.
 */
export function resolveTenantConnectionString(
  env: Env,
  tenant: Pick<TenantContext, "tier" | "dbBinding">,
): string {
  const envRecord = env as unknown as Record<
    string,
    string | { connectionString?: string } | undefined
  >;

  if (tenant.tier === "dedicated") {
    const binding = envRecord[tenant.dbBinding];
    if (
      binding &&
      typeof binding === "object" &&
      typeof binding.connectionString === "string" &&
      binding.connectionString
    ) {
      return binding.connectionString;
    }
    if (typeof binding === "string" && binding) {
      return binding;
    }
    const dedicatedFallback = envRecord.NEON_DEDICATED_URL;
    if (typeof dedicatedFallback === "string" && dedicatedFallback) {
      return dedicatedFallback;
    }
    throw new Error(
      `Dedicated database binding '${tenant.dbBinding}' is not configured.`,
    );
  }

  const connectorUrl = envRecord.NEON_CONNECTOR_URL;
  if (typeof connectorUrl === "string" && connectorUrl) {
    return connectorUrl;
  }
  const hyperdriveUrl = env.HYPERDRIVE?.connectionString;
  if (hyperdriveUrl) {
    return hyperdriveUrl;
  }
  const fallback = envRecord.NEON_URL;
  if (typeof fallback === "string" && fallback) {
    return fallback;
  }
  throw new Error(
    "Shared database connection is not configured (HYPERDRIVE or NEON_CONNECTOR_URL).",
  );
}

/**
 * Routes a database transaction to the tenant's configured database (shared or dedicated)
 * and sets `app.tenant_id` for the duration of the transaction.
 */
export async function routeForTenant<T>(
  env: Env,
  tenant: Pick<TenantContext, "orgId" | "tier" | "dbBinding">,
  fn: (client: Client) => Promise<T>,
): Promise<T> {
  const connectionString = resolveTenantConnectionString(env, tenant);
  const client = new Client({ connectionString });
  client.on("error", () => undefined);
  await client.connect();
  try {
    await client.query("BEGIN");
    await client.query(`SELECT set_config('app.tenant_id', $1, true)`, [
      tenant.orgId,
    ]);
    const result = await fn(client);
    await client.query("COMMIT");
    return result;
  } catch (err) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw err;
  } finally {
    await client.end().catch(() => undefined);
  }
}
