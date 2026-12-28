import { test, expect } from "./test.js";
import { createTestUser, pollUntilDecided, startDeviceAuthorization } from "./helpers.js";

// The device authorization grant with the user's side in the fixture SPA.

test.describe("Device authorization grant (browser)", () => {
  test("enters the user code and signs in in the SPA; the device then gets its token", async ({ page }) => {
    const user = await createTestUser();
    try {
      const device = await startDeviceAuthorization();

      // The user opens the verification URI the device shows.
      await page.goto(device.verification_uri);
      await expect(page).toHaveURL(/\/login\?flow=/);
      await expect(page.getByTestId("status")).toHaveText("Rendering: device-verify-user-code");
      await page.getByTestId("field-user_code").fill(device.user_code);
      await page.getByTestId("submit").click();

      await expect(page.getByTestId("status")).toHaveText("Rendering: login");
      await page.getByTestId("field-username").fill(user.username);
      await page.getByTestId("field-password").fill(user.password);
      await page.getByTestId("submit").click();

      await expect(page.getByTestId("status")).toHaveText("Rendering: oauth-grant");
      await page.getByTestId("submit").click();
      // Keycloak's closing info page: the device has access.
      await expect(page.getByTestId("status")).toHaveText(/info$/);

      const token = await pollUntilDecided(device);
      expect(token.status, JSON.stringify(token.body)).toBe(200);
      expect(token.body.access_token).toBeTruthy();
    } finally {
      await user.remove();
    }
  });
});
