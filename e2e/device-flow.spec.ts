import { test, expect, request as playwrightRequest, type APIRequestContext } from "@playwright/test";
import { BASE_URL, contractFormData, createTestUser, pollToken, pollUntilDecided, startDeviceAuthorization } from "./helpers.js";
import { assertValidLoginPayload, errorTexts } from "./contract.js";

// The OAuth 2.0 device authorization grant: a device asks for a user code,
// the user enters it on the login UI and signs in, and the device's polling
// token request then succeeds. The device-app client has the grant enabled.

// Contract payloads, read loosely once the contract check has passed.
type Payload = Record<string, any>;

async function page(response: Promise<{ json(): Promise<unknown> }>): Promise<Payload> {
  const payload = await (await response).json();
  assertValidLoginPayload(payload);
  return payload as Payload;
}

async function jsonClient(): Promise<APIRequestContext> {
  return playwrightRequest.newContext({ baseURL: BASE_URL, extraHTTPHeaders: { Accept: "application/json" } });
}

/** Submit a GET form from the contract: its fields go in the query. */
function getFormUrl(page: Payload, data: Record<string, string>): string {
  const url = new URL(page.actionUrl);
  for (const [name, value] of Object.entries(data)) url.searchParams.set(name, value);
  return url.toString();
}

test.describe("Device authorization grant (JSON client)", () => {
  test("enters the user code, signs in, and the device's token request succeeds", async () => {
    const user = await createTestUser();
    const client = await jsonClient();
    try {
      const device = await startDeviceAuthorization();
      expect(new URL(device.verification_uri).origin).toBe(BASE_URL);
      // Before the user acts, the device is told to keep waiting.
      expect((await pollToken(device)).body.error).toBe("authorization_pending");

      const entry = await page(client.get(device.verification_uri));
      expect(entry.page).toBe("device-verify-user-code");
      expect(entry.handoff).toBe("spa");
      expect(entry.form.method).toBe("GET");

      // A wrong code renders the page again with Keycloak's error.
      const wrong = await page(client.get(getFormUrl(entry, contractFormData(entry, { user_code: "NOPE-NOPE" }))));
      expect(wrong.page).toBe("device-verify-user-code");
      expect(errorTexts(wrong).length).toBeGreaterThan(0);

      const login = await page(client.get(getFormUrl(wrong, contractFormData(wrong, { user_code: device.user_code }))));
      expect(login.page).toBe("login");
      const consent = await page(
        client.post(login.actionUrl, { form: contractFormData(login, { username: user.username, password: user.password }) }),
      );
      // Keycloak always asks the user to grant the device access.
      expect(consent.page).toBe("oauth-grant");
      const done = await page(
        client.post(consent.actionUrl, {
          form: { ...contractFormData(consent, {}), [consent.form.submitName]: consent.form.submitValue },
        }),
      );
      // Keycloak ends the browser side on an info page: the device has access.
      expect(done.page).toBe("info");
      expect(done.handoff).toBe("spa");
      // This page has a header of its own, so its message isn't its title.
      expect(done.title).toBe("Device Login Successful");
      expect(done.titleFromMessages).toBeUndefined();

      const token = await pollUntilDecided(device);
      expect(token.status, JSON.stringify(token.body)).toBe(200);
      expect(token.body.access_token).toBeTruthy();
    } finally {
      await client.dispose();
      await user.remove();
    }
  });
});
