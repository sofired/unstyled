import { test, expect, type CDPSession, type Page } from "./test.js";
import { BASE_URL, AUTH_ENDPOINT, authQuery, createTestUser, realmHasPasskeyMediation, useRealmPasskeys, type TestUser } from "./helpers.js";

// Passkeys offered on the ordinary sign-in page, in the fixture SPA,
// with Chromium's virtual authenticator holding the user's passkey. The realm
// enables passkeys only for these tests.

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

async function startLogin(page: Page) {
  await page.goto(`${BASE_URL}${AUTH_ENDPOINT}?${authQuery()}`);
  await expect(page).toHaveURL(/\/login\?flow=/);
  await expect(page.getByTestId("status")).toHaveText("Rendering: login");
}

async function expectCallback(page: Page) {
  await page.waitForURL(/\/auth\/callback\?/);
  expect(new URL(page.url()).searchParams.get("code")).toBeTruthy();
}

interface GetCall {
  mediation: string | null;
  aborted: boolean;
}

/**
 * Record each navigator.credentials.get() the page makes: its mediation, and
 * whether its signal has been aborted by the time the test asks. With hold,
 * a call never settles (until aborted) instead of reaching an authenticator;
 * rejectFirst has the first call fail as a dismissed dialog does.
 * conditionalAvailable stubs PublicKeyCredential.isConditionalMediationAvailable,
 * which then also records that it answered.
 */
async function recordPasskeyRequests(
  page: Page,
  options: { hold?: boolean; rejectFirst?: boolean; conditionalAvailable?: boolean } = {},
) {
  await page.addInitScript((opts) => {
    const w = window as unknown as {
      passkeyGets: Array<{ mediation: string | null; signal: AbortSignal | null }>;
      conditionalChecked: boolean;
    };
    w.passkeyGets = [];
    w.conditionalChecked = false;
    if (window.PublicKeyCredential && opts.conditionalAvailable !== undefined) {
      PublicKeyCredential.isConditionalMediationAvailable = async () => {
        w.conditionalChecked = true;
        return opts.conditionalAvailable as boolean;
      };
    }
    const original = navigator.credentials.get.bind(navigator.credentials);
    navigator.credentials.get = (request?: CredentialRequestOptions) => {
      const signal = request?.signal ?? null;
      w.passkeyGets.push({ mediation: (request?.mediation as string | undefined) ?? null, signal });
      if (opts.rejectFirst && w.passkeyGets.length === 1) {
        return Promise.reject(new DOMException("The user dismissed the dialog.", "NotAllowedError"));
      }
      if (opts.hold) {
        return new Promise<Credential | null>((_resolve, reject) => {
          signal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")));
        });
      }
      return original(request);
    };
  }, options);
}

async function passkeyGets(page: Page): Promise<GetCall[]> {
  return page.evaluate(() =>
    (window as unknown as { passkeyGets: Array<{ mediation: string | null; signal: AbortSignal | null }> }).passkeyGets.map(
      (call) => ({ mediation: call.mediation, aborted: call.signal?.aborted ?? false }),
    ),
  );
}

/**
 * Hold the SPA's next POST to the sign-in page's action until release() is
 * called, so the test can look at the page before it moves on.
 */
async function holdNextPost(page: Page) {
  let release!: () => void;
  const released = new Promise<void>((resolve) => (release = resolve));
  let held!: () => void;
  const reached = new Promise<void>((resolve) => (held = resolve));
  let done = false;
  await page.route(`${BASE_URL}/realms/**/login-actions/authenticate**`, async (route) => {
    if (done || route.request().method() !== "POST") return route.fallback();
    done = true;
    held();
    await released;
    await route.fallback();
  });
  return { reached, release };
}

/** Fail the SPA's next POST to the sign-in page's action as a network error would. */
async function failNextPost(page: Page) {
  let done = false;
  await page.route(`${BASE_URL}/realms/**/login-actions/authenticate**`, async (route) => {
    if (done || route.request().method() !== "POST") return route.fallback();
    done = true;
    await route.abort();
  });
}

/** Submit a wrong password: the sign-in page renders again, with its error. */
async function failPassword(page: Page, user: TestUser) {
  await page.getByTestId("field-username").fill(user.username);
  await page.getByTestId("field-password").fill(`${user.password}-wrong`);
  await page.getByTestId("submit").click();
  await expect(page.getByTestId("errors")).not.toBeEmpty();
  await expect(page.getByTestId("status")).toHaveText("Rendering: login");
}

/** Register a passkey for the user with passkeys off, so sign-in is password then registration. */
async function registerPasskey(page: Page, user: TestUser) {
  await startLogin(page);
  await page.getByTestId("field-username").fill(user.username);
  await page.getByTestId("field-password").fill(user.password);
  await page.getByTestId("submit").click();
  await expect(page.getByTestId("status")).toHaveText("Rendering: webauthn-register");
  await page.getByTestId("submit").click();
  await expectCallback(page);
  await page.context().clearCookies();
}

test.describe("Passkeys on the sign-in page (browser)", () => {
  test("the username field's autofill signs in with the passkey", async ({ page }) => {
    const authenticator = await addVirtualAuthenticator(page);
    const user = await createTestUser(["webauthn-register-passwordless"]);
    let restore: (() => Promise<void>) | undefined;
    try {
      await registerPasskey(page, user);
      const { credentials } = await authenticator.cdp.send("WebAuthn.getCredentials", {
        authenticatorId: authenticator.authenticatorId,
      });
      expect(credentials).toHaveLength(1);

      restore = await useRealmPasskeys(true);
      // No startLogin: the sign-in can finish before the page settles. The
      // autocomplete token is checked in passkey-autofill.spec.ts.
      await page.goto(`${BASE_URL}${AUTH_ENDPOINT}?${authQuery()}`);
      // The SPA starts a conditional request when the page renders; Chromium's
      // virtual authenticator answers it as a user picking the passkey from
      // the autofill would. No username, no password, no click.
      await expectCallback(page);
    } finally {
      await user.remove();
      await restore?.();
    }
  });

  test("the passkey button signs in where the browser has no autofill for passkeys", async ({ page }) => {
    // As a browser without conditional mediation reports it: only the button.
    await recordPasskeyRequests(page, { conditionalAvailable: false });
    await addVirtualAuthenticator(page);
    const user = await createTestUser(["webauthn-register-passwordless"]);
    let restore: (() => Promise<void>) | undefined;
    try {
      await registerPasskey(page, user);
      restore = await useRealmPasskeys(true);
      await startLogin(page);
      await expect(page.getByTestId("passkey")).toHaveText("Sign in with Passkey");
      // Nothing starts on its own once the SPA has asked about autofill...
      await expect.poll(() => page.evaluate(() => (window as unknown as { conditionalChecked: boolean }).conditionalChecked)).toBe(true);
      expect(await passkeyGets(page)).toEqual([]);
      // ...until the user asks: one request, which signs in.
      const post = await holdNextPost(page);
      await page.getByTestId("passkey").click();
      await post.reached;
      expect((await passkeyGets(page)).length).toBe(1);
      post.release();
      await expectCallback(page);
    } finally {
      await user.remove();
      await restore?.();
    }
  });

  test("a realm set to dialog mediation opens the passkey request when the page renders (26.7+)", async ({ page }) => {
    test.skip(!(await realmHasPasskeyMediation()), "the passkey mediation setting arrived in Keycloak 26.7");
    await addVirtualAuthenticator(page);
    const user = await createTestUser(["webauthn-register-passwordless"]);
    let restore: (() => Promise<void>) | undefined;
    try {
      await registerPasskey(page, user);
      // No autofill here: the dialog must be what signs in.
      await page.addInitScript(() => {
        if (window.PublicKeyCredential) {
          PublicKeyCredential.isConditionalMediationAvailable = async () => false;
        }
      });
      restore = await useRealmPasskeys(true, "optional");
      await page.goto(`${BASE_URL}${AUTH_ENDPOINT}?${authQuery()}`);
      // Chromium's virtual authenticator answers the dialog as a user would.
      await expectCallback(page);
    } finally {
      await user.remove();
      await restore?.();
    }
  });

  test("a password sign-in on a page that offers passkeys still works", async ({ page }) => {
    const user = await createTestUser();
    let restore: (() => Promise<void>) | undefined;
    try {
      restore = await useRealmPasskeys(true);
      await startLogin(page);
      await expect(page.getByTestId("passkey")).toBeVisible();
      await page.getByTestId("field-username").fill(user.username);
      await page.getByTestId("field-password").fill(user.password);
      await page.getByTestId("submit").click();
      await expectCallback(page);
    } finally {
      await user.remove();
      await restore?.();
    }
  });

  test("a password submit abandons the pending passkey request", async ({ page }) => {
    await recordPasskeyRequests(page, { hold: true, conditionalAvailable: true });
    const user = await createTestUser();
    let restore: (() => Promise<void>) | undefined;
    try {
      restore = await useRealmPasskeys(true);
      await startLogin(page);
      await expect.poll(() => passkeyGets(page)).toEqual([{ mediation: "conditional", aborted: false }]);
      await page.getByTestId("field-username").fill(user.username);
      await page.getByTestId("field-password").fill(user.password);
      const post = await holdNextPost(page);
      await page.getByTestId("submit").click();
      await post.reached;
      expect(await passkeyGets(page)).toEqual([{ mediation: "conditional", aborted: true }]);
      post.release();
      await expectCallback(page);
    } finally {
      await user.remove();
      await restore?.();
    }
  });

  test("the sign-in page rendered again after a wrong password starts a new autofill request", async ({ page }) => {
    await recordPasskeyRequests(page, { hold: true, conditionalAvailable: true });
    const user = await createTestUser();
    let restore: (() => Promise<void>) | undefined;
    try {
      restore = await useRealmPasskeys(true);
      await startLogin(page);
      await expect.poll(() => passkeyGets(page)).toHaveLength(1);
      await failPassword(page, user);
      // The re-rendered page has a new challenge, so a new request; the first
      // was abandoned with the submit.
      await expect.poll(() => passkeyGets(page)).toEqual([
        { mediation: "conditional", aborted: true },
        { mediation: "conditional", aborted: false },
      ]);
    } finally {
      await user.remove();
      await restore?.();
    }
  });

  test("a submit that fails before a new page renders starts the autofill request again", async ({ page }) => {
    await recordPasskeyRequests(page, { hold: true, conditionalAvailable: true });
    const user = await createTestUser();
    let restore: (() => Promise<void>) | undefined;
    try {
      restore = await useRealmPasskeys(true);
      await startLogin(page);
      await expect.poll(() => passkeyGets(page)).toHaveLength(1);
      await failNextPost(page);
      await page.getByTestId("field-username").fill(user.username);
      await page.getByTestId("field-password").fill(user.password);
      await page.getByTestId("submit").click();
      // No new page: the SPA shows the failure on the page it has, and starts
      // that page's request again.
      await expect(page.getByTestId("errors")).toHaveAttribute("data-error", "1");
      await expect.poll(() => passkeyGets(page)).toEqual([
        { mediation: "conditional", aborted: true },
        { mediation: "conditional", aborted: false },
      ]);
      await expect(page.getByTestId("status")).toHaveText("Error");
      await expect(page).toHaveURL(/\/login\?flow=/);
    } finally {
      await user.remove();
      await restore?.();
    }
  });

  test("a double click on the passkey button starts one request", async ({ page }) => {
    await recordPasskeyRequests(page, { hold: true, conditionalAvailable: false });
    let restore: (() => Promise<void>) | undefined;
    try {
      restore = await useRealmPasskeys(true);
      await startLogin(page);
      await expect.poll(() => page.evaluate(() => (window as unknown as { conditionalChecked: boolean }).conditionalChecked)).toBe(true);
      await page.getByTestId("passkey").dblclick();
      await expect.poll(() => passkeyGets(page)).toEqual([{ mediation: null, aborted: false }]);
      // The second click neither started a request nor posted an error.
      await expect(page.getByTestId("passkey")).toBeDisabled();
      await expect(page.getByTestId("errors")).toBeEmpty();
      await expect(page.getByTestId("status")).toHaveText("Rendering: login");
    } finally {
      await restore?.();
    }
  });

  test("a dismissed passkey dialog is not offered again on the same page load (26.7+)", async ({ page }) => {
    test.skip(!(await realmHasPasskeyMediation()), "the passkey mediation setting arrived in Keycloak 26.7");
    await recordPasskeyRequests(page, { rejectFirst: true, hold: true });
    const user = await createTestUser();
    let restore: (() => Promise<void>) | undefined;
    try {
      restore = await useRealmPasskeys(true, "optional");
      await startLogin(page);
      // The dialog opens on its own, and the user dismisses it: nothing is
      // posted, the sign-in page stays.
      await expect.poll(() => passkeyGets(page)).toEqual([{ mediation: "optional", aborted: false }]);
      await expect(page.getByTestId("errors")).toBeEmpty();
      await failPassword(page, user);
      // The page rendered again, still offering the passkey, without the
      // dialog: the next request is the one the user asks for.
      await expect(page.getByTestId("passkey")).toBeVisible();
      await page.getByTestId("passkey").click();
      await expect.poll(() => passkeyGets(page)).toEqual([
        { mediation: "optional", aborted: true },
        { mediation: null, aborted: false },
      ]);
    } finally {
      await user.remove();
      await restore?.();
    }
  });
});
