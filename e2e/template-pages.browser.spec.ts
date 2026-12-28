import { test, expect, type Page } from "./test.js";
import {
  BASE_URL,
  AUTH_ENDPOINT,
  authQuery,
  OTP_DEVICE_SECRET,
  createTestUser,
  credentialsOf,
  grantDeleteAccountRole,
  runCleanups,
  totpCode,
  useRequiredActionEnabled,
  userExists,
  type TestUser,
} from "./helpers.js";

// Template pages in the fixture SPA: Terms and Conditions, and the
// application-initiated delete_credential and delete_account actions.

async function signInThroughSpa(page: Page, user: TestUser, query: Record<string, string> = {}) {
  await page.goto(`${BASE_URL}${AUTH_ENDPOINT}?${authQuery(query)}`);
  await expect(page).toHaveURL(/\/login\?flow=/);
  await page.getByTestId("field-username").fill(user.username);
  await page.getByTestId("field-password").fill(user.password);
  await page.getByTestId("submit").click();
}


test.describe("Template pages (browser)", () => {
  test("accepts the Terms and Conditions in the SPA", async ({ page }) => {
    const cleanups: Array<() => Promise<unknown>> = [];
    try {
      cleanups.push(await useRequiredActionEnabled("TERMS_AND_CONDITIONS", true));
      const user = await createTestUser(["TERMS_AND_CONDITIONS"]);
      cleanups.push(user.remove);

      await signInThroughSpa(page, user);
      await expect(page.getByTestId("status")).toHaveText("Rendering: terms");
      // The terms text is shown as text, never as markup.
      await expect(page.getByTestId("messages")).not.toContainText("<");
      await expect(page.getByTestId("action-cancel")).toHaveText("Decline");
      await page.getByTestId("submit").click();

      await page.waitForURL(/\/auth\/callback\?/);
      expect(new URL(page.url()).searchParams.get("code")).toBeTruthy();
    } finally {
      await runCleanups(cleanups, "a template-page test");
    }
  });

  test("deletes a credential from the SPA (delete_credential)", async ({ page }) => {
    const cleanups: Array<() => Promise<unknown>> = [];
    try {
      const user = await createTestUser([], { otpDevices: [{ label: "phone", secret: OTP_DEVICE_SECRET }] });
      cleanups.push(user.remove);
      await signInThroughSpa(page, user);
      await expect(page.getByTestId("status")).toHaveText("Rendering: otp");
      await page.getByTestId("field-otp").fill(totpCode(OTP_DEVICE_SECRET));
      await page.getByTestId("submit").click();
      await page.waitForURL(/\/auth\/callback\?/);

      const [device] = await credentialsOf(user, "otp");
      await page.goto(`${BASE_URL}${AUTH_ENDPOINT}?${authQuery({ kc_action: `delete_credential:${device.id}` })}`);
      await expect(page.getByTestId("status")).toHaveText("Rendering: delete-credential");
      await expect(page.getByTestId("messages")).toContainText("Do you want to delete phone?");
      await page.getByTestId("submit").click();

      await page.waitForURL(/\/auth\/callback\?/);
      expect(new URL(page.url()).searchParams.get("kc_action_status")).toBe("success");
      expect(await credentialsOf(user, "otp")).toHaveLength(0);
    } finally {
      await runCleanups(cleanups, "a template-page test");
    }
  });

  test("deletes the account from the SPA (delete_account)", async ({ page }) => {
    const cleanups: Array<() => Promise<unknown>> = [];
    try {
      cleanups.push(await useRequiredActionEnabled("delete_account", true));
      const user = await createTestUser();
      cleanups.push(user.remove);
      await grantDeleteAccountRole(user);
      await signInThroughSpa(page, user);
      await page.waitForURL(/\/auth\/callback\?/);

      await page.goto(`${BASE_URL}${AUTH_ENDPOINT}?${authQuery({ kc_action: "delete_account" })}`);
      // Keycloak may ask the user to sign in again before an irreversible action.
      const status = page.getByTestId("status");
      await expect(status).toHaveText(/Rendering: (delete-account-confirm|login)/);
      if ((await status.textContent()) === "Rendering: login") {
        if (await page.getByTestId("field-username").isVisible()) {
          await page.getByTestId("field-username").fill(user.username);
        }
        await page.getByTestId("field-password").fill(user.password);
        await page.getByTestId("submit").click();
      }
      await expect(status).toHaveText("Rendering: delete-account-confirm");
      await expect(page.getByTestId("action-cancel-aia")).toBeVisible();
      // The warnings are shown before the user can confirm.
      const messages = page.getByTestId("messages");
      await expect(messages).toContainText("This action is irreversible");
      await expect(messages).toContainText("Logging you out immediately");
      await expect(messages).toContainText("Erasing all your data");
      await expect(messages).toContainText("If you delete your account, it cannot be restored.");
      await page.getByTestId("submit").click();

      await expect(page.getByTestId("messages")).toHaveText("User deleted successfully");
      expect(await userExists(user)).toBe(false);
    } finally {
      await runCleanups(cleanups, "a template-page test");
    }
  });
});
