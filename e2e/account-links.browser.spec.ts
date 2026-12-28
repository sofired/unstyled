import { test, expect } from "./test.js";
import { BASE_URL, AUTH_ENDPOINT, authQuery, deleteUserByUsername } from "./helpers.js";

// Registration and password reset started from the login page's links in
// the fixture SPA.

test.describe("Sign-in page links (browser)", () => {
  test("registers from the login page's register link in the SPA", async ({ page }) => {
    const username = `reg-link-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    try {
      await page.goto(`${BASE_URL}${AUTH_ENDPOINT}?${authQuery()}`);
      await expect(page.getByTestId("status")).toHaveText("Rendering: login");
      await page.getByTestId("link-register").click();

      // A top-level navigation to Keycloak's registration page, handed back to the SPA.
      await expect(page).toHaveURL(/\/login\?flow=/);
      await expect(page.getByTestId("status")).toHaveText("Rendering: register");
      await page.getByTestId("field-username").fill(username);
      await page.getByTestId("field-password").fill("Register-pass-1");
      await page.getByTestId("field-password-confirm").fill("Register-pass-1");
      await page.getByTestId("field-email").fill(`${username}@example.com`);
      await page.getByTestId("field-firstName").fill("Reg");
      await page.getByTestId("field-lastName").fill("Link");
      await page.getByTestId("submit").click();

      await page.waitForURL(/\/auth\/callback\?/);
      expect(new URL(page.url()).searchParams.get("code")).toBeTruthy();
    } finally {
      await deleteUserByUsername(username);
    }
  });

  test("opens password reset from the login page's link in the SPA", async ({ page }) => {
    await page.goto(`${BASE_URL}${AUTH_ENDPOINT}?${authQuery()}`);
    await expect(page.getByTestId("status")).toHaveText("Rendering: login");
    await expect(page.getByTestId("link-reset-credentials")).toHaveText("Forgot Password?");
    await page.getByTestId("link-reset-credentials").click();

    await expect(page).toHaveURL(/\/login\?flow=/);
    await expect(page.getByTestId("status")).toHaveText("Rendering: reset-password");
    await expect(page.getByTestId("field-username")).toBeVisible();
  });
});
