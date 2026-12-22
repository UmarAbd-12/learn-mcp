import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

if (!process.env.CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE) {
  const devVarsPath = path.resolve(process.cwd(), ".dev.vars");
  if (existsSync(devVarsPath)) {
    for (const line of readFileSync(devVarsPath, "utf8").split(/\r?\n/)) {
      const m = line.match(
        /^(?:CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE|NEON_CONNECTOR_URL)=(.+)$/,
      );
      if (m) {
        process.env.CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE =
          m[1].trim().replace(/^["']|["']$/g, "");
        break;
      }
    }
  }
}

if (!process.env.CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE) {
  process.env.CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE =
    "postgresql://user:password@localhost:5432/postgres";
}

export default defineConfig({
  test: {
    testTimeout: 30000,
  },
  plugins: [
    cloudflareTest({
      wrangler: { configPath: "./wrangler.jsonc" },
      remoteBindings:
        process.env.CI === "true" && !process.env.CLOUDFLARE_API_TOKEN
          ? false
          : undefined,
      miniflare: {
        bindings: {
          USE_TEST_EMBEDDER: "true",
        },
      },
    }),
  ],
});
