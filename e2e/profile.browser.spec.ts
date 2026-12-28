import { test, expect } from "./test.js";
import { BASE_URL, AUTH_ENDPOINT, authQuery, createTestUser, useRequiredActionEnabled, userRepresentation } from "./helpers.js";

// Update-profile completed in the fixture SPA. The department select comes
// from the realm's user-profile configuration (required for the
// profile-extra scope), so the SPA renders fields it was never told about.
test.describe("User profile (browser)", () => {
  test("completes update-profile in the SPA, including a select from the realm's profile", async ({ page }) => {
    const user = await createTestUser(["UPDATE_PROFILE"]);
    try {
      await page.goto(`${BASE_URL}${AUTH_ENDPOINT}?${authQuery({ scope: "openid profile email profile-extra" })}`);
      await expect(page).toHaveURL(/\/login\?flow=/);
      await page.getByTestId("field-username").fill(user.username);
      await page.getByTestId("field-password").fill(user.password);
      await page.getByTestId("submit").click();

      await expect(page.getByTestId("status")).toHaveText("Rendering: update-profile");
      // Submitting without the required department comes back with its error.
      await page.getByTestId("field-lastName").fill("Browser");
      await page.getByTestId("submit").click();
      await expect(page.getByTestId("errors")).not.toHaveText("");

      await page.getByTestId("field-department").selectOption("engineering");
      await page.getByTestId("submit").click();
      await page.waitForURL(/\/auth\/callback\?/);
      expect(new URL(page.url()).searchParams.get("code")).toBeTruthy();

      const stored = await userRepresentation(user);
      expect(stored.lastName).toBe("Browser");
      expect(stored.attributes?.department).toEqual(["engineering"]);
    } finally {
      await user.remove();
    }
  });

  test("completes update-email in the SPA", async ({ page }) => {
    // UPDATE_EMAIL is a supported feature on every supported Keycloak, but a
    // newly imported realm registers its required action disabled.
    const restore = await useRequiredActionEnabled("UPDATE_EMAIL", true);
    try {
      const user = await createTestUser(["UPDATE_EMAIL"]);
      try {
        await page.goto(`${BASE_URL}${AUTH_ENDPOINT}?${authQuery()}`);
        await page.getByTestId("field-username").fill(user.username);
        await page.getByTestId("field-password").fill(user.password);
        await page.getByTestId("submit").click();

        await expect(page.getByTestId("status")).toHaveText("Rendering: update-profile");
        const email = `browser-${user.username}@example.com`;
        await page.getByTestId("field-email").fill(email);
        await expect(page.getByTestId("field-logout-sessions")).toBeChecked();
        await page.getByTestId("submit").click();
        await page.waitForURL(/\/auth\/callback\?/);
        expect((await userRepresentation(user)).email).toBe(email);
      } finally {
        await user.remove();
      }
    } finally {
      await restore();
    }
  });
});
