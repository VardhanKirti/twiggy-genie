import { defineConfig } from "@playwright/test";
import path from "node:path";
import { fileURLToPath } from "node:url";
const __dirname = path.dirname(fileURLToPath(import.meta.url));

/** Isolated stack: its own API (fresh on-disk PGlite, 60x simulator) and a production build of the web app. Ports differ from dev so both can run. */
const API = 3101, WEB = 3100;
const DB_DIR = path.resolve(__dirname, ".e2e-db");

export default defineConfig({
  testDir: "./e2e",
  timeout: 90_000,
  expect: { timeout: 10_000 },
  fullyParallel: false, // one shared database; tests use unique accounts but order timing is easier to reason about serially
  workers: 1,
  retries: process.env.CI ? 1 : 0,
  reporter: [["list"], ["html", { open: "never", outputFolder: "playwright-report" }]],
  use: {
    baseURL: `http://localhost:${WEB}`,
    // Uses the machine's installed browser, so no browser download is needed. Override with PW_CHANNEL=msedge.
    channel: process.env.PW_CHANNEL ?? "chrome",
    trace: "retain-on-failure", screenshot: "only-on-failure",
  },
  webServer: [
    {
      // Playwright starts webServers BEFORE globalSetup, so the fresh-DB reset must happen inside this command.
      command: `node -e "require('fs').rmSync(process.env.PGLITE_DIR,{recursive:true,force:true})" && pnpm --filter @twiggy/api start`,
      cwd: path.resolve(__dirname, "../.."),
      url: `http://127.0.0.1:${API}/ready`, reuseExistingServer: false, timeout: 120_000,
      env: { PORT: String(API), WEB_ORIGIN: `http://localhost:${WEB}`, PUBLIC_BASE_URL: `http://localhost:${API}`, SIM_SPEED: "60", PGLITE_DIR: DB_DIR, NODE_ENV: "development" },
    },
    {
      command: "pnpm exec next build && pnpm exec next start -p " + WEB,
      url: `http://localhost:${WEB}/login`, reuseExistingServer: false, timeout: 300_000,
      env: { API_ORIGIN: `http://127.0.0.1:${API}` },
    },
  ],
});
