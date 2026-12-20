import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { Pool } from "@neondatabase/serverless";

function readDevVars(): Record<string, string> {
  const vars: Record<string, string> = {};
  const devVarsPath = path.resolve(process.cwd(), ".dev.vars");
  if (!existsSync(devVarsPath)) {
    return vars;
  }
  for (const line of readFileSync(devVarsPath, "utf8").split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) {
      continue;
    }
    const eqIdx = trimmed.indexOf("=");
    if (eqIdx <= 0) {
      continue;
    }
    const key = trimmed.slice(0, eqIdx).trim();
    const val = trimmed.slice(eqIdx + 1).trim().replace(/^["']|["']$/g, "");
    vars[key] = val;
  }
  return vars;
}

function getAllDatabaseTargets(): Array<{ label: string; url: string }> {
  const devVars = readDevVars();
  const sharedUrl = process.env.NEON_URL || devVars.NEON_URL;
  if (!sharedUrl) {
    throw new Error(
      "NEON_URL is not set. Add it to .dev.vars or pass NEON_URL in the environment.",
    );
  }

  const targets: Array<{ label: string; url: string }> = [
    { label: "shared (NEON_URL)", url: sharedUrl },
  ];

  const dedicatedUrl =
    process.env.NEON_DEDICATED_URL || devVars.NEON_DEDICATED_URL;
  if (dedicatedUrl) {
    targets.push({ label: "dedicated (NEON_DEDICATED_URL)", url: dedicatedUrl });
  }

  const extraUrls = process.env.NEON_TENANT_URLS || devVars.NEON_TENANT_URLS;
  if (extraUrls) {
    extraUrls
      .split(",")
      .map((u) => u.trim())
      .filter(Boolean)
      .forEach((url, idx) => {
        targets.push({ label: `dedicated-${idx + 1}`, url });
      });
  }

  return targets;
}

async function migrateTarget(
  label: string,
  connectionString: string,
  migrationsDir: string,
  files: string[],
) {
  console.log(`\n--- Migrating ${label} ---`);
  const pool = new Pool({ connectionString });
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
        console.log(`  Skipping already applied: ${file}`);
        continue;
      }
      const sql = readFileSync(path.join(migrationsDir, file), "utf8");
      console.log(`  Applying: ${file}`);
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
  } finally {
    client.release();
    await pool.end();
  }
}

async function main() {
  const migrationsDir = path.resolve(process.cwd(), "db/migrations");
  const files = readdirSync(migrationsDir)
    .filter((f) => f.endsWith(".sql"))
    .sort();
  const targets = getAllDatabaseTargets();

  for (const target of targets) {
    await migrateTarget(target.label, target.url, migrationsDir, files);
  }
  console.log(`\nAll migrations applied across ${targets.length} database(s).`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
