import { test, expect, type CDPSession, type Page } from "./test.js";
import { BASE_URL, AUTH_ENDPOINT, authQuery, createTestUser, type TestUser } from "./helpers.js";

// WebAuthn sign-in completed in the fixture SPA, with Chromium's virtual
// authenticator standing in for the user's security key or passkey. The
// realm import binds two clients to their own flows:
// - webauthn-app: password, then a WebAuthn security key (2FA);
// - passkey-app: a passkey alone, without a username (passwordless).

interface VirtualAuthenticator {
  cdp: CDPSession;
  authenticatorId: string;
}

async function addVirtualAuthenticator(page: Page): Promise<VirtualAuthenticator> {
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
  return { cdp, authenticatorId };
}

async function startLogin(page: Page, clientId: string) {
  await page.goto(`${BASE_URL}${AUTH_ENDPOINT}?${authQuery({ client_id: clientId })}`);
  await expect(page).toHaveURL(/\/login\?flow=/);
}

async function submitPassword(page: Page, user: TestUser) {
  await page.getByTestId("field-username").fill(user.username);
  await page.getByTestId("field-password").fill(user.password);
  await page.getByTestId("submit").click();
}

async function expectCallback(page: Page) {
  await page.waitForURL(/\/auth\/callback\?/);
  expect(new URL(page.url()).searchParams.get("code")).toBeTruthy();
}

/**
 * Register a key through the default client, where the required action runs.
 * Both webauthn-register and webauthn-register-passwordless render Keycloak's
 * webauthn-register.ftl (only the policy behind the options differs), so the
 * SPA shows the same webauthn-register step for either. The payload's
 * execution names the action, and the SPA words the button from it.
 */
async function registerInSpa(page: Page, user: TestUser, submitLabel: string) {
  await startLogin(page, "reference-spa");
  await submitPassword(page, user);
  await expect(page.getByTestId("status")).toHaveText("Rendering: webauthn-register");
  await expect(page.getByTestId("submit")).toHaveText(submitLabel);
  await page.getByTestId("submit").click();
  await expectCallback(page);
  // Start the next login without the SSO session the registration left.
  await page.context().clearCookies();
}

test.describe("WebAuthn sign-in (browser)", () => {
  test("signs in with a security key after the password (2FA)", async ({ page }) => {
    const authenticator = await addVirtualAuthenticator(page);
    const user = await createTestUser(["webauthn-register"]);
    try {
      await registerInSpa(page, user, "Register a security key");

      await startLogin(page, "webauthn-app");
      await submitPassword(page, user);
      await expect(page.getByTestId("status")).toHaveText("Rendering: webauthn");
      await page.getByTestId("submit").click();
      await expectCallback(page);

      const { credentials } = await authenticator.cdp.send("WebAuthn.getCredentials", {
        authenticatorId: authenticator.authenticatorId,
      });
      expect(credentials[0].signCount).toBeGreaterThan(0);
    } finally {
      await user.remove();
    }
  });

  test("signs in with a passkey alone, without a username (passwordless)", async ({ page }) => {
    const authenticator = await addVirtualAuthenticator(page);
    const user = await createTestUser(["webauthn-register-passwordless"]);
    try {
      // The passwordless policy requires a discoverable credential.
      await registerInSpa(page, user, "Create a passkey");
      const { credentials } = await authenticator.cdp.send("WebAuthn.getCredentials", {
        authenticatorId: authenticator.authenticatorId,
      });
      expect(credentials).toHaveLength(1);
      expect(credentials[0].isResidentCredential).toBe(true);

      // No username or password: the browser offers the discoverable passkey.
      await startLogin(page, "passkey-app");
      await expect(page.getByTestId("status")).toHaveText("Rendering: webauthn");
      await expect(page.getByTestId("field-username")).toHaveCount(0);
      await page.getByTestId("submit").click();
      await expectCallback(page);
    } finally {
      await user.remove();
    }
  });

  test("a failed sign-in reaches the WebAuthn error page, and its retry completes", async ({ page }) => {
    const authenticator = await addVirtualAuthenticator(page);
    const user = await createTestUser(["webauthn-register"]);
    try {
      await registerInSpa(page, user, "Register a security key");

      // The authenticator answers with a bogus signature, which Keycloak
      // rejects.
      await authenticator.cdp.send("WebAuthn.setResponseOverrideBits", {
        authenticatorId: authenticator.authenticatorId,
        isBogusSignature: true,
      });
      await startLogin(page, "webauthn-app");
      await submitPassword(page, user);
      await expect(page.getByTestId("status")).toHaveText("Rendering: webauthn");
      await page.getByTestId("submit").click();
      await expect(page.getByTestId("status")).toHaveText("Rendering: webauthn-error");
      await expect(page.getByTestId("errors")).not.toHaveText("");

      // A good signature this time: the retry restarts the WebAuthn step.
      await authenticator.cdp.send("WebAuthn.setResponseOverrideBits", {
        authenticatorId: authenticator.authenticatorId,
        isBogusSignature: false,
      });
      await page.getByTestId("submit").click();
      await expect(page.getByTestId("status")).toHaveText("Rendering: webauthn");
      await page.getByTestId("submit").click();
      await expectCallback(page);
    } finally {
      await user.remove();
    }
  });
});
