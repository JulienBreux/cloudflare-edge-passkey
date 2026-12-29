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
    // A fresh local state for every run. The e2e mode also raises the rate limit.
    // Tests use the built app, because the dev server does not apply public/_headers.
    command: `npm run db:e2e && npx cf build --mode e2e && npx vite preview --mode e2e --port ${port} --strictPort`,
    url: `http://localhost:${port}`,
    reuseExistingServer: false,
    timeout: 60_000,
  },
});
