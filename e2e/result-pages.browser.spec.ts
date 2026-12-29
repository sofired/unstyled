import { test, expect, type Page } from "./test.js";
import {
  BASE_URL,
  AUTH_ENDPOINT,
  accountConsoleResetLink,
  authQuery,
  createTestUser,
  useMailCatcher,
  waitForMailCount,
  type TestUser,
  useRequiredActionConfig,
} from "./helpers.js";

// Verify-email and Keycloak's result pages in the fixture SPA: the user
// continues through the page's typed links, each a top-level navigation.

async function signInThroughSpa(page: Page, user: TestUser) {
  await page.goto(`${BASE_URL}${AUTH_ENDPOINT}?${authQuery()}`);
  await expect(page).toHaveURL(/\/login\?flow=/);
  await page.getByTestId("field-username").fill(user.username);
  await page.getByTestId("field-password").fill(user.password);
  await page.getByTestId("submit").click();
}

/** Run every cleanup, last in first out, and report all failures. */
async function cleanUp(cleanups: Array<() => Promise<unknown>>): Promise<void> {
  const errors: unknown[] = [];
  for (const cleanup of cleanups.reverse()) {
    try {
      await cleanup();
    } catch (error) {
      errors.push(error);
    }
  }
  if (errors.length === 1) throw errors[0];
  if (errors.length > 1) throw new AggregateError(errors, "Cleaning up after a result-page test failed");
}

// The verify-email resend cooldown the test configures.
const RESEND_COOLDOWN_SECONDS = 2;

test.describe("Verify-email and result pages (browser)", () => {
  test("resends the verification mail from the SPA", async ({ page }) => {
    const cleanups: Array<() => Promise<unknown>> = [];
    try {
      cleanups.push(await useMailCatcher());
      // Keycloak 26.6+ refuses a resend within a cooldown (30 s by default,
      // configurable per realm); a short one keeps the test quick.
      cleanups.push(await useRequiredActionConfig("VERIFY_EMAIL", { emailResendCooldownSeconds: String(RESEND_COOLDOWN_SECONDS) }));
      const user = await createTestUser(["VERIFY_EMAIL"], { emailVerified: false });
      cleanups.push(user.remove);
      const email = `${user.username}@example.com`;

      await signInThroughSpa(page, user);
      await expect(page.getByTestId("status")).toHaveText("Rendering: verify-email");
      await expect(page.getByTestId("messages")).toContainText(email);
      await waitForMailCount(email, 1);

      // A top-level navigation to Keycloak's resend link, once the cooldown
      // has passed; Keycloak sends the mail and renders the step again, which
      // the provider hands back to the SPA. The cooldown is Keycloak's own clock,
      // so there is no event to wait for: click the link until the second mail
      // arrives, within a deadline. A click inside the cooldown sends nothing
      // and renders the step with Keycloak's error, so the click is repeated.
      await expect(async () => {
        await expect(page.getByTestId("status")).toHaveText("Rendering: verify-email");
        await page.getByTestId("link-resend").click({ timeout: 2_000 });
        await waitForMailCount(email, 2, 1_000);
      }).toPass({ timeout: (RESEND_COOLDOWN_SECONDS + 10) * 1000, intervals: [250] });
      await expect(page).toHaveURL(/\/login\?flow=/);
      await expect(page.getByTestId("status")).toHaveText("Rendering: verify-email");
    } finally {
      await cleanUp(cleanups);
    }
  });

  test("a resend inside the cooldown shows Keycloak's message once on the verify-email step", async ({ page }) => {
    // Keycloak refuses the resend and renders the step with an error of its own on that one
    // response. The hand-off saves the error's key and parameters in the auth session, and the
    // SPA's first fetch of the step shows it; a second fetch does not.
    const cleanups: Array<() => Promise<unknown>> = [];
    try {
      cleanups.push(await useMailCatcher());
      cleanups.push(await useRequiredActionConfig("VERIFY_EMAIL", { emailResendCooldownSeconds: "120" }));
      const user = await createTestUser(["VERIFY_EMAIL"], { emailVerified: false });
      cleanups.push(user.remove);
      const email = `${user.username}@example.com`;

      await signInThroughSpa(page, user);
      await expect(page.getByTestId("status")).toHaveText("Rendering: verify-email");
      await waitForMailCount(email, 1);
      await expect(page.getByTestId("errors")).toHaveText("");

      // A refused resend, twice: each leads to a new page load whose first fetch shows Keycloak's
      // message, with the step's own info message beside it, and a refresh shows neither the message
      // again. The second refusal writes the note again.
      for (let attempt = 1; attempt <= 2; attempt++) {
        // A marker on this document: it is gone once the click has led to a new page load.
        await page.evaluate(() => {
          (window as unknown as { __beforeResend: boolean }).__beforeResend = true;
        });
        await page.getByTestId("link-resend").click();
        await page.waitForFunction(() => !(window as unknown as { __beforeResend?: boolean }).__beforeResend);

        await expect(page).toHaveURL(/\/login\?flow=/);
        await expect(page.getByTestId("status")).toHaveText("Rendering: verify-email");
        // Keycloak's message with its parameter: the seconds left of the cooldown.
        await expect(page.getByTestId("errors")).toContainText(/wait \d+ seconds/);
        await expect(page.getByTestId("messages")).toContainText(email);

        await page.reload();
        await expect(page.getByTestId("status")).toHaveText("Rendering: verify-email");
        await expect(page.getByTestId("errors")).toHaveText("");
        await expect(page.getByTestId("messages")).toContainText(email);
      }
      // The refused resends sent nothing.
      await expect(waitForMailCount(email, 2, 5_000)).rejects.toThrow();
    } finally {
      await cleanUp(cleanups);
    }
  });

  test("restarts the login from a page-expired page in the SPA", async ({ context }) => {
    const user = await createTestUser(["UPDATE_PASSWORD"]);
    try {
      // Two tabs on the same sign-in: the second moves the flow on, so the
      // first one's form is stale.
      const first = await context.newPage();
      await first.goto(`${BASE_URL}${AUTH_ENDPOINT}?${authQuery()}`);
      await expect(first.getByTestId("status")).toHaveText("Rendering: login");
      const second = await context.newPage();
      await second.goto(first.url());
      await expect(second.getByTestId("status")).toHaveText("Rendering: login");
      await second.getByTestId("field-username").fill(user.username);
      await second.getByTestId("field-password").fill(user.password);
      await second.getByTestId("submit").click();
      await expect(second.getByTestId("status")).toHaveText("Rendering: update-password");

      await first.getByTestId("field-username").fill(user.username);
      await first.getByTestId("field-password").fill(user.password);
      await first.getByTestId("submit").click();
      await expect(first.getByTestId("status")).toHaveText("Rendering: expired");
      await expect(first.getByTestId("link-continue")).toBeVisible();

      await first.getByTestId("link-restart").click();
      await expect(first).toHaveURL(/\/login\?flow=/);
      await expect(first.getByTestId("status")).toHaveText("Rendering: login");
    } finally {
      await user.remove();
    }
  });

  test("an info page with skipLink is a terminal state in the SPA", async ({ page }) => {
    const cleanups: Array<() => Promise<unknown>> = [];
    try {
      cleanups.push(await useMailCatcher());
      const user = await createTestUser();
      cleanups.push(user.remove);
      await page.goto(await accountConsoleResetLink(user));
      await expect(page.getByTestId("status")).toHaveText("Rendering: update-password");
      await page.getByTestId("field-password-new").fill("Changed-pass-2");
      await page.getByTestId("field-password-confirm").fill("Changed-pass-2");
      await page.getByTestId("submit").click();

      await expect(page.getByTestId("status")).toHaveText("Finished: info");
      await expect(page.getByTestId("heading")).toHaveText("Account updated");
      await expect(page.getByTestId("messages")).toHaveText("Your account has been updated.");
      await expect(page.locator('[data-testid^="link-"]')).toHaveCount(0);
    } finally {
      await cleanUp(cleanups);
    }
  });
});
