import { test, expect, type Page } from "./test.js";
import {
  BASE_URL,
  AUTH_ENDPOINT,
  authQuery,
  createTestUser,
  isEmailVerified,
  mailedLink,
  useMailCatcher,
  type TestUser,
} from "./helpers.js";
import { assertValidLoginPayload, noticeTexts } from "./contract.js";

// A browser navigation to an email action-token link is handed to the SPA by
// the provider without reaching the token handler; the SPA's JSON fetch is the
// first request that reaches Keycloak with the token.
/**
 * Run both cleanups whatever happens: SMTP is restored even if deleting the
 * user fails, so later specs never inherit the Mailpit settings, and every
 * failure is reported.
 */
async function cleanUp(user: TestUser | undefined, restoreSmtp: () => Promise<void>): Promise<void> {
  const errors: unknown[] = [];
  for (const step of [() => user?.remove(), restoreSmtp]) {
    try {
      await step();
    } catch (error) {
      errors.push(error);
    }
  }
  if (errors.length === 1) throw errors[0];
  if (errors.length > 1) throw new AggregateError(errors, "Cleaning up after the action-token test failed");
}

/** Every request for an action-token URL, with how it was made and answered. */
function watchTokenRequests(page: Page): Array<{ kind: string; url: string; status: number }> {
  const seen: Array<{ kind: string; url: string; status: number }> = [];
  page.on("response", (res) => {
    if (new URL(res.url()).pathname.endsWith("/login-actions/action-token")) {
      seen.push({ kind: res.request().resourceType(), url: res.url(), status: res.status() });
    }
  });
  return seen;
}

test.describe("Email action-token links (browser)", () => {
  test("a password-reset link is followed once and finished in the SPA", async ({ page, request }) => {
    const restoreSmtp = await useMailCatcher();
    let user: TestUser | undefined;
    try {
      user = await createTestUser();
      // The user asks for a reset email from the login SPA's flow (as a JSON
      // client here; the request context has its own cookies).
      const json = { Accept: "application/json" };
      const login = await (
        await request.get(`${AUTH_ENDPOINT}?${authQuery()}`, { headers: json })
      ).json();
      assertValidLoginPayload(login);
      const resetLink = (login.links as Array<{ type: string; url: string }>).find(
        (link) => link.type === "reset-credentials",
      )!;
      const reset = await (await request.get(resetLink.url, { headers: json })).json();
      expect(reset.page).toBe("reset-password");
      const sent = await request.post(reset.actionUrl, {
        form: { username: user.username },
        headers: json,
      });
      expect(noticeTexts(await sent.json())).toContain(
        "You should receive an email shortly with further instructions.",
      );

      const link = await mailedLink(`${user.username}@example.com`);
      expect(new URL(link).origin).toBe(BASE_URL);
      expect(new URL(link).pathname).toBe("/realms/test-realm/login-actions/action-token");

      // Opened from the mail client: a fresh browser with no Keycloak cookies.
      const tokenRequests = watchTokenRequests(page);
      await page.goto(link);

      // The provider hands the navigation to the SPA; the SPA drops the token
      // from its address bar and fetches it. Keycloak accepts it and the
      // fetch follows to the update-password step.
      await expect(page).toHaveURL(/\/login(\?|$)/);
      expect(page.url()).not.toContain("action-token");
      await expect(page.getByTestId("status")).toHaveText("Rendering: update-password");
      await page.getByTestId("field-password-new").fill("Changed-pass-2");
      await page.getByTestId("field-password-confirm").fill("Changed-pass-2");
      await page.getByTestId("submit").click();

      // Keycloak confirms on an info page with no continuation (the client
      // has no base URL), which the SPA renders as the end of the flow.
      await expect(page.getByTestId("status")).toHaveText("Finished: info");
      await expect(page.getByTestId("heading")).toHaveText("Account updated");
      await expect(page.getByTestId("messages")).toHaveText("Your account has been updated.");
      await expect(page.locator('[data-error="1"]')).toHaveCount(0);

      // The browser's navigation was answered by the provider (303); the token
      // reached Keycloak once, through the SPA's fetch, which Keycloak
      // answered with a redirect to the update-password step.
      expect(tokenRequests).toEqual([
        { kind: "document", url: link, status: 303 },
        { kind: "fetch", url: link, status: 302 },
      ]);

      // And the reset took effect: the new password signs in.
      const relogin = await (
        await request.get(`${AUTH_ENDPOINT}?${authQuery()}`, { headers: json })
      ).json();
      const signedIn = await (
        await request.post(relogin.actionUrl, {
          form: { username: user.username, password: "Changed-pass-2" },
          headers: json,
          maxRedirects: 0,
        })
      ).json();
      expect(new URL(signedIn.redirect).searchParams.get("code")).toBeTruthy();
    } finally {
      await cleanUp(user, restoreSmtp);
    }
  });

  test("a verify-email link opened in another browser is confirmed and finished in the SPA", async ({ page, request }) => {
    const restoreSmtp = await useMailCatcher();
    let user: TestUser | undefined;
    try {
      user = await createTestUser(["VERIFY_EMAIL"], { emailVerified: false });
      // Signing in reaches the verify-email step, which sends the mail.
      const json = { Accept: "application/json" };
      const login = await (
        await request.get(`${AUTH_ENDPOINT}?${authQuery()}`, { headers: json })
      ).json();
      assertValidLoginPayload(login);
      const step = await (
        await request.post(String(login.actionUrl), {
          form: { username: user.username, password: user.password },
          headers: json,
        })
      ).json();
      expect(step.page).toBe("verify-email");

      const link = await mailedLink(`${user.username}@example.com`);

      // In a browser without that sign-in's cookies, Keycloak asks to confirm
      // the address. The provider hands the link to the SPA, whose fetch gets
      // that page as JSON, with its proceed link.
      const tokenRequests = watchTokenRequests(page);
      await page.goto(link);
      await expect(page.getByTestId("status")).toHaveText("Rendering: info");
      await expect(page.getByTestId("messages")).toContainText("Confirm validity of e-mail address");
      expect(page.url()).not.toContain("action-token");

      // Proceed is another action-token link: the click is a navigation, which
      // the provider hands to the SPA again.
      const proceed = await page.getByTestId("link-proceed").getAttribute("href");
      await page.getByTestId("link-proceed").click();
      await expect(page.getByTestId("status")).toHaveText("Finished: info");
      await expect(page.getByTestId("heading")).toHaveText("Email address verified");
      await expect(page.getByTestId("messages")).toHaveText("Your email address has been verified.");
      // Narrowing does not reach into the callback, so take the id first.
      const { id } = user;
      await expect.poll(() => isEmailVerified(id)).toBe(true);

      // Each token reached Keycloak exactly once, through the SPA's fetch.
      expect(tokenRequests).toEqual([
        { kind: "document", url: link, status: 303 },
        { kind: "fetch", url: link, status: 200 },
        { kind: "document", url: proceed, status: 303 },
        { kind: "fetch", url: proceed, status: 200 },
      ]);
    } finally {
      await cleanUp(user, restoreSmtp);
    }
  });

  test("an invalid or expired link ends on Keycloak's message in the SPA", async ({ page }) => {
    const link = `${BASE_URL}/realms/test-realm/login-actions/action-token?key=not-a-token&client_id=reference-spa`;
    const tokenRequests = watchTokenRequests(page);
    await page.goto(link);

    // Keycloak rejects the token with its bare { "error": message }, which
    // the SPA shows; the link is out of the address bar.
    await expect(page.getByTestId("status")).toHaveText("Error");
    await expect(page.getByTestId("errors")).toHaveText("An error occurred, please login again through your application.");
    expect(page.url()).not.toContain("action-token");
    expect(tokenRequests).toEqual([
      { kind: "document", url: link, status: 303 },
      { kind: "fetch", url: link, status: 400 },
    ]);
  });
});
