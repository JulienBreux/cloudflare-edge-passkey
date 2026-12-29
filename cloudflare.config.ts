import { bindings, defineConfig, exports } from "cf/config";
import pkg from "./package.json" with { type: "json" };
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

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
      // The id lives in package.json, because the migration scripts need it too.
      DB: bindings.d1({ name: "passkeys-db", id: pkg.config.d1_database_id }),
    },
    exports: { Ceremony: sqlite, UserSessions: sqlite, RateLimiter: sqlite },
  },
}));
