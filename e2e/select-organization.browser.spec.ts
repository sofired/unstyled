import { test, expect } from "./test.js";
import { BASE_URL, AUTH_ENDPOINT, authQuery, createTestUser, useOrganizations } from "./helpers.js";

// Organization selection in the fixture SPA.

test.describe("Organization selection (browser)", () => {
  test("picks an organization in the SPA and completes the sign-in", async ({ page }) => {
    const user = await createTestUser();
    const { aliases, restore } = await useOrganizations(user);
    try {
      await page.goto(`${BASE_URL}${AUTH_ENDPOINT}?${authQuery({ scope: "openid organization" })}`);
      await expect(page.getByTestId("status")).toHaveText("Rendering: login");
      await page.getByTestId("field-username").fill(user.username);
      await page.getByTestId("submit").click();

      await expect(page.getByTestId("status")).toHaveText("Rendering: select-organization");
      await page.getByTestId(`field-kc.org-${aliases[0]}`).check();
      await page.getByTestId("submit").click();

      await expect(page.getByTestId("field-password")).toBeVisible();
      await page.getByTestId("field-password").fill(user.password);
      await page.getByTestId("submit").click();
      await page.waitForURL(/\/auth\/callback\?/);
      expect(new URL(page.url()).searchParams.get("code")).toBeTruthy();
    } finally {
      // Every cleanup runs, even if an earlier one fails; all failures are reported.
      const errors: unknown[] = [];
      for (const cleanup of [restore, user.remove]) {
        try {
          await cleanup();
        } catch (error) {
          errors.push(error);
        }
      }
      if (errors.length === 1) throw errors[0];
      if (errors.length > 1) throw new AggregateError(errors, "Cleaning up after the organization test failed");
    }
  });
});
