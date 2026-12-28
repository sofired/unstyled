import { test, expect } from "./test.js";
import { BASE_URL, authQuery, deleteUserByUsername } from "./helpers.js";

// Registration starts at the registrations endpoint. Keycloak also accepts
// prompt=create on the authorization endpoint, which oidc-parameters.spec.ts
// and oidc-parameters.browser.spec.ts cover.
const REGISTRATIONS_ENDPOINT = "/realms/test-realm/protocol/openid-connect/registrations";

// Self-registration through the fixture SPA in a real browser.
test.describe("Registration (browser)", () => {
  test("registers a new user in the SPA", async ({ page }) => {
    const username = `reg-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    try {
      await page.goto(`${BASE_URL}${REGISTRATIONS_ENDPOINT}?${authQuery()}`);
      await expect(page).toHaveURL(/\/login\?flow=/);
      await expect(page.getByTestId("status")).toHaveText("Rendering: register");

      await page.getByTestId("field-firstName").fill("Reg");
      await page.getByTestId("field-lastName").fill("User");
      await page.getByTestId("field-email").fill(`${username}@example.com`);
      await page.getByTestId("field-username").fill(username);
      await page.getByTestId("field-password").fill("Register-pass-1");
      await page.getByTestId("field-password-confirm").fill("Register-pass-1");
      await page.getByTestId("submit").click();

      await page.waitForURL(/\/auth\/callback\?/);
      expect(new URL(page.url()).searchParams.get("code")).toBeTruthy();
    } finally {
      await deleteUserByUsername(username);
    }
  });

  test("registers in the SPA with a select from the realm's user profile", async ({ page }) => {
    const username = `reg-dept-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    try {
      await page.goto(`${BASE_URL}${REGISTRATIONS_ENDPOINT}?${authQuery({ scope: "openid profile email profile-extra" })}`);
      await expect(page.getByTestId("status")).toHaveText("Rendering: register");
      await page.getByTestId("field-username").fill(username);
      await page.getByTestId("field-password").fill("Register-pass-1");
      await page.getByTestId("field-password-confirm").fill("Register-pass-1");
      await page.getByTestId("field-email").fill(`${username}@example.com`);
      await page.getByTestId("field-firstName").fill("Reg");
      await page.getByTestId("field-lastName").fill("Dept");
      await page.getByTestId("field-department").selectOption("operations");
      await page.getByTestId("submit").click();

      await page.waitForURL(/\/auth\/callback\?/);
      expect(new URL(page.url()).searchParams.get("code")).toBeTruthy();
    } finally {
      await deleteUserByUsername(username);
    }
  });
});
