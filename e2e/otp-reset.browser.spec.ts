import { test, expect, request as playwrightRequest } from "./test.js";
import {
  BASE_URL,
  AUTH_ENDPOINT,
  authQuery,
  createTestUser,
  credentialsOf,
  mailedLink,
  totpCode,
  useMailCatcher,
  useResetOtpAction,
  type TestUser,
} from "./helpers.js";

// OTP reset in the fixture SPA, after a password reset from a mailed link.

const DEVICES = [
  { label: "phone", secret: "e2e-phone-secret-0001" },
  { label: "tablet", secret: "e2e-tablet-secret-001" },
];

async function resetLink(user: TestUser): Promise<string> {
  const client = await playwrightRequest.newContext({ baseURL: BASE_URL, extraHTTPHeaders: { Accept: "application/json" } });
  try {
    const login = await (await client.get(`${AUTH_ENDPOINT}?${authQuery()}`)).json();
    const link = (login.links as Array<{ type: string; url: string }>).find((candidate) => candidate.type === "reset-credentials")!;
    const reset = await (await client.get(link.url)).json();
    await client.post(reset.actionUrl, { form: { username: user.username } });
    return await mailedLink(`${user.username}@example.com`);
  } finally {
    await client.dispose();
  }
}

test.describe("OTP reset (browser)", () => {
  test("picks the OTP device to remove in the SPA", async ({ page }) => {
    const cleanups: Array<() => Promise<unknown>> = [];
    try {
      cleanups.push(await useMailCatcher());
      cleanups.push(await useResetOtpAction("Remove one"));
      const user = await createTestUser([], { otpDevices: DEVICES });
      cleanups.push(user.remove);

      await page.goto(await resetLink(user));
      await expect(page.getByTestId("status")).toHaveText("Rendering: otp");
      const tablet = (await credentialsOf(user, "otp")).find((device) => device.userLabel === "tablet")!;
      await page.getByTestId(`field-selectedCredentialId-${tablet.id}`).check();
      await page.getByTestId("submit").click();

      // Then a new OTP device and a new password, in whatever order Keycloak asks.
      const status = page.getByTestId("status");
      for (let i = 0; i < 2; i++) {
        await expect(status).toHaveText(/Rendering: (otp|update-password)/);
        if ((await status.textContent()) === "Rendering: otp") {
          const secret = await page.getByTestId("field-totpSecret").inputValue();
          await page.getByTestId("field-totp").fill(totpCode(secret));
          await page.getByTestId("field-userLabel").fill("new phone");
          await page.getByTestId("submit").click();
          await expect(page.getByTestId("field-totp")).toBeHidden();
        } else {
          await page.getByTestId("field-password-new").fill("Changed-pass-2");
          await page.getByTestId("field-password-confirm").fill("Changed-pass-2");
          await page.getByTestId("submit").click();
          // The next page replaces the form, or hides it on the closing info page.
          await expect(page.getByTestId("field-password-new")).toBeHidden();
        }
      }
      await expect.poll(async () => (await credentialsOf(user, "otp")).map((device) => device.userLabel).sort()).toEqual([
        "new phone",
        "phone",
      ]);
    } finally {
      const errors: unknown[] = [];
      for (const cleanup of cleanups.reverse()) {
        try {
          await cleanup();
        } catch (error) {
          errors.push(error);
        }
      }
      if (errors.length === 1) throw errors[0];
      if (errors.length > 1) throw new AggregateError(errors, "Cleaning up after the OTP-reset test failed");
    }
  });
});
