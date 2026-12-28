import { defineConfig } from "@playwright/test";
import { existsSync } from "node:fs";

const BASE_URL = process.env.BASE_URL || "http://localhost:3000";

// CI installs the Chromium build matching @playwright/test via
// `npx playwright install chromium`. Environments that ship their own
// Chromium instead can point CHROMIUM_PATH at its executable.
// A set but missing path is a configuration mistake, so fail loudly rather
// than silently falling back to the bundled browser.
const chromiumPath = process.env.CHROMIUM_PATH;
if (chromiumPath && !existsSync(chromiumPath)) {
  throw new Error(`CHROMIUM_PATH is set to ${chromiumPath}, but no file exists there.`);
}
const chromiumLaunch = chromiumPath ? { executablePath: chromiumPath } : undefined;

export default defineConfig({
  testDir: ".",
  globalSetup: "./global-setup.ts",
  timeout: 30_000,
  expect: { timeout: 10_000 },
  retries: 0,
  workers: 1, // sequential — tests share Keycloak state
  reporter: [["list"], ["html", { open: "never" }]],
  // Playwright's own port error tells you to edit this file; set UNSTYLED_E2E_REUSE_RP=1 instead.
  // Local relying-party endpoints: the SAML SP ACS the browser posts the
  // SAMLResponse to, and the OIDC callback the e2e logins finish at.
  // Something already on port 4001 is a leftover process or another run on the
  // same machine, and both corrupt the run silently, so by default Playwright
  // fails when the port answers. A fixture you started on purpose can be
  // reused with UNSTYLED_E2E_REUSE_RP=1; the global setup still checks that it
  // is the relying-party fixture.
  webServer: {
    command: "node fixtures/relying-party/server.mjs",
    url: "http://localhost:4001/health",
    reuseExistingServer: process.env.UNSTYLED_E2E_REUSE_RP === "1",
    env: { RP_PORT: "4001" },
  },
  projects: [
    {
      // Programmatic API clients: every request defaults to Accept: JSON, so
      // Keycloak login pages come back as the json-login-v1 contract.
      name: "api",
      testMatch: /\.(spec)\.ts$/,
      testIgnore: /browser\./,
      use: {
        baseURL: BASE_URL,
        extraHTTPHeaders: { Accept: "application/json" },
      },
    },
    {
      // Real browser: no forced Accept header, so navigations look like a
      // browser and trigger login-page interception.
      name: "chromium",
      testMatch: /browser\.spec\.ts$/,
      use: {
        baseURL: BASE_URL,
        launchOptions: chromiumLaunch,
      },
    },
  ],
});
