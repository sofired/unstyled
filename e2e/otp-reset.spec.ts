import { test, expect, request as playwrightRequest, type APIRequestContext } from "@playwright/test";
import {
  BASE_URL,
  AUTH_ENDPOINT,
  authQuery,
  contractFormData,
  createTestUser,
  credentialsOf,
  mailedLink,
  totpCode,
  useMailCatcher,
  useResetOtpAction,
  type TestUser,
} from "./helpers.js";
import { assertValidLoginPayload } from "./contract.js";

// OTP reset: Keycloak's reset-credentials flow ends with Reset OTP. Set to
// "Remove one", it asks a user with more than one OTP device which one to
// remove; the user then sets up a new device and a new password.

const DEVICES = [
  { label: "phone", secret: "e2e-phone-secret-0001" },
  { label: "tablet", secret: "e2e-tablet-secret-001" },
];

// Contract payloads, read loosely once the contract check has passed.
type Payload = Record<string, any>;

async function page(response: Promise<{ json(): Promise<unknown> }>): Promise<Payload> {
  const payload = await (await response).json();
  if (!(payload && typeof payload === "object" && "redirect" in payload)) assertValidLoginPayload(payload);
  return payload as Payload;
}

async function jsonClient(): Promise<APIRequestContext> {
  return playwrightRequest.newContext({ baseURL: BASE_URL, extraHTTPHeaders: { Accept: "application/json" } });
}

/** Ask for a reset mail from the login page's link and return the mailed link. */
async function resetLink(user: TestUser): Promise<string> {
  const client = await jsonClient();
  try {
    const login = await page(client.get(`${AUTH_ENDPOINT}?${authQuery()}`));
    const link = (login.links as Array<{ type: string; url: string }>).find((candidate) => candidate.type === "reset-credentials")!;
    const reset = await page(client.get(link.url));
    await client.post(reset.actionUrl, { form: { username: user.username } });
    return await mailedLink(`${user.username}@example.com`);
  } finally {
    await client.dispose();
  }
}

test.describe("OTP reset (JSON client)", () => {
  test("a password reset removes the OTP device the user picks", async () => {
    const cleanups: Array<() => Promise<unknown>> = [];
    try {
      cleanups.push(await useMailCatcher());
      cleanups.push(await useResetOtpAction("Remove one"));
      const user = await createTestUser([], { otpDevices: DEVICES });
      cleanups.push(user.remove);
      const link = await resetLink(user);
      // Opened from the mail client: a fresh session.
      const client = await jsonClient();
      cleanups.push(() => client.dispose());

      const choose = await page(client.get(link));
      expect(choose.page).toBe("otp");
      expect(choose.pageId).toBe("LOGIN_RESET_OTP");
      expect(choose.handoff).toBe("spa");
      const field = choose.form.fields.find((candidate: { name: string }) => candidate.name === "selectedCredentialId");
      expect(field.type).toBe("radio");
      expect(field.options.map((option: { label: string }) => option.label).sort()).toEqual(["phone", "tablet"]);
      const tablet = field.options.find((option: { label: string }) => option.label === "tablet");

      // Then a new OTP device and a new password, in whatever order Keycloak asks.
      let step = await page(client.post(choose.actionUrl, { form: contractFormData(choose, { selectedCredentialId: tablet.value }) }));
      expect((await credentialsOf(user, "otp")).map((credential) => credential.userLabel)).toEqual(["phone"]);
      for (let i = 0; i < 3 && step.page !== "info" && !step.redirect; i++) {
        if (step.page === "otp" && step.setup) {
          const secret = step.form.fields.find((candidate: { name: string }) => candidate.name === "totpSecret").value;
          step = await page(client.post(step.actionUrl, { form: contractFormData(step, { totp: totpCode(secret, step.setup.policy), userLabel: "new phone" }) }));
        } else {
          expect(step.page).toBe("update-password");
          step = await page(
            client.post(step.actionUrl, {
              form: contractFormData(step, { "password-new": "Changed-pass-2", "password-confirm": "Changed-pass-2" }),
            }),
          );
        }
      }
      expect(step.page === "info" || Boolean(step.redirect), JSON.stringify(step)).toBe(true);
      expect((await credentialsOf(user, "otp")).map((credential) => credential.userLabel).sort()).toEqual(["new phone", "phone"]);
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
