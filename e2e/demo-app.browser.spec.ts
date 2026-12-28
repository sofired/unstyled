import { test, expect } from "./test.js";
import { TEST_USER } from "./helpers.js";

// The quick start's demo app (the dev stack's demo-app service): an ordinary
// OIDC client whose sign-in Keycloak hands to the fixture SPA. Its port must
// match the demo-app client's redirect URIs in test-realm.
const DEMO_APP_URL = `http://localhost:${process.env.DEMO_APP_HOST_PORT || "4000"}`;

test.describe("Demo app (browser)", () => {
  test.beforeAll(async () => {
    // The relying-party fixture's health answer, which the demo app shares.
    const service = await fetch(`${DEMO_APP_URL}/health`, { signal: AbortSignal.timeout(5_000) }).then(
      async (res) => (res.ok ? (await res.json())?.service : null),
      () => null,
    );
    if (service !== "unstyled-e2e-relying-party") {
      throw new Error(`The demo app does not answer on ${DEMO_APP_URL}. Start the stack with compose/docker-compose.override.yml.`);
    }
  });

  test("signs in through the fixture SPA and signs out", async ({ page }) => {
    await page.goto(DEMO_APP_URL);
    await page.getByTestId("demo-sign-in").click();

    // Keycloak handed the login to the fixture SPA.
    await expect(page).toHaveURL(/\/login\?flow=/);
    await page.getByTestId("field-username").fill(TEST_USER.username);
    await page.getByTestId("field-password").fill(TEST_USER.password);
    await page.getByTestId("submit").click();

    // Back in the app, which exchanged the code for tokens.
    await expect(page.getByTestId("demo-username")).toHaveText(TEST_USER.username);
    expect(new URL(page.url()).origin).toBe(DEMO_APP_URL);

    await page.getByTestId("demo-sign-out").click();
    await expect(page.getByTestId("demo-sign-in")).toBeVisible();
    expect(new URL(page.url()).origin).toBe(DEMO_APP_URL);

    // Sign-out ended the Keycloak session too: signing in again asks for the
    // password.
    await page.getByTestId("demo-sign-in").click();
    await expect(page.getByTestId("field-username")).toBeVisible();
  });
});
