import { test, expect, type Page } from "./test.js";
import { BASE_URL, AUTH_ENDPOINT, authQuery, createTestUser, credentialLabels, totpCode, type TestUser } from "./helpers.js";

// OTP enrolment and sign-in through the fixture SPA in a real browser.
// The SPA renders whatever fields the contract lists; the test only types
// what a user would.

async function signInThroughSpa(page: Page, user: TestUser) {
  await page.goto(`${BASE_URL}${AUTH_ENDPOINT}?${authQuery()}`);
  await expect(page).toHaveURL(/\/login\?flow=/);
  await page.getByTestId("field-username").fill(user.username);
  await page.getByTestId("field-password").fill(user.password);
  await page.getByTestId("submit").click();
}

test.describe("OTP (browser)", () => {
  test("enrols a TOTP device in the SPA, then signs in with a one-time code", async ({ browser }) => {
    const user = await createTestUser(["CONFIGURE_TOTP"]);
    const first = await browser.newContext();
    const second = await browser.newContext();
    try {
      // Enrolment. The secret is the hidden field the SPA will submit; an
      // authenticator app would get it from the QR code or manual key.
      const enrolPage = await first.newPage();
      await signInThroughSpa(enrolPage, user);
      await expect(enrolPage.getByTestId("status")).toHaveText("Rendering: otp");
      const secret = await enrolPage.getByTestId("field-totpSecret").inputValue();
      expect(secret).toBeTruthy();
      await enrolPage.getByTestId("field-totp").fill(totpCode(secret));
      await enrolPage.getByTestId("field-userLabel").fill("e2e phone");
      await enrolPage.getByTestId("submit").click();
      await enrolPage.waitForURL(/\/auth\/callback\?/);

      // Sign-in in a fresh browser: password, then the OTP challenge, using
      // the next time step's code so it cannot be a reused one.
      const signInPage = await second.newPage();
      await signInThroughSpa(signInPage, user);
      await expect(signInPage.getByTestId("status")).toHaveText("Rendering: otp");
      await signInPage.getByTestId("field-otp").fill(totpCode(secret, {}, Date.now() + 30_000));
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

test.describe("WebAuthn registration (browser)", () => {
  test("registers a key in the SPA with the browser's WebAuthn API", async ({ page }) => {
    // Chromium's virtual authenticator stands in for a security key.
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("WebAuthn.enable");
    const { authenticatorId } = await cdp.send("WebAuthn.addVirtualAuthenticator", {
      options: {
        protocol: "ctap2",
        transport: "internal",
        hasResidentKey: true,
        hasUserVerification: true,
        isUserVerified: true,
        automaticPresenceSimulation: true,
      },
    });
    const user = await createTestUser(["webauthn-register"]);
    try {
      // Keycloak's own page would ask for the label with a native prompt;
      // the SPA must never need one. A throw in a listener would not fail
      // the test, so record and dismiss, then assert at the end.
      const dialogs: string[] = [];
      page.on("dialog", async (dialog) => {
        dialogs.push(dialog.message());
        await dialog.dismiss();
      });
      await signInThroughSpa(page, user);

      await expect(page.getByTestId("status")).toHaveText("Rendering: webauthn-register");
      await page.getByTestId("field-authenticatorLabel").fill("e2e key");
      await page.getByTestId("submit").click();

      await page.waitForURL(/\/auth\/callback\?/);
      expect(new URL(page.url()).searchParams.get("code")).toBeTruthy();
      const { credentials } = await cdp.send("WebAuthn.getCredentials", { authenticatorId });
      expect(credentials).toHaveLength(1);
      expect(await credentialLabels(user, "webauthn")).toEqual(["e2e key"]);
      expect(dialogs).toEqual([]);
    } finally {
      await user.remove();
    }
  });
});
