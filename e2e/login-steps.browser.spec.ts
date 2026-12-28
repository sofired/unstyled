import { test, expect, type Page } from "./test.js";
import {
  BASE_URL,
  AUTH_ENDPOINT,
  CONSENT_CLIENT_ID,
  RP_CALLBACK,
  authQuery,
  createTestUser,
  type TestUser,
} from "./helpers.js";

// Multi-step logins through the fixture SPA in a real browser: the same
// paths as login-steps.spec.ts, driven the way an end user would.

async function signInThroughSpa(page: Page, user: TestUser, query: Record<string, string> = {}) {
  await page.goto(`${BASE_URL}${AUTH_ENDPOINT}?${authQuery(query)}`);
  await expect(page).toHaveURL(/\/login\?flow=/);
  await page.getByTestId("field-username").fill(user.username);
  await page.getByTestId("field-password").fill(user.password);
  await page.getByTestId("submit").click();
}

test.describe("Multi-step logins (browser)", () => {
  test("completes a required action in the SPA after an in-scope redirect", async ({ page }) => {
    const user = await createTestUser(["UPDATE_PASSWORD"]);
    try {
      await signInThroughSpa(page, user);

      await expect(page.getByTestId("status")).toHaveText("Rendering: update-password");
      await page.getByTestId("field-password-new").fill("Changed-pass-2");
      await page.getByTestId("field-password-confirm").fill("Changed-pass-2");
      await page.getByTestId("submit").click();

      await page.waitForURL(/\/auth\/callback\?/);
      expect(new URL(page.url()).searchParams.get("code")).toBeTruthy();
    } finally {
      await user.remove();
    }
  });

  test("grants OAuth consent in the SPA", async ({ page }) => {
    const user = await createTestUser();
    try {
      await signInThroughSpa(page, user, { client_id: CONSENT_CLIENT_ID, redirect_uri: RP_CALLBACK });

      await expect(page.getByTestId("status")).toHaveText("Rendering: oauth-grant");
      await expect(page.getByTestId("action-cancel")).toBeVisible();
      await page.getByTestId("submit").click();

      await page.waitForURL(`${RP_CALLBACK}?**`);
      await expect(page.getByTestId("callback-code")).not.toBeEmpty();
    } finally {
      await user.remove();
    }
  });

  test("completes response_mode=form_post with a top-level POST", async ({ page }) => {
    const user = await createTestUser();
    try {
      await signInThroughSpa(page, user, { redirect_uri: RP_CALLBACK, response_mode: "form_post", state: "s-1" });

      await page.waitForURL(RP_CALLBACK);
      await expect(page.getByTestId("callback-method")).toHaveText("POST");
      await expect(page.getByTestId("callback-state")).toHaveText("s-1");
      await expect(page.getByTestId("callback-code")).not.toBeEmpty();
    } finally {
      await user.remove();
    }
  });
});
