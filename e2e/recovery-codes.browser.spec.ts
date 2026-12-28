import { test, expect, type Page } from "./test.js";
import { BASE_URL, AUTH_ENDPOINT, authQuery, createTestUser, totpCode, type TestUser } from "./helpers.js";

// Recovery codes and choosing between second factors in the fixture SPA.

const CLIENT = "second-factor-app";

async function signInThroughSpa(page: Page, user: TestUser) {
  await page.goto(`${BASE_URL}${AUTH_ENDPOINT}?${authQuery({ client_id: CLIENT })}`);
  await expect(page).toHaveURL(/\/login\?flow=/);
  await page.getByTestId("field-username").fill(user.username);
  await page.getByTestId("field-password").fill(user.password);
  await page.getByTestId("submit").click();
}

/** Save the codes the SPA shows, confirm, and return them. */
async function setUpRecoveryCodes(page: Page): Promise<string[]> {
  await expect(page.getByTestId("status")).toHaveText("Rendering: recovery-codes-config");
  const codes = await page.getByTestId("recovery-codes").locator("li").allTextContents();
  expect(codes.length).toBeGreaterThan(0);
  await page.getByTestId("field-kcRecoveryCodesConfirmationCheck").check();
  await page.getByTestId("submit").click();
  return codes;
}

test.describe("Recovery codes and select-authenticator (browser)", () => {
  test("sets up recovery codes in the SPA, then signs in with one", async ({ browser }) => {
    const user = await createTestUser(["CONFIGURE_RECOVERY_AUTHN_CODES"]);
    const first = await browser.newContext();
    const second = await browser.newContext();
    try {
      const setupPage = await first.newPage();
      await signInThroughSpa(setupPage, user);
      const codes = await setUpRecoveryCodes(setupPage);
      await setupPage.waitForURL(/\/auth\/callback\?/);

      const signInPage = await second.newPage();
      await signInThroughSpa(signInPage, user);
      await expect(signInPage.getByTestId("status")).toHaveText("Rendering: recovery-codes");
      await signInPage.getByTestId("field-recoveryCodeInput").fill(codes[0]);
      await signInPage.getByTestId("submit").click();
      await signInPage.waitForURL(/\/auth\/callback\?/);
      expect(new URL(signInPage.url()).searchParams.get("code")).toBeTruthy();
    } finally {
      await first.close();
      await second.close();
      await user.remove();
    }
  });

  test("tries another way in the SPA and signs in with a recovery code", async ({ browser }) => {
    const user = await createTestUser(["CONFIGURE_TOTP", "CONFIGURE_RECOVERY_AUTHN_CODES"]);
    const first = await browser.newContext();
    const second = await browser.newContext();
    try {
      // Enrol both second factors, in whatever order Keycloak asks.
      const setupPage = await first.newPage();
      await signInThroughSpa(setupPage, user);
      let codes: string[] = [];
      for (let step = 0; step < 2; step++) {
        const status = setupPage.getByTestId("status");
        await expect(status).toHaveText(/Rendering: (otp|recovery-codes-config)/);
        if ((await status.textContent()) === "Rendering: otp") {
          const secret = await setupPage.getByTestId("field-totpSecret").inputValue();
          await setupPage.getByTestId("field-totp").fill(totpCode(secret));
          await setupPage.getByTestId("field-userLabel").fill("e2e phone");
          await setupPage.getByTestId("submit").click();
          // Wait for the OTP form to go before reading the next step.
          await expect(setupPage.getByTestId("field-totpSecret")).toHaveCount(0);
        } else {
          codes = await setUpRecoveryCodes(setupPage);
        }
      }
      await setupPage.waitForURL(/\/auth\/callback\?/);
      expect(codes.length).toBeGreaterThan(0);

      const signInPage = await second.newPage();
      await signInThroughSpa(signInPage, user);
      await expect(signInPage.getByTestId("status")).toHaveText("Rendering: otp");
      await signInPage.getByTestId("action-tryAnotherWay").click();
      await expect(signInPage.getByTestId("status")).toHaveText("Rendering: select-authenticator");
      const select = signInPage.getByTestId("field-authenticationExecution");
      const recovery = select.locator("option", { hasText: /recovery/i });
      await select.selectOption(await recovery.getAttribute("value"));
      await signInPage.getByTestId("submit").click();

      await expect(signInPage.getByTestId("status")).toHaveText("Rendering: recovery-codes");
      await signInPage.getByTestId("field-recoveryCodeInput").fill(codes[0]);
      await signInPage.getByTestId("submit").click();
      await signInPage.waitForURL(/\/auth\/callback\?/);
      expect(new URL(signInPage.url()).searchParams.get("code")).toBeTruthy();
    } finally {
      await first.close();
      await second.close();
      await user.remove();
    }
  });
});
