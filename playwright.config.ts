import { defineConfig } from "@playwright/test";

const port = 8799;

export default defineConfig({
  testDir: "./e2e",
  workers: 1,
  use: {
    baseURL: `http://localhost:${port}`,
    launchOptions: { executablePath: process.env.CHROMIUM_PATH || undefined },
  },
  webServer: {
    // A fresh local state for every run. The limit is raised for the shared local address.
    command:
      "rm -rf .wrangler/e2e && npx wrangler d1 migrations apply passkeys-db --local --persist-to .wrangler/e2e && " +
      `npx wrangler dev --port ${port} --persist-to .wrangler/e2e --var RATE_LIMIT_PER_MINUTE:40`,
    url: `http://localhost:${port}`,
    reuseExistingServer: false,
    timeout: 60_000,
  },
});
