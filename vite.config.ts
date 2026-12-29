import { cloudflare } from "@cloudflare/vite-plugin";
import { defineConfig } from "vite";

export default defineConfig(({ mode }) => ({
  // The tests keep their own local state, away from the development data.
  plugins: [cloudflare({ persistState: mode === "e2e" ? { path: ".cloudflare/e2e" } : true })],
  server: { port: 8787 },
}));
