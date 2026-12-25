import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { Pool } from "@neondatabase/serverless";

function getNeonUrl(): string {
  if (process.env.NEON_URL) {
    return process.env.NEON_URL;
  }
  const devVarsPath = path.resolve(process.cwd(), ".dev.vars");
  if (existsSync(devVarsPath)) {
    const lines = readFileSync(devVarsPath, "utf8").split(/\r?\n/);
    for (const line of lines) {
      const match = line.match(/^NEON_URL=(.+)$/);
      if (match) {
        return match[1].trim().replace(/^["']|["']$/g, "");
      }
    }
  }
  throw new Error(
    "NEON_URL is not set. Add it to .dev.vars or pass NEON_URL in the environment.",
  );
}


function getConnectorPassword(): string | null {
  if (process.env.CONNECTOR_PASSWORD) return process.env.CONNECTOR_PASSWORD;
  const urlStr = process.env.NEON_CONNECTOR_URL;
  if (urlStr) {
    try { return decodeURIComponent(new URL(urlStr).password); } catch {}
  }
  const devVarsPath = path.resolve(process.cwd(), ".dev.vars");
  if (existsSync(devVarsPath)) {
    for (const line of readFileSync(devVarsPath, "utf8").split(/\r?\n/)) {
      const m = line.match(/^CONNECTOR_PASSWORD=(.+)$/);
      if (m) return m[1].trim().replace(/^["']|["']$/g, "");
      const u = line.match(/^NEON_CONNECTOR_URL=(.+)$/);
      if (u) {
        try { return decodeURIComponent(new URL(u[1].trim().replace(/^["']|["']$/g, "")).password); } catch {}
      }
    }
  }
  return null;
}

async function ensureConnectorPassword(client: { query: (sql: string, params?: unknown[]) => Promise<unknown> }) {
  const pw = getConnectorPassword();
  if (!pw) return;
  const escaped = pw.replace(/'/g, "''");
  await client.query(`DO $ BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'stockroom_connector') THEN
      EXECUTE format('CREATE ROLE stockroom_connector WITH LOGIN NOCREATEDB NOCREATEROLE NOBYPASSRLS PASSWORD %L', '${escaped}');
    ELSE
      EXECUTE format('ALTER ROLE stockroom_connector WITH PASSWORD %L', '${escaped}');
    END IF;
  END $;`);
}

async function main() {
  const pool = new Pool({ connectionString: getNeonUrl() });
  const migrationsDir = path.resolve(process.cwd(), "db/migrations");
  const files = readdirSync(migrationsDir)
    .filter((f) => f.endsWith(".sql"))
    .sort();

  const client = await pool.connect();
  try {
    await client.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        filename TEXT PRIMARY KEY,
        applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);

    const appliedRes = await client.query<{ filename: string }>(
      `SELECT filename FROM schema_migrations`,
    );
    const applied = new Set(appliedRes.rows.map((r) => r.filename));

    for (const file of files) {
      if (applied.has(file)) {
        console.log(`Skipping already applied migration: ${file}`);
        continue;
      }

      const sql = readFileSync(path.join(migrationsDir, file), "utf8");
      console.log(`Applying migration: ${file}`);
      await client.query("BEGIN");
      try {
        await client.query(sql);
        await client.query(
          `INSERT INTO schema_migrations (filename) VALUES ($1)`,
          [file],
        );
        await client.query("COMMIT");
      } catch (err) {
        await client.query("ROLLBACK");
        throw err;
      }
    }
    await ensureConnectorPassword(client);
    console.log("All Neon migrations are up to date.");
  } finally {
    client.release();
    await pool.end();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
