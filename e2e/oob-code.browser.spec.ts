import { test, expect } from "./test.js";
import { BASE_URL, AUTH_ENDPOINT, TOKEN_ENDPOINT, authQuery, createTestUser } from "./helpers.js";

// The out-of-band code page in the fixture SPA.

const OOB = { client_id: "installed-app", redirect_uri: "urn:ietf:wg:oauth:2.0:oob" };

test.describe("Out-of-band code page (browser)", () => {
  test("shows the code to copy at the end of the sign-in", async ({ page }) => {
    const user = await createTestUser();
    try {
      await page.goto(`${BASE_URL}${AUTH_ENDPOINT}?${authQuery(OOB)}`);
      await expect(page).toHaveURL(/\/login\?flow=/);
      await page.getByTestId("field-username").fill(user.username);
      await page.getByTestId("field-password").fill(user.password);
      await page.getByTestId("submit").click();

      await expect(page.getByTestId("status")).toHaveText("Finished: code");
      const code = await page.getByTestId("oob-code").textContent();
      expect(code).toBeTruthy();
      // The SPA URL is still the sign-in's: the code never entered it.
      expect(page.url()).not.toContain(code!);

      const res = await fetch(`${BASE_URL}${TOKEN_ENDPOINT}`, {
        method: "POST",
        body: new URLSearchParams({ grant_type: "authorization_code", code: code!, ...OOB }),
      });
      expect(res.status).toBe(200);
    } finally {
      await user.remove();
    }
  });
});
