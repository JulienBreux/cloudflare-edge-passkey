import { bindings, defineConfig, exports } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

declare const process: { env: Record<string, string | undefined>; loadEnvFile(): void };

// Only names the local database. The db:local script uses the same id.
const LOCAL_D1_ID = "00000000-0000-4000-8000-000000000000";

/** cf does not expose .env to this file, so load it here. Variables already set win. */
function remoteD1Id() {
  try {
    process.loadEnvFile();
  } catch {
    // No .env file, as in CI.
  }
  const id = process.env.D1_DATABASE_ID;
  if (!id) throw new Error("Set D1_DATABASE_ID in .env or in the environment. See .env.example.");
  return id;
}

const sqlite = exports.durableObject({ storage: "sqlite" });

export default defineConfig(({ mode }) => ({
  worker: {
    name: "cloudflare-edge-passkey",
    entrypoint,
    compatibilityDate: "2026-11-01",
    observability: { enabled: true },
    // Static files are served without running the Worker. Only /api/* runs code.
    assets: { runWorkerFirst: ["/api/*"] },
    env: {
      // Raised for the tests, which all share the local address.
      RATE_LIMIT_PER_MINUTE: bindings.json(mode === "e2e" ? 40 : 30),
      DB: bindings.d1({ name: "passkeys-db", id: mode === "production" ? remoteD1Id() : LOCAL_D1_ID }),
    },
    exports: { Ceremony: sqlite, UserSessions: sqlite, RateLimiter: sqlite },
  },
}));
